import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { backupOutcome } from "../backup-status";

const migration = readFileSync(join(process.cwd(), "drizzle/0067_mail_outbox_durable_replay_authority.sql"), "utf8");
const written = [...migration.matchAll(/WHEN '(success|failure)' THEN\s+'(The nightly encrypted backup [^']+)'/gu)];

describe("backupOutcome", () => {
  it("knows both texts the database writes into a backup report", () => {
    expect(new Set(written.map((match) => match[1]))).toEqual(new Set(["success", "failure"]));
    for (const [, outcome, summary] of written) {
      expect(backupOutcome(summary!)).toBe(outcome === "success" ? "succeeded" : "failed");
    }
  });

  it("does not call a report without its text a success", () => {
    expect(backupOutcome(null)).toBe("unknown");
    expect(backupOutcome("The nightly encrypted backup completed.")).toBe("unknown");
  });
});
