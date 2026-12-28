import { describe, expect, test } from "bun:test";
import { parseBookmarksHtml, pickDusty } from "@/lib/bookmarks-parse";

const NOW_MS = Date.UTC(2026, 5, 1); // 2026-06-01
const sec = (iso: string) => Math.floor(Date.parse(iso) / 1000);

const SAMPLE_HTML = `<!DOCTYPE NETSCAPE-Bookmark-file-1>
<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">
<TITLE>Bookmarks</TITLE>
<H1>Bookmarks</H1>
<DL><p>
  <DT><H3 ADD_DATE="1577836800">Reading List</H3>
  <DL><p>
    <DT><A HREF="https://paulgraham.com/greatwork.html?utm_source=twitter" ADD_DATE="${sec("2023-07-01T00:00:00Z")}">How to Do Great Work &amp; Enjoy It</A>
    <DT><A HREF="https://paulgraham.com/greatwork.html" ADD_DATE="${sec("2024-01-01T00:00:00Z")}">Duplicate Paul Graham</A>
    <DT><A HREF="https://github.com/snolab/lianki/" ADD_DATE="${sec("2021-03-15T00:00:00Z")}">Lianki Repo</A>
    <DT><A HREF="https://www.github.com/torvalds/linux" ADD_DATE="${sec("2019-11-20T00:00:00Z")}">Linux Kernel</A>
    <DT><A HREF="https://zhuanlan.zhihu.com/p/123456" ADD_DATE="${sec("2026-04-01T00:00:00Z")}">Fresh Zhihu Article</A>
    <DT><A HREF="https://developer.mozilla.org/en-US/docs/Web/API/Canvas_API">MDN Canvas (no date)</A>
    <DT><A HREF="javascript:void(0)" ADD_DATE="${sec("2020-01-01T00:00:00Z")}">Bookmarklet</A>
    <DT><A HREF="chrome://settings" ADD_DATE="${sec("2020-01-01T00:00:00Z")}">Chrome Settings</A>
    <DT><A HREF="file:///Users/me/notes.html">Local File</A>
  </DL><p>
</DL><p>`;

describe("parseBookmarksHtml", () => {
  test("filters non-http(s), deduplicates normalized URLs, and computes stats", () => {
    const stats = parseBookmarksHtml(SAMPLE_HTML, NOW_MS);

    // 5 valid unique http(s) bookmarks (duplicate paulgraham + 3 non-http skipped)
    expect(stats.total).toBe(5);

    // Dusty: 2023, 2021, 2019, and missing ADD_DATE (4 dusty; 2026-04-01 is fresh)
    expect(stats.dustyCount).toBe(4);

    // Oldest valid ADD_DATE is 2019-11-20 Linux Kernel
    expect(stats.oldest).not.toBeNull();
    expect(stats.oldest?.year).toBe(2019);
    expect(stats.oldest?.title).toBe("Linux Kernel");

    // Entities decoded in title
    const pg = stats.bookmarks.find((b) => b.domain === "paulgraham.com");
    expect(pg?.title).toBe("How to Do Great Work & Enjoy It");
    // Keeps earliest ADD_DATE when deduplicating
    expect(pg?.year).toBe(2023);

    // Top domains: github.com has 2 (40%), others have 1 (20%)
    expect(stats.topDomains[0]).toEqual({
      domain: "github.com",
      count: 2,
      percent: 40,
    });
    expect(stats.topDomains.length).toBe(4);
  });

  test("handles empty or non-bookmark HTML gracefully", () => {
    const stats = parseBookmarksHtml("<html><body>nothing here</body></html>", NOW_MS);
    expect(stats.total).toBe(0);
    expect(stats.dustyCount).toBe(0);
    expect(stats.oldest).toBeNull();
    expect(stats.topDomains).toEqual([]);
    expect(stats.bookmarks).toEqual([]);
  });

  test("handles millisecond ADD_DATE timestamps", () => {
    const ms = Date.UTC(2018, 0, 10);
    const html = `<A HREF="https://example.com/a" ADD_DATE="${ms}">Old Ms Bookmark</A>`;
    const stats = parseBookmarksHtml(html, NOW_MS);
    expect(stats.oldest?.year).toBe(2018);
    expect(stats.dustyCount).toBe(1);
  });
});

describe("pickDusty", () => {
  test("prefers dusty items with domain diversity and respects excludeUrls", () => {
    const stats = parseBookmarksHtml(SAMPLE_HTML, NOW_MS);
    const picked = pickDusty(stats.bookmarks, 3, { nowMs: NOW_MS, seed: 42 });

    expect(picked.length).toBe(3);
    // All 3 should be from distinct domains
    const domains = new Set(picked.map((b) => b.domain));
    expect(domains.size).toBe(3);
    // None should be the fresh 2026 article since there are 4 dusty items
    expect(picked.some((b) => b.domain === "zhuanlan.zhihu.com")).toBe(false);

    // Re-rolling with excludeUrls skips previously picked items
    const next = pickDusty(stats.bookmarks, 2, {
      nowMs: NOW_MS,
      seed: 99,
      excludeUrls: picked.map((b) => b.normalizedUrl),
    });
    expect(next.length).toBe(2);
    for (const item of next) {
      expect(picked.some((p) => p.normalizedUrl === item.normalizedUrl)).toBe(false);
    }
  });
});
