import "server-only";
import { z } from "zod";
import { draftPrompt, type ReviewDraft, SYSTEM_PROMPT } from "@/server/review-help/prompt";
import { AiUnavailableError, type ReviewAssistant } from "./types";

/**
 * The pinned model and its paid-tier price (aistudio.google.com/docs/pricing, read 5 Dec 2026). One US dollar counts as
 * one pound, so a price per million tokens is also the micro-pounds per token.
 */
const MODEL = "gemini-3.5-flash-lite";
const INPUT_MICROS = 0.3;
const OUTPUT_MICROS = 2.5;
/** Includes thinking tokens. */
const MAX_OUTPUT_TOKENS = 512;

const ENDPOINT = `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`;
const TIMEOUT_MS = 8_000;
const MAX_ANSWER_BYTES = 64 * 1024;

const SAFETY_CATEGORIES = [
  "HARM_CATEGORY_HARASSMENT",
  "HARM_CATEGORY_HATE_SPEECH",
  "HARM_CATEGORY_SEXUALLY_EXPLICIT",
  "HARM_CATEGORY_DANGEROUS_CONTENT",
];

const answerSchema = z.object({
  candidates: z
    .array(
      z.object({
        finishReason: z.string().optional(),
        content: z
          .object({
            parts: z
              .array(z.object({ text: z.string().optional(), thought: z.boolean().optional() }))
              .optional(),
          })
          .optional(),
      }),
    )
    .optional(),
  usageMetadata: z.object({ promptTokenCount: z.number(), totalTokenCount: z.number() }).optional(),
});

const cost = (inputTokens: number, outputTokens: number): number =>
  Math.ceil(inputTokens * INPUT_MICROS + outputTokens * OUTPUT_MICROS);

/** The most this call can cost: a token is at least one byte of the prompt. */
export const worstCaseMicros = (request: ReviewDraft): number =>
  cost(Buffer.byteLength(SYSTEM_PROMPT + draftPrompt(request)), MAX_OUTPUT_TOKENS);

async function post(apiKey: string, request: ReviewDraft): Promise<string> {
  const res = await fetch(ENDPOINT, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: { "content-type": "application/json", "x-goog-api-key": apiKey },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
      contents: [{ role: "user", parts: [{ text: draftPrompt(request) }] }],
      generationConfig: {
        maxOutputTokens: MAX_OUTPUT_TOKENS,
        thinkingConfig: { thinkingLevel: "minimal" },
      },
      // Lenient, so a harsh but honest review isn't blocked more often than a kind one.
      safetySettings: SAFETY_CATEGORIES.map((category) => ({
        category,
        threshold: "BLOCK_ONLY_HIGH",
      })),
    }),
  });
  if (!res.ok) {
    await res.body?.cancel();
    throw new AiUnavailableError(`http-${String(res.status)}`);
  }
  const reader = res.body?.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (let part = await reader?.read(); part?.value; part = await reader?.read()) {
    size += part.value.byteLength;
    if (size > MAX_ANSWER_BYTES) {
      await reader?.cancel();
      throw new AiUnavailableError("too-large");
    }
    chunks.push(part.value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function parse(body: string): z.infer<typeof answerSchema> {
  try {
    return answerSchema.parse(JSON.parse(body));
  } catch {
    // The parse error quotes the answer.
    throw new AiUnavailableError("bad-answer");
  }
}

/** Google's paid Gemini API. One request per draft, no retries: each one costs money. */
export const gemini = (apiKey: string): ReviewAssistant => ({
  async draft(request) {
    let body: string;
    try {
      body = await post(apiKey, request);
    } catch (err) {
      if (err instanceof AiUnavailableError) throw err;
      throw new AiUnavailableError((err as Error).name === "TimeoutError" ? "timeout" : "network");
    }
    const { candidates, usageMetadata: usage } = parse(body);
    const first = candidates?.[0];
    const text = (first?.content?.parts ?? [])
      .map((part) => (part.thought ? "" : (part.text ?? "")))
      .join("");
    return {
      text: first?.finishReason === "STOP" ? text : "",
      costMicros:
        usage && cost(usage.promptTokenCount, usage.totalTokenCount - usage.promptTokenCount),
    };
  },
});
