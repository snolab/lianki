import { getIntlayer } from "intlayer";
import Link from "next/link";
import { Header } from "../components/Header";
import { previewMenuFor } from "@/lib/preview-menu.server";
import { authUser } from "../signInEmail";

export default async function LandingPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  const { appName, nav, hero, features, howItWorks, footer } = getIntlayer("landing-page", locale);
  // Account labels live in the app shell's dictionary; the landing one never
  // declared them, which left the sign-in link empty.
  const shellNav = getIntlayer("app-shell", locale).nav;
  const rawContact = getIntlayer("contact-form", locale);

  // Try to get user if logged in (optional)
  let user = null;
  try {
    user = await authUser();
  } catch (e) {
    // User not logged in, that's ok for landing page
  }

  return (
    <div className="flex flex-col min-h-screen">
      <Header
        locale={locale}
        appName={appName}
        blogLabel={nav.blog}
        learnLabel={nav.learn}
        importLabel={nav.import}
        aiVocabLabel={nav.aiVocab}
        signInLabel={shellNav.signIn}
        dashboardLabel={shellNav.dashboard}
        profileLabel={shellNav.profile}
        preferencesLabel={shellNav.preferences}
        membershipLabel={shellNav.membership}
        signOutLabel={shellNav.signOut}
        user={user}
        preview={await previewMenuFor(user?.email, locale)}
      />

      {/* Main Content */}
      <main className="flex-grow">
        {/* Hero Section */}
        <section className="py-12 px-4 sm:px-6 lg:px-8 text-center">
          <h2 className="font-brush text-5xl leading-tight mb-4">{hero.title}</h2>
          <p className="text-lg mb-8 max-w-2xl mx-auto">{hero.description}</p>
          <div className="flex flex-wrap items-center justify-center gap-3">
            <Link
              // Signed in: Home (navigation + onboarding). Guests land on the
              // card list, which works without an account.
              href={user ? "/home" : "/list"}
              className="bg-blue-600 text-white font-bold py-3 px-6 rounded-lg hover:bg-blue-700"
            >
              {hero.cta}
            </Link>
            {/* The userscript's install page, in sight (owner, 2026-12-24: it was
                one small link at the bottom). */}
            <Link
              href="/userscript"
              className="border border-current/30 font-bold py-3 px-6 rounded-lg hover:bg-black/5 dark:hover:bg-white/5"
            >
              {howItWorks.installLink}
            </Link>
          </div>
        </section>

        {/* Features Section */}
        <section className="py-12 bg-gray-100 dark:bg-gray-900 px-4 sm:px-6 lg:px-8">
          <div className="max-w-4xl mx-auto">
            <h3 className="text-3xl font-bold text-center mb-8">{features.title}</h3>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-8">
              <div className="text-center">
                <h4 className="text-xl font-semibold mb-2">{features.fsrs.title}</h4>
                <p>{features.fsrs.description}</p>
              </div>
              <div className="text-center">
                <h4 className="text-xl font-semibold mb-2">{features.browser.title}</h4>
                <p>{features.browser.description}</p>
              </div>
              <div className="text-center">
                <h4 className="text-xl font-semibold mb-2">{features.multiUser.title}</h4>
                <p>{features.multiUser.description}</p>
              </div>
            </div>
          </div>
        </section>

        {/* How to Use Section */}
        <section className="py-12 px-4 sm:px-6 lg:px-8">
          <div className="max-w-4xl mx-auto text-center">
            <h3 className="text-3xl font-bold mb-8">{howItWorks.title}</h3>
            <ol className="list-decimal list-inside max-w-lg mx-auto">
              <li className="mb-4">
                <Link href="/userscript" className="text-blue-600 hover:underline">
                  {howItWorks.installLink}
                </Link>{" "}
                {howItWorks.step1}
              </li>
              <li className="mb-4">{howItWorks.step2}</li>
              <li className="mb-4">{howItWorks.step3}</li>
              <li className="mb-4">{howItWorks.step4}</li>
            </ol>
          </div>
        </section>

        {/* Contact: the form has its own page. */}
        <section className="py-8 px-4 text-center">
          <Link href="/contacts" className="text-blue-600 hover:underline">
            {rawContact.title} →
          </Link>
        </section>
      </main>

      {/* Footer */}
      <footer className="py-4 px-4 sm:px-6 lg:px-8 text-center">
        <p>
          © {new Date().getFullYear()} {footer.brand}
        </p>
      </footer>
    </div>
  );
}
