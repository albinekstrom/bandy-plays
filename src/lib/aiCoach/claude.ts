/* One call to Claude for a play draft (official SDK, @anthropic-ai/sdk): the frozen system
   prompt with a cache breakpoint, the volatile part as the user message, the answer as
   structured output (DRAFT_SCHEMA), streamed so a long answer can't hit the HTTP timeout.
   Thinking is left to the model (adaptive); effort from env. A refusal goes to Anthropic's
   default fallback model on the server (beta); what still comes back refused or cut off is
   reported, never parsed. */
import Anthropic from "@anthropic-ai/sdk";
import type { Sport } from "../sports";
import { DRAFT_SCHEMA, parseDraft, type Draft } from "./draft";
import { systemPrompt } from "./prompt";
import type { Tokens } from "./usage";

export const DEFAULT_MODEL = "claude-sonnet-5-5";
const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
export type Effort = (typeof EFFORTS)[number];

export const aiModel = () => process.env.AI_MODEL?.trim() || DEFAULT_MODEL;
export const aiEffort = (): Effort => {
  const e = process.env.AI_EFFORT?.trim();
  return (EFFORTS as readonly string[]).includes(e ?? "") ? (e as Effort) : "medium";
};

/** Output budget, thinking included. A draft is 1-3k tokens of JSON. */
export const MAX_TOKENS = 12000;
/** The whole call, the streamed answer included (an AbortSignal: the SDK's own timeout only
    covers the response headers). No retries, so with the checks before and the writes after it
    stays under the route's maxDuration (60 s) and a slow answer ends as a clean 504. */
export const TIMEOUT_MS = 50_000;

/** The part of the SDK client this uses, so tests (and the dev fixture) can stand in for it. */
export interface AiClient {
  beta: { messages: { stream(params: Anthropic.Beta.Messages.MessageCreateParamsNonStreaming, options?: { timeout?: number; maxRetries?: number; signal?: AbortSignal }): { finalMessage(): Promise<AiMessage> } } };
}
/** The fields of a response this reads. */
export type AiMessage = Pick<Anthropic.Beta.Messages.BetaMessage, "content" | "stop_reason" | "usage" | "model">;

/** The real client, or null when ANTHROPIC_API_KEY isn't set (the panel then says AI isn't set up). */
export function realClient(): AiClient | null {
  if (!process.env.ANTHROPIC_API_KEY) return null;
  return new Anthropic() as unknown as AiClient; // reads ANTHROPIC_API_KEY from the environment
}

export type CallResult =
  | { ok: true; draft: Draft; tokens: Tokens; model: string }
  | { ok: false; outcome: "refused" | "tooLong" | "invalid"; tokens: Tokens; model: string };

export const tokensOf = (u: AiMessage["usage"] | undefined): Tokens => ({
  input: u?.input_tokens ?? 0,
  output: u?.output_tokens ?? 0,
  cacheRead: u?.cache_read_input_tokens ?? 0,
  cacheWrite: u?.cache_creation_input_tokens ?? 0,
});

/** The call ran out of time (TIMEOUT_MS): aborted, possibly mid-answer. */
export class AiTimeout extends Error {
  constructor() { super("AI call timed out"); this.name = "AiTimeout"; }
}

/** Ask for a draft. API errors (network, rate limit, overload) are thrown as the SDK's errors,
    running out of time as AiTimeout. */
export async function askForDraft(client: AiClient, sport: Sport, userMessage: string, opts: { model?: string; effort?: Effort; timeoutMs?: number } = {}): Promise<CallResult> {
  const model = opts.model ?? aiModel();
  const signal = AbortSignal.timeout(opts.timeoutMs ?? TIMEOUT_MS);
  let msg: AiMessage;
  try {
    msg = await ask(client, sport, userMessage, model, opts.effort, signal);
  } catch (e) {
    if (signal.aborted) throw new AiTimeout();
    throw e;
  }
  return readAnswer(msg, model);
}

async function ask(client: AiClient, sport: Sport, userMessage: string, model: string, effort: Effort | undefined, signal: AbortSignal): Promise<AiMessage> {
  const stream = client.beta.messages.stream({
    model,
    max_tokens: MAX_TOKENS,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    output_config: { effort: effort ?? aiEffort(), format: { type: "json_schema", schema: DRAFT_SCHEMA as unknown as Record<string, unknown> } },
    system: [{ type: "text", text: systemPrompt(sport), cache_control: { type: "ephemeral" } }],
    messages: [{ role: "user", content: userMessage }],
  }, { timeout: TIMEOUT_MS, maxRetries: 0, signal });
  return stream.finalMessage();
}

function readAnswer(msg: AiMessage, model: string): CallResult {
  const tokens = tokensOf(msg.usage);
  const served = msg.model || model;
  // check why it stopped before reading anything
  if (msg.stop_reason === "refusal") return { ok: false, outcome: "refused", tokens, model: served };
  if (msg.stop_reason === "max_tokens") return { ok: false, outcome: "tooLong", tokens, model: served };
  const text = msg.content.map(b => (b.type === "text" ? b.text : "")).join("");
  let json: unknown;
  try { json = JSON.parse(text); } catch { return { ok: false, outcome: "invalid", tokens, model: served }; }
  const draft = parseDraft(json);
  return draft ? { ok: true, draft, tokens, model: served } : { ok: false, outcome: "invalid", tokens, model: served };
}

/** What a failed call means for the coach: "timeout" (504), "busy" (Anthropic rate-limited or
    overloaded: 503, try again soon), "notConfigured" (a bad key or model: 503, the operator's
    to fix) or "failed" (anything else: 502). */
export type Failure = "timeout" | "busy" | "notConfigured" | "failed";
export function failureOf(err: unknown): Failure {
  if (err instanceof AiTimeout || err instanceof Anthropic.APIConnectionTimeoutError) return "timeout";
  if (err instanceof Anthropic.APIError && typeof err.status === "number") {
    if (err.status === 429 || err.status === 529) return "busy";
    if ([400, 401, 403, 404].includes(err.status)) return "notConfigured";
  }
  return "failed";
}

/** Errors where Anthropic billed nothing (no answer at all): the proposal isn't counted. */
export function unbilled(err: unknown): boolean {
  // a timeout may come mid-answer (billed); a connection that never got one is not
  if (err instanceof Anthropic.APIConnectionTimeoutError) return false;
  if (err instanceof Anthropic.APIConnectionError) return true;
  return err instanceof Anthropic.APIError && typeof err.status === "number" && (err.status === 429 || err.status >= 500);
}
