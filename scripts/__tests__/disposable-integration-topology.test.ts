import { describe, expect, it, vi } from "vitest";

import integrationJournal from "../../drizzle/meta/_journal.json";
import {
  migrationJournalEntryCount,
  parseDisposableIntegrationTopologyMode,
  runDisposableIntegrationReleaseCycles,
} from "../lib/disposable-integration-topology";

type TopologyFingerprint = Readonly<{
  fingerprint: string;
  journal_count: number;
}>;

const fullTrace = [
  "roles", "boundary:false", "migrate", "roles", "boundary:true", "topology",
  "roles", "boundary:false", "migrate", "roles", "boundary:true", "topology",
] as const;

describe("disposable integration release topology", () => {
  it("derives the expected migration count from the checked-in journal", () => {
    expect(migrationJournalEntryCount(integrationJournal))
      .toBe(integrationJournal.entries.length);
  });

  it("runs real-boundary hooks around migration in each of two release cycles", async () => {
    const trace: string[] = [];
    const phases: string[] = [];
    const verifyTopology = vi.fn(async (): Promise<TopologyFingerprint> => ({
      fingerprint: "stable-topology",
      journal_count: 71,
    }));
    const result = await runDisposableIntegrationReleaseCycles({
      expectedJournalCount: 71,
      reconcileRoles: async () => { trace.push("roles"); },
      verifyRoleBoundaries: async (requireApplicationObjects) => {
        trace.push(`boundary:${String(requireApplicationObjects)}`);
      },
      migrate: async () => { trace.push("migrate"); },
      verifyTopology: async () => {
        trace.push("topology");
        return verifyTopology();
      },
      onPhase: (phase) => phases.push(phase),
    });

    expect(trace).toEqual(fullTrace);
    expect(phases).toEqual([
      "initial-bootstrap",
      "initial-negative-probes",
      "initial-migration",
      "initial-reconciliation",
      "initial-boundary-verifier",
      "initial-verification",
      "replay-bootstrap",
      "replay-negative-probes",
      "replay-migration",
      "replay-reconciliation",
      "replay-boundary-verifier",
      "replay-verification",
    ]);
    expect(verifyTopology).toHaveBeenCalledTimes(2);
    expect(result).toEqual({
      firstCycle: { fingerprint: "stable-topology", journal_count: 71 },
      secondCycle: { fingerprint: "stable-topology", journal_count: 71 },
    });
  });

  it.each([1, 2, 3, 4])(
    "fails closed at boundary call %i with the exact completed prefix",
    async (failingCall) => {
      const trace: string[] = [];
      let boundaryCall = 0;
      await expect(runDisposableIntegrationReleaseCycles({
        expectedJournalCount: 71,
        reconcileRoles: async () => { trace.push("roles"); },
        verifyRoleBoundaries: async (requireApplicationObjects) => {
          trace.push(`boundary:${String(requireApplicationObjects)}`);
          boundaryCall += 1;
          if (boundaryCall === failingCall) {
            throw new Error("synthetic boundary failure");
          }
        },
        migrate: async () => { trace.push("migrate"); },
        verifyTopology: async () => {
          trace.push("topology");
          return { fingerprint: "stable-topology", journal_count: 71 };
        },
      })).rejects.toThrow("synthetic boundary failure");

      expect(trace).toEqual(fullTrace.slice(0, [2, 5, 8, 11][failingCall - 1]));
    },
  );

  it("rejects two stable positive cycles that are shorter than the journal", async () => {
    const verifyTopology = vi.fn(async (): Promise<TopologyFingerprint> => ({
      fingerprint: "stable-but-short",
      journal_count: 70,
    }));

    await expect(runDisposableIntegrationReleaseCycles({
      expectedJournalCount: 71,
      reconcileRoles: async () => undefined,
      verifyRoleBoundaries: async () => undefined,
      migrate: async () => undefined,
      verifyTopology,
    })).rejects.toThrow("migration journal count did not match");

    expect(verifyTopology).toHaveBeenCalledTimes(2);
  });
  it("parses the topology mode and defaults to the full replay proof", () => {
    expect(parseDisposableIntegrationTopologyMode(undefined)).toBe("full");
    expect(parseDisposableIntegrationTopologyMode("full")).toBe("full");
    expect(parseDisposableIntegrationTopologyMode("single")).toBe("single");
    for (const invalid of ["", "Single", "none", "replay", " full"]) {
      expect(() => parseDisposableIntegrationTopologyMode(invalid))
        .toThrow("INTEGRATION_TOPOLOGY must be full or single");
    }
  });

  it("runs one complete release cycle with every probe in single mode", async () => {
    const trace: string[] = [];
    const phases: string[] = [];
    const result = await runDisposableIntegrationReleaseCycles({
      topology: "single",
      expectedJournalCount: 71,
      reconcileRoles: async () => { trace.push("roles"); },
      verifyRoleBoundaries: async (requireApplicationObjects) => {
        trace.push(`boundary:${String(requireApplicationObjects)}`);
      },
      migrate: async () => { trace.push("migrate"); },
      verifyTopology: async () => {
        trace.push("topology");
        return { fingerprint: "stable-topology", journal_count: 71 };
      },
      onPhase: (phase) => phases.push(phase),
    });

    expect(trace).toEqual(fullTrace.slice(0, 6));
    expect(phases).toEqual([
      "initial-bootstrap",
      "initial-negative-probes",
      "initial-migration",
      "initial-reconciliation",
      "initial-boundary-verifier",
      "initial-verification",
    ]);
    expect(result).toEqual({
      firstCycle: { fingerprint: "stable-topology", journal_count: 71 },
    });
  });

  it("rejects a single cycle that is shorter than the journal", async () => {
    await expect(runDisposableIntegrationReleaseCycles({
      topology: "single",
      expectedJournalCount: 71,
      reconcileRoles: async () => undefined,
      verifyRoleBoundaries: async () => undefined,
      migrate: async () => undefined,
      verifyTopology: async () => ({ fingerprint: "short", journal_count: 70 }),
    })).rejects.toThrow("migration journal count did not match");
  });

  it("rejects an unknown topology mode before any release work", async () => {
    const reconcileRoles = vi.fn(async () => undefined);
    await expect(runDisposableIntegrationReleaseCycles({
      topology: "none" as unknown as "full",
      expectedJournalCount: 71,
      reconcileRoles,
      verifyRoleBoundaries: async () => undefined,
      migrate: async () => undefined,
      verifyTopology: async () => ({ fingerprint: "x", journal_count: 71 }),
    })).rejects.toThrow("topology mode is invalid");
    expect(reconcileRoles).not.toHaveBeenCalled();
  });
});
