#!/usr/bin/env node

import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { mailDispatchBinding0064PostgresCiExtension } from "./mail-dispatch-binding-0064-ci-contract.mjs";
import {
  backupStatusMailAuthority0065CiExtension,
} from "./backup-status-mail-authority-0065-ci-contract.mjs";
import {
  mailProviderCorrelation0066PostgresCiExtension,
} from "./mail-provider-correlation-0066-ci-contract.mjs";
import {
  projectHistoricalPostgresCiProjection,
} from "./mail-guarded-delivery-0069-ci-contract.mjs";
import * as postgresCiProjectionModule from "./mail-retention-redaction-0063-ci-contract.mjs";
import {
  outwardFailureCode,
} from "./mail-retention-redaction-0063.integration.mjs";

const { mailRetentionRedaction0063CiContract } = postgresCiProjectionModule;

const read = (relativePath) =>
  readFileSync(new URL(`../../${relativePath}`, import.meta.url), "utf8");

const packageManifest = JSON.parse(read("package.json"));
const workflow = read(".github/workflows/ci.yml");
const productionCompose = read("compose.yaml");
const restoreCompose = read("infra/restore/restore-drill.compose.yaml");
const releaseScript = read("infra/ops/release-production.sh");
const restoreScript = read("scripts/backup/restore-drill-isolated.sh");
const journal = JSON.parse(read("drizzle/meta/_journal.json"));
const migrationNames = readdirSync(
  new URL("../../drizzle", import.meta.url),
).filter((name) => /^\d{4}_.+\.sql$/u.test(name));
const migration0063 = read(
  "drizzle/0063_mail_outbox_redaction_fence_release.sql",
);
const integrationHarness = read(
  "infra/tests/mail-retention-redaction-0063.integration.mjs",
);
const scripts = packageManifest.scripts;
const staticOnly = process.argv.includes("--static-only");

assert.equal(
  outwardFailureCode(new Error("bounded_phase_timeout")),
  "bounded_phase_timeout",
);
assert.equal(
  outwardFailureCode(Object.assign(
    new Error("database role boundary verification failed: secret"),
    { name: "DatabaseRoleBoundaryError" },
  )),
  "database_role_boundary_error",
);
assert.equal(
  outwardFailureCode(Object.assign(
    new Error(
      "database role boundary verification failed: "
        + "mail-worker-outbox-contract:"
        + "worker_table_direct_acl_exact,worker_column_direct_acl_exact",
    ),
    { name: "DatabaseRoleBoundaryError" },
  )),
  "database_role_boundary_mail_worker_outbox_contract_worker_table_direct_acl_exact_worker_column_direct_acl_exact",
);
assert.equal(
  outwardFailureCode(Object.assign(
    new Error("unsafe SQL detail"),
    { code: "42501" },
  )),
  "postgres_sqlstate_42501",
);
assert.equal(
  outwardFailureCode(new Error(
    "database role bootstrap invariant verification failed [default-acl-rows: hostile_detail]",
  )),
  "database_role_bootstrap_default_acl_rows",
);
assert.equal(
  outwardFailureCode(new Error(
    "database role bootstrap invariant verification failed [default-acl-rows: postgresql://user:secret@host/database]",
  )),
  "database_role_bootstrap_default_acl_rows",
);
assert.equal(
  outwardFailureCode(Object.assign(
    new Error("database bootstrap cleanup timed out during pool shutdown"),
    { name: "DatabaseBootstrapCleanupTimeoutError" },
  )),
  "database_bootstrap_cleanup_timeout",
);
assert.equal(
  outwardFailureCode(new Error(
    "database bootstrap authority verification failed",
  )),
  "database_bootstrap_authority_verification_failed",
);
assert.equal(
  outwardFailureCode(new Error("postgresql://user:secret@host/database")),
  "unexpected_failure",
);

