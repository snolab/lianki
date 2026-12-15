/** Live audience checks using synthetic in-memory D1 and injected network only. */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createTestD1, type TestD1Database } from "../lib/d1/testDb";
import { testSchema } from "../lib/d1/testSchema";
import type { D1Like } from "../lib/d1/types";
import { createToken } from "../lib/api-tokens";
import { defaultConfig } from "../lib/config";
import { eventsLimits, b64encode } from "../lib/mcp-events/rules";
import { eventsRpc, mentionEvents, type EventsDeps } from "../lib/mcp-events/server";
import { wakeLimits } from "../lib/chat-wake/rules";

const NOW = Date.parse("2026-11-29T00:00:00Z");
const URL = "https://receiver.example.net/events";
let db: TestD1Database;
let posts: Record<string, unknown>[];
let resolveHook: () => void;
let sleepHook: () => void;
let failDelivery: boolean;
const D = () => db as unknown as D1Like;
const deps = (): EventsDeps => ({
  db: D(),
  flagOn: async () => true,
  pullOn: async () => true,
  limits: async () => ({
    ...eventsLimits(defaultConfig()),
    callbackHosts: [".example.net"],
    timeoutMs: 200,
    retries: 1,
    retryBaseMs: 1,
  }),
  wakeLimits: async () => wakeLimits(defaultConfig()),
  sealSecret: "synthetic-seal-key-".repeat(3),
  now: () => NOW,
  resolve: async (host) => {
    if (host !== "receiver.example.net") throw new Error("Unexpected DNS lookup");
    resolveHook();
    return ["203.0.114.7"];
  },
  sleep: async () => sleepHook(),
  fetch: async (url, init) => {
    if (url !== URL || init.method !== "POST") throw new Error("Unexpected callback request");
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    posts.push(body);
    if (body.type === "verification") return Response.json({ challenge: body.challenge });
    return new Response("", { status: failDelivery ? 503 : 200 });
  },
});
const rpc = async (token: string, method: string, params: unknown = {}) =>
  (await eventsRpc(deps(), token, { method, params })).body as {
    result?: {
      on?: boolean;
      id?: string;
      mentions?: unknown[];
      events?: unknown[];
      cursor?: string;
    };
    error?: { code: number };
  };
const subscribe = (token: string) =>
  rpc(token, "events/subscribe", {
    name: "chat.mention",
    arguments: {},
    cursor: null,
    delivery: {
      mode: "webhook",
      url: URL,
      secret: `whsec_${b64encode(new Uint8Array(32).fill(7))}`,
    },
  });
