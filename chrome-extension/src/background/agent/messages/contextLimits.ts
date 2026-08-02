import { ProviderTypeEnum } from '@extension/storage';

/**
 * Default input-token budget. Kept at the historical value so providers without
 * an explicit entry below behave exactly as they did before.
 */
export const DEFAULT_MAX_INPUT_TOKENS = 128_000;

/** Default per-image token estimate, matching the historical hard-coded value. */
export const DEFAULT_IMAGE_TOKENS = 800;

interface ModelContextRule {
  /** Matched against the lower-cased model name, provider prefix included. */
  pattern: RegExp;
  maxInputTokens: number;
  imageTokens?: number;
}

/**
 * Per-model overrides, first match wins.
 *
 * Only models whose real context window is materially larger than the default
 * are listed; everything else falls through to DEFAULT_MAX_INPUT_TOKENS. The
 * values are deliberately below each model's advertised maximum to leave room
 * for the completion and for our own token estimate being approximate.
 */
const MODEL_CONTEXT_RULES: readonly ModelContextRule[] = [
  // Gemini exposes a 1M window; matches both the native and the OpenRouter naming.
  { pattern: /(^|\/)gemini-/, maxInputTokens: 900_000, imageTokens: 1_300 },
  // Claude 4.x family: 200k window.
  { pattern: /(^|\/)claude-(sonnet|haiku|opus)-4/, maxInputTokens: 180_000 },
  // GPT-4.1 and GPT-5 families: 1M and 400k windows respectively.
  { pattern: /(^|\/)gpt-4\.1/, maxInputTokens: 900_000 },
  { pattern: /(^|\/)gpt-5/, maxInputTokens: 360_000 },
  // Grok 4: 256k window.
  { pattern: /(^|\/)grok-4/, maxInputTokens: 230_000 },
];

/** Providers whose default window is smaller than DEFAULT_MAX_INPUT_TOKENS. */
const PROVIDER_DEFAULTS: Partial<Record<ProviderTypeEnum, number>> = {
  // Mirrors the numCtx used when building the Ollama chat model.
  [ProviderTypeEnum.Ollama]: 64_000,
};

/**
 * Resolve the input-token budget for a model.
 *
 * @param provider - Provider id from the agent model config. Custom Azure ids
 *   such as `azure_openai_2` are accepted and fall back to the default.
 * @param modelName - Model name as configured, e.g. `google/gemini-3.6-flash`.
 * @returns The maximum number of input tokens to keep in history.
 */
export function resolveMaxInputTokens(provider: string, modelName: string): number {
  const normalized = modelName.toLowerCase();

  for (const rule of MODEL_CONTEXT_RULES) {
    if (rule.pattern.test(normalized)) {
      return rule.maxInputTokens;
    }
  }

  return PROVIDER_DEFAULTS[provider as ProviderTypeEnum] ?? DEFAULT_MAX_INPUT_TOKENS;
}

/**
 * Resolve the per-image token estimate for a model.
 *
 * The estimate is used both to budget history and to decide which images to
 * drop first when trimming, so it only needs to be the right order of magnitude.
 *
 * @param modelName - Model name as configured.
 * @returns Estimated tokens consumed by a single image.
 */
export function resolveImageTokens(modelName: string): number {
  const normalized = modelName.toLowerCase();

  for (const rule of MODEL_CONTEXT_RULES) {
    if (rule.pattern.test(normalized) && rule.imageTokens !== undefined) {
      return rule.imageTokens;
    }
  }

  return DEFAULT_IMAGE_TOKENS;
}
