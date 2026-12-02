import assert from "node:assert/strict";

const postgresCiProjectionExtensionBrand = Symbol(
  "postgres-ci-projection-extension",
);

const postgresCiProjectionContractBrand = Symbol(
  "postgres-ci-projection-contract",
);

export const postgresCiRuntimePolicy = Object.freeze({
  runner: "ubuntu-24.04",
  baselineTimeoutMinutes: 20,
  maximumTimeoutMinutes: 35,
  // Every integration file except the mail-delivery race suites is split into
  // integrationShardCount shards of the sorted file list (shard k takes the
  // files whose 1-based position p has p % count === k). All shards run as
  // parallel matrix shards under the same database gate, so every file still
  // runs exactly once. The postgres-integration job runs no integration file.
  integrationShardCount: 5,
  integrationShardCommand:
    "npm run test:integration -- $(find integration -maxdepth 1 -type f -name '*.integration.test.ts' ! -name 'mail-delivery-races-*.integration.test.ts' | LC_ALL=C sort | awk -v shard=${{ matrix.shard }} 'NR % 5 == shard')",
  integrationMatrixShards: Object.freeze([0, 1, 2, 3, 4]),
  mailRacesIntegrationCommand:
    "npm run test:integration -- integration/mail-delivery-races-${{ matrix.part }}.integration.test.ts",
  mailRacesIntegrationParts: Object.freeze(["claims", "sweeper", "deletion"]),
  // Owner decision 2026-10-01: pull requests run the PostgreSQL gates only when
  // database/server paths change; push to main, nightly and dispatch always do.
  databaseGateLines: Object.freeze([
    "    needs: changes",
    "    if: needs.changes.outputs.database == 'true'",
  ]),
  // The migration harnesses run in the postgres-migrations matrix: one leg per
  // major, each installing only its own pinned packages. The combined
  // installCommand is the logical install across both legs; the projection
  // below rebuilds it from the validated matrix include.
  pg17Packages:
    "postgresql-17=17.11-1.pgdg24.04+2 postgresql-client-17=17.11-1.pgdg24.04+2",
  pg18Packages:
    "postgresql-18=18.6-1.pgdg24.04+2 postgresql-client-18=18.6-1.pgdg24.04+2",
  installCommand:
    "sudo apt-get install --yes --no-install-recommends postgresql-17=17.11-1.pgdg24.04+2 postgresql-client-17=17.11-1.pgdg24.04+2 postgresql-18=18.6-1.pgdg24.04+2 postgresql-client-18=18.6-1.pgdg24.04+2",
  matrixInstallCommand:
    "sudo apt-get install --yes --no-install-recommends ${{ matrix.packages }}",
  integrationJobTimeoutMinutes: 20,
  dockerPg17Image:
    "postgres:17-bookworm@sha256:4f736ae292687621d4dbe0d499ffd024a36bd2ee7d8ca6f2ccd4c800f047b394",
  dockerPg17IntegrationCommand:
    "CODESTEAD_DISPOSABLE_HOST=1 bash infra/tests/database-least-privilege-integration.sh",
  productionMajor: 17,
  targetedMajor: 18,
});

function freezeScriptList(values) {
  return Object.freeze([...values]);
}

function validateScriptList(values, label, { registration }) {
  assert.ok(Array.isArray(values), `${label} must be an array`);
  const scripts = values.map((value, index) => {
    assert.equal(typeof value, "string", `${label}[${index}] must be a string`);
    assert.match(
      value,
      /^test:[a-z0-9][a-z0-9:-]*$/u,
      `${label}[${index}] must be an npm test script name`,
    );
    if (registration) {
      assert.match(
        value,
        /:registration$/u,
        `${label}[${index}] must be a registration script`,
      );
    } else {
      assert.doesNotMatch(
        value,
        /:registration$/u,
        `${label}[${index}] must be a live harness script`,
      );
    }
    return value;
  });
  assert.equal(
    new Set(scripts).size,
    scripts.length,
    `${label} must not contain duplicates`,
  );
  return freezeScriptList(scripts);
}

function freezePostgresCiProjectionContract({
  registrationScripts,
  productionPg17Scripts,
  targetedPg18Scripts,
  extensionIds,
  timeoutMinutes,
  restoreExtensionId,
}) {
  return Object.freeze({
    [postgresCiProjectionContractBrand]: true,
    registrationScripts: freezeScriptList(registrationScripts),
    productionPg17Scripts: freezeScriptList(productionPg17Scripts),
    targetedPg18Scripts: freezeScriptList(targetedPg18Scripts),
    extensionIds: freezeScriptList(extensionIds),
    timeoutMinutes,
    restoreExtensionId,
  });
}

