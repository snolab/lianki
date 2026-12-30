/**
 * Deleting a chat line (lib/chat-redact.ts; docs/chat-history.md, "Deleting a
 * line"): what is left of the line, Li's window, the D1 copy and its audit
 * row, the session API's gates, and the owner's CLI. The hub's part is in
 * unit/debug-hub.test.ts ("DebugHub redact").
 */
import { beforeEach, describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { createTestD1 } from "../lib/d1/testDb";
import { type ChatLogDb, chatLogOp } from "../lib/chat-log";
import {
  REDACTED_TEXT,
  lineTexts,
  redactMessage,
  redactWindow,
  windowHolds,
} from "../lib/chat-redact";
import { verifyAuthenticationResponse } from "@simplewebauthn/server";
import { type RedactDeps, redactLine } from "../lib/chat-redact-api";
import {
  type ChallengeDb,
  issueRedactChallenge,
  spendRedactChallenge,
} from "../lib/chat-redact-challenge";
import { redactWithPasskey } from "../packages/debug-chat/src/redact-client";
import { advanceWindow, editEntry } from "../lib/partner-window";
import { parseArgs, redactArgs } from "../scripts/dev/lianki-dev-cli";
import type { ChatMessage } from "../packages/debug-chat/src/wire";

const SECRET = "https://lianki.com/x?token=lk_SECRET123";

describe("redactMessage: only who and when are left", () => {
  it("drops text, raw, edits, parts, attachments, audio, context and screen", () => {
    const m = {
      id: "4d87d0ca",
      from: "owner",
      label: "/words iPhone",
      text: `${SECRET} polished`,
      raw: SECRET,
      at: 5,
      seq: 9,
      thread: "owner",
      source: "stt",
      edited: { at: 6, by: "auto", count: 1 },
      parts: [{ id: "a", text: SECRET, at: 5 }],
      premerge: { text: SECRET },
      attachments: [{ id: "f1", name: "a.png", type: "image/png", size: 1 }],
      audio: { src: "https://x/a.mp3", kind: "file" },
      context: { text: SECRET, url: "https://lianki.com/read/x" },
      scene: { path: "/x", title: "t", screen: SECRET },
      ask: { askId: "k", questions: [] },
      ownerGrant: true,
      mergeable: true,
    } as unknown as ChatMessage;
    const out = redactMessage(m, 7);
    expect(out).toEqual({
      id: "4d87d0ca",
      from: "owner",
      label: "/words iPhone",
      text: REDACTED_TEXT,
      at: 5,
      seq: 9,
      thread: "owner",
      redacted: { at: 7 },
    });
    expect(JSON.stringify(out)).not.toContain("SECRET");
    expect(lineTexts(m)).toEqual(expect.arrayContaining([SECRET, `${SECRET} polished`]));
  });
});

describe("redactWindow: Li's frozen window keeps no copy", () => {
  const b = { maxLines: 40, maxChars: 8000, keepPct: 50 };
  it("the line, its edit entry and an attributed copy read the placeholder", () => {
    let w = advanceWindow(
      undefined,
      [
        { id: "a", role: "user", text: "hello" },
        { id: "s", role: "user", text: SECRET },
        { id: "r", role: "assistant", text: "ok" },
      ],
      b,
    );
    // A polish after it entered: an edit entry quoting it.
    w = advanceWindow(
      w,
      [
        { id: "a", role: "user", text: "hello" },
        { id: "s", role: "user", text: `${SECRET}!` },
        { id: "r", role: "assistant", text: "ok" },
      ],
      b,
    );
    expect(w.items.some((i) => i.text === editEntry(SECRET, `${SECRET}!`))).toBe(true);
    const out = redactWindow(w, ["s"], [SECRET, `${SECRET}!`]);
    expect(windowHolds(out, [SECRET])).toBe(false);
    expect(JSON.stringify(out)).not.toContain("SECRET123");
    expect(out.items.map((i) => i.text)).toEqual(["hello", REDACTED_TEXT, "ok", REDACTED_TEXT]);
    expect(out.seen.s).toBe(REDACTED_TEXT);
    // The next call does not take it in again (it reads the placeholder now).
    const next = advanceWindow(
      out,
      [
        { id: "a", role: "user", text: "hello" },
        { id: "s", role: "user", text: REDACTED_TEXT },
        { id: "r", role: "assistant", text: "ok" },
      ],
      b,
    );
    expect(next.items).toEqual(out.items);
  });

  it("no copy is left under another line's id, and it does not come back", () => {
    const quote = `he said: ${SECRET}`;
    const lines = [
      { id: "s", role: "user" as const, text: SECRET },
      { id: "r", role: "assistant" as const, text: quote },
      { id: "z", role: "user" as const, text: "fine" },
    ];
    const out = redactWindow(
      advanceWindow(undefined, lines, { ...b, keepPct: 90 }),
      ["s"],
      [SECRET],
    );
    // The whole stored window, not just the items Li reads.
    expect(windowHolds(out, [SECRET])).toBe(false);
    expect(out.seen).toEqual({ s: REDACTED_TEXT, r: REDACTED_TEXT, z: "fine" });
    // The quoting line still stands in the chat; Li never takes it in again,
    // as a correction, or after a checkpoint starts the window over.
    const now = [{ ...lines[0]!, text: REDACTED_TEXT }, lines[1]!, lines[2]!];
    let w = advanceWindow(out, now, b);
    expect(windowHolds(w, [SECRET])).toBe(false);
    for (let i = 0; i < 60; i++) {
      now.push({ id: `n${i}`, role: "user", text: `line ${i}` });
      w = advanceWindow(w, now, b);
      expect(windowHolds(w, [SECRET])).toBe(false);
    }
    expect(w.items.at(-1)!.text).toBe("line 59");
    // Once it has left the thread, its id is forgotten.
    expect(advanceWindow(w, now.slice(2), b).gone).toBeUndefined();
  });

  it("deleting a very short line leaves other lines that contain it", () => {
    const w = advanceWindow(
      undefined,
      [
        { id: "a", role: "user", text: "ok" },
        { id: "b", role: "user", text: "look at this book" },
      ],
      { ...b, keepPct: 90 },
    );
    expect(redactWindow(w, ["a"], ["ok"]).items.map((i) => i.text)).toEqual([
      REDACTED_TEXT,
      "look at this book",
    ]);
  });
});

describe("chatLogOp redact: the D1 copy, in every account, and one audit row", () => {
  const SCHEMA =
    "CREATE TABLE user (id TEXT PRIMARY KEY, email TEXT);\n" +
    "CREATE TABLE account_permission (email TEXT, permission TEXT, revoked_at INTEGER);\n" +
    readFileSync(new URL("../db/migrations/0057_chat_line.sql", import.meta.url), "utf8") +
    "\n" +
    readFileSync(new URL("../db/migrations/0040_security_audit.sql", import.meta.url), "utf8");
  let db: ChatLogDb;
  let raw: ReturnType<ReturnType<typeof createTestD1>["raw"]>;
  beforeEach(() => {
    const d = createTestD1(SCHEMA);
    raw = d.raw();
    raw.exec(`INSERT INTO user VALUES ('own1', 'o@example.com'), ('own2', 'p@example.com'), ('fr1', 'f@example.com');
              INSERT INTO account_permission VALUES ('o@example.com', 'dev', NULL), ('p@example.com', 'dev', NULL);`);
    db = d as unknown as ChatLogDb;
  });
  const put = (thread: string, id: string, text: string) =>
    chatLogOp(db, {
      op: "put",
      thread,
      lines: [
        {
          id,
          from: thread === "owner" ? "owner" : "friend",
          lane: null,
          text,
          at: 1,
          ask: false,
          answer: null,
        },
      ],
    });

  it("clears the text in each dev account's copy; the audit names who and which, never the words", async () => {
    await put("owner", "4d87d0ca", SECRET);
    await put("owner", "keep", "other line");
    const out = await chatLogOp(
      db,
      {
        op: "redact",
        thread: "owner",
        ids: ["4d87d0ca", "4d87d0ca.merged"],
        actor: "own1",
      },
      { now: () => 42 },
    );
    expect(out).toMatchObject({ ok: true });
    const rows = raw.prepare("SELECT user_id, id, text FROM chat_line ORDER BY user_id, id").all();
    expect(rows).toEqual([
      { user_id: "own1", id: "4d87d0ca", text: REDACTED_TEXT },
      { user_id: "own1", id: "keep", text: "other line" },
      { user_id: "own2", id: "4d87d0ca", text: REDACTED_TEXT },
      { user_id: "own2", id: "keep", text: "other line" },
    ]);
    const audit = raw
      .prepare("SELECT at_ms, kind, actor, subject, detail FROM security_audit")
      .all();
    expect(audit).toEqual([
      {
        at_ms: 42,
        kind: "chat.redact",
        actor: "own1",
        subject: "4d87d0ca",
        detail: "passkey thread=owner",
      },
    ]);
    expect(JSON.stringify(audit)).not.toContain("SECRET");
  });

  it("a user's own thread touches only that account", async () => {
    await put("fr1", "x1", SECRET);
    await put("owner", "x1", "owner's line with the same id");
    await chatLogOp(db, { op: "redact", thread: "fr1", ids: ["x1"], actor: "fr1" });
    const rows = raw
      .prepare("SELECT user_id, text FROM chat_line WHERE id = 'x1' ORDER BY user_id")
      .all();
    expect(rows).toEqual([
      { user_id: "fr1", text: REDACTED_TEXT },
      { user_id: "own1", text: "owner's line with the same id" },
      { user_id: "own2", text: "owner's line with the same id" },
    ]);
  });

  it("the text and the audit row are one step: no audit, no deletion, and never ok", async () => {
    await put("fr1", "x1", SECRET);
    raw.exec("DROP TABLE security_audit");
    const run = chatLogOp(db, { op: "redact", thread: "fr1", ids: ["x1"], actor: "fr1" });
    await expect(run).rejects.toThrow();
    // Not half done: the hub hears a failure, keeps the deletion pending and tries it whole again.
    expect(raw.prepare("SELECT text FROM chat_line WHERE id = 'x1'").all()).toEqual([
      { text: SECRET },
    ]);
  });

  it("refuses a request without who, or with bad ids", async () => {
    expect(await chatLogOp(db, { op: "redact", thread: "owner", ids: ["a"] })).toMatchObject({
      ok: false,
    });
    expect(
      await chatLogOp(db, {
        op: "redact",
        thread: "owner",
        ids: ["a b"],
        actor: "own1",
      }),
    ).toMatchObject({ ok: false });
    expect(
      await chatLogOp(db, { op: "redact", thread: "owner", ids: [], actor: "own1" }),
    ).toMatchObject({ ok: false });
  });
});

describe("POST /api/chat/redact: his session, his passkey, his own thread", () => {
  const RP = { rpID: "lianki.com", origins: ["https://lianki.com"] };
  const b64 = (x: ArrayBuffer | Uint8Array | string) =>
    Buffer.from(x as never).toString("base64url");
  const sha = async (x: Uint8Array) =>
    new Uint8Array(await crypto.subtle.digest("SHA-256", x as BufferSource));

  /** A software passkey: real P-256 signatures, checked by the real verifier. */
  const authenticator = async () => {
    const k = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
      "sign",
      "verify",
    ])) as CryptoKeyPair;
    const jwk = await crypto.subtle.exportKey("jwk", k.publicKey);
    // COSE EC2 key: {1: 2, 3: -7, -1: 1, -2: x, -3: y}
    const cose = Buffer.concat([
      Buffer.from([0xa5, 1, 2, 3, 0x26, 0x20, 1, 0x21, 0x58, 32]),
      Buffer.from(jwk.x!, "base64url"),
      Buffer.from([0x22, 0x58, 32]),
      Buffer.from(jwk.y!, "base64url"),
    ]);
    const der = (raw: Uint8Array) => {
      const int = (n: Uint8Array) => {
        let i = 0;
        while (i < n.length - 1 && !n[i]) i++;
        const v = n.slice(i);
        return Buffer.from([2, v.length + (v[0]! >> 7), ...(v[0]! >> 7 ? [0] : []), ...v]);
      };
      const both = Buffer.concat([int(raw.slice(0, 32)), int(raw.slice(32))]);
      return Buffer.concat([Buffer.from([0x30, both.length]), both]);
    };
    return {
      stored: {
        id: "pk1",
        credentialID: b64("cred-1"),
        publicKey: cose.toString("base64"),
        counter: 0,
        transports: "internal",
      },
      /** What navigator.credentials.get gives; `uv` false = touched, person not checked. */
      sign: async (challenge: string, o: { uv?: boolean; origin?: string } = {}) => {
        const client = Buffer.from(
          JSON.stringify({
            type: "webauthn.get",
            challenge,
            origin: o.origin ?? RP.origins[0],
            crossOrigin: false,
          }),
        );
        const auth = Buffer.concat([
          await sha(Buffer.from(RP.rpID)),
          Buffer.from([o.uv === false ? 1 : 5, 0, 0, 0, 0]),
        ]);
        const sig = await crypto.subtle.sign(
          { name: "ECDSA", hash: "SHA-256" },
          k.privateKey,
          Buffer.concat([auth, await sha(client)]),
        );
        return {
          id: b64("cred-1"),
          rawId: b64("cred-1"),
          type: "public-key",
          response: {
            clientDataJSON: b64(client),
            authenticatorData: b64(auth),
            signature: b64(der(new Uint8Array(sig))),
          },
          clientExtensionResults: {},
        };
      },
    };
  };

  const rig = async (
    o: { user?: { id: string; dev: boolean } | null; hub?: () => Response; keys?: boolean } = {},
  ) => {
    const pk = await authenticator();
    const db = createTestD1(
      "CREATE TABLE verification (id TEXT PRIMARY KEY NOT NULL, identifier TEXT NOT NULL, value TEXT NOT NULL, expiresAt TEXT NOT NULL, createdAt TEXT, updatedAt TEXT);",
    ) as unknown as ChallengeDb;
    const calls: unknown[] = [];
    const t = { now: Date.parse("2026-12-29T00:00:00Z") };
    const deps: RedactDeps = {
      who: async () => (o.user === undefined ? { id: "own1", dev: true } : o.user),
      push: () => ({
        fetch: async (url, init) => {
          calls.push({ url, body: JSON.parse(String(init?.body)) });
          return o.hub?.() ?? Response.json({ ok: true, ids: ["m1"], pending: false });
        },
      }),
      rp: () => RP,
      passkeys: async () => (o.keys === false ? [] : [pk.stored]),
      check: async (a) => {
        const r = await verifyAuthenticationResponse({
          response: a.response as never,
          expectedChallenge: a.expectedChallenge,
          expectedOrigin: a.expectedOrigin,
          expectedRPID: a.expectedRPID,
          credential: {
            ...a.credential,
            publicKey: Uint8Array.from(Buffer.from(a.credential.publicKey, "base64")),
          } as never,
          requireUserVerification: true,
        });
        return { verified: r.verified, ...r.authenticationInfo };
      },
      saveCounter: async () => {},
      issue: (c, user, line, exp) => issueRedactChallenge(db, c, user, line, exp),
      spend: (c, user, line, now) => spendRedactChallenge(db, c, user, line, now),
      now: () => t.now,
    };
    const send = async (body: unknown, headers: Record<string, string> = {}, d = deps) => {
      const res = await redactLine(
        new Request("https://lianki.com/api/chat/redact", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: "https://lianki.com",
            "sec-fetch-site": "same-origin",
            ...headers,
          },
          body: typeof body === "string" ? body : JSON.stringify(body),
        }),
        d,
      );
      return { status: res.status, body: (await res.json()) as Record<string, unknown> };
    };
    const ask = async (id = "m1") => (await send({ id, step: "options" })).body.challenge as string;
    return { pk, calls, t, deps, send, ask };
  };

  it("his passkey deletes in the owner thread, as himself", async () => {
    const r = await rig();
    const o = await r.send({ id: "m1", step: "options" });
    expect(o.body.options).toMatchObject({ userVerification: "required", rpId: "lianki.com" });
    expect(r.calls).toEqual([]);
    const challenge = o.body.challenge as string;
    const out = await r.send({
      id: "m1",
      step: "verify",
      challenge,
      response: await r.pk.sign(challenge),
    });
    expect(out).toEqual({ status: 200, body: { ok: true, ids: ["m1"], pending: false } });
    expect(r.calls).toEqual([
      {
        url: "https://lianki-push/internal/chat-redact",
        body: { thread: "owner", id: "m1", actor: "own1" },
      },
    ]);
  });

  it("a script on his page, with his session alone, deletes nothing", async () => {
    const r = await rig();
    const c = await r.ask();
    // What the review sent (an id and a session), then each way to fake the confirmation.
    expect((await r.send({ id: "m1" })).status).toBe(400);
    for (const [challenge, response] of [
      [c, undefined],
      [await r.ask(), { id: r.pk.stored.credentialID }],
      // Another key of the script's own making.
      [await r.ask(), await (await authenticator()).sign(c)],
      // Never issued.
      ["made-up", await r.pk.sign("made-up")],
    ] as const)
      expect((await r.send({ id: "m1", step: "verify", challenge, response })).status).toBe(401);
    // Touched but not checked (no Face ID, fingerprint or PIN), or signed for another site.
    for (const how of [{ uv: false }, { origin: "https://evil.example" }]) {
      const challenge = await r.ask();
      const response = await r.pk.sign(challenge, how);
      expect((await r.send({ id: "m1", step: "verify", challenge, response })).status).toBe(401);
    }
    expect(r.calls).toEqual([]);
  });

  it("one confirmation: that line, once, within two minutes", async () => {
    const r = await rig();
    let challenge = await r.ask("m1");
    let response = await r.pk.sign(challenge);
    expect((await r.send({ id: "m2", step: "verify", challenge, response })).status).toBe(401);
    // Used for its own line, then replayed.
    const both = await Promise.all(
      [1, 2].map(() => r.send({ id: "m1", step: "verify", challenge, response })),
    );
    expect(both.map((x) => x.status).sort()).toEqual([200, 401]);
    challenge = await r.ask("m1");
    response = await r.pk.sign(challenge);
    r.t.now += 120_000;
    expect((await r.send({ id: "m1", step: "verify", challenge, response })).status).toBe(401);
    expect(r.calls).toHaveLength(1);
  });

  const through = async (r: Awaited<ReturnType<typeof rig>>) => {
    const challenge = await r.ask();
    const response = await r.pk.sign(challenge);
    return r.send({ id: "m1", step: "verify", challenge, response });
  };

  it("another account reaches only its own thread", async () => {
    const r = await rig({
      user: { id: "fr1", dev: false },
      hub: () => Response.json({ error: "no such line" }, { status: 404 }),
    });
    expect((await through(r)).status).toBe(404);
    expect(r.calls).toMatchObject([{ body: { thread: "fr1", id: "m1", actor: "fr1" } }]);
  });

  it("the history not cleared yet is 202 pending; an answer it cannot read is not a deletion", async () => {
    expect(
      await through(
        await rig({ hub: () => Response.json({ ok: true, ids: ["m1"], pending: true }) }),
      ),
    ).toEqual({ status: 202, body: { ok: true, ids: ["m1"], pending: true } });
    for (const hub of [
      () => new Response("not json"),
      () => Response.json({}),
      () => Response.json({ ok: true }),
      () => new Response("x", { status: 500 }),
    ])
      expect(await through(await rig({ hub }))).toEqual({
        status: 502,
        body: { error: "not-deleted" },
      });
  });

  it("refused for a token, cross-site, no session, a bad body or id, no passkey, no hub", async () => {
    const r = await rig();
    const ok = { id: "m1", step: "options" };
    for (const h of <Record<string, string>[]>[
      { authorization: `Bearer lk_${"0".repeat(64)}` },
      { origin: "https://evil.example" },
      { "sec-fetch-site": "cross-site" },
      { "content-type": "text/plain" },
    ])
      expect((await r.send(ok, h)).status).toBe(403);
    for (const body of [
      "{",
      { step: "options" },
      { id: "a b", step: "options" },
      { id: "m1", step: "x" },
    ])
      expect((await r.send(body)).status).toBe(400);
    expect((await r.send({ id: "m1", step: "verify", challenge: "x".repeat(129) })).status).toBe(
      400,
    );
    expect((await r.send(ok, {}, { ...r.deps, push: () => null })).status).toBe(503);
    expect((await (await rig({ user: null })).send(ok)).status).toBe(404);
    expect(await (await rig({ keys: false })).send(ok)).toEqual({
      status: 409,
      body: { error: "no-passkey" },
    });
    expect(r.calls).toEqual([]);
  });

  it("the page's client says what really happened", async () => {
    const r = await rig();
    const run = async (
      answers: [number, unknown][],
      get: () => Promise<unknown> = async () => ({
        id: "c",
        rawId: new ArrayBuffer(1),
        type: "public-key",
        response: {},
      }),
    ) => {
      const left = [...answers];
      return redactWithPasskey("m1", {
        fetch: (async () => {
          const [status, body] = left.shift()!;
          return Response.json(body, { status });
        }) as unknown as typeof fetch,
        creds: { get } as never,
      });
    };
    const options: [number, unknown] = [200, (await r.send({ id: "m1", step: "options" })).body];
    expect(await run([options, [200, { ok: true, pending: false }]])).toBe("done");
    expect(await run([options, [202, { ok: true, pending: true }]])).toBe("pending");
    // An answer without `pending` is not taken for "every copy is gone".
    expect(await run([options, [200, { ok: true }]])).toBe("pending");
    expect(await run([options, [502, { error: "not-deleted" }]])).toBe("failed");
    expect(await run([[409, { error: "no-passkey" }]])).toBe("no-passkey");
    expect(await run([[503, {}]])).toBe("failed");
    // A reply that is not JSON (an error page) proves nothing: never "done".
    const page = (n: number) => {
      let i = 0;
      return redactWithPasskey("m1", {
        fetch: (async () =>
          i++ < n ? Response.json(options[1]) : new Response("<html>")) as unknown as typeof fetch,
        creds: {
          get: async () => ({
            id: "c",
            rawId: new ArrayBuffer(1),
            type: "public-key",
            response: {},
          }),
        } as never,
      });
    };
    expect(await page(1)).toBe("failed");
    expect(
      await run([options], async () => {
        throw new DOMException("closed", "NotAllowedError");
      }),
    ).toBe("cancelled");
    expect(
      await redactWithPasskey("m1", { fetch: (() => Promise.reject(new Error())) as never }),
    ).toBe("failed");
  });
});

describe("lianki-dev redact: the owner's command, never a lane's", () => {
  it("gives the confirm link on his signed-in page", () => {
    const g = parseArgs(["redact", "--id", "4d87d0ca"], {});
    if (g instanceof Error) throw g;
    expect(redactArgs(g.rest, g.global)).toEqual({
      id: "4d87d0ca",
      url: "https://lianki.com/chat/history?redact=4d87d0ca",
      open: true,
    });
  });
  it("refuses a lane, and a bad id", () => {
    const g = parseArgs(["redact", "--id", "4d87d0ca"], { LIANKI_LANE: "codex" });
    if (g instanceof Error) throw g;
    expect(redactArgs(g.rest, g.global)).toBeInstanceOf(Error);
    const h = parseArgs(["redact", "--id", "a/b"], {});
    if (h instanceof Error) throw h;
    expect(redactArgs(h.rest, h.global)).toBeInstanceOf(Error);
  });
});
