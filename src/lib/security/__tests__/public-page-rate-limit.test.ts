import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
const mocks = vi.hoisted(() => ({ limiter: vi.fn() }));
vi.mock("@/lib/security/rate-limit", () => ({ withRateLimit: mocks.limiter, rateLimitIp: () => "192.0.2.1" }));
import { proxy } from "@/proxy";
describe("request limiter of the pages that anyone can open", () => {
  beforeEach(() => { vi.clearAllMocks(); });
  it.each([
    ["certificate_verify_ip", `/verify/${"a".repeat(32)}`],
    ["certificate_verify_ip", "/verify/invalid"],
    ["public_portfolio_ip", "/p/ada-lovelace"],
    ["public_portfolio_ip", "/p/ada-lovelace?_rsc=1"],
  ])("applies %s before looking up %s", async (policy, path) => {
    mocks.limiter.mockResolvedValue(new Response(null, { status: 429, headers: { "Retry-After": "60" } }));
    const result = await proxy(new NextRequest(`https://learn.test${path}`));
    expect(result.status).toBe(429);
    expect(result.headers.get("Retry-After")).toBe("60");
    expect(mocks.limiter).toHaveBeenCalledExactlyOnceWith({ policy, identity: { kind: "ip", value: "192.0.2.1" } }, expect.any(Function));
  });
  it.each(["/", "/portfolio", "/practice", "/api/portfolio"])("leaves %s alone", async (path) => {
    await proxy(new NextRequest(`https://learn.test${path}`));
    expect(mocks.limiter).not.toHaveBeenCalled();
  });
});
