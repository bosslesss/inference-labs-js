/**
 * Inference Labs JavaScript / TypeScript SDK.
 *
 * Vendor-neutral router for the major cloud LLMs. Replace dozens of provider
 * SDKs with one:
 *
 * ```ts
 * import { InferenceLabs } from "inference-labs";
 *
 * const client = new InferenceLabs({ apiKey: "il_live_..." });
 * const out = await client.generate({
 *   prompt: "Summarize this ticket: ...",
 *   strategy: "cost-first",
 *   maxCostUsd: 0.01,
 * });
 * console.log(out.text, out.model, out.costUsd);
 * ```
 */

export const VERSION = "0.1.0";
export const DEFAULT_BASE_URL = "https://app.inference-labs.com";

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------
export class InferenceLabsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InferenceLabsError";
  }
}

export class AuthenticationError extends InferenceLabsError {
  constructor(message: string) {
    super(message);
    this.name = "AuthenticationError";
  }
}

export class RateLimitError extends InferenceLabsError {
  constructor(message: string) {
    super(message);
    this.name = "RateLimitError";
  }
}

export class InsufficientCreditsError extends InferenceLabsError {
  constructor(message: string) {
    super(message);
    this.name = "InsufficientCreditsError";
  }
}

export class APIError extends InferenceLabsError {
  status: number;
  code: string;
  details?: unknown;
  constructor(status: number, code: string, message: string, details?: unknown) {
    super(`${status} ${code}: ${message}`);
    this.name = "APIError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function raiseForError(status: number, body: unknown): never {
  const err =
    typeof body === "object" && body !== null && "error" in body
      ? ((body as Record<string, unknown>).error as Record<string, unknown> | undefined)
      : undefined;
  const code = (err?.code as string) ?? "unknown";
  const msg = (err?.message as string) ?? "";
  const details = err?.details;
  if (status === 401) throw new AuthenticationError(msg || "Invalid API key");
  if (status === 402 || code === "insufficient_credits" || code === "credit_required")
    throw new InsufficientCreditsError(msg || "Workspace out of credits");
  if (status === 429) throw new RateLimitError(msg || "Rate limit exceeded");
  throw new APIError(status, code, msg, details);
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------
export type Strategy =
  | "balanced"
  | "cost-first"
  | "quality-first"
  | "latency-first"
  | "judge";

export type Modality = "text" | "image" | "video";

export interface GenerateOptions {
  prompt: string;
  modality?: Modality;
  strategy?: Strategy;
  maxCostUsd?: number;
  maxLatencyMs?: number;
  allowModels?: string[];
  denyModels?: string[];
  workspaceId?: string;
  collectTrace?: boolean;
  redactPii?: boolean;
  extra?: Record<string, unknown>;
}

export interface GenerationResult {
  text: string;
  model: string;
  provider: string;
  costUsd: number;
  latencyMs: number;
  cached: boolean;
  traceId: string | null;
  /** Whole response payload if you need fields the SDK doesn't surface. */
  raw: Record<string, unknown>;
}

export interface ClientOptions {
  apiKey?: string;
  baseUrl?: string;
  /** Per-request timeout in milliseconds. Default 60_000. */
  timeoutMs?: number;
  /** Override fetch (e.g. for tests). */
  fetch?: typeof fetch;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
function buildBody(opts: GenerateOptions): Record<string, unknown> {
  const constraints: Record<string, unknown> = {};
  if (opts.strategy) constraints.strategy = opts.strategy;
  if (opts.maxCostUsd !== undefined) constraints.max_cost_usd = opts.maxCostUsd;
  if (opts.maxLatencyMs !== undefined) constraints.max_latency_ms = opts.maxLatencyMs;

  const body: Record<string, unknown> = {
    modality: opts.modality ?? "text",
    prompt: opts.prompt,
  };
  if (Object.keys(constraints).length) body.constraints = constraints;
  if (opts.allowModels) body.allow_models = opts.allowModels;
  if (opts.denyModels) body.deny_models = opts.denyModels;
  if (opts.workspaceId) body.workspace_id = opts.workspaceId;
  body.trace = {
    collect: opts.collectTrace ?? true,
    redact_pii: opts.redactPii ?? true,
  };
  if (opts.extra) for (const [k, v] of Object.entries(opts.extra)) {
    if (!(k in body)) body[k] = v;
  }
  return body;
}

function normalize(payload: unknown): GenerationResult {
  const data: Record<string, unknown> =
    (typeof payload === "object" && payload !== null && "data" in payload
      ? ((payload as Record<string, unknown>).data as Record<string, unknown>)
      : (payload as Record<string, unknown>)) ?? {};
  const num = (v: unknown): number => (typeof v === "number" ? v : 0);
  return {
    text: (data.text ?? data.completion ?? data.output ?? "") as string,
    model: (data.model ?? "") as string,
    provider: (data.provider ?? "") as string,
    costUsd: num(data.cost_usd),
    latencyMs: num(data.latency_ms),
    cached: Boolean(data.cached),
    traceId: (data.trace_id as string | null | undefined) ?? null,
    raw: data,
  };
}

// ---------------------------------------------------------------------------
// Client
// ---------------------------------------------------------------------------
export class InferenceLabs {
  private apiKey: string;
  private baseUrl: string;
  private timeoutMs: number;
  private fetchImpl: typeof fetch;

  constructor(opts: ClientOptions = {}) {
    const key =
      opts.apiKey ??
      (typeof process !== "undefined" ? process.env?.INFERENCE_LABS_API_KEY : undefined);
    if (!key) {
      throw new AuthenticationError(
        "Provide apiKey or set INFERENCE_LABS_API_KEY env var.",
      );
    }
    this.apiKey = key;
    this.baseUrl = (opts.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
    this.timeoutMs = opts.timeoutMs ?? 60_000;
    this.fetchImpl = opts.fetch ?? fetch;
  }

  private headers(): Record<string, string> {
    return {
      Authorization: `Bearer ${this.apiKey}`,
      "Content-Type": "application/json",
      "User-Agent": `inference-labs-js/${VERSION}`,
      Accept: "application/json",
    };
  }

  /** Route a prompt through Inference Labs. Returns the chosen model + cost. */
  async generate(opts: GenerateOptions): Promise<GenerationResult> {
    const controller = new AbortController();
    const t = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const r = await this.fetchImpl(`${this.baseUrl}/api/v1/generate`, {
        method: "POST",
        headers: this.headers(),
        body: JSON.stringify(buildBody(opts)),
        signal: controller.signal,
      });
      const payload = await r.json().catch(() => ({}));
      if (r.status >= 400) raiseForError(r.status, payload);
      return normalize(payload);
    } finally {
      clearTimeout(t);
    }
  }

  /**
   * Stream a generation. Yields text deltas.
   *
   * ```ts
   * for await (const chunk of client.stream({ prompt: "..." })) {
   *   process.stdout.write(chunk);
   * }
   * ```
   */
  async *stream(opts: GenerateOptions): AsyncGenerator<string, void, unknown> {
    const controller = new AbortController();
    const t = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const r = await this.fetchImpl(`${this.baseUrl}/api/v1/generate/stream`, {
        method: "POST",
        headers: this.headers(),
        body: JSON.stringify(buildBody(opts)),
        signal: controller.signal,
      });
      if (r.status >= 400) {
        const payload = await r.json().catch(() => ({
          error: { code: "stream_error", message: r.statusText },
        }));
        raiseForError(r.status, payload);
      }
      if (!r.body) return;
      const reader = r.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        const lines = buf.split(/\r?\n/);
        buf = lines.pop() ?? "";
        for (const line of lines) {
          if (!line.startsWith("data:")) continue;
          const data = line.slice(5).trim();
          if (data === "[DONE]") return;
          try {
            const obj = JSON.parse(data);
            const chunk: string =
              (obj.delta as string) || (obj.text as string) || "";
            if (chunk) yield chunk;
          } catch {
            yield data;
          }
        }
      }
    } finally {
      clearTimeout(t);
    }
  }
}
