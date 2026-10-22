import type { Metadata } from "next";
import { getIntlayer } from "intlayer";
import { authUserOrNull } from "@/app/signInEmail";
import { generateAppHreflangMetadata } from "@/lib/hreflang";
import { appLocale } from "@/lib/app-locale.server";
import TroubleshootingClient from "./TroubleshootingClient";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const locale = await appLocale();
  const { metadata } = getIntlayer("troubleshooting-page", locale);
  return {
    title: metadata.title,
    description: metadata.description,
    ...generateAppHreflangMetadata(locale, "/troubleshooting"),
  };
}

export default async function TroubleshootingPage() {
  // Guest-capable on purpose: "is it installed at all" is exactly the question
  // a signed-out visitor has, and requiring sign-in to ask it would be absurd.
  const user = await authUserOrNull();
  const locale = await appLocale();
  const { heading, intro } = getIntlayer("troubleshooting-page", locale);

  return (
    <div className="px-4 sm:px-6 lg:px-8 py-8">
      <div className="max-w-2xl mx-auto">
        <h1 className="text-2xl font-bold">{heading as unknown as string}</h1>
        <p className="mt-2 mb-8 text-sm text-gray-600 dark:text-gray-400">
          {intro as unknown as string}
        </p>
        <TroubleshootingClient isLoggedIn={!!user} />
      </div>
    </div>
  );
}
