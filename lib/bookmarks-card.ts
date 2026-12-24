import type { BookmarkStats } from "./bookmarks-parse";

export type CardAspect = "3:4" | "16:9";

export interface CardRenderOptions {
  stats: BookmarkStats;
  aspect: CardAspect;
  isZh: boolean;
}

const FONT_STACK =
  '-apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Segoe UI", Roboto, sans-serif';

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function truncateText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (ctx.measureText(`${text.slice(0, mid)}…`).width <= maxWidth) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return `${text.slice(0, Math.max(1, lo))}…`;
}

function wrapLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number,
): string[] {
  const lines: string[] = [];
  let current = "";
  for (const ch of text) {
    const next = current + ch;
    if (ctx.measureText(next).width > maxWidth && current.length > 0) {
      lines.push(current);
      current = ch;
      if (lines.length === maxLines - 1) break;
    } else {
      current = next;
    }
  }
  if (current) {
    const restStart = lines.join("").length;
    const remaining = text.slice(restStart);
    lines.push(truncateText(ctx, remaining, maxWidth));
  }
  return lines.slice(0, maxLines);
}

/**
 * Renders the shareable Bookmark Graveyard card directly onto an HTML5 Canvas.
 * Purely client-side — zero server upload.
 */
export function renderBookmarkCard(canvas: HTMLCanvasElement, opts: CardRenderOptions): void {
  const { stats, aspect, isZh } = opts;
  const isPortrait = aspect === "3:4";
  const W = isPortrait ? 1080 : 1600;
  const H = isPortrait ? 1440 : 900;

  canvas.width = W;
  canvas.height = H;

  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  // Background gradient
  const bg = ctx.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, "#0b1120");
  bg.addColorStop(0.55, "#151934");
  bg.addColorStop(1, "#1f1638");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  // Subtle ambient glow
  const glow = ctx.createRadialGradient(W * 0.8, H * 0.15, 20, W * 0.8, H * 0.15, W * 0.55);
  glow.addColorStop(0, "rgba(251, 146, 60, 0.18)");
  glow.addColorStop(1, "rgba(251, 146, 60, 0)");
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, W, H);

  const pad = isPortrait ? 72 : 68;

  // Top badge
  const badgeText = isZh ? "收藏夹考古报告" : "BOOKMARK GRAVEYARD REPORT";
  ctx.font = `700 ${isPortrait ? 26 : 22}px ${FONT_STACK}`;
  const badgeW = ctx.measureText(badgeText).width + 44;
  const badgeH = isPortrait ? 52 : 44;
  roundRect(ctx, pad, pad, badgeW, badgeH, 999);
  ctx.fillStyle = "rgba(251, 146, 60, 0.16)";
  ctx.fill();
  ctx.strokeStyle = "rgba(251, 146, 60, 0.45)";
  ctx.lineWidth = 2;
  ctx.stroke();

  ctx.fillStyle = "#fdba74";
  ctx.textBaseline = "middle";
  ctx.fillText(badgeText, pad + 22, pad + badgeH / 2 + 1);

  // Headline
  const headline = isZh
    ? `你的收藏夹里躺着 ${stats.dustyCount.toLocaleString()} 篇再也没点开过的文章`
    : `${stats.dustyCount.toLocaleString()} dusty bookmarks sitting in your graveyard`;

  const headlineY = pad + badgeH + (isPortrait ? 52 : 36);
  ctx.fillStyle = "#f8fafc";
  ctx.font = `800 ${isPortrait ? 56 : 48}px ${FONT_STACK}`;
  ctx.textBaseline = "top";
  const headlineMaxW = W - pad * 2;
  const headlineLines = wrapLines(ctx, headline, headlineMaxW, isPortrait ? 3 : 2);
  const lineH = isPortrait ? 74 : 62;
  headlineLines.forEach((line, idx) => {
    ctx.fillText(line, pad, headlineY + idx * lineH);
  });

  // Subline
  const subY = headlineY + headlineLines.length * lineH + 18;
  ctx.fillStyle = "#94a3b8";
  ctx.font = `500 ${isPortrait ? 28 : 24}px ${FONT_STACK}`;
  const subText = isZh
    ? `共扫描 ${stats.total.toLocaleString()} 条有效书签 · 超过 1 年未动占比 ${
        stats.total > 0 ? Math.round((stats.dustyCount / stats.total) * 100) : 0
      }%`
    : `Scanned ${stats.total.toLocaleString()} bookmarks · ${
        stats.total > 0 ? Math.round((stats.dustyCount / stats.total) * 100) : 0
      }% untouched for 1+ year`;
  ctx.fillText(subText, pad, subY);

  const contentTop = subY + (isPortrait ? 64 : 52);

  if (isPortrait) {
    // Portrait layout: Oldest callout stacked above Top 5 Domains
    const oldestH = 220;
    drawOldestBox(ctx, pad, contentTop, W - pad * 2, oldestH, stats, isZh, true);

    const domainsTop = contentTop + oldestH + 44;
    const domainsH = H - domainsTop - 130;
    drawTopDomainsBox(ctx, pad, domainsTop, W - pad * 2, domainsH, stats, isZh, true);
  } else {
    // Landscape layout: 2 columns
    const gap = 36;
    const colW = (W - pad * 2 - gap) / 2;
    const boxH = H - contentTop - 110;
    drawOldestBox(ctx, pad, contentTop, colW, boxH, stats, isZh, false);
    drawTopDomainsBox(ctx, pad + colW + gap, contentTop, colW, boxH, stats, isZh, false);
  }

  // Footer watermark
  ctx.fillStyle = "rgba(148, 163, 184, 0.72)";
  ctx.font = `600 ${isPortrait ? 24 : 20}px ${FONT_STACK}`;
  ctx.textBaseline = "bottom";
  const footerLeft = isZh ? "纯本地解析 · 书签从未离开你的浏览器" : "100% local · never uploaded";
  ctx.fillText(footerLeft, pad, H - 40);

  const watermark = "lianki.com/lab/bookmarks";
  const wmW = ctx.measureText(watermark).width;
  ctx.fillStyle = "#fdba74";
  ctx.fillText(watermark, W - pad - wmW, H - 40);
}