assert.equal(
  typeof postgresCiProjectionModule.definePostgresCiProjectionExtension,
  "function",
  "the shared PostgreSQL CI contract must expose an extension definition API",
);
assert.equal(
  typeof postgresCiProjectionModule.composeCanonicalPostgresCiProjectionContract,
  "function",
  "the shared PostgreSQL CI contract must expose a canonical composition API",
);

assert.equal(
  typeof postgresCiProjectionModule.assertPostgresCiProjectionContract,
  "function",
  "the shared PostgreSQL CI contract must expose one canonical projection assertion",
);

for (const unauthorizedTimeout of [21, 34, 35]) {
  assert.throws(
    () =>
      postgresCiProjectionModule.definePostgresCiProjectionExtension({
        id: `self-test-non-restore-timeout-${unauthorizedTimeout}`,
        registrationScripts: [
          `test:self-test-non-restore-timeout-${unauthorizedTimeout}:registration`,
        ],
        minimumTimeoutMinutes: unauthorizedTimeout,
      }),
    /only the dedicated restore extension may raise the PostgreSQL CI timeout/u,
    `a normal extension cannot raise the timeout to ${unauthorizedTimeout}`,
  );
}

const selfTest0064Extension =
  postgresCiProjectionModule.definePostgresCiProjectionExtension({
    id: "self-test-0064",
    registrationScripts: ["test:self-test-0064:registration"],
    productionPg17Scripts: ["test:self-test-0064"],
    targetedPg18Scripts: ["test:self-test-0064"],
  });
const selfTest0065Extension =
  postgresCiProjectionModule.definePostgresCiProjectionExtension({
    id: "self-test-0065",
    registrationScripts: ["test:self-test-0065:registration"],
    productionPg17Scripts: ["test:self-test-0065"],
    targetedPg18Scripts: ["test:self-test-0065"],
  });
const selfTestRestoreExtension =
  postgresCiProjectionModule.definePostgresCiProjectionExtension({
    id: "self-test-restore",
    kind: "restore",
    registrationScripts: ["test:self-test-restore:registration"],
    productionPg17Scripts: ["test:self-test-restore"],
    targetedPg18Scripts: ["test:self-test-restore"],
    minimumTimeoutMinutes: 35,
  });
const composedSelfTestContract =
  postgresCiProjectionModule.composeCanonicalPostgresCiProjectionContract(
    selfTest0064Extension,
    selfTest0065Extension,
    selfTestRestoreExtension,
  );
const composedSelfTestContractThrough0066 =
  postgresCiProjectionModule.composeCanonicalPostgresCiProjectionContract(
    mailDispatchBinding0064PostgresCiExtension,
    backupStatusMailAuthority0065CiExtension,
    mailProviderCorrelation0066PostgresCiExtension,
    selfTest0064Extension,
    selfTest0065Extension,
    selfTestRestoreExtension,
  );
for (const key of [
  "registrationScripts",
  "productionPg17Scripts",
  "targetedPg18Scripts",
]) {
  assert.deepEqual(
    composedSelfTestContract[key].slice(
      0,
      postgresCiProjectionModule.canonicalPostgresCiProjectionContract[key]
        .length,
    ),
    postgresCiProjectionModule.canonicalPostgresCiProjectionContract[key],
    `0064, 0065, and restore extensions must preserve canonical ${key}`,
  );
}
assert.equal(
  composedSelfTestContract.registrationScripts.at(-1),
  "test:self-test-restore:registration",
);
assert.equal(
  composedSelfTestContract.timeoutMinutes,
  35,
  "the restore extension must raise the single composed timeout to exactly 35 minutes",
);
assert.throws(
  () => composedSelfTestContract.registrationScripts.push("test:mutation"),
  TypeError,
  "composed contract collections must be immutable",
);
assert.throws(
  () =>
    postgresCiProjectionModule.composeCanonicalPostgresCiProjectionContract(
      selfTest0064Extension,
      selfTest0064Extension,
    ),
  /duplicate PostgreSQL CI extension id/u,
  "an extension cannot silently replace or duplicate a prior gate set",
);

