"use client";

import { type ReactNode, useEffect, useState } from "react";
import { Streamdown } from "streamdown";

/** The translated lines for a failed translation, from the server page (blog-page `post.*`). */
export interface TranslationMessages {
  errSignIn: string;
  errRate: string;
  errFailed: string;
}

interface StreamingTranslationProps {
  locale: string;
  slug: string;
  messages: TranslationMessages;
  /** Give up when no new text has come for this long (config `blog.translateStallMs`). */
  stallMs: number;
  /** The English post: read while the translation is on its way, and after it fails. */
  original?: ReactNode;
  /** Above `original` while waiting for the first words. */
  waitingNotice?: ReactNode;
  /** Above `original` after the translation failed. */
  failedNotice?: ReactNode;
}

/**
 * The post's body from what the model wrote so far: no markdown fence around
 * it (it sometimes adds one) and no frontmatter — not even half of one while
 * it is still streaming in.
 */
export function cleanTranslation(text: string): string {
  return text
    .replace(/^```markdown\s*\n?/, "")
    .replace(/\n?```\s*$/, "")
    .replace(/^---\s*\n[\s\S]*?\n---\s*\n/, "")
    .replace(/^---\s*\n[\s\S]*$/, "");
}

export function StreamingTranslation({
  locale,
  slug,
  messages,
  stallMs,
  original,
  waitingNotice,
  failedNotice,
}: StreamingTranslationProps) {
  const [content, setContent] = useState("");
  const [isStreaming, setIsStreaming] = useState(true);
  // Which translated line explains a failure; the response body and exception stay in the console.
  const [error, setError] = useState<keyof TranslationMessages | null>(null);

  useEffect(() => {
    const request = new AbortController();
    let stalled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Every chunk restarts the clock. Nothing new for stallMs — before the
    // first words too — and the request is dropped: a body that never ends
    // must not leave the reader on a blinking caret.
    const arm = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        stalled = true;
        request.abort();
      }, stallMs);
    };
    const fail = (why: keyof TranslationMessages) => {
      setError(why);
      setIsStreaming(false);
    };

    const fetchStream = async () => {
      arm();
      try {
        const response = await fetch(`/api/translate?${new URLSearchParams({ slug, locale })}`, {
          signal: request.signal,
        });

        if (!response.ok) {
          console.warn(
            "[blog] translation failed",
            response.status,
            (await response.text().catch(() => "")).slice(0, 300),
          );
          fail(
            response.status === 401
              ? "errSignIn"
              : response.status === 429
                ? "errRate"
                : "errFailed",
          );
          return;
        }

        if (!response.body) {
          console.warn("[blog] translation: no response body");
          fail("errFailed");
          return;
        }

        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let fullText = "";

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          arm();
          fullText += decoder.decode(value, { stream: true });
          setContent(fullText);
        }
        fullText += decoder.decode();
        // Auto-commit happens server-side in /api/translate after streaming completes

        if (!cleanTranslation(fullText).trim()) {
          console.warn("[blog] translation: the stream ended with no text");
          fail("errFailed");
          return;
        }
        setContent(fullText);
        setIsStreaming(false);
      } catch (err) {
        // Left the page (or a re-render restarted the effect): nobody to tell.
        if (request.signal.aborted && !stalled) return;
        console.warn(
          "[blog] translation",
          stalled ? `stalled: no new text for ${stallMs} ms` : "stream error",
          err,
        );
        fail("errFailed");
      } finally {
        clearTimeout(timer);
      }
    };

    fetchStream();
    return () => {
      clearTimeout(timer);
      request.abort();
    };
  }, [locale, slug, stallMs]);

  if (error) {
    const errorBox = (
      <div role="alert" className="text-red-600 bg-red-50 px-4 py-3 rounded">
        <span aria-hidden="true">⚠ </span>
        {messages[error]}
      </div>
    );
    if (!original) return errorBox;
    return (
      <>
        {errorBox}
        <div className="mt-6">
          {failedNotice}
          {original}
        </div>
      </>
    );
  }

  const cleanedContent = cleanTranslation(content);

  // Nothing worth showing yet: the model is still thinking, or only the
  // frontmatter has arrived. The English post meanwhile, not a blank page.
  if (!cleanedContent.trim()) {
    return (
      <>
        {waitingNotice}
        {original}
      </>
    );
  }

  return (
    <div className="streaming-translation">
      <Streamdown animated caret="block">
        {cleanedContent}
      </Streamdown>
      {isStreaming && (
        <span className="inline-block w-2 h-5 bg-blue-600 animate-pulse ml-1">▊</span>
      )}
    </div>
  );
}