function drawOldestBox(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  stats: BookmarkStats,
  isZh: boolean,
  isPortrait: boolean,
) {
  roundRect(ctx, x, y, w, h, 28);
  ctx.fillStyle = "rgba(255, 255, 255, 0.05)";
  ctx.fill();
  ctx.strokeStyle = "rgba(255, 255, 255, 0.1)";
  ctx.lineWidth = 2;
  ctx.stroke();

  const innerPad = 36;
  ctx.fillStyle = "#fb923c";
  ctx.font = `700 ${isPortrait ? 24 : 22}px ${FONT_STACK}`;
  ctx.textBaseline = "top";
  ctx.fillText(isZh ? "最古老的化石书签" : "OLDEST FOSSIL BOOKMARK", x + innerPad, y + innerPad);

  if (stats.oldest) {
    ctx.fillStyle = "#ffffff";
    ctx.font = `800 ${isPortrait ? 52 : 60}px ${FONT_STACK}`;
    ctx.fillText(String(stats.oldest.year), x + innerPad, y + innerPad + 44);

    ctx.fillStyle = "#cbd5e1";
    ctx.font = `500 ${isPortrait ? 26 : 24}px ${FONT_STACK}`;
    const titleY = y + innerPad + (isPortrait ? 114 : 128);
    const lines = wrapLines(ctx, stats.oldest.title, w - innerPad * 2, isPortrait ? 2 : 4);
    lines.forEach((line, i) => {
      ctx.fillText(line, x + innerPad, titleY + i * 36);
    });
  } else {
    ctx.fillStyle = "#94a3b8";
    ctx.font = `500 26px ${FONT_STACK}`;
    ctx.fillText(
      isZh ? "导出文件中未包含收藏时间" : "No timestamp found in export",
      x + innerPad,
      y + innerPad + 56,
    );
  }
}

function drawTopDomainsBox(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  stats: BookmarkStats,
  isZh: boolean,
  isPortrait: boolean,
) {
  roundRect(ctx, x, y, w, h, 28);
  ctx.fillStyle = "rgba(255, 255, 255, 0.05)";
  ctx.fill();
  ctx.strokeStyle = "rgba(255, 255, 255, 0.1)";
  ctx.lineWidth = 2;
  ctx.stroke();

  const innerPad = 36;
  ctx.fillStyle = "#38bdf8";
  ctx.font = `700 ${isPortrait ? 24 : 22}px ${FONT_STACK}`;
  ctx.textBaseline = "top";
  ctx.fillText(
    isZh ? "吃灰重灾区 TOP 5 域名" : "TOP 5 GRAVEYARD DOMAINS",
    x + innerPad,
    y + innerPad,
  );

  const listTop = y + innerPad + 54;
  const maxCount = stats.topDomains[0]?.count ?? 1;
  const rowGap = isPortrait ? 84 : 70;
  const barMaxW = w - innerPad * 2;

  stats.topDomains.slice(0, 5).forEach((d, idx) => {
    const ry = listTop + idx * rowGap;
    ctx.fillStyle = "#f1f5f9";
    ctx.font = `600 ${isPortrait ? 26 : 22}px ${FONT_STACK}`;
    const label = truncateText(ctx, `${idx + 1}. ${d.domain}`, barMaxW - 140);
    ctx.fillText(label, x + innerPad, ry);

    const countText = `${d.count} (${d.percent}%)`;
    ctx.fillStyle = "#94a3b8";
    ctx.font = `600 ${isPortrait ? 24 : 20}px ${FONT_STACK}`;
    const cw = ctx.measureText(countText).width;
    ctx.fillText(countText, x + w - innerPad - cw, ry + 2);

    // Bar track
    const barY = ry + (isPortrait ? 38 : 32);
    const barH = isPortrait ? 14 : 12;
    roundRect(ctx, x + innerPad, barY, barMaxW, barH, 999);
    ctx.fillStyle = "rgba(255, 255, 255, 0.08)";
    ctx.fill();

    // Bar fill
    const fillW = Math.max(16, (d.count / maxCount) * barMaxW);
    roundRect(ctx, x + innerPad, barY, fillW, barH, 999);
    const barGrad = ctx.createLinearGradient(x + innerPad, 0, x + innerPad + fillW, 0);
    barGrad.addColorStop(0, "#fb923c");
    barGrad.addColorStop(1, "#f43f5e");
    ctx.fillStyle = barGrad;
    ctx.fill();
  });
}
