/**
 * Runner for `lianki-dev support connect`: pipes `eval.ts chat --no-pair`
 * through the target user filter into `packages/lianki-cli/lianki.mjs chat
 * bridge --stdin --friends --reply-transport grant`.
 */
import { join } from "node:path";
import { EXIT, errorLine } from "./lianki-dev-cli";
import {
  SUPPORT_HISTORY_UNAVAILABLE,
  type SupportConnect,
  type SupportHistory,
  type SupportWatch,
  createTargetFilter,
  supportBridgeArgv,
} from "./support-cli";

export function runSupportHistory(cmd: SupportHistory, json: boolean): number {
  const msg = `support history (${cmd.target}): ${SUPPORT_HISTORY_UNAVAILABLE}`;
  console.error(json ? errorLine(EXIT.notReady, msg) : `lianki-dev ${msg}`);
  return EXIT.notReady;
}

export async function runSupportWatch(
  cmd: SupportWatch,
  repo: string,
  pair: boolean,
): Promise<number> {
  const evalChild = Bun.spawn(
    [
      process.execPath,
      join(repo, "scripts", "dev", "eval.ts"),
      "chat",
      ...(pair ? [] : ["--no-pair"]),
    ],
    { cwd: repo, stdin: "ignore", stdout: "pipe", stderr: "inherit" },
  );
  for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => evalChild.kill(sig));
  const keep = createTargetFilter(cmd.all ? undefined : cmd.target);
  const dec = new TextDecoder();
  let buf = "";
  for await (const chunk of evalChild.stdout as ReadableStream<Uint8Array>) {
    buf += dec.decode(chunk, { stream: true });
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      try {
        const ev = JSON.parse(line) as Record<string, unknown>;
        if (keep(ev)) process.stdout.write(`${line}\n`);
      } catch {
        // Ignore non-JSON lines on the stream.
      }
    }
  }
  return await evalChild.exited;
}

export async function runSupportConnect(
  cmd: SupportConnect,
  repo: string,
  pair: boolean,
): Promise<number> {
  const evalArgs = [
    process.execPath,
    join(repo, "scripts", "dev", "eval.ts"),
    "chat",
    ...(pair ? [] : ["--no-pair"]),
  ];
  const bridgeArgs = [
    process.execPath,
    join(repo, "packages", "lianki-cli", "lianki.mjs"),
    ...supportBridgeArgv(cmd, repo),
  ];

  const evalChild = Bun.spawn(evalArgs, {
    cwd: repo,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "inherit",
  });
  const bridgeChild = Bun.spawn(bridgeArgs, {
    cwd: repo,
    stdin: "pipe",
    stdout: "inherit",
    stderr: "inherit",
  });

  const stop = (sig: NodeJS.Signals) => {
    evalChild.kill(sig);
    bridgeChild.kill(sig);
  };
  for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => stop(sig));

  const keep = createTargetFilter(cmd.all ? undefined : cmd.target);
  const dec = new TextDecoder();
  let buf = "";

  const pump = (async () => {
    try {
      for await (const chunk of evalChild.stdout as ReadableStream<Uint8Array>) {
        buf += dec.decode(chunk, { stream: true });
        let nl: number;
        while ((nl = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (!line) continue;
          try {
            const ev = JSON.parse(line) as Record<string, unknown>;
            if (keep(ev)) bridgeChild.stdin.write(`${line}\n`);
          } catch {
            // Non-JSON line from eval.ts: ignore on the bridge pipe.
          }
        }
      }
    } finally {
      bridgeChild.stdin.end();
    }
  })();

  const [evalCode, bridgeCode] = await Promise.all([evalChild.exited, bridgeChild.exited, pump]);
  return evalCode !== 0 ? evalCode : bridgeCode;
}
