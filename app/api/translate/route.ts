import { streamText } from "ai";
import { refusal, settleHold, takeHold } from "@/lib/payments/metered";
import { MAX_OUT } from "@/lib/payments/paid-calls";
import { textHoldUsd, textUsd } from "@/lib/payments/prices";
import { walletDb, walletUserId } from "@/lib/payments/wallet-db";
import {
  isWorkersAiConfigured,
  textModelHq,
  workersAiProvider,
  WORKERS_AI_NOT_CONFIGURED,
} from "@/lib/workers-ai";
import { NextRequest } from "next/server";
import { getRawPost } from "@/lib/blog";
import { BLOG_LOCALES, LOCALE_NAMES } from "@/lib/constants";
import { getPendingTranslation, persistTranslation, translationToken } from "@/lib/translation-pr";
import { authEmailOrToken } from "@/lib/authEmailOrToken";
import { routeLimit } from "@/lib/security/route-guard";
import { accountKey } from "@/lib/security/throttle";
import { logSanitizedError } from "@/lib/safeError";
import { relayTranslation } from "@/lib/blog-translate-stream";

export const maxDuration = 60;

// Max source content size to translate (prevent huge posts burning tokens)
const MAX_SOURCE_LENGTH = 50_000;

const RATE_LIMIT_WINDOW_MS = 10 * 60_000; // 10 minutes
const RATE_LIMIT_MAX_REQUESTS = 8;

export async function GET(request: NextRequest) {
  const searchParams = request.nextUrl.searchParams;
  const slug = searchParams.get("slug");
  const locale = searchParams.get("locale");

  if (!slug || !locale) {
    return new Response("Missing slug or locale", { status: 400 });
  }

  // Validate locale against allowlist
  if (!BLOG_LOCALES.includes(locale as (typeof BLOG_LOCALES)[number])) {
    return new Response("Unsupported locale", { status: 400 });
  }
  // Refuse requests to translate English to English
  if (locale === "en") {
    return new Response("Cannot translate to source locale", { status: 400 });
  }

  // Validate slug format (alphanumeric, hyphens only)
  if (!/^[a-z0-9-]+$/.test(slug)) {
    return new Response("Invalid slug", { status: 400 });
  }

  const requesterEmail = await authEmailOrToken(request);
  if (!requesterEmail) {
    return new Response("Unauthorized", { status: 401 });
  }

  const rateLimit = await routeLimit(await accountKey("blog-translate", requesterEmail), {
    windowMs: RATE_LIMIT_WINDOW_MS,
    max: RATE_LIMIT_MAX_REQUESTS,
  });
  if (!rateLimit.allowed) {
    return new Response("Too Many Requests", {
      status: 429,
      headers: {
        "Retry-After": String(Math.ceil(rateLimit.retryAfterMs / 1000)),
      },
    });
  }

  if (!isWorkersAiConfigured()) {
    return new Response(WORKERS_AI_NOT_CONFIGURED, { status: 500 });
  }

  // Get the English source post
  const englishRaw = await getRawPost("en", slug);
  if (!englishRaw) {
    return new Response("Post not found", { status: 404 });
  }

  // Prevent translating unreasonably large posts
  if (englishRaw.length > MAX_SOURCE_LENGTH) {
    return new Response("Source post too large to translate", { status: 413 });
  }

  // The page renders committed translations itself and only calls this route
  // when the bundled corpus has none, so the one cache left to check is the
  // open translations PR: generated already, not yet deployed.
  const token = translationToken();
  const cacheKey = `${locale}/${slug}`;
  if (token) {
    try {
      const pending = await getPendingTranslation(token, locale, slug);
      if (pending) {
        return new Response(pending, {
          headers: {
            "Content-Type": "text/plain; charset=utf-8",
            "X-Cache-Status": "HIT-PR",
          },
        });
      }
    } catch (error) {
      logSanitizedError("translate.pending.get", error, { cacheKey });
    }
  }

  const targetLanguage = LOCALE_NAMES[locale] ?? locale;

  // Paid from the requester's credits: the post's most held before the stream
  // starts, settled when it ends (docs/payments.md, "What costs credits").
  const model = textModelHq();
  const system = `You are a professional technical translator. Translate markdown blog posts accurately while:
- Preserving ALL markdown formatting (headers, bold, italic, lists, tables, code blocks)
- Preserving ALL code snippets exactly as-is (do not translate code inside backticks or code fences)
- Translating frontmatter fields: title, summary, and tags (translate tag text but keep array structure)
- Keeping frontmatter keys (title, date, tags, summary) in English
- Keeping the date field unchanged
- Preserving all URLs and links unchanged
- Outputting ONLY the translated markdown, no commentary`;
  const prompt = `Translate the following markdown blog post to ${targetLanguage}:\n\n${englishRaw}`;
  const maxOut = MAX_OUT["blog.translate"];
  const holdUsd = textHoldUsd(model, system.length + prompt.length, maxOut);
  const db = walletDb();
  const held = await takeHold(
    { d1: db },
    { userId: await walletUserId(db, requesterEmail), email: requesterEmail },
    { what: "blog.translate", holdUsd },
  );
  if (!held.ok) return refusal(held);
  const hold = held.hold;

  // The reader leaving (or the page giving up on a stall) cancels the body:
  // stop the model too, so nothing more is generated for no one.
  const abort = new AbortController();
  const result = streamText({
    // `.chat`: /v1/chat/completions, the endpoint Cloudflare's OpenAI layer
    // documents (docs/workers-ai.md). The provider's default since
    // @ai-sdk/openai 2 is the Responses API (/v1/responses), which this route
    // was on while the blog page hung.
    model: workersAiProvider().chat(model),
    system,
    prompt,
    maxOutputTokens: maxOut,
    abortSignal: abort.signal,
    // The relay below logs it sanitized; the SDK's default prints the raw
    // error, request body (the whole prompt) included.
    onError: () => {},
  });

  const usedUsd = async () => {
    try {
      const u = await result.usage;
      return u?.inputTokens || u?.outputTokens
        ? textUsd(model, u.inputTokens ?? 0, u.outputTokens ?? 0)
        : holdUsd;
    } catch {
      return holdUsd;
    }
  };

  // Pass the text through, and commit it to the translations PR only once the
  // stream has finished — a partial save is how truncated files reached blog/.
  // A model error or an empty answer errors the body (lib/blog-translate-stream.ts),
  // so the page shows the English post instead of a blank one.
  const stream = relayTranslation(result.fullStream, {
    async finish(fullText) {
      // "length" means the model hit its token limit mid-post — don't commit that.
      if (!token || (await result.finishReason) !== "stop") return;
      // Strip the markdown code fence the model sometimes wraps its output in
      const cleanedText = fullText.replace(/^```markdown\s*\n?/, "").replace(/\n?```\s*$/, "");
      try {
        await persistTranslation(token, locale, slug, cleanedText);
      } catch (error) {
        logSanitizedError("translate.persist", error, { cacheKey });
      }
    },
    async settle(failed) {
      await settleHold(hold, failed ? null : await usedUsd()).catch(() => 0);
    },
    onError: (error) => logSanitizedError("translate.stream", error, { cacheKey }),
    cancel: () => abort.abort(),
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-cache",
      "X-Cache-Status": "MISS",
    },
  });
}