function appendUnique(target, additions, label) {
  for (const addition of additions) {
    assert.ok(
      !target.includes(addition),
      `duplicate PostgreSQL CI ${label}: ${addition}`,
    );
    target.push(addition);
  }
}

export function definePostgresCiProjectionExtension({
  id,
  registrationScripts = [],
  productionPg17Scripts = [],
  targetedPg18Scripts = [],
  minimumTimeoutMinutes = null,
  kind = "gate",
}) {
  assert.equal(typeof id, "string", "extension id must be a string");
  assert.match(
    id,
    /^[a-z0-9][a-z0-9-]*$/u,
    "extension id must be a lowercase kebab-case identifier",
  );
  assert.ok(
    kind === "gate" || kind === "restore",
    `${id}.kind must be "gate" or "restore"`,
  );
  assert.ok(
    minimumTimeoutMinutes === null || Number.isInteger(minimumTimeoutMinutes),
    `${id}.minimumTimeoutMinutes must be an integer or null`,
  );
  if (kind === "restore") {
    assert.equal(
      minimumTimeoutMinutes,
      postgresCiRuntimePolicy.maximumTimeoutMinutes,
      "the dedicated restore extension must set the PostgreSQL CI timeout to exactly 35",
    );
  } else {
    assert.ok(
      minimumTimeoutMinutes === null ||
        minimumTimeoutMinutes ===
          postgresCiRuntimePolicy.baselineTimeoutMinutes,
      "only the dedicated restore extension may raise the PostgreSQL CI timeout",
    );
  }
  return Object.freeze({
    [postgresCiProjectionExtensionBrand]: true,
    id,
    kind,
    registrationScripts: validateScriptList(
      registrationScripts,
      `${id}.registrationScripts`,
      { registration: true },
    ),
    productionPg17Scripts: validateScriptList(
      productionPg17Scripts,
      `${id}.productionPg17Scripts`,
      { registration: false },
    ),
    targetedPg18Scripts: validateScriptList(
      targetedPg18Scripts,
      `${id}.targetedPg18Scripts`,
      { registration: false },
    ),
    minimumTimeoutMinutes,
  });
}

export const canonicalPostgresCiProjectionContract =
  freezePostgresCiProjectionContract({
    registrationScripts: [
      "test:mail-delivery-scope-0059:registration",
      "test:mail-payload-immutability-0060:registration",
      "test:mail-retention-redaction-0063:registration",
    ],
    productionPg17Scripts: ["test:mail-retention-redaction-0063"],
    targetedPg18Scripts: [
      "test:mail-delivery-scope-0059",
      "test:mail-payload-immutability-0060",
      "test:mail-retention-redaction-0063",
    ],
    extensionIds: [],
    timeoutMinutes: postgresCiRuntimePolicy.baselineTimeoutMinutes,
    restoreExtensionId: null,
  });

export function composeCanonicalPostgresCiProjectionContract(...extensions) {
  const registrationScripts = [
    ...canonicalPostgresCiProjectionContract.registrationScripts,
  ];
  const productionPg17Scripts = [
    ...canonicalPostgresCiProjectionContract.productionPg17Scripts,
  ];
  const targetedPg18Scripts = [
    ...canonicalPostgresCiProjectionContract.targetedPg18Scripts,
  ];
  const extensionIds = new Set();
  let timeoutMinutes = canonicalPostgresCiProjectionContract.timeoutMinutes;
  let restoreExtensionId = null;

  for (const extension of extensions) {
    assert.equal(
      extension?.[postgresCiProjectionExtensionBrand],
      true,
      "extensions must be created by definePostgresCiProjectionExtension",
    );
    assert.ok(
      !extensionIds.has(extension.id),
      `duplicate PostgreSQL CI extension id: ${extension.id}`,
    );
    extensionIds.add(extension.id);
    if (extension.kind === "restore") {
      assert.equal(
        restoreExtensionId,
        null,
        "the PostgreSQL CI contract may contain only one restore extension",
      );
      restoreExtensionId = extension.id;
    }
    if (extension.minimumTimeoutMinutes !== null) {
      timeoutMinutes = Math.max(
        timeoutMinutes,
        extension.minimumTimeoutMinutes,
      );
    }
    appendUnique(
      registrationScripts,
      extension.registrationScripts,
      "registration script",
    );
    appendUnique(
      productionPg17Scripts,
      extension.productionPg17Scripts,
      "PostgreSQL 17 script",
    );
    appendUnique(
      targetedPg18Scripts,
      extension.targetedPg18Scripts,
      "PostgreSQL 18 script",
    );
  }

  return freezePostgresCiProjectionContract({
    registrationScripts,
    productionPg17Scripts,
    targetedPg18Scripts,
    extensionIds: [...extensionIds],
    timeoutMinutes,
    restoreExtensionId,
  });
}

