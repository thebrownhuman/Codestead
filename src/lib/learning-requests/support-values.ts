// Plain lists without zod: every page includes the "Contact admin" button, and
// a schema import here would add the whole library to every page.
export const supportKinds = ["support-ai", "support-other"] as const;
export function isSupportKind(kind: string) { return supportKinds.some((value) => value === kind); }

export const supportProviders = ["google", "openai", "anthropic", "openrouter", "deepseek", "nvidia_nim", "custom_openai_compatible"] as const;
export type SupportProvider = (typeof supportProviders)[number];
export function toSupportProvider(value: unknown): SupportProvider | undefined {
  return supportProviders.find((provider) => provider === value);
}

// Codes are closed-world symbols, never provider response text.
export const supportErrorCodes = [
  "AUTHENTICATION", "MODEL_NOT_FOUND", "BAD_REQUEST", "RATE_LIMIT", "TIMEOUT",
  "UNAVAILABLE", "BAD_RESPONSE", "POLICY", "VALIDATION_INCOMPLETE",
  "CREDENTIAL_VALIDATION_UNAVAILABLE", "AI_PROVIDER_UNAVAILABLE", "AI_UNAVAILABLE",
] as const;
export type SupportErrorCode = (typeof supportErrorCodes)[number];
export function toSupportErrorCode(value: unknown): SupportErrorCode | undefined {
  return supportErrorCodes.find((code) => code === value);
}
