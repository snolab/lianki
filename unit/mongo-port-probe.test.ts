import { describe, expect, test } from "bun:test";
import { createRequire } from "node:module";
import { createServer, type AddressInfo, type Server } from "node:net";

const require = createRequire(import.meta.url);
const mongoRequire = createRequire(require.resolve("mongodb-memory-server"));
const { getFreePort, tryPort, resetPortsCache } = mongoRequire(
  "mongodb-memory-server-core/lib/util/getport/index.js",
) as {
  getFreePort(firstPort?: number): Promise<number>;
  tryPort(port: number): Promise<number>;
  resetPortsCache(): void;
};

async function listenIPv4(port = 0): Promise<Server> {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  return server;
}

function close(server: Server | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    if (!server?.listening) return resolve();
    server.close((error) => (error ? reject(error) : resolve()));
  });
}

const portOf = (server: Server) => (server.address() as AddressInfo).port;

describe("Mongo memory server IPv4 port probes", () => {
  test("an IPv4 listener makes tryPort report the port as occupied", async () => {
    const held = await listenIPv4();
    try {
      expect(await tryPort(portOf(held))).toBe(-1);
    } finally {
      await close(held);
    }
  });

  test("getFreePort skips an occupied IPv4 candidate and returns a usable IPv4 port", async () => {
    const held = await listenIPv4();
    let claimed: Server | undefined;
    resetPortsCache();
    try {
      const port = await getFreePort(portOf(held));
      expect(port).not.toBe(portOf(held));
      claimed = await listenIPv4(port);
      expect(portOf(claimed)).toBe(port);
    } finally {
      await close(claimed);
      await close(held);
      resetPortsCache();
    }
  });

  test("a successful probe releases its socket before returning the port", async () => {
    let claimed: Server | undefined;
    try {
      const port = await tryPort(0);
      expect(port).toBeGreaterThan(0);
      claimed = await listenIPv4(port);
      expect(portOf(claimed)).toBe(port);
    } finally {
      await close(claimed);
    }
  });
});