function assertCanonicalContract(contract) {
  assert.equal(
    contract?.[postgresCiProjectionContractBrand],
    true,
    "the projection contract must come from the canonical composer",
  );
}

export function projectPostgresCiProjectionContract(
  contract = canonicalPostgresCiProjectionContract,
) {
  assertCanonicalContract(contract);
  const {
    runner,
    dockerPg17Image,
    dockerPg17IntegrationCommand,
    installCommand,
    productionMajor,
    targetedMajor,
  } = postgresCiRuntimePolicy;
  const runtimeLine = (major, script) =>
    `      - run: POSTGRES_${major}_BIN=/usr/lib/postgresql/${major}/bin npm run ${script}`;

  return Object.freeze({
    runnerLine: `    runs-on: ${runner}`,
    timeoutLine: `    timeout-minutes: ${contract.timeoutMinutes}`,
    registrationLines: freezeScriptList(
      contract.registrationScripts.map(
        (script) => `      - run: npm run ${script}`,
      ),
    ),
    dockerPg17PullLine: `      - run: docker pull ${dockerPg17Image}`,
    dockerPg17IntegrationLine: `      - run: ${dockerPg17IntegrationCommand}`,
    installLine: `          ${installCommand}`,
    productionPg17Lines: freezeScriptList(
      contract.productionPg17Scripts.map((script) =>
        runtimeLine(productionMajor, script),
      ),
    ),
    targetedPg18Lines: freezeScriptList(
      contract.targetedPg18Scripts.map((script) =>
        runtimeLine(targetedMajor, script),
      ),
    ),
  });
}

function extractRegistrationEntries(postgresProjection) {
  return [
    ...postgresProjection.matchAll(
      /^      - run: npm run (test:[a-z0-9][a-z0-9:-]*:registration)$/gmu,
    ),
  ].map((match) => ({
    script: match[1],
    index: match.index,
  }));
}

function extractRuntimeEntries(postgresProjection) {
  return [
    ...postgresProjection.matchAll(
      /^      - run: POSTGRES_(\d+)_BIN=\/usr\/lib\/postgresql\/(\d+)\/bin npm run (test:[a-z0-9][a-z0-9:-]*)$/gmu,
    ),
  ].map((match) => ({
    environmentMajor: Number.parseInt(match[1], 10),
    binaryMajor: Number.parseInt(match[2], 10),
    script: match[3],
    index: match.index,
  }));
}

