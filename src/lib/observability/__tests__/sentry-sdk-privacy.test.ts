// @vitest-environment node
import * as Sentry from "@sentry/node";
import { afterEach, describe, expect, it } from "vitest";

import { errorMonitoringOptions } from "../error-monitoring";

/**
 * Runs the real SDK with our options. The other tests only see the option
 * object, so they stay green when a new SDK version renames or ignores one.
 */
function startSdk() {
  const sent: string[] = [];
  const options = errorMonitoringOptions({
    runtime: "nodejs", dsn: "https://key@errors.example.test/3", tracesSampleRate: "1",
  })!;
  const client = Sentry.init({
    ...options,
    defaultIntegrations: false,
    transport: () => ({
      send: async (envelope) => {
        sent.push(JSON.stringify(envelope));
        return { statusCode: 200 };
      },
      flush: async () => true,
    }),
  })!;
  return { client, sent };
}

afterEach(async () => {
  await Sentry.close();
});

describe("the monitoring SDK with our options", () => {
  it("collects no optional data", () => {
    const { client } = startSdk();
    expect(client.getDataCollectionOptions()).toEqual({
      userInfo: false,
      cookies: false,
      httpHeaders: { request: false, response: false },
      httpBodies: [],
      urlQueryParams: false,
      graphQL: { document: false, variables: false },
      genAI: { inputs: false, outputs: false },
      mcp: { inputs: false, outputs: false },
      databaseQueryData: false,
      queues: false,
      stackFrameVariables: false,
      frameContextLines: 0,
    });
  });

  it("sends traces only after the scrubber has rebuilt them", async () => {
    const { client, sent } = startSdk();
    Sentry.setUser({ id: "learner-1", email: "ada@example.com" });
    Sentry.startSpan({ name: "GET /learn", attributes: { "url.query": "token=trace-secret" } }, () => {
      Sentry.startSpan({ name: "child", attributes: { "db.query.parameter.0": "child-secret" } }, () => undefined);
    });
    await client.flush(2_000);
    const output = sent.join("\n");
    expect(output).toContain('"type":"transaction"');
    for (const secret of ["trace-secret", "child-secret", "ada@example.com", "learner-1"]) expect(output).not.toContain(secret);
  });

  it("sends an error without the user or an email address in its text", async () => {
    const { client, sent } = startSdk();
    Sentry.setUser({ id: "learner-1", email: "ada@example.com" });
    Sentry.captureException(new Error("failed for ada@example.com"));
    await client.flush(2_000);
    const output = sent.join("\n");
    expect(output).toContain("failed for [email]");
    for (const secret of ["ada@example.com", "learner-1"]) expect(output).not.toContain(secret);
  });
});
