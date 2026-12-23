import { readFile } from "node:fs/promises";
import path from "node:path";

import { describe, expect, it, vi } from "vitest";

import { RouteHandlerFailures } from "./route-handler-failures";

function fakeRoute() {
  return { abort: vi.fn(async (_errorCode?: string) => undefined) };
}

describe("RouteHandlerFailures", () => {
  it("aborts the request, records the error and reports it to the caller", async () => {
    const failures = new RouteHandlerFailures();
    const onError = vi.fn();
    const route = fakeRoute();
    const error = new Error("Local-only draft retry changed request ID.");
    await failures.guard(async () => { throw error; }, onError)(route);
    expect(route.abort).toHaveBeenCalledWith("failed");
    expect(onError).toHaveBeenCalledWith(error);
    expect(() => failures.throwIfAny()).toThrow(error);
  });

  it("does not throw when the request was already handled before the failure", async () => {
    const failures = new RouteHandlerFailures();
    const route = { abort: vi.fn(async () => { throw new Error("Route is already handled!"); }) };
    const error = new Error("late assertion");
    await expect(failures.guard(async () => { throw error; })(route)).resolves.toBeUndefined();
    expect(() => failures.throwIfAny()).toThrow(error);
  });

  it("passes through a handler that succeeds", async () => {
    const failures = new RouteHandlerFailures();
    const route = fakeRoute();
    const handler = vi.fn(async () => undefined);
    await failures.guard(handler)(route);
    expect(handler).toHaveBeenCalledWith(route);
    expect(route.abort).not.toHaveBeenCalled();
    expect(() => failures.throwIfAny()).not.toThrow();
  });
});

describe("authenticated learn runtime local-only routes", () => {
  it("guard every local-only route handler and surface their failures", async () => {
    const source = await readFile(path.resolve(process.cwd(), "scripts/verify-authenticated-learn-runtime.ts"), "utf8");
    const purge = source.slice(source.indexOf("async function runSignOutPurge("));
    const routes = purge.match(/await context\.route\([^\n]*\n/gu) ?? [];
    expect(routes).toHaveLength(3);
    for (const route of routes) expect(route).toContain("localOnlyRouteFailures.guard(");
    const end = purge.indexOf("await reopened.unrouteAll(");
    expect(purge.slice(0, end)).toContain("localOnlyRouteFailures.throwIfAny();");
  });
});
