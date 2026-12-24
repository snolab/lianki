import { createServer, connect, type Socket } from "node:net";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { CDPSession } from "playwright";

/** Hold the public port for the entire run; never probe an existing endpoint. */
export async function reserveCdpPort(port: number) {
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error("CDP port must be an integer from 1 to 65535");
  let destination: number | undefined;
  const sockets = new Set<Socket>();
  const track = (socket: Socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => socket.destroy());
    return socket;
  };
  const server = createServer((client) => {
    track(client);
    if (!destination) return void client.destroy();
    const upstream = track(connect(destination, "127.0.0.1"));
    client.pipe(upstream).pipe(client);
    client.on("close", () => upstream.destroy());
    upstream.on("close", () => client.destroy());
  });
  await new Promise<void>((ok, fail) => {
    server.once("error", () => fail(new Error("CDP port is unavailable; refusing to attach")));
    server.listen({ host: "127.0.0.1", port, exclusive: true }, ok);
  });
  const deactivate = () => {
    destination = undefined;
    for (const socket of sockets) socket.destroy();
  };
  return {
    // Only call after verifyOwnedCdp succeeds. Until then all clients are closed.
    activate(ownedPort: number) {
      destination = ownedPort;
    },
    deactivate,
    async close() {
      deactivate();
      await new Promise<void>((ok) => server.close(() => ok()));
    },
  };
}

/** Query only a target already identified through the trusted Playwright pipe. */
function endpointTarget(url: string, targetId: string): Promise<{ targetId: string; url: string }> {
  return new Promise((ok, fail) => {
    const ws = new WebSocket(url);
    const finish = (error?: Error, value?: { targetId: string; url: string }) => {
      clearTimeout(timer);
      ws.onclose = null;
      ws.onerror = null;
      ws.onmessage = null;
      ws.close();
      if (error) fail(error);
      else ok(value!);
    };
    const timer = setTimeout(() => finish(new Error("CDP ownership check timed out")), 5_000);
    ws.onopen = () =>
      ws.send(JSON.stringify({ id: 1, method: "Target.getTargetInfo", params: { targetId } }));
    ws.onerror = () => finish(new Error("CDP ownership connection failed"));
    ws.onclose = () => finish(new Error("CDP ownership connection closed"));
    ws.onmessage = (event) => {
      try {
        const message = JSON.parse(String(event.data));
        if (message.id !== 1) return;
        const target = message.result?.targetInfo;
        if (message.error || typeof target?.targetId !== "string" || typeof target.url !== "string")
          return finish(new Error("CDP ownership target missing"));
        finish(undefined, target);
      } catch {
        finish(new Error("CDP ownership response is invalid"));
      }
    };
  });
}

/**
 * Chromium chooses an internal port and writes it in its fresh profile.
 * Check its launch arguments over the existing Playwright connection, then
 * prove the new WebSocket sees that same random target id and URL. No HTTP
 * discovery, target creation, evaluation or command against another target.
 */
export async function verifyOwnedCdp(profile: string, trusted: Pick<CDPSession, "send">) {
  const command = await trusted.send("Browser.getBrowserCommandLine");
  if (
    !command.arguments.includes(`--user-data-dir=${profile}`) ||
    !command.arguments.includes("--remote-debugging-port=0")
  )
    throw new Error("CDP browser launch identity mismatch");
  const { targetInfo } = await trusted.send("Target.getTargetInfo");
  if (targetInfo.type !== "page") throw new Error("CDP ownership requires a page target");
  const lines = (await readFile(join(profile, "DevToolsActivePort"), "utf8")).trim().split("\n");
  const port = Number(lines[0]);
  if (
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535 ||
    !/^\/devtools\/browser\/[a-zA-Z0-9-]+$/.test(lines[1] ?? "")
  )
    throw new Error("CDP profile endpoint is invalid");
  const peer = await endpointTarget(`ws://127.0.0.1:${port}${lines[1]}`, targetInfo.targetId);
  if (peer.targetId !== targetInfo.targetId || peer.url !== targetInfo.url)
    throw new Error("CDP browser ownership mismatch");
  return port;
}