function assertExactCiScriptList(
  actual,
  expected,
  message,
  { allowReviewedSuffix },
) {
  assert.equal(
    new Set(actual).size,
    actual.length,
    `${message}: scripts must not be duplicated`,
  );
  if (!allowReviewedSuffix) {
    assert.deepEqual(actual, expected, message);
    return;
  }
  assert.ok(
    actual.length >= expected.length,
    `${message}: the historical prefix must not be truncated`,
  );
  assert.deepEqual(
    actual.slice(0, expected.length),
    expected,
    `${message}: the historical prefix must remain exact and ordered`,
  );
  const expectedVersions = expected.map((script) => {
    const match = script.match(/-(\d{4})(?::|$)/u);
    assert.ok(match, `${message}: historical script has no migration version`);
    return Number.parseInt(match[1], 10);
  });
  let lastVersion = Math.max(...expectedVersions);
  for (const script of actual.slice(expected.length)) {
    const match = script.match(/-(\d{4})(?::|$)/u);
    assert.ok(match, `${message}: suffix script has no migration version`);
    const version = Number.parseInt(match[1], 10);
    assert.ok(
      version > lastVersion,
      `${message}: suffix migrations must be strictly later and ordered`,
    );
    lastVersion = version;
  }
}
function assertCanonicalPostgresInstallAndRuntimeMajors(
  postgresProjection,
  contract,
  { allowReviewedSuffix },
) {
  const { productionMajor, targetedMajor } = postgresCiRuntimePolicy;
  const expected = projectPostgresCiProjectionContract(contract);
  assert.deepEqual(
    postgresProjection.match(
      /^      - run: (?:\S+=\S+ )*npm run test:integration(?: .*)?$/gmu,
    ) ?? [],
    [],
    "integration files must run only in the integration shard and mail-race jobs",
  );
  const dockerPostgresPullLines =
    postgresProjection.match(/^      - run: docker pull postgres:\S+$/gmu) ??
    [];
  assert.deepEqual(
    dockerPostgresPullLines,
    [expected.dockerPg17PullLine],
    "the pinned Docker PostgreSQL 17 integration image must appear exactly once",
  );
  const dockerPg17IntegrationLines =
    postgresProjection.match(
      /^      - run: CODESTEAD_DISPOSABLE_HOST=1 bash infra\/tests\/database-least-privilege-integration\.sh$/gmu,
    ) ?? [];
  assert.deepEqual(
    dockerPg17IntegrationLines,
    [expected.dockerPg17IntegrationLine],
    "the disposable Docker PostgreSQL 17 integration gate must appear exactly once",
  );
  assert.doesNotMatch(
    postgresProjection,
    /(?:postgresql-16|POSTGRES_16_BIN|\/postgresql\/16\/bin|\bpostgres:16(?!\d))/iu,
    "PostgreSQL 16 must not appear in the canonical CI matrix",
  );

  const installLines =
    postgresProjection.match(
      /^          sudo apt-get install --yes --no-install-recommends postgresql-(?:client-)?\d+(?:=[\w.+-]+)?(?: postgresql-(?:client-)?\d+(?:=[\w.+-]+)?)*$/gmu,
    ) ?? [];
  assert.deepEqual(
    installLines,
    [expected.installLine],
    "the canonical install must contain exactly PostgreSQL 17 and PostgreSQL 18 once",
  );
  const dockerPullIndex = postgresProjection.indexOf(
    expected.dockerPg17PullLine,
  );
  const dockerIntegrationIndex = postgresProjection.indexOf(
    expected.dockerPg17IntegrationLine,
  );
  const installIndex = postgresProjection.indexOf(expected.installLine);
  assert.ok(
    dockerPullIndex >= 0,
    "the pinned Docker PostgreSQL 17 pull must be present",
  );
  assert.ok(
    dockerPullIndex >= 0 && dockerIntegrationIndex > dockerPullIndex,
    "the Docker PostgreSQL 17 pull must precede its integration gate",
  );
  assert.ok(
    installIndex > dockerIntegrationIndex,
    "the Docker PostgreSQL 17 integration gate must precede the PostgreSQL runtime installation",
  );

  const runtimeEntries = extractRuntimeEntries(postgresProjection);
  for (const entry of runtimeEntries) {
    assert.equal(
      entry.environmentMajor,
      entry.binaryMajor,
      "PostgreSQL runtime major must match its binary directory major",
    );
    assert.ok(
      entry.environmentMajor === productionMajor ||
        entry.environmentMajor === targetedMajor,
      `unsupported PostgreSQL runtime major: ${entry.environmentMajor}`,
    );
  }

  const productionEntries = runtimeEntries.filter(
    (entry) => entry.environmentMajor === productionMajor,
  );
  const targetedEntries = runtimeEntries.filter(
    (entry) => entry.environmentMajor === targetedMajor,
  );
  assertExactCiScriptList(
    productionEntries.map((entry) => entry.script),
    contract.productionPg17Scripts,
    "PostgreSQL 17 scripts must match the exact composed contract",
    { allowReviewedSuffix },
  );
  assertExactCiScriptList(
    targetedEntries.map((entry) => entry.script),
    contract.targetedPg18Scripts,
    "PostgreSQL 18 scripts must match the exact composed contract",
    { allowReviewedSuffix },
  );

  const firstProductionIndex = productionEntries.at(0)?.index ?? -1;
  const lastProductionIndex = productionEntries.at(-1)?.index ?? -1;
  const firstTargetedIndex = targetedEntries.at(0)?.index ?? -1;
  assert.ok(
    firstProductionIndex > installIndex,
    "PostgreSQL 17 harnesses must run after the canonical installation",
  );
  assert.ok(
    firstTargetedIndex > lastProductionIndex,
    "PostgreSQL 17 harnesses must run before PostgreSQL 18 harnesses",
  );
  assert.doesNotMatch(
    postgresProjection.slice(firstProductionIndex, firstTargetedIndex),
    /(?:&|parallel|concurrently)\s+/iu,
    "PostgreSQL 17 and PostgreSQL 18 harnesses must remain sequential",
  );
}

