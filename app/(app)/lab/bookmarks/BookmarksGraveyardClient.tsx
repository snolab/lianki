"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { renderBookmarkCard, type CardAspect } from "@/lib/bookmarks-card";
import {
  parseBookmarksHtml,
  pickDusty,
  type BookmarkStats,
  type ParsedBookmark,
} from "@/lib/bookmarks-parse";

const PENDING_STORAGE_KEY = "lk:lab:bookmarks:pending";

interface PendingItem {
  url: string;
  title: string;
}

interface RescueOutcome {
  created: number;
  existed: number;
  failed: number;
}

const SAMPLE_BOOKMARKS_HTML = `<!DOCTYPE NETSCAPE-Bookmark-file-1>
<DL><p>
  <DT><A HREF="https://paulgraham.com/greatwork.html" ADD_DATE="1688169600">How to Do Great Work</A>
  <DT><A HREF="https://github.com/snolab/lianki" ADD_DATE="1615766400">snolab/lianki — Spaced Repetition for Everything</A>
  <DT><A HREF="https://github.com/oven-sh/bun" ADD_DATE="1657497600">oven-sh/bun — Incredibly fast JavaScript runtime</A>
  <DT><A HREF="https://zhuanlan.zhihu.com/p/100001" ADD_DATE="1583020800">如何真正把收藏夹里的文章读完</A>
  <DT><A HREF="https://zhuanlan.zhihu.com/p/100002" ADD_DATE="1601510400">间隔重复与长期记忆：FSRS 算法简介</A>
  <DT><A HREF="https://zhuanlan.zhihu.com/p/100003" ADD_DATE="1622505600">高效信息输入的十个习惯</A>
  <DT><A HREF="https://developer.mozilla.org/en-US/docs/Web/API/Canvas_API" ADD_DATE="1551398400">Canvas API - Web APIs | MDN</A>
  <DT><A HREF="https://developer.mozilla.org/en-US/docs/Web/JavaScript/Guide" ADD_DATE="1577836800">JavaScript Guide - MDN</A>
  <DT><A HREF="https://news.ycombinator.com/item?id=22222222" ADD_DATE="1580515200">Show HN: Tools for Thought</A>
  <DT><A HREF="https://en.wikipedia.org/wiki/Spaced_repetition" ADD_DATE="1514764800">Spaced repetition - Wikipedia</A>
  <DT><A HREF="https://gwern.net/spaced-repetition" ADD_DATE="1546300800">Spaced Repetition for Efficient Learning · Gwern.net</A>
  <DT><A HREF="https://waitbutwhy.com/2013/10/why-procrastinators-procrastinate.html" ADD_DATE="1483228800">Why Procrastinators Procrastinate</A>
</DL><p>`;

