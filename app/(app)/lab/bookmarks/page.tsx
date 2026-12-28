import type { Metadata } from "next";
import { authUserOrNull } from "@/app/signInEmail";
import { appLocale } from "@/lib/app-locale.server";
import { generateAppHreflangMetadata } from "@/lib/hreflang";
import BookmarksGraveyardClient from "./BookmarksGraveyardClient";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const locale = await appLocale();
  const isZh = locale.toLowerCase().startsWith("zh");
  return {
    title: isZh ? "收藏夹考古 · 抢救吃灰书签 - Lianki 实验室" : "Bookmark Graveyard - Lianki Lab",
    description: isZh
      ? "纯本地扫描你的浏览器 bookmarks.html，生成吃灰书签考古报告卡片，一键抢救 5 篇按记忆曲线推回来。"
      : "Scan your browser bookmarks.html locally, generate a shareable Bookmark Graveyard card, and rescue 5 dusty articles into spaced repetition.",
    ...generateAppHreflangMetadata(locale, "/lab/bookmarks"),
  };
}

export default async function LabBookmarksPage() {
  const [locale, user] = await Promise.all([appLocale(), authUserOrNull()]);
  const isZh = locale.toLowerCase().startsWith("zh");

  return <BookmarksGraveyardClient isZh={isZh} isSignedIn={Boolean(user)} />;
}
