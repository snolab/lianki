import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { reserveCdpPort, verifyOwnedCdp } from "../scripts/qa/bombadil-cdp";

test("occupied CDP endpoint receives zero requests from the runner", async () => {
  let requests = 0;
  const old = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch() {
      requests++;
      return Response.json({ webSocketDebuggerUrl: "ws://127.0.0.1/old-browser" });
    },
  });
  try {
    const child = Bun.spawn(
      [
        "bun",
        resolve(import.meta.dir, "../scripts/qa/bombadil.ts"),
        "--cdp-port",
        String(old.port),
        "--base",
        `http://127.0.0.1:${old.port}`,
      ],
      {
        env: { ...process.env, BOMBADIL_BIN: "/nonexistent-bombadil" },
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    const [code, stderr] = await Promise.all([child.exited, new Response(child.stderr).text()]);
    expect(code).toBe(1);
    expect(stderr).toContain("CDP port is unavailable; refusing to attach");
    expect(requests).toBe(0);
    await expect(reserveCdpPort(old.port!)).rejects.toThrow("CDP port is unavailable");
    expect(requests).toBe(0);
  } finally {
    old.stop(true);
  }
});

test("CDP port validation rejects invalid values", async () => {
  for (const port of [0, -1, 65536, 1.5, NaN])
    await expect(reserveCdpPort(port)).rejects.toThrow("CDP port must be an integer");
});

test("reserved relay forwards nothing until ownership is verified", async () => {
  let requests = 0;
  const destination = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch() {
      requests++;
      return new Response("owned");
    },
  });
  const free = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
  const port = free.port!;
  free.stop(true);
  const relay = await reserveCdpPort(port);
  try {
    await expect(fetch(`http://127.0.0.1:${port}`)).rejects.toThrow();
    expect(requests).toBe(0);
    relay.activate(destination.port!);
    expect(await (await fetch(`http://127.0.0.1:${port}`)).text()).toBe("owned");
    expect(requests).toBe(1);
    relay.deactivate();
    await expect(fetch(`http://127.0.0.1:${port}`)).rejects.toThrow();
    await expect(reserveCdpPort(port)).rejects.toThrow("CDP port is unavailable");
    expect(requests).toBe(1);
    relay.activate(destination.port!);
    destination.stop(true);
    await expect(fetch(`http://127.0.0.1:${port}`)).rejects.toThrow();
  } finally {
    await relay.close();
    destination.stop(true);
  }
});

type Trusted = Parameters<typeof verifyOwnedCdp>[1];
test("ownership checks reject wrong browser identity and malformed endpoints", async () => {
  const profile = await mkdtemp(join(tmpdir(), "bombadil-cdp-test-"));
  let mode = "ok";
  let requests = 0;
  const peer = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req, server) {
      requests++;
      if (server.upgrade(req)) return;
      return new Response();
    },
    websocket: {
      message(ws) {
        if (mode === "close") return ws.close();
        if (mode === "invalid") {
          ws.send("invalid json");
          return;
        }
        ws.send(JSON.stringify({ method: "Target.targetCreated" }));
        ws.send(
          JSON.stringify({
            id: 1,
            ...(mode === "missing"
              ? { error: { message: "not found" } }
              : {
                  result: {
                    targetInfo: {
                      targetId: mode === "wrong-id" ? "other" : "owned",
                      url: mode === "wrong-url" ? "other" : "about:blank",
                    },
                  },
                }),
          }),
        );
      },
    },
  });
  const trusted = (args: string[], type = "page") =>
    ({
      async send(method: string) {
        return method === "Browser.getBrowserCommandLine"
          ? { arguments: args }
          : {
              targetInfo: { type, targetId: "owned", url: "about:blank" },
            };
      },
    }) as unknown as Trusted;
  const args = [`--user-data-dir=${profile}`, "--remote-debugging-port=0"];
  try {
    await expect(verifyOwnedCdp(profile, trusted([]))).rejects.toThrow("launch identity mismatch");
    await expect(verifyOwnedCdp(profile, trusted(args, "browser"))).rejects.toThrow(
      "requires a page",
    );
    expect(requests).toBe(0);
    for (const contents of [
      "0\n/devtools/browser/id",
      "65536\n/devtools/browser/id",
      "12\n/other",
      "1.5\n/devtools/browser/id",
    ]) {
      await Bun.write(join(profile, "DevToolsActivePort"), contents);
      await expect(verifyOwnedCdp(profile, trusted(args))).rejects.toThrow(
        "profile endpoint is invalid",
      );
    }
    expect(requests).toBe(0);
    await Bun.write(join(profile, "DevToolsActivePort"), `${peer.port}\n/devtools/browser/id\n`);
    expect(await verifyOwnedCdp(profile, trusted(args))).toBe(peer.port!);
    for (const [value, error] of [
      ["wrong-id", "ownership mismatch"],
      ["wrong-url", "ownership mismatch"],
      ["missing", "target missing"],
      ["invalid", "response is invalid"],
      ["close", "connection closed"],
    ]) {
      mode = value!;
      await expect(verifyOwnedCdp(profile, trusted(args))).rejects.toThrow(error!);
    }
    peer.stop(true);
    await expect(verifyOwnedCdp(profile, trusted(args))).rejects.toThrow("connection failed");
  } finally {
    peer.stop(true);
    await rm(profile, { recursive: true, force: true });
  }
});