const put = (thread: string, id = "synthetic-line") => ({
  op: "put",
  thread,
  lines: [{ id, from: "friend", text: "@Synthetic please check", at: NOW }],
});
const count = (table: "chat_mention" | "mcp_event_subscription") =>
  (db.raw().prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
const revoke = (permission: string) =>
  db
    .raw()
    .prepare("UPDATE account_permission SET revoked_at = 2 WHERE permission = ?")
    .run(permission);
async function account(grants: readonly string[]) {
  db.raw()
    .prepare(
      "INSERT INTO user(id,email,emailVerified,createdAt,updatedAt) VALUES ('user1','synthetic@example.com',1,'2026-11-01','2026-11-01')",
    )
    .run();
  for (const grant of grants)
    db.raw()
      .prepare(
        "INSERT INTO account_permission(email,permission,granted_by,granted_at) VALUES ('synthetic@example.com',?,'test',1)",
      )
      .run(grant);
  return createToken(
    D(),
    { userId: "user1", email: "synthetic@example.com" },
    { name: "Synthetic", scopes: ["chat:read"], expiresAt: new Date(NOW + 86400_000) },
    NOW,
  );
}
beforeEach(() => {
  db = createTestD1(testSchema());
  posts = [];
  resolveHook = () => {};
  sleepHook = () => {};
  failDelivery = false;
});
afterEach(() => db.raw().close());

describe("MCP events live insider audience", () => {
  test.each(["insider", "admin"])(
    "%s without dev subscribes, receives and pulls only its user thread",
    async (grant) => {
      const t = await account([grant]);
      expect((await rpc(t.token, "events/probe")).result).toEqual({ on: true });
      expect((await subscribe(t.token)).result?.id).toBeDefined();
      expect(db.raw().prepare("SELECT thread FROM mcp_event_subscription").get()).toEqual({
        thread: "user1",
      });
      const boot = await rpc(t.token, "events/poll", {
        name: "chat.mention",
        arguments: {},
        cursor: null,
      });
      expect(boot.result?.events).toEqual([]);
      posts.length = 0;
      const wrong = await mentionEvents(deps(), put("owner", "owner-private"));
      expect(wrong.recorded).toBe(0);
      expect(posts).toHaveLength(0);
      const report = await mentionEvents(deps(), put("user1"));
      expect(report.recorded).toBe(1);
      expect(report.delivered).toBe(1);
      expect(posts).toHaveLength(1);
      const mentions = await rpc(t.token, "chat/mentions");
      expect(mentions.result?.mentions).toHaveLength(1);
      expect(JSON.stringify(mentions)).not.toContain("owner-private");
      const poll = await rpc(t.token, "events/poll", {
        name: "chat.mention",
        arguments: {},
        cursor: boot.result?.cursor,
      });
      expect(poll.result?.events).toHaveLength(1);
      expect(JSON.stringify(poll)).not.toContain("owner-private");
    },
  );

  test.each([{ grants: [] }, { grants: ["dev"] }])(
    "ordinary/dev-only %j is refused without subscriptions, mentions or callbacks",
    async ({ grants }) => {
      const t = await account(grants);
      expect((await rpc(t.token, "events/probe")).result).toEqual({ on: false });
      for (const method of ["events/subscribe", "chat/mentions", "events/poll"])
        expect((await rpc(t.token, method)).error?.code).toBe(-32601);
      await mentionEvents(deps(), put(grants.length ? "owner" : "user1"));
      expect(count("mcp_event_subscription")).toBe(0);
      expect(count("chat_mention")).toBe(0);
      expect(posts).toHaveLength(0);
    },
  );

  test("dev plus insider retains owner routing and excludes its personal thread", async () => {
    const t = await account(["dev", "insider"]);
    expect((await subscribe(t.token)).result?.id).toBeDefined();
    expect(db.raw().prepare("SELECT thread FROM mcp_event_subscription").get()).toEqual({
      thread: "owner",
    });
    posts.length = 0;
    expect((await mentionEvents(deps(), put("user1"))).recorded).toBe(0);
    expect((await mentionEvents(deps(), put("owner"))).delivered).toBe(1);
    expect(posts).toHaveLength(1);
  });

  test("revoking the last insider grant immediately blocks existing subscription and pulls", async () => {
    const t = await account(["insider"]);
    await subscribe(t.token);
    revoke("insider");
    posts.length = 0;
    expect((await rpc(t.token, "events/probe")).result).toEqual({ on: false });
    expect((await rpc(t.token, "chat/mentions")).error?.code).toBe(-32601);
    expect((await rpc(t.token, "events/poll")).error?.code).toBe(-32601);
    expect((await mentionEvents(deps(), put("user1"))).recorded).toBe(0);
    expect(posts).toHaveLength(0);
  });

  test("admin keeps access after insider is revoked", async () => {
    const t = await account(["insider", "admin"]);
    revoke("insider");
    expect((await rpc(t.token, "events/probe")).result).toEqual({ on: true });
    expect((await subscribe(t.token)).result?.id).toBeDefined();
    expect((await mentionEvents(deps(), put("user1"))).delivered).toBe(1);
  });

  test("last grant revoked during delivery DNS prevents the first event POST", async () => {
    const t = await account(["insider"]);
    await subscribe(t.token);
    posts.length = 0;
    resolveHook = () => revoke("insider");
    expect((await mentionEvents(deps(), put("user1"))).delivered).toBe(0);
    expect(posts).toHaveLength(0);
  });

  test("last grant revoked in retry backoff prevents another POST", async () => {
    const t = await account(["admin"]);
    await subscribe(t.token);
    posts.length = 0;
    failDelivery = true;
    sleepHook = () => revoke("admin");
    expect((await mentionEvents(deps(), put("user1"))).delivered).toBe(0);
    expect(posts).toHaveLength(1);
  });
});
