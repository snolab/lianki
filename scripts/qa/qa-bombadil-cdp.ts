import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { chromium } from "playwright";
import { launchPersistentSilent } from "./silent.mjs";
import { reserveCdpPort, verifyOwnedCdp } from "./bombadil-cdp";

const profile = await mkdtemp(join(tmpdir(), "bombadil-owned-browser-"));
const free = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
const port = free.port!;
free.stop(true);
const relay = await reserveCdpPort(port);
let context: Awaited<ReturnType<typeof launchPersistentSilent>> | undefined;
try {
  context = await launchPersistentSilent(chromium, profile, {
    args: ["--remote-debugging-port=0", "--remote-debugging-address=127.0.0.1"],
  });
  const page = context.pages()[0]!;
  const trusted = await context.newCDPSession(page);
  const ownedPort = await verifyOwnedCdp(profile, trusted);
  await trusted.detach();
  relay.activate(ownedPort);
  const created = context.waitForEvent("page");
  const response = await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: "PUT" });
  assert.equal(response.ok, true);
  const extra = await created;
  assert.equal(context.pages().includes(extra), true);
  await extra.close();
  console.log(
    "PASS: CDP ownership verified; relayed target belongs to the newly launched silent browser.",
  );
} finally {
  await relay.close();
  await context?.close();
  await rm(profile, { recursive: true, force: true });
}