// The PostgreSQL jobs may carry exactly the reviewed database path gate and no
// other job-level condition or dependency. The changes job forces that gate on
// for every non-pull-request event (asserted by backup-ci-registration).
export function assertReviewedPostgresDatabaseGate(projection, label) {
  const conditionLines =
    projection.match(/^    ["']?(?:if|needs)["']?\s*:.*$/gmu) ?? [];
  assert.deepEqual(
    conditionLines,
    [...postgresCiRuntimePolicy.databaseGateLines],
    `${label} must remain an unconditional independent gate apart from the reviewed database path filter`,
  );
  assert.doesNotMatch(
    projection,
    /^    <<\s*:/mu,
    `${label} must not merge job-level keys from an anchor`,
  );
}

export function assertPostgresCiProjectionContract(
  postgresProjection,
  contract = canonicalPostgresCiProjectionContract,
  { allowReviewedSuffix = false } = {},
) {
  assert.equal(typeof allowReviewedSuffix, "boolean");
  const expected = projectPostgresCiProjectionContract(contract);
  assert.deepEqual(
    postgresProjection.match(/^    runs-on: .+$/gmu) ?? [],
    [expected.runnerLine],
    "the PostgreSQL CI runner must match the canonical policy",
  );
  assert.deepEqual(
    postgresProjection.match(/^    timeout-minutes: \d+$/gmu) ?? [],
    [expected.timeoutLine],
    "timeout-minutes must match the single canonical PostgreSQL CI policy",
  );
  assertReviewedPostgresDatabaseGate(
    postgresProjection,
    "the PostgreSQL integration job",
  );
  assert.doesNotMatch(
    postgresProjection,
    /continue-on-error:/u,
    "the PostgreSQL integration job must never become advisory",
  );

  const registrationEntries = extractRegistrationEntries(postgresProjection);
  assertExactCiScriptList(
    registrationEntries.map((entry) => entry.script),
    contract.registrationScripts,
    "PostgreSQL CI registration scripts must match the exact composed contract",
    { allowReviewedSuffix },
  );

  assertCanonicalPostgresInstallAndRuntimeMajors(
    postgresProjection,
    contract,
    { allowReviewedSuffix },
  );

  const installIndex = postgresProjection.indexOf(expected.installLine);
  const lastRegistrationIndex = registrationEntries.at(-1)?.index ?? -1;
  assert.ok(
    lastRegistrationIndex >= 0 && installIndex > lastRegistrationIndex,
    "all PostgreSQL registration scripts must run before installation",
  );
}

function extractWorkflowJob(workflow, jobId) {
  const jobs = [
    ...workflow.matchAll(
      new RegExp(
        String.raw`^  ${jobId}:\n([\s\S]*?)(?=^  [a-z][a-z0-9-]*:\n|(?![\s\S]))`,
        "gmu",
      ),
    ),
  ];
  assert.equal(jobs.length, 1, `workflow must define ${jobId} exactly once`);
  // Blank lines and comment-only lines carry no executable behavior; dropping
  // them also drops the comments that precede the next job.
  return jobs[0][1]
    .split("\n")
    .filter((line) => line.trim() !== "" && !/^\s*#/u.test(line))
    .map((line) => `${line}\n`)
    .join("");
}

function splitJobHeader(job, jobId) {
  const stepsIndex = job.indexOf("    steps:\n");
  assert.ok(stepsIndex >= 0, `${jobId} must declare steps`);
  assert.equal(
    job.indexOf("    steps:\n", stepsIndex + 1),
    -1,
    `${jobId} must declare steps once`,
  );
  return {
    header: job.slice(0, stepsIndex),
    steps: job.slice(stepsIndex + "    steps:\n".length),
  };
}

// The reviewed PostgreSQL CI gate is split across two jobs:
// postgres-integration runs the registration and role contracts plus the
// disposable Docker least-privilege gate, and postgres-migrations runs the
// PostgreSQL 17 and PostgreSQL 18 migration harnesses as one matrix leg per
// major. This helper validates the parts that only exist because of the split
// (both job headers, the matrix include, and the per-step major selectors), then
// returns the logical single-job projection that the migration contracts check:
// the postgres-migrations job header, the postgres-integration steps, and the
// postgres-migrations steps with each validated selector removed and the matrix
// install rebuilt from the validated include.
export function extractPostgresCiProjection(workflow) {
  assert.equal(typeof workflow, "string", "workflow must be a string");
  const {
    runner,
    databaseGateLines,
    pg17Packages,
    pg18Packages,
    installCommand,
    matrixInstallCommand,
    integrationJobTimeoutMinutes,
    maximumTimeoutMinutes,
    productionMajor,
    targetedMajor,
  } = postgresCiRuntimePolicy;
  assert.equal(
    installCommand,
    `sudo apt-get install --yes --no-install-recommends ${pg17Packages} ${pg18Packages}`,
    "the logical install must be exactly the two pinned matrix legs",
  );

  const integration = splitJobHeader(
    extractWorkflowJob(workflow, "postgres-integration"),
    "postgres-integration",
  );
  assert.equal(
    integration.header,
    [
      `    runs-on: ${runner}`,
      `    timeout-minutes: ${integrationJobTimeoutMinutes}`,
      ...databaseGateLines,
      "",
    ].join("\n"),
    "postgres-integration must keep the reviewed runner, timeout and database gate",
  );

  const migrations = splitJobHeader(
    extractWorkflowJob(workflow, "postgres-migrations"),
    "postgres-migrations",
  );
  const migrationJobProperties = [
    `    runs-on: ${runner}`,
    `    timeout-minutes: ${maximumTimeoutMinutes}`,
    ...databaseGateLines,
  ];
  assert.equal(
    migrations.header,
    [
      '    name: "database: migration harnesses (${{ matrix.postgres }})"',
      ...migrationJobProperties,
      "    strategy:",
      "      fail-fast: false",
      "      matrix:",
      "        include:",
      `          - postgres: pg${productionMajor}`,
      `            packages: ${pg17Packages}`,
      `          - postgres: pg${targetedMajor}`,
      `            packages: ${pg18Packages}`,
      "",
    ].join("\n"),
    "postgres-migrations must keep the reviewed header and one pinned leg per major",
  );

  const stepLines = migrations.steps.split("\n");
  const projectedSteps = [];
  let selectorCount = 0;
  let runtimeCount = 0;
  for (let index = 0; index < stepLines.length; index += 1) {
    const line = stepLines[index];
    if (/^\s+["']?if["']?\s*:/u.test(line)) {
      assert.fail(
        "postgres-migrations step conditions must directly follow their PostgreSQL runtime step",
      );
    }
    if (line === `          ${matrixInstallCommand}`) {
      projectedSteps.push(`          ${installCommand}`);
      continue;
    }
    projectedSteps.push(line);
    const runtime = line.match(
      /^      - run: POSTGRES_(\d+)_BIN=\/usr\/lib\/postgresql\/\d+\/bin npm run \S+$/u,
    );
    if (runtime === null) continue;
    runtimeCount += 1;
    assert.equal(
      stepLines[index + 1],
      `        if: matrix.postgres == 'pg${runtime[1]}'`,
      "each PostgreSQL runtime step must run only on its own major's matrix leg",
    );
    selectorCount += 1;
    index += 1;
  }
  assert.equal(
    selectorCount,
    runtimeCount,
    "every matrix selector must belong to a PostgreSQL runtime step",
  );
  assert.equal(
    migrations.steps.split(`          ${matrixInstallCommand}\n`).length,
    2,
    "postgres-migrations must install its matrix leg's packages exactly once",
  );

  return [
    ...migrationJobProperties,
    "    steps:",
    `${integration.steps.replace(/\n$/u, "")}`,
    `${projectedSteps.join("\n").replace(/\n$/u, "")}`,
    "",
  ].join("\n");
}

export const mailRetentionRedaction0063CiContract = Object.freeze({
  registrationScript: "test:mail-retention-redaction-0063:registration",
  harnessScript: "test:mail-retention-redaction-0063",
  registrationCommand:
    "node infra/tests/mail-retention-redaction-0063-registration.test.mjs",
  harnessCommand:
    "node infra/tests/mail-retention-redaction-0063.integration.mjs",
  pg17Command:
    "POSTGRES_17_BIN=/usr/lib/postgresql/17/bin npm run test:mail-retention-redaction-0063",
  pg18Command:
    "POSTGRES_18_BIN=/usr/lib/postgresql/18/bin npm run test:mail-retention-redaction-0063",
});
