/**
 * Runner for `lianki-dev support connect`: pipes `eval.ts chat --no-pair`
 * through the target user filter into `packages/lianki-cli/lianki.mjs chat
 * bridge --stdin --friends --reply-transport grant`.
 */
import { join } from "node:path";
import { EXIT, errorLine, okLine } from "./lianki-dev-cli";
import {
  type SupportConnect,
  type SupportEval,
  type SupportHistory,
  type SupportWatch,
  createTargetFilter,
  supportBridgeArgv,
  supportHistorySql,
} from "./support-cli";

type HistoryRow = {
  id: string;
  sender: string;
  lane: string | null;
  text: string;
  at_ms: number;
  jst: string;
};

export async function runSupportTokenSay(
  cmd: SupportEval,
  hub: string,
  token: string,
  json: boolean,
): Promise<number> {
  const quiet = cmd.evalArgv.includes("--quiet");
  // The text is the last non-flag argument before --no-pair in evalArgv.
  const text = cmd.evalArgv.filter((a) => a !== "--no-pair").at(-1) ?? "";
  let res: Response;
  try {
    res = await fetch(`${hub}/api/version/chat`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ op: "say", to: cmd.target, text, ...(quiet ? { quiet: true } : {}) }),
      signal: AbortSignal.timeout(15_000),
    });
  } catch (e) {
    const msg = (e as Error).message;
    console.error(json ? errorLine(EXIT.network, msg) : `lianki-dev support say: ${msg}`);
    return EXIT.network;
  }
  const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
  if (!res.ok || !data.ok) {
    const msg = data.error ?? `HTTP ${res.status}`;
    console.error(json ? errorLine(EXIT.refused, msg) : `lianki-dev support say: ${msg}`);
    return EXIT.refused;
  }
  console.log(json ? okLine("support say", data) : JSON.stringify(data));
  return EXIT.ok;
}

export async function runSupportHistory(
  cmd: SupportHistory,
  repo: string,
  json: boolean,
): Promise<number> {
  const sql = supportHistorySql(cmd.target, cmd.limit);
  const child = Bun.spawn(
    ["bunx", "wrangler", "d1", "execute", "lianki", "--remote", "--json", "--command", sql],
    { cwd: repo, stdin: "ignore", stdout: "pipe", stderr: "pipe" },
  );
  const [out, err, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) {
    const msg = err.trim().split("\n").at(-1) || `wrangler exited with ${code}`;
    console.error(json ? errorLine(EXIT.refused, msg) : `lianki-dev support history: ${msg}`);
    return EXIT.refused;
  }
  let rows: HistoryRow[] = [];
  try {
    const parsed = JSON.parse(out) as [{ results?: HistoryRow[] }];
    rows = parsed[0]?.results ?? [];
  } catch (e) {
    const msg = `bad wrangler JSON: ${(e as Error).message}`;
    console.error(json ? errorLine(EXIT.refused, msg) : `lianki-dev support history: ${msg}`);
    return EXIT.refused;
  }
  const ordered = [...rows].reverse();
  if (json) {
    console.log(okLine("support history", { target: cmd.target, messages: ordered }));
  } else if (!ordered.length) {
    console.log(`(no chat_line messages for ${cmd.target})`);
  } else {
    for (const r of ordered) {
      const who = r.lane ? `${r.sender}/${r.lane}` : r.sender;
      console.log(`[${r.jst} JST] (${who}) ${r.text}`);
    }
  }
  return EXIT.ok;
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