const {
  registrationScript,
  harnessScript,
  registrationCommand,
  harnessCommand,
} = mailRetentionRedaction0063CiContract;

if (!staticOnly) {
  assert.equal(
    scripts[registrationScript],
    registrationCommand,
    "package.json must expose the 0063 registration guard",
  );
  assert.equal(
    scripts[harnessScript],
    harnessCommand,
    "package.json must expose the real 0063 PostgreSQL harness",
  );
  assert.equal(
    scripts.check
      .split(" && ")
      .filter((command) => command === `npm run ${registrationScript}`).length,
    1,
    "npm run check must execute the 0063 registration guard exactly once",
  );
}

const through0063 = migrationNames
  .filter((name) => Number.parseInt(name.slice(0, 4), 10) <= 63)
  .sort();
assert.equal(through0063.length, 64);
through0063.forEach((name, expectedIndex) => {
  assert.equal(
    Number.parseInt(name.slice(0, 4), 10),
    expectedIndex,
    `migration sequence is not contiguous at ${name}`,
  );
});
assert.deepEqual(
  through0063.filter((name) => name.startsWith("0062_")),
  ["0062_mail_outbox_retention_redaction.sql"],
);
assert.deepEqual(
  through0063.filter((name) => name.startsWith("0063_")),
  ["0063_mail_outbox_redaction_fence_release.sql"],
);

const journalThrough0063 = journal.entries
  .filter((entry) => entry.idx <= 63)
  .sort((left, right) => left.idx - right.idx);
assert.equal(journalThrough0063.length, 64);
journalThrough0063.forEach((entry, expectedIndex) => {
  assert.equal(entry.idx, expectedIndex);
  assert.equal(
    `${entry.tag}.sql`,
    through0063[expectedIndex],
    `journal tag does not name migration ${through0063[expectedIndex]}`,
  );
});
const entry0062 = journal.entries.filter((entry) => entry.idx === 62);
const entry0063 = journal.entries.filter((entry) => entry.idx === 63);
assert.deepEqual(
  entry0062.map((entry) => entry.tag),
  ["0062_mail_outbox_retention_redaction"],
);
assert.deepEqual(
  entry0063.map((entry) => entry.tag),
  ["0063_mail_outbox_redaction_fence_release"],
);
assert.doesNotMatch(
  migration0063,
  /statement-breakpoint(?:ALTER|CREATE|DROP|GRANT|REVOKE)/u,
  "every 0063 statement breakpoint must be followed by a real newline",
);
assert.match(
  migration0063,
  /RETURNS TABLE\("disposition" text, "eligible" bigint, "transitioned" bigint\)/u,
);
assert.match(migration0063, /"batch_limit" integer/u);
assert.match(migration0063, /report_only boolean := batch_limit = 0/u);
const reportOnlyBranch =
  migration0063.match(
    /IF report_only THEN([\s\S]*?)\n\s*RETURN;\n\s*END IF;/u,
  )?.[1] ?? "";
