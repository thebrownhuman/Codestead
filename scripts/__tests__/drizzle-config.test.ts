import { afterEach, describe, expect, it, vi } from "vitest";

async function loadConfig() {
  vi.resetModules();
  return (await import("../../drizzle.config")).default as { dbCredentials: { url: string } };
}

describe("drizzle.config", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("fails loudly instead of falling back to a default database when DATABASE_URL is missing", async () => {
    vi.stubEnv("DATABASE_URL", undefined);
    await expect(loadConfig()).rejects.toThrow(/DATABASE_URL is required/);
  });

  it("treats an empty DATABASE_URL as missing", async () => {
    vi.stubEnv("DATABASE_URL", "   ");
    await expect(loadConfig()).rejects.toThrow(/DATABASE_URL is required/);
  });

  it("uses DATABASE_URL exactly as configured", async () => {
    vi.stubEnv("DATABASE_URL", "postgresql://owner@db.internal:6543/codestead");
    expect((await loadConfig()).dbCredentials.url).toBe("postgresql://owner@db.internal:6543/codestead");
  });
});
