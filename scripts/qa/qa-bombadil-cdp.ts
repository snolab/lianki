import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { chromium } from "playwright";
import { launchPersistentSilent } from "./silent.mjs";
import { reserveCdpPort, verifyOwnedCdp } from "./bombadil-cdp";

const profile = await mkdtemp(join(tmpdir(), "bombadil-owned-browser-"));
const otherProfile = await mkdtemp(join(tmpdir(), "bombadil-other-browser-"));
const free = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
const port = free.port!;
free.stop(true);
const relay = await reserveCdpPort(port);
let context: Awaited<ReturnType<typeof launchPersistentSilent>> | undefined;
let otherContext: Awaited<ReturnType<typeof launchPersistentSilent>> | undefined;
try {
  context = await launchPersistentSilent(chromium, profile, {
    args: ["--remote-debugging-port=0", "--remote-debugging-address=127.0.0.1"],
  });
  const page = context.pages()[0]!;
  const trusted = await context.newCDPSession(page);
  otherContext = await launchPersistentSilent(chromium, otherProfile, {
    args: ["--remote-debugging-port=0", "--remote-debugging-address=127.0.0.1"],
  });
  const activeFile = join(profile, "DevToolsActivePort");
  const ownEndpoint = await readFile(activeFile);
  try {
    await writeFile(activeFile, await readFile(join(otherProfile, "DevToolsActivePort")));
    await assert.rejects(verifyOwnedCdp(profile, trusted), /CDP ownership target missing/);
    assert.equal(otherContext.pages().length, 1);
    assert.equal(otherContext.browser()!.isConnected(), true);
  } finally {
    await writeFile(activeFile, ownEndpoint);
  }
  await otherContext.close();
  otherContext = undefined;
  const ownedPort = await verifyOwnedCdp(profile, trusted);
  await trusted.detach();
  relay.activate(ownedPort);
  const version = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
  assert.equal(new URL(version.webSocketDebuggerUrl).port, String(port));
  const created = context.waitForEvent("page");
  const response = await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: "PUT" });
  assert.equal(response.ok, true);
  const extra = await created;
  assert.equal(context.pages().includes(extra), true);
  await extra.close();
  console.log(
    "PASS: another browser is rejected and left open; verified relay creates targets only in our silent browser.",
  );
} finally {
  relay.deactivate();
  await otherContext?.close();
  await context?.close();
  await relay.close();
  await rm(profile, { recursive: true, force: true });
  await rm(otherProfile, { recursive: true, force: true });
}