assert.ok(reportOnlyBranch, "0063 must retain an explicit report-only branch");
assert.doesNotMatch(
  reportOnlyBranch,
  /\b(?:UPDATE|DELETE|INSERT|FOR UPDATE|FOR NO KEY UPDATE)\b/iu,
  "batch_limit=0 must not mutate or acquire row locks",
);
assert.match(migration0063, /'eligible_system'/u);
for (const template of [
  "access-request-admin",
  "invitation",
  "access-rejected",
]) {
  assert.match(migration0063, new RegExp(`'${template}'`, "u"));
}
for (const envelopeKey of [
  "_mailOperationId",
  "_mailRecipient",
  "_mailProducer",
  "_mailSourceId",
]) {
  assert.match(migration0063, new RegExp(`'${envelopeKey}'`, "u"));
}
for (const fence of [
  "candidate.claim_token IS NULL",
  "candidate.claim_owner IS NULL",
  "candidate.lease_expires_at IS NULL",
]) {
  assert.match(migration0063, new RegExp(fence.replace(".", "\\."), "u"));
}
assert.match(
  migration0063,
  /SECURITY DEFINER[\s\S]*SET search_path = pg_catalog/u,
);
assert.match(
  migration0063,
  /GRANT EXECUTE ON FUNCTION[\s\S]*TO learncoding_ops/u,
);
for (const requiredLiveProof of [
  "createFrameworkMigrationSlice(temporaryRoot, 62)",
  "createFrameworkMigrationSlice(temporaryRoot, 63)",
  "createFrameworkMigrationSlice(temporaryRoot, 64)",
  "mail_retention_hostile_default",
  "mail_retention_hostile_grantor",
  "mail_retention_hostile_leaf",
  "to mail_retention_hostile_default with grant option",
  "set role mail_retention_hostile_default",
  "to mail_retention_hostile_grantor with grant option",
  "set role mail_retention_hostile_grantor",
  "assertHostilePre0063CatalogState(port, database)",
  "assertCatalogContract(port, database)",
  "assertHostileFunctionAclsRemoved(port, database)",
  "removeHostileCatalogRoles(port, database)",
  "observed_body_sha256",
  "observed_definition_sha256",
  "expanded.grantor",
  "mail_retention_0063=hostile_acl_convergence:pass",
]) {
  assert.ok(
    integrationHarness.includes(requiredLiveProof),
    `0063 live harness is missing hostile-catalog proof: ${requiredLiveProof}`,
  );
}
const liveRoleBootstrapStart = integrationHarness.indexOf(
  "async function runLiveRoleBootstrap(port, database)",
);
const migrationFrameworkStart = integrationHarness.indexOf(
  "async function applyMigrationsWithFramework(port, database, migrationsFolder)",
);
assert.ok(liveRoleBootstrapStart >= 0);
assert.ok(migrationFrameworkStart > liveRoleBootstrapStart);
assert.match(
  integrationHarness.slice(liveRoleBootstrapStart, migrationFrameworkStart),
  /databaseBackupReporterUrl:\s*roleUrl\(\s*"learncoding_backup_reporter",\s*"r"\.repeat\(48\)\)/u,
);
const rawCatalogAssertion = integrationHarness.indexOf(
  "assertHostileFunctionAclsRemoved(port, database)",
);
const postMigrationBootstrap = integrationHarness.indexOf(
  "await runLiveRoleBootstrap(port, database)",
  rawCatalogAssertion,
);
const latestPhaseMigration = integrationHarness.indexOf(
  "frameworkMigrationDirectoryThrough0064",
  postMigrationBootstrap,
);
assert.ok(rawCatalogAssertion >= 0);
assert.ok(postMigrationBootstrap > rawCatalogAssertion);
assert.ok(latestPhaseMigration > postMigrationBootstrap);
// The historical phase-0064 catalog boundary is owned by
// test:mail-dispatch-binding-0064; the 0063 harness must not re-run it.
assert.doesNotMatch(integrationHarness, /runHistoricalPhase0064CatalogVerifier/u);

const boundaryVerifierCommand =
  'command: ["node", "/app/scripts/verify-database-role-boundaries.mjs", "--require-application-objects"]';
for (const [label, compose] of [
  ["production", productionCompose],
  ["restore", restoreCompose],
]) {
  const service =
    compose.match(
      /^  database-boundary-verifier:\n([\s\S]*?)(?=^  [a-z][a-z0-9-]*:\n|(?![\s\S]))/mu,
    )?.[0] ?? "";
  assert.ok(service, `${label} boundary-verifier service is missing`);
  assert.ok(
    service.includes(boundaryVerifierCommand),
    `${label} boundary-verifier must use the application-object CLI gate`,
  );
}
assert.match(
  releaseScript,
  /^run_one_shot database-boundary-verifier$/mu,
  "release must stop at the production application-object verifier",
);
assert.match(
  restoreScript,
  /^restore_one_shot database-boundary-verifier$/mu,
  "restore must stop at the production application-object verifier",
);