function getCopy(isZh: boolean) {
  if (isZh) {
    return {
      badge: "Lianki 实验室",
      title: "收藏夹考古 · 抢救吃灰书签",
      subtitle:
        "拖入浏览器导出的 bookmarks.html，看看你的收藏夹里躺了多少篇“以后一定看”，生成考古报告卡，顺手抢救 5 篇按记忆曲线推回来。",
      privacy:
        "纯本地解析：你的书签文件只在浏览器内存里扫描，绝不上传服务器；只有当你点击「救活」时，才会把你勾选的那几篇链接发送到 Lianki。",
      dropTitle: "拖入 bookmarks.html，或点击选择文件",
      dropHint: "支持 Chrome、Safari、Firefox、Edge、Arc 导出的标准 HTML 书签文件",
      trySample: "没有现成文件？用示例数据试试",
      exportTitle: "1 步导出书签：",
      exportTips: [
        "Chrome / Edge / Arc：书签管理器 → 右上角 ⋮ → 导出书签",
        "Safari：菜单栏「文件」→「导出」→「书签…」",
        "Firefox：书签管理（Ctrl/⌘+Shift+O）→ 导入和备份 → 导出书签到 HTML",
      ],
      parseEmpty:
        "未在这个文件中找到有效的 http/https 书签，请确认上传的是浏览器导出的 bookmarks.html。",
      statTotal: "有效书签总数",
      statDusty: "吃灰超 1 年",
      statOldest: "最古老的化石",
      noDate: "无时间戳",
      topDomainsTitle: "吃灰重灾区 TOP 5 域名",
      cardTitle: "考古报告卡片（可直接分享）",
      aspectPortrait: "3:4 小红书竖版",
      aspectLandscape: "16:9 横版",
      downloadPng: "下载 PNG 图片",
      rescueTitle: "先抢救这 5 篇吃灰书签",
      rescueSub: "勾选想重新读的文章，Lianki 会按 FSRS 记忆曲线把它们推回你的复习队列。",
      reroll: "换一批",
      rescueCta: (n: number) => `救活其中 ${n} 篇，按记忆曲线推回来`,
      rescuing: "正在加入复习队列…",
      rescueDone: (o: RescueOutcome) =>
        `已救活 ${o.created} 篇新书签${o.existed > 0 ? `（另有 ${o.existed} 篇已在你的 Lianki 中）` : ""}！`,
      goReview: "去 /review 开始复习 →",
      rescueError: "加入失败，请稍后重试。",
      pendingBanner: (n: number) => `欢迎回来！你刚才选好的 ${n} 篇吃灰书签已自动恢复：`,
      pendingRescue: (n: number) => `立即救活这 ${n} 篇`,
      pendingDismiss: "清除",
      reupload: "换一个书签文件",
    };
  }
  return {
    badge: "Lianki Lab",
    title: "Bookmark Graveyard",
    subtitle:
      'Drop your browser bookmarks.html to see how many "read later" articles are gathering dust, download a shareable report card, and rescue 5 into spaced repetition.',
    privacy:
      "100% local parsing: your bookmarks.html never leaves your browser. Only the specific items you check and rescue are sent to Lianki.",
    dropTitle: "Drop bookmarks.html here, or click to choose a file",
    dropHint: "Works with standard HTML exports from Chrome, Safari, Firefox, Edge, and Arc",
    trySample: "No file handy? Try sample data",
    exportTitle: "How to export:",
    exportTips: [
      "Chrome / Edge / Arc: Bookmark Manager → ⋮ menu → Export bookmarks",
      "Safari: File → Export → Bookmarks…",
      "Firefox: Manage Bookmarks (Ctrl/⌘+Shift+O) → Import and Backup → Export Bookmarks to HTML",
    ],
    parseEmpty:
      "No valid http/https bookmarks found in this file. Please select a standard bookmarks.html export.",
    statTotal: "Total Bookmarks",
    statDusty: "Dusty (1+ year)",
    statOldest: "Oldest Fossil",
    noDate: "No date",
    topDomainsTitle: "Top 5 Graveyard Domains",
    cardTitle: "Shareable Report Card",
    aspectPortrait: "3:4 Portrait",
    aspectLandscape: "16:9 Landscape",
    downloadPng: "Download PNG",
    rescueTitle: "Rescue 5 Dusty Bookmarks",
    rescueSub:
      "Pick the articles worth revisiting — Lianki will schedule them back to you with FSRS spaced repetition.",
    reroll: "Re-roll",
    rescueCta: (n: number) => `Rescue ${n} article${n === 1 ? "" : "s"} into Lianki review`,
    rescuing: "Adding to review queue…",
    rescueDone: (o: RescueOutcome) =>
      `Rescued ${o.created} new bookmark${o.created === 1 ? "" : "s"}${
        o.existed > 0 ? ` (${o.existed} already in your Lianki)` : ""
      }!`,
    goReview: "Go to /review →",
    rescueError: "Could not save bookmarks. Please try again.",
    pendingBanner: (n: number) =>
      `Welcome back! Your ${n} selected bookmark${n === 1 ? "" : "s"} are ready to rescue:`,
    pendingRescue: (n: number) => `Rescue these ${n} now`,
    pendingDismiss: "Dismiss",
    reupload: "Scan another file",
  };
}

