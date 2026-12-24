import type { Metadata } from "next";
import { getIntlayer } from "intlayer";
import { generateAppHreflangMetadata } from "@/lib/hreflang";
import { appLocale } from "@/lib/app-locale.server";
import { LIANKI_USERSCRIPT_VERSION } from "@/lib/userscript-version";
import UserscriptClient from "./UserscriptClient";

export async function generateMetadata(): Promise<Metadata> {
  const locale = await appLocale();
  const { metadata } = getIntlayer("userscript-page", locale);
  return {
    title: metadata.title,
    description: metadata.description,
    ...generateAppHreflangMetadata(locale, "/userscript"),
  };
}

/**
 * /userscript: where to install the Lianki userscript (owner, 2026-12-24: "really
 * hard to find the userscript install entry from our site"). Public: a visitor
 * installs it before they have an account. Linked from the landing page, the
 * LiCards group in the sidebar, and /list's Install button.
 */
export default async function UserscriptPage() {
  const locale = await appLocale();
  return <UserscriptClient locale={locale} latestVersion={LIANKI_USERSCRIPT_VERSION} />;
}