if (!staticOnly) {
  const currentPostgresJob =
    postgresCiProjectionModule.extractPostgresCiProjection(workflow);
  const postgresJob =
    projectHistoricalPostgresCiProjection(currentPostgresJob);
  const { dockerPg17PullLine, dockerPg17IntegrationLine } =
    postgresCiProjectionModule.projectPostgresCiProjectionContract();
  const replaceProjectionExactly = (projection, before, after) => {
    assert.equal(
      projection.split(before).length,
      2,
      `self-test mutation anchor must be unique: ${before}`,
    );
    return projection.replace(before, after);
  };
  const assertHistoricalProjection = (projection) =>
    postgresCiProjectionModule.assertPostgresCiProjectionContract(
      projection,
      postgresCiProjectionModule.canonicalPostgresCiProjectionContract,
      { allowReviewedSuffix: true },
    );
  assert.doesNotThrow(
    () => assertHistoricalProjection(postgresJob),
    "the historical 0063 contract must accept an ordered reviewed suffix",
  );
  const replaceWorkflowExactly = (before, after) => {
    assert.equal(
      workflow.split(before).length,
      2,
      `self-test workflow anchor must be unique: ${before}`,
    );
    return workflow.replace(before, after);
  };
  const pg17SelectorStep = [
    "      - run: POSTGRES_17_BIN=/usr/lib/postgresql/17/bin npm run test:mail-retention-redaction-0063",
    "        if: matrix.postgres == 'pg17'",
  ].join("\n");
  for (const [label, mutatedWorkflow, expectedMessage] of [
    [
      "a PostgreSQL 17 harness cannot run on the PostgreSQL 18 leg",
      replaceWorkflowExactly(
        pg17SelectorStep,
        pg17SelectorStep.replace("'pg17'", "'pg18'"),
      ),
      /must run only on its own major's matrix leg/u,
    ],
    [
      "a PostgreSQL harness cannot run on every matrix leg",
      replaceWorkflowExactly(
        pg17SelectorStep,
        pg17SelectorStep.split("\n")[0],
      ),
      /must run only on its own major's matrix leg/u,
    ],
    [
      "a free-standing step condition cannot be added",
      replaceWorkflowExactly(
        "      - run: npm ci\n      - name: Install PostgreSQL ${{ matrix.postgres }}",
        "      - run: npm ci\n        if: matrix.postgres == 'pg18'\n      - name: Install PostgreSQL ${{ matrix.postgres }}",
      ),
      /step conditions must directly follow their PostgreSQL runtime step/u,
    ],
    [
      "the matrix legs keep their reviewed package pins",
      replaceWorkflowExactly(
        "            packages: postgresql-18=18.6-1.pgdg24.04+2 postgresql-client-18=18.6-1.pgdg24.04+2",
        "            packages: postgresql-18 postgresql-client-18",
      ),
      /one pinned leg per major/u,
    ],
    [
      "the matrix cannot fail fast",
      replaceWorkflowExactly(
        "      fail-fast: false\n      matrix:\n        include:\n          - postgres: pg17",
        "      fail-fast: true\n      matrix:\n        include:\n          - postgres: pg17",
      ),
      /one pinned leg per major/u,
    ],
    [
      "the matrix install cannot be removed",
      replaceWorkflowExactly(
        "          sudo apt-get install --yes --no-install-recommends ${{ matrix.packages }}\n",
        "",
      ),
      /install its matrix leg's packages exactly once/u,
    ],
    [
      "postgres-integration keeps its reviewed header",
      replaceWorkflowExactly(
        "  postgres-integration:\n    runs-on: ubuntu-24.04\n    timeout-minutes: 20\n",
        "  postgres-integration:\n    runs-on: ubuntu-24.04\n    timeout-minutes: 20\n    continue-on-error: true\n",
      ),
      /postgres-integration must keep the reviewed runner, timeout and database gate/u,
    ],
  ]) {
    assert.throws(
      () => postgresCiProjectionModule.extractPostgresCiProjection(mutatedWorkflow),
      expectedMessage,
      label,
    );
  }

  const expectProjectionRejected = (label, projection, expectedMessage) => {
    assert.throws(
      () => assertHistoricalProjection(projection),
      expectedMessage,
      label,
    );
  };

  const registration0063Line =
    "      - run: npm run test:mail-retention-redaction-0063:registration";
  const registration0066Line =
    "      - run: npm run test:mail-provider-correlation-0066:registration";
  const registration0067Line =
    "      - run: npm run test:mail-durable-replay-0067:registration";
  expectProjectionRejected(
    "an older migration cannot be inserted after the historical prefix",
    replaceProjectionExactly(
      postgresJob,
      registration0063Line,
      [
        registration0063Line,
        "      - run: npm run test:hostile-mail-authority-0062:registration",
      ].join("\n"),
    ),
    /suffix migrations must be strictly later and ordered/u,
  );
  expectProjectionRejected(
    "reviewed suffix registrations cannot be reordered",
    replaceProjectionExactly(
      postgresJob,
      [registration0066Line, registration0067Line].join("\n"),
      [registration0067Line, registration0066Line].join("\n"),
    ),
    /suffix migrations must be strictly later and ordered/u,
  );
  expectProjectionRejected(
    "the historical registration command must remain exact-once",
    replaceProjectionExactly(
      postgresJob,
      registration0063Line,
      [registration0063Line, registration0063Line].join("\n"),
    ),
    /scripts must not be duplicated/u,
  );

  expectProjectionRejected(
    "the PostgreSQL timeout is one canonical policy",
    replaceProjectionExactly(
      postgresJob,
      "    timeout-minutes: 20",
      "    timeout-minutes: 21",
    ),
    /timeout-minutes/u,
  );
  expectProjectionRejected(
    "integration files cannot run in the PostgreSQL migration jobs",
    replaceProjectionExactly(
      postgresJob,
      `${dockerPg17PullLine}\n`,
      `      - run: npm run test:integration -- integration/example.integration.test.ts\n${dockerPg17PullLine}\n`,
    ),
    /integration files must run only in the integration shard and mail-race jobs/u,
  );
  expectProjectionRejected(
    "the pinned Docker PostgreSQL 17 pull cannot be removed",
    replaceProjectionExactly(postgresJob, `${dockerPg17PullLine}\n`, ""),
    /pinned Docker PostgreSQL 17 integration image must appear exactly once/u,
  );
  expectProjectionRejected(
    "the Docker PostgreSQL 17 pull must precede its least-privilege gate",
    replaceProjectionExactly(
      replaceProjectionExactly(
        postgresJob,
        `${dockerPg17PullLine}\n`,
        "",
      ),
      `${dockerPg17IntegrationLine}\n`,
      `${dockerPg17IntegrationLine}\n${dockerPg17PullLine}\n`,
    ),
    /Docker PostgreSQL 17 pull must precede its integration gate/u,
  );
  expectProjectionRejected(
    "PostgreSQL 16 cannot re-enter the matrix",
    `${postgresJob}      - run: POSTGRES_16_BIN=/usr/lib/postgresql/16/bin npm run test:future-mail-gate\n`,
    /PostgreSQL 16/u,
  );
  expectProjectionRejected(
    "an arbitrary PostgreSQL 16 Docker image invocation cannot re-enter the matrix",
    `${postgresJob}      - run: docker run --rm postgres:16-bookworm\n`,
    /PostgreSQL 16/u,
  );
  for (const bypassingPg16Image of ["postgres:16rc1", "postgres:16_rc1"]) {
    expectProjectionRejected(
      `${bypassingPg16Image} cannot bypass the PostgreSQL 16 image-major guard`,
      `${postgresJob}      - run: docker run --rm ${bypassingPg16Image}\n`,
      /PostgreSQL 16/u,
    );
  }
  for (const differentMajorImage of ["postgres:160-bookworm", "postgres:161"]) {
    assert.doesNotThrow(
      () =>
        assertHistoricalProjection(
          `${postgresJob}      - run: docker run --rm ${differentMajorImage}\n`,
        ),
      `${differentMajorImage} must not be mistaken for PostgreSQL 16`,
    );
  }
  expectProjectionRejected(
    "the pinned Docker integration cannot regress from PostgreSQL 17 to 16",
    replaceProjectionExactly(
      postgresJob,
      "docker pull postgres:17-bookworm@sha256:4f736ae292687621d4dbe0d499ffd024a36bd2ee7d8ca6f2ccd4c800f047b394",
      "docker pull postgres:16-bookworm@sha256:4f736ae292687621d4dbe0d499ffd024a36bd2ee7d8ca6f2ccd4c800f047b394",
    ),
    /pinned Docker PostgreSQL 17 integration image/u,
  );
  expectProjectionRejected(
    "the pinned Docker pull must precede its PostgreSQL 17 integration gate",
    replaceProjectionExactly(
      postgresJob,
      [
        "      - run: docker pull postgres:17-bookworm@sha256:4f736ae292687621d4dbe0d499ffd024a36bd2ee7d8ca6f2ccd4c800f047b394",
        "      - run: docker pull node:22.23.3-alpine3.23@sha256:489418a947387da1c5b4c0c5749c963da56ecaac0ced1da74c67db60e42f2b3a",
        "      - run: CODESTEAD_DISPOSABLE_HOST=1 bash infra/tests/database-least-privilege-integration.sh",
      ].join("\n"),
      [
        "      - run: docker pull node:22.23.3-alpine3.23@sha256:489418a947387da1c5b4c0c5749c963da56ecaac0ced1da74c67db60e42f2b3a",
        "      - run: CODESTEAD_DISPOSABLE_HOST=1 bash infra/tests/database-least-privilege-integration.sh",
        "      - run: docker pull postgres:17-bookworm@sha256:4f736ae292687621d4dbe0d499ffd024a36bd2ee7d8ca6f2ccd4c800f047b394",
      ].join("\n"),
    ),
    /Docker PostgreSQL 17 pull must precede its integration gate/u,
  );
  expectProjectionRejected(
    "runtime environment and binary majors cannot diverge",
    replaceProjectionExactly(
      postgresJob,
      "POSTGRES_18_BIN=/usr/lib/postgresql/18/bin npm run test:mail-delivery-scope-0059",
      "POSTGRES_18_BIN=/usr/lib/postgresql/17/bin npm run test:mail-delivery-scope-0059",
    ),
    /runtime major/u,
  );
  expectProjectionRejected(
    "production PostgreSQL 17 must run before targeted PostgreSQL 18",
    (() => {
      const firstProductionLine =
        "      - run: POSTGRES_17_BIN=/usr/lib/postgresql/17/bin npm run test:mail-retention-redaction-0063";
      const firstTargetedLine =
        "      - run: POSTGRES_18_BIN=/usr/lib/postgresql/18/bin npm run test:mail-delivery-scope-0059";
      const productionStart = postgresJob.indexOf(firstProductionLine);
      const targetedStart = postgresJob.indexOf(firstTargetedLine);
      assert.ok(productionStart >= 0);
      assert.ok(targetedStart > productionStart);
      const productionBlock = postgresJob.slice(
        productionStart,
        targetedStart,
      );
      return replaceProjectionExactly(
        postgresJob,
        `${productionBlock}${firstTargetedLine}`,
        `${firstTargetedLine}\n${productionBlock.trimEnd()}`,
      );
    })(),
    /PostgreSQL 17 harnesses must run before PostgreSQL 18/u,
  );
  expectProjectionRejected(
    "a prior registration gate cannot be removed",
    replaceProjectionExactly(
      postgresJob,
      "      - run: npm run test:mail-delivery-scope-0059:registration\n",
      "",
    ),
    /registration scripts/u,
  );
  expectProjectionRejected(
    "an undeclared registration gate cannot masquerade as evidence",
    replaceProjectionExactly(
      postgresJob,
      dockerPg17PullLine,
      [
        "      - run: npm run test:future-mail-gate:registration",
        dockerPg17PullLine,
      ].join("\n"),
    ),
    /registration scripts/u,
  );
  expectProjectionRejected(
    "a prior targeted PostgreSQL 18 harness cannot be removed",
    replaceProjectionExactly(
      postgresJob,
      "      - run: POSTGRES_18_BIN=/usr/lib/postgresql/18/bin npm run test:mail-payload-immutability-0060\n",
      "",
    ),
    /PostgreSQL 18 scripts/u,
  );

  const exactProjectionThrough0066 = postgresJob
    .split(/\r?\n/u)
    .filter((line) => {
      const script = line.match(
        /\bnpm run (test:[a-z0-9][a-z0-9:-]*)$/u,
      )?.[1];
      const versionText = script?.match(/-(\d{4})(?::|$)/u)?.[1];
      return (
        versionText === undefined ||
        Number.parseInt(versionText, 10) <= 66
      );
    })
    .join("\n");
  const extendedProjection = replaceProjectionExactly(
    replaceProjectionExactly(
      replaceProjectionExactly(
        replaceProjectionExactly(
          exactProjectionThrough0066,
          "    timeout-minutes: 20",
          "    timeout-minutes: 35",
        ),
        dockerPg17PullLine,
        [
          "      - run: npm run test:self-test-0064:registration",
          "      - run: npm run test:self-test-0065:registration",
          "      - run: npm run test:self-test-restore:registration",
          dockerPg17PullLine,
        ].join("\n"),
      ),
      "      - run: POSTGRES_18_BIN=/usr/lib/postgresql/18/bin npm run test:mail-delivery-scope-0059",
      [
        "      - run: POSTGRES_17_BIN=/usr/lib/postgresql/17/bin npm run test:self-test-0064",
        "      - run: POSTGRES_17_BIN=/usr/lib/postgresql/17/bin npm run test:self-test-0065",
        "      - run: POSTGRES_17_BIN=/usr/lib/postgresql/17/bin npm run test:self-test-restore",
        "      - run: POSTGRES_18_BIN=/usr/lib/postgresql/18/bin npm run test:mail-delivery-scope-0059",
      ].join("\n"),
    ),
    "      - run: POSTGRES_18_BIN=/usr/lib/postgresql/18/bin npm run test:mail-provider-correlation-0066:pg18",
    [
      "      - run: POSTGRES_18_BIN=/usr/lib/postgresql/18/bin npm run test:mail-provider-correlation-0066:pg18",
      "      - run: POSTGRES_18_BIN=/usr/lib/postgresql/18/bin npm run test:self-test-0064",
      "      - run: POSTGRES_18_BIN=/usr/lib/postgresql/18/bin npm run test:self-test-0065",
      "      - run: POSTGRES_18_BIN=/usr/lib/postgresql/18/bin npm run test:self-test-restore",
    ].join("\n"),
  );
  assert.doesNotThrow(
    () =>
      postgresCiProjectionModule.assertPostgresCiProjectionContract(
        extendedProjection,
        composedSelfTestContractThrough0066,
      ),
    "0064, 0065, and restore must compose without replacing prior gates",
  );
  assert.throws(
    () =>
      postgresCiProjectionModule.assertPostgresCiProjectionContract(
        replaceProjectionExactly(
          extendedProjection,
          "      - run: npm run test:mail-delivery-scope-0059:registration\n",
          "",
        ),
        composedSelfTestContractThrough0066,
      ),
    /registration scripts/u,
    "an extension cannot make a prior registration optional",
  );
}

console.log(
  staticOnly
    ? "mail-retention-redaction-0063-static-tests-ok"
    : "mail-retention-redaction-0063-registration-tests-ok",
);
