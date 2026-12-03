import { expect, test } from "bun:test";
import { isQuickTunnelOrigin } from "../scripts/dev-loader-render";

test("quick tunnel hints use the hostname boundary, not paths or suffix lookalikes", () => {
  expect(isQuickTunnelOrigin("https://x.trycloudflare.com")).toBe(true);
  expect(isQuickTunnelOrigin("https://trycloudflare.com")).toBe(true);
  for (const origin of [
    "https://nottrycloudflare.com",
    "https://trycloudflare.com.evil.test",
    "https://example.test/trycloudflare.com",
    "not a URL",
  ])
    expect(isQuickTunnelOrigin(origin)).toBe(false);
});
