/**
 * The body of /api/translate: the model's text passed through as it comes.
 *
 * It reads the AI SDK's `fullStream`, not `textStream`: textStream drops the
 * model's errors, so a failed call used to end as an empty 200 and the blog
 * page showed a blank post. Here a model error, an abort, or a stream that
 * ends with no text **errors the body**, which the page turns into its
 * "couldn't translate" line above the English post.
 */

/** The parts of the AI SDK's `fullStream` this reads; the rest are skipped. */
export type TranslatePart =
  | { type: "text-delta"; text: string }
  | { type: "error"; error: unknown }
  | { type: "abort" }
  | { type: string };

export interface RelayHooks {
  /** Called once with the whole text, after the last part and before the body ends. */
  finish?: (fullText: string) => Promise<void>;
  /** Called once at the very end, whatever happened; `failed` means the reader got an error. */
  settle: (failed: boolean) => Promise<void>;
  /** A failure, for the log (the reader only sees that it failed). */
  onError: (error: unknown) => void;
  /** The reader went away: stop generating. */
  cancel: () => void;
}

export function relayTranslation(
  parts: AsyncIterable<TranslatePart>,
  hooks: RelayHooks,
): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    async start(controller) {
      let fullText = "";
      let failed = false;
      try {
        for await (const part of parts) {
          if (part.type === "text-delta" && "text" in part) {
            fullText += part.text;
            controller.enqueue(encoder.encode(part.text));
          } else if (part.type === "error" && "error" in part) {
            throw part.error;
          } else if (part.type === "abort") {
            throw new Error("translation aborted");
          }
        }
        if (!fullText.trim()) throw new Error("the model returned no text");
        await hooks.finish?.(fullText);
        controller.close();
      } catch (error) {
        failed = true;
        hooks.onError(error);
        // Throws when the reader already cancelled: nobody is listening then.
        try {
          controller.error(error);
        } catch {}
      } finally {
        await hooks.settle(failed).catch(() => {});
      }
    },
    cancel() {
      hooks.cancel();
    },
  });
}