export default function BookmarksGraveyardClient({
  isZh,
  isSignedIn,
}: {
  isZh: boolean;
  isSignedIn: boolean;
}) {
  const c = useMemo(() => getCopy(isZh), [isZh]);

  const [stats, setStats] = useState<BookmarkStats | null>(null);
  const [parseError, setParseError] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  const [aspect, setAspect] = useState<CardAspect>("3:4");
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [picked, setPicked] = useState<ParsedBookmark[]>([]);
  const [selectedUrls, setSelectedUrls] = useState<Set<string>>(new Set());
  const seenUrlsRef = useRef<Set<string>>(new Set());

  const [pendingItems, setPendingItems] = useState<PendingItem[] | null>(null);
  const [rescueStatus, setRescueStatus] = useState<"idle" | "loading" | "done" | "error">("idle");
  const [rescueOutcome, setRescueOutcome] = useState<RescueOutcome | null>(null);

  // Restore pending items after sign-in redirect
  useEffect(() => {
    try {
      const raw = sessionStorage.getItem(PENDING_STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as PendingItem[];
      if (Array.isArray(parsed) && parsed.length > 0) {
        setPendingItems(parsed);
      }
    } catch {
      // ignore malformed storage
    }
  }, [isSignedIn]);

  // Render canvas whenever stats or aspect changes
  useEffect(() => {
    if (!stats || !canvasRef.current) return;
    renderBookmarkCard(canvasRef.current, { stats, aspect, isZh });
  }, [stats, aspect, isZh]);

  const loadHtml = useCallback(
    (html: string) => {
      setParseError(null);
      setRescueStatus("idle");
      setRescueOutcome(null);
      const parsed = parseBookmarksHtml(html);
      if (parsed.total === 0) {
        setStats(null);
        setParseError(c.parseEmpty);
        return;
      }
      setStats(parsed);
      const initial = pickDusty(parsed.bookmarks, 5);
      seenUrlsRef.current = new Set(initial.map((b) => b.normalizedUrl));
      setPicked(initial);
      setSelectedUrls(new Set(initial.map((b) => b.normalizedUrl)));
    },
    [c.parseEmpty],
  );

  const handleFile = useCallback(
    (file: File | undefined) => {
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result === "string") {
          loadHtml(reader.result);
        }
      };
      reader.readAsText(file);
    },
    [loadHtml],
  );

  const handleReroll = () => {
    if (!stats) return;
    let next = pickDusty(stats.bookmarks, 5, { excludeUrls: seenUrlsRef.current });
    if (next.length === 0) {
      seenUrlsRef.current = new Set();
      next = pickDusty(stats.bookmarks, 5);
    }
    for (const b of next) seenUrlsRef.current.add(b.normalizedUrl);
    setPicked(next);
    setSelectedUrls(new Set(next.map((b) => b.normalizedUrl)));
    setRescueStatus("idle");
    setRescueOutcome(null);
  };

  const toggleSelect = (normalizedUrl: string) => {
    setSelectedUrls((prev) => {
      const next = new Set(prev);
      if (next.has(normalizedUrl)) next.delete(normalizedUrl);
      else next.add(normalizedUrl);
      return next;
    });
  };

  const handleDownloadPng = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const link = document.createElement("a");
    link.download = `lianki-bookmark-graveyard-${aspect === "3:4" ? "3x4" : "16x9"}.png`;
    link.href = canvas.toDataURL("image/png");
    link.click();
  };

  const submitRescue = async (items: PendingItem[]) => {
    if (items.length === 0) return;
    setRescueStatus("loading");
    setRescueOutcome(null);
    try {
      const res = await fetch("/api/fsrs/batch-add", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ items }),
      });
      if (res.status === 401) {
        try {
          sessionStorage.setItem(PENDING_STORAGE_KEY, JSON.stringify(items));
        } catch {
          // ignore storage quota
        }
        window.location.href = "/sign-in?next=/lab/bookmarks";
        return;
      }
      if (!res.ok) {
        setRescueStatus("error");
        return;
      }
      const data = (await res.json()) as { created?: number; existed?: number; failed?: number };
      try {
        sessionStorage.removeItem(PENDING_STORAGE_KEY);
      } catch {
        // ignore
      }
      setPendingItems(null);
      setRescueOutcome({
        created: data.created ?? 0,
        existed: data.existed ?? 0,
        failed: data.failed ?? 0,
      });
      setRescueStatus("done");
    } catch {
      setRescueStatus("error");
    }
  };

  const selectedItems = useMemo(
    () =>
      picked
        .filter((b) => selectedUrls.has(b.normalizedUrl))
        .map((b) => ({ url: b.url, title: b.title })),
    [picked, selectedUrls],
  );

  return (
    <main className="max-w-4xl mx-auto px-4 py-8 space-y-8">
      {/* Header */}
      <header className="space-y-2">
        <span className="inline-block text-xs font-semibold uppercase tracking-wider px-2.5 py-1 rounded-full bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
          {c.badge}
        </span>
        <h1 className="text-3xl font-bold tracking-tight">{c.title}</h1>
        <p className="text-gray-600 dark:text-gray-400">{c.subtitle}</p>
      </header>

      {/* Privacy notice */}
      <div className="rounded-xl border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/70 dark:bg-emerald-950/30 px-4 py-3 text-sm text-emerald-900 dark:text-emerald-200">
        🔒 {c.privacy}
      </div>

      {/* Pending items restored after sign-in */}
      {pendingItems && pendingItems.length > 0 && (
        <section className="rounded-xl border border-blue-200 dark:border-blue-800 bg-blue-50/70 dark:bg-blue-950/30 p-5 space-y-3">
          <p className="font-medium text-blue-950 dark:text-blue-100">
            {c.pendingBanner(pendingItems.length)}
          </p>
          <ul className="space-y-1 text-sm text-blue-900 dark:text-blue-200 list-disc pl-5">
            {pendingItems.map((item) => (
              <li key={item.url} className="truncate">
                {item.title}
              </li>
            ))}
          </ul>
          <div className="flex flex-wrap items-center gap-3 pt-1">
            <button
              type="button"
              disabled={rescueStatus === "loading"}
              onClick={() => submitRescue(pendingItems)}
              className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-sm font-semibold cursor-pointer"
            >
              {rescueStatus === "loading" ? c.rescuing : c.pendingRescue(pendingItems.length)}
            </button>
            <button
              type="button"
              onClick={() => {
                sessionStorage.removeItem(PENDING_STORAGE_KEY);
                setPendingItems(null);
              }}
              className="px-3 py-2 rounded-lg border border-blue-300 dark:border-blue-700 text-sm cursor-pointer"
            >
              {c.pendingDismiss}
            </button>
          </div>
        </section>
      )}

      {/* Dropzone */}
      {!stats && (
        <section className="space-y-4">
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setIsDragging(false);
              handleFile(e.dataTransfer.files?.[0]);
            }}
            onClick={() => fileInputRef.current?.click()}
            className={`rounded-2xl border-2 border-dashed p-10 text-center cursor-pointer transition-colors ${
              isDragging
                ? "border-amber-500 bg-amber-50/60 dark:bg-amber-950/20"
                : "border-gray-300 dark:border-gray-700 hover:border-amber-400 dark:hover:border-amber-500 bg-white dark:bg-gray-900"
            }`}
          >
            <input
              ref={fileInputRef}
              type="file"
              accept=".html,.htm,text/html"
              className="hidden"
              onChange={(e) => handleFile(e.target.files?.[0])}
            />
            <div className="text-4xl mb-3">🪦</div>
            <p className="text-lg font-semibold">{c.dropTitle}</p>
            <p className="text-sm text-gray-500 dark:text-gray-400 mt-1">{c.dropHint}</p>
          </div>

          {parseError && (
            <p className="text-sm text-red-600 dark:text-red-400 font-medium">{parseError}</p>
          )}

          <div className="flex justify-center">
            <button
              type="button"
              onClick={() => loadHtml(SAMPLE_BOOKMARKS_HTML)}
              className="text-sm text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
            >
              {c.trySample}
            </button>
          </div>

          <div className="rounded-xl border border-gray-200 dark:border-gray-800 bg-gray-50/70 dark:bg-gray-900/60 p-4 text-sm space-y-1.5">
            <p className="font-semibold text-gray-800 dark:text-gray-200">{c.exportTitle}</p>
            <ul className="space-y-1 text-gray-600 dark:text-gray-400">
              {c.exportTips.map((tip) => (
                <li key={tip}>• {tip}</li>
              ))}
            </ul>
          </div>
        </section>
      )}

      {/* Results Dashboard */}
      {stats && (
        <div className="space-y-8">
          <div className="flex justify-end">
            <button
              type="button"
              onClick={() => {
                setStats(null);
                setRescueStatus("idle");
                setRescueOutcome(null);
              }}
              className="text-sm text-gray-500 hover:text-gray-800 dark:hover:text-gray-200 underline cursor-pointer"
            >
              {c.reupload}
            </button>
          </div>

          {/* Stat cards */}
          <section className="grid gap-4 sm:grid-cols-3">
            <div className="rounded-xl border border-gray-200 dark:border-gray-800 bg-white dark:bg-gray-900 p-5">
              <p className="text-xs font-medium text-gray-500 dark:text-gray-400">{c.statTotal}</p>
              <p className="text-3xl font-bold mt-1">{stats.total.toLocaleString()}</p>
            </div>
            <div className="rounded-xl border border-amber-200 dark:border-amber-900/60 bg-amber-50/50 dark:bg-amber-950/20 p-5">
              <p className="text-xs font-medium text-amber-700 dark:text-amber-300">
                {c.statDusty}
              </p>
              <p className="text-3xl font-bold mt-1 text-amber-700 dark:text-amber-300">
                {stats.dustyCount.toLocaleString()}
              </p>
            </div>
            <div className="rounded-xl border border-gray-200 dark:border-gray-800 bg-white dark:bg-gray-900 p-5">
              <p className="text-xs font-medium text-gray-500 dark:text-gray-400">{c.statOldest}</p>
              <p className="text-3xl font-bold mt-1">
                {stats.oldest ? stats.oldest.year : c.noDate}
              </p>
              {stats.oldest && (
                <p
                  className="text-xs text-gray-500 dark:text-gray-400 mt-1 truncate"
                  title={stats.oldest.title}
                >
                  {stats.oldest.title}
                </p>
              )}
            </div>
          </section>

          {/* Top 5 Domains */}
          {stats.topDomains.length > 0 && (
            <section className="rounded-xl border border-gray-200 dark:border-gray-800 bg-white dark:bg-gray-900 p-5 space-y-3">
              <h2 className="text-lg font-semibold">{c.topDomainsTitle}</h2>
              <div className="space-y-2.5">
                {stats.topDomains.map((d) => {
                  const max = stats.topDomains[0]?.count ?? 1;
                  const widthPct = Math.max(4, Math.round((d.count / max) * 100));
                  return (
                    <div key={d.domain} className="space-y-1">
                      <div className="flex justify-between text-sm">
                        <span className="font-medium truncate">{d.domain}</span>
                        <span className="text-gray-500 dark:text-gray-400 shrink-0 ml-2">
                          {d.count} ({d.percent}%)
                        </span>
                      </div>
                      <div className="h-2 rounded-full bg-gray-100 dark:bg-gray-800 overflow-hidden">
                        <div
                          className="h-full rounded-full bg-gradient-to-r from-amber-500 to-rose-500"
                          style={{ width: `${widthPct}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {/* Rescue 5 Dusty Bookmarks */}
          <section className="rounded-2xl border border-amber-300 dark:border-amber-800 bg-white dark:bg-gray-900 p-6 space-y-4 shadow-sm">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="text-xl font-bold">{c.rescueTitle}</h2>
                <p className="text-sm text-gray-600 dark:text-gray-400 mt-0.5">{c.rescueSub}</p>
              </div>
              <button
                type="button"
                onClick={handleReroll}
                className="px-3 py-1.5 rounded-lg border border-gray-300 dark:border-gray-700 hover:bg-gray-50 dark:hover:bg-gray-800 text-sm font-medium cursor-pointer"
              >
                🎲 {c.reroll}
              </button>
            </div>

            <ul className="divide-y divide-gray-100 dark:divide-gray-800">
              {picked.map((b) => {
                const checked = selectedUrls.has(b.normalizedUrl);
                return (
                  <li key={b.normalizedUrl} className="py-3 flex items-start gap-3">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleSelect(b.normalizedUrl)}
                      className="mt-1 h-4 w-4 rounded border-gray-300 text-amber-600 focus:ring-amber-500 cursor-pointer"
                    />
                    <div className="min-w-0 flex-1">
                      <a
                        href={b.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="font-medium hover:underline block truncate"
                      >
                        {b.title}
                      </a>
                      <div className="flex items-center gap-2 text-xs text-gray-500 dark:text-gray-400 mt-0.5">
                        <span>{b.domain}</span>
                        {b.year && (
                          <span className="px-1.5 py-0.5 rounded bg-gray-100 dark:bg-gray-800">
                            {b.year}
                          </span>
                        )}
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>

            <div className="pt-2 flex flex-wrap items-center gap-3">
              <button
                type="button"
                disabled={selectedItems.length === 0 || rescueStatus === "loading"}
                onClick={() => submitRescue(selectedItems)}
                className="px-5 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-600 disabled:opacity-50 text-white font-semibold shadow-sm transition-colors cursor-pointer"
              >
                {rescueStatus === "loading" ? c.rescuing : c.rescueCta(selectedItems.length)}
              </button>
            </div>

            {rescueStatus === "done" && rescueOutcome && (
              <div className="rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 p-4 flex flex-wrap items-center justify-between gap-3">
                <p className="text-sm font-medium text-emerald-900 dark:text-emerald-200">
                  ✅ {c.rescueDone(rescueOutcome)}
                </p>
                <Link
                  href="/review"
                  className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-semibold"
                >
                  {c.goReview}
                </Link>
              </div>
            )}

            {rescueStatus === "error" && (
              <p className="text-sm text-red-600 dark:text-red-400 font-medium">{c.rescueError}</p>
            )}
          </section>

          {/* Shareable Card Preview */}
          <section className="rounded-xl border border-gray-200 dark:border-gray-800 bg-white dark:bg-gray-900 p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-lg font-semibold">{c.cardTitle}</h2>
              <div className="flex flex-wrap items-center gap-2">
                <div className="inline-flex rounded-lg border border-gray-200 dark:border-gray-700 p-0.5 text-xs">
                  <button
                    type="button"
                    onClick={() => setAspect("3:4")}
                    className={`px-2.5 py-1 rounded-md font-medium cursor-pointer ${
                      aspect === "3:4"
                        ? "bg-gray-900 text-white dark:bg-white dark:text-gray-900"
                        : "text-gray-600 dark:text-gray-400"
                    }`}
                  >
                    {c.aspectPortrait}
                  </button>
                  <button
                    type="button"
                    onClick={() => setAspect("16:9")}
                    className={`px-2.5 py-1 rounded-md font-medium cursor-pointer ${
                      aspect === "16:9"
                        ? "bg-gray-900 text-white dark:bg-white dark:text-gray-900"
                        : "text-gray-600 dark:text-gray-400"
                    }`}
                  >
                    {c.aspectLandscape}
                  </button>
                </div>
                <button
                  type="button"
                  onClick={handleDownloadPng}
                  className="px-3.5 py-1.5 rounded-lg bg-gray-900 hover:bg-gray-800 dark:bg-white dark:hover:bg-gray-200 text-white dark:text-gray-900 text-xs font-semibold cursor-pointer"
                >
                  ⬇ {c.downloadPng}
                </button>
              </div>
            </div>

            <div className="flex justify-center bg-gray-100 dark:bg-gray-950 rounded-xl p-4">
              <canvas
                ref={canvasRef}
                className={`rounded-lg shadow-lg max-w-full h-auto ${
                  aspect === "3:4" ? "max-h-[540px]" : "max-h-[420px]"
                }`}
              />
            </div>
          </section>
        </div>
      )}
    </main>
  );
}
