#!/usr/bin/env node

import { readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { postgresCiProjectionThrough0069 } from "./mail-guarded-delivery-0069-ci-contract.mjs";
import {
  assertPostgresCiProjectionContract,
  extractPostgresCiProjection,
  postgresCiRuntimePolicy,
  projectPostgresCiProjectionContract,
} from "./mail-retention-redaction-0063-ci-contract.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const workflowPath =
  process.argv[2] === undefined
    ? resolve(repoRoot, ".github", "workflows", "ci.yml")
    : resolve(process.cwd(), process.argv[2]);
if (process.argv.length > 3) {
  throw new Error("usage: backup-ci-registration.test.mjs [workflow-path]");
}
const workflow = readFileSync(workflowPath, "utf8");
const productionE2eHarnessPath = resolve(
  repoRoot,
  "infra",
  "tests",
  "backup-production-e2e.test.sh",
);
const productionE2eHarness = readFileSync(productionE2eHarnessPath, "utf8");
const restoreDrillProducer = readFileSync(
  resolve(repoRoot, "scripts", "backup", "restore-drill-isolated.sh"),
  "utf8",
);
const restoreReportCommon = readFileSync(
  resolve(repoRoot, "scripts", "backup", "common.sh"),
  "utf8",
);
const restoreDrillChecker = readFileSync(
  resolve(repoRoot, "scripts", "backup", "check-restore-drill.sh"),
  "utf8",
);
const recoveryEvidenceVerifier = readFileSync(
  resolve(repoRoot, "scripts", "backup", "verify-recovery-evidence.sh"),
  "utf8",
);
const packageManifestPath = resolve(repoRoot, "package.json");
let packageManifest;
try {
  packageManifest = JSON.parse(readFileSync(packageManifestPath, "utf8"));
} catch (error) {
  throw new Error("backup CI registration: package.json is not valid JSON", {
    cause: error,
  });
}

const restoreSmokePackageScript = "tsx scripts/verify-restored-backup.ts";
const integrationPackageScript = "tsx scripts/run-integration-tests.ts";
const integrationVitestPackageScript =
  "vitest run --config vitest.integration.config.ts";

class RegistrationError extends Error {}

function fail(message) {
  throw new RegistrationError(`backup CI registration: ${message}`);
}

function requireHarnessFragment(source, fragment, message) {
  if (source.split(fragment).length !== 2) {
    fail(message);
  }
}

function harnessFunction(source, name, message) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const matches = [
    ...source.matchAll(
      new RegExp(`^${escaped}\\(\\) \\{\\n[\\s\\S]*?^\\}$`, "gm"),
    ),
  ];
  if (matches.length !== 1) {
    fail(message);
  }
  return matches[0][0];
}

function validateHarnessHostedRunnerContract(source) {
  requireHarnessFragment(
    source,
    '[[ "${CODESTEAD_DISPOSABLE_HOST:-}" == 1 \\\n  && "${GITHUB_ACTIONS:-}" == true \\\n  && "${RUNNER_ENVIRONMENT:-}" == github-hosted ]] \\\n  || fail "disposable GitHub-hosted runner acknowledgement is required"',
    "production E2E outer hosted-runner gate is missing or ambiguous",
  );
  requireHarnessFragment(
    source,
    '  [[ "${CODESTEAD_DISPOSABLE_HOST:-}" == 1 \\\n    && "${GITHUB_ACTIONS:-}" == true \\\n    && "${RUNNER_ENVIRONMENT:-}" == github-hosted ]] \\\n    || fail "inner disposable GitHub-hosted acknowledgement is absent"',
    "production E2E inner hosted-runner gate is missing or ambiguous",
  );
  requireHarnessFragment(
    source,
    "  --env CODESTEAD_DISPOSABLE_HOST=1 --env GITHUB_ACTIONS=true \\\n  --env RUNNER_ENVIRONMENT=github-hosted \\",
    "production E2E toolbox hosted-runner marker is missing or ambiguous",
  );
  if (source.split("RUNNER_ENVIRONMENT").length !== 4) {
    fail("production E2E hosted-runner marker has a hidden carrier");
  }
}

function validateHarnessRegistryContract(source) {
  for (const [fragment, message] of [
    [
      'registry_digest="$(image_repo_digest registry:2 registry)"',
      "loopback registry RepoDigest resolution is missing or ambiguous",
    ],
    [
      'registry_image_id="$(docker image inspect --format \'{{.Id}}\' "$registry_digest")"',
      "loopback registry immutable image ID capture is missing or ambiguous",
    ],
    [
      '"$registry_digest")" || fail "loopback registry did not start"',
      "loopback registry is not started from its immutable digest",
    ],
    [
      'configured_image" == "$registry_digest"',
      "loopback registry configured image digest is not verified",
    ],
    [
      'runtime_image" == "$registry_image_id"',
      "loopback registry runtime image ID is not verified",
    ],
  ]) {
    requireHarnessFragment(source, fragment, message);
  }
  if (source.split("registry:2").length !== 3) {
    fail("mutable loopback registry tag has an extra or hidden use");
  }
}

function validateHarnessCredentialProbeCleanupContract(source) {
  const functionMatch =
    /^credential_probe_container_is_owned\(\) \{\n[\s\S]*?^\}$/m.exec(source);
  if (functionMatch === null) {
    fail("credential-probe cleanup validator is missing or malformed");
  }
  const validator = functionMatch[0];
  const rescanMatch =
    /^remove_owned_credential_probe_containers\(\) \{\n[\s\S]*?^\}$/m.exec(
      source,
    );
  if (rescanMatch === null) {
    fail("credential-probe cleanup rescan is missing or malformed");
  }
  const rescan = rescanMatch[0];
  for (const [fragment, message] of [
    [
      'grep -Fxq -- "$id" "$pre_backup_container_ids"',
      "credential-probe cleanup lacks temporal provenance",
    ],
    [
      'expected_args=\'["--import","tsx","/app/scripts/backup/create-credential-probe.ts","/output/credential-probe.json","/run/secrets/credential_master_key"]\'',
      "credential-probe cleanup command identity is incomplete",
    ],
    [
      '"$configured_image" == "${operations_digest:-}"',
      "credential-probe cleanup configured image identity is incomplete",
    ],
    [
      '"$runtime_image" == "${operations_image_id:-}"',
      "credential-probe cleanup runtime image identity is incomplete",
    ],
    [
      '"$owner_label" == "${run_id:-}"',
      "credential-probe cleanup owner label is not verified",
    ],
    [
      '"$owner_project_label" == "${ownership_project:-}"',
      "credential-probe cleanup owner project label is not verified",
    ],
    [
      '"$compose_project" == "" && "$compose_working_dir" == ""',
      "credential-probe cleanup does not reject Compose containers",
    ],
    [
      '"$mount_type" == bind && "$mount_source" == "$test_root/config/secrets/credential_master_key"',
      "credential-probe cleanup secret bind identity is incomplete",
    ],
    [
      "^([0-9]{8}T[0-9]{6}Z)[.][A-Za-z0-9]{6}/probe-output$",
      "credential-probe cleanup output bind boundary is incomplete",
    ],
    [
      '"$credential_mount_count" == 1 && "$output_mount_count" == 1',
      "credential-probe cleanup does not require both exact bind mounts",
    ],
    [
      '"$unexpected_mount" == "" && "$tmpfs_mount_count" -le 1',
      "credential-probe cleanup does not reject extra mounts",
    ],
  ]) {
    if (!validator.includes(fragment)) {
      fail(message);
    }
  }
  if (
    validator.includes("{{.Name}}") ||
    validator.includes("resource_prefix")
  ) {
    fail("credential-probe cleanup relies on the daemon-generated name");
  }
  for (const [fragment, message] of [
    [
      'docker ps --all --quiet --no-trunc | sort >"$pre_backup_container_ids"',
      "pre-backup container snapshot is missing",
    ],
    [
      'elif credential_probe_container_is_owned "$id"; then',
      "credential-probe cleanup validator is not on the removal path",
    ],
    [
      'docker rm --force "$id" >/dev/null 2>&1',
      "credential-probe cleanup does not remove only the validated full ID",
    ],
    [
      "remove_owned_credential_probe_containers || cleanup_failed=1",
      "credential-probe cleanup lacks a post-toolbox race rescan",
    ],
  ]) {
    if (!source.includes(fragment)) {
      fail(message);
    }
  }
  for (const [fragment, message] of [
    [
      '--filter "ancestor=$operations_digest"',
      "credential-probe cleanup rescan discovery is not image-bounded",
    ],
    [
      'credential_probe_container_is_owned "$id"',
      "credential-probe cleanup rescan bypasses the exact validator",
    ],
    [
      'docker rm --force "$id" >/dev/null 2>&1',
      "credential-probe cleanup rescan does not remove the validated full ID",
    ],
  ]) {
    if (!rescan.includes(fragment)) {
      fail(message);
    }
  }
}

function validateHarnessCleanupEvidenceContract(source) {
  const appendQuery = harnessFunction(
    source,
    "append_docker_query_lines",
    "cleanup lacks status-preserving Docker query collection",
  );
  const confirmAbsent = harnessFunction(
    source,
    "docker_object_is_confirmed_absent",
    "cleanup cannot distinguish absent resources from Docker failures",
  );
  const queryEmpty = harnessFunction(
    source,
    "docker_query_is_empty",
    "cleanup lacks status-preserving final residue queries",
  );
  const rescan = harnessFunction(
    source,
    "remove_owned_credential_probe_containers",
    "credential-probe cleanup rescan is missing or malformed",
  );
  const cleanup = harnessFunction(
    source,
    "cleanup_test",
    "production E2E cleanup function is missing or malformed",
  );
  const dockerLossProof = harnessFunction(
    source,
    "assert_cleanup_rejects_docker_loss",
    "cleanup lacks an executable Docker-loss fail-closed proof",
  );
  for (const [body, fragment, message] of [
    [
      appendQuery,
      'output="$("$@")" || return 1',
      "Docker query collection accepts a failed command",
    ],
    [
      appendQuery,
      'local -n destination="$destination_name"',
      "Docker query collection does not append to the reviewed array",
    ],
    [
      confirmAbsent,
      "docker info >/dev/null 2>&1 || return 1",
      "absence confirmation does not require a reachable Docker daemon",
    ],
    [
      confirmAbsent,
      "docker image ls --all --digests --no-trunc",
      "image absence confirmation lacks structured inventory",
    ],
    [
      confirmAbsent,
      '"$image_id" != "$object_id"',
      "image absence confirmation does not compare immutable IDs",
    ],
    [
      confirmAbsent,
      '"$repository" != \'<none>\' && "$tag" != \'<none>\' \\\n          && "$repository:$tag" == "$object_id"',
      "image absence confirmation does not compare tags",
    ],
    [
      confirmAbsent,
      '"$repository" != \'<none>\' && "$digest" != \'<none>\' \\\n          && "$repository@$digest" == "$object_id"',
      "image absence confirmation does not compare RepoDigests",
    ],
    [
      queryEmpty,
      'output="$("$@")" || return 1',
      "final residue query accepts a failed command",
    ],
    [
      queryEmpty,
      '[[ -z "$output" ]]',
      "final residue query does not require empty output",
    ],
    [
      rescan,
      "append_docker_query_lines probe_candidates docker ps",
      "credential-probe rescan discards Docker query status",
    ],
    [
      rescan,
      'docker_object_is_confirmed_absent container "$id" || removal_failed=1',
      "credential-probe rescan removal is not fail-closed",
    ],
    [
      cleanup,
      'append_docker_query_lines candidates docker ps --all --quiet --no-trunc \\\n      --filter "label=$OWNER_LABEL_KEY=$run_id"',
      "container cleanup discovery does not preserve Docker query status",
    ],
    [
      cleanup,
      "append_docker_query_lines monitor_candidates docker ps",
      "monitor cleanup discovery does not preserve Docker query status",
    ],
    [
      cleanup,
      "append_docker_query_lines candidates docker network ls",
      "network cleanup discovery does not preserve Docker query status",
    ],
    [
      cleanup,
      "append_docker_query_lines candidates docker volume ls",
      "volume cleanup discovery does not preserve Docker query status",
    ],
    [
      cleanup,
      'if ! docker inspect "$id" >/dev/null 2>&1; then\n      docker_object_is_confirmed_absent container "$id" || cleanup_failed=1\n      continue\n    fi',
      "container inspect failure is not fail-closed",
    ],
    [
      cleanup,
      'if ! docker rm --force "$id" >/dev/null 2>&1; then\n        docker_object_is_confirmed_absent container "$id" || cleanup_failed=1\n      fi',
      "credential-probe removal failure is not fail-closed",
    ],
    [
      cleanup,
      'docker_object_is_confirmed_absent network "$id"',
      "network inspect failure is not fail-closed",
    ],
    [
      cleanup,
      'docker_object_is_confirmed_absent volume "$name"',
      "volume inspect failure is not fail-closed",
    ],
    [
      cleanup,
      'docker_object_is_confirmed_absent image "$reference"',
      "image inspect failure is not fail-closed",
    ],
    [
      cleanup,
      "if ! docker info >/dev/null 2>&1; then\n    cleanup_failed=1\n  else",
      "cleanup does not require Docker availability before success",
    ],
    [
      cleanup,
      'docker_query_is_empty docker ps -aq \\\n      --filter "label=$OWNER_LABEL_KEY=$run_id"',
      "final container residue query is not status preserving",
    ],
    [
      cleanup,
      "docker_query_is_empty docker network ls -q --no-trunc",
      "final network residue query is not status preserving",
    ],
    [
      cleanup,
      "docker_query_is_empty docker volume ls -q",
      "final volume residue query is not status preserving",
    ],
    [
      cleanup,
      "docker_query_is_empty docker image ls -aq",
      "final image residue query is not status preserving",
    ],
    [
      dockerLossProof,
      "docker() { return 1; }",
      "Docker-loss cleanup proof does not simulate daemon loss",
    ],
    [
      dockerLossProof,
      "inner_complete=1",
      "Docker-loss cleanup proof does not simulate an otherwise completed run",
    ],
    [
      dockerLossProof,
      '"$self_test_status" == 1',
      "Docker-loss cleanup proof does not require cleanup failure",
    ],
    [
      dockerLossProof,
      '"$self_test_output" != *backup-production-e2e-tests-ok*',
      "Docker-loss cleanup proof does not reject the success sentinel",
    ],
  ]) {
    if (!body.includes(fragment)) {
      fail(message);
    }
  }
  if (cleanup.split("docker_query_is_empty ").length !== 11) {
    fail("cleanup final residue query set is incomplete or ambiguous");
  }
  requireHarnessFragment(
    source,
    'assert_cleanup_rejects_docker_loss "$runner_temp"',
    "Docker-loss cleanup proof is not executed exactly once by the hosted gate",
  );
  if (cleanup.includes("done < <(docker")) {
    fail("cleanup discards a Docker discovery command status");
  }
}

function validateHarnessEphemeralRuntimeContract(source) {
  const runtimeCheck = harnessFunction(
    source,
    "assert_ephemeral_runtime_clean",
    "production E2E short ephemeral-runtime validator is missing or malformed",
  );
  for (const [fragment, message] of [
    [
      'local stage_root="$test_root/staging" ephemeral_root="/run/bpe"',
      "production E2E does not use the reviewed short in-container ephemeral root",
    ],
    [
      "--tmpfs /run/bpe:rw,noexec,nosuid,nodev,size=16m,mode=0700,uid=0,gid=0",
      "production E2E short ephemeral root is not backed by an explicit private tmpfs",
    ],
  ])
    requireHarnessFragment(source, fragment, message);
  for (const [fragment, message] of [
    [
      '[[ "$root" == /run/bpe ]]',
      "ephemeral-runtime validator accepts a different or long root",
    ],
    [
      ".managed-deadline-stop-00000000000000000000000000000000.sock",
      "ephemeral-runtime validator omits the deterministic AF_UNIX endpoint probe",
    ],
    [
      "${#endpoint_probe} == 78 && ${#endpoint_probe} < 108",
      "ephemeral-runtime validator does not prove the exact AF_UNIX byte bound",
    ],
    [
      '"$(stat -c \'%a:%u\' -- "$root")" == 700:0',
      "ephemeral-runtime validator omits exact mode/owner proof",
    ],
    [
      '"$(findmnt -n -o SOURCE -T "$root")" == tmpfs',
      "ephemeral-runtime validator omits tmpfs source proof",
    ],
    [
      '"$(findmnt -n -o FSTYPE -T "$root")" == tmpfs',
      "ephemeral-runtime validator omits tmpfs filesystem proof",
    ],
    [
      '"$(findmnt -n -o TARGET -T "$root")" == "$root"',
      "ephemeral-runtime validator omits exact mount-target proof",
    ],
    [
      '[[ -z "$(find -P "$root" -mindepth 1 -print -quit)" ]]',
      "ephemeral-runtime validator omits deterministic residue proof",
    ],
  ])
    if (!runtimeCheck.includes(fragment)) fail(message);
  if (
    source.split('assert_ephemeral_runtime_clean "$ephemeral_root"').length !==
    3
  ) {
    fail(
      "production E2E does not prove ephemeral tmpfs state before and after backup",
    );
  }
}

function validateHarnessRestoreEntrypointContract(source) {
  for (const [fragment, message] of [
    [
      "scripts/backup/restore.sh",
      "production E2E bypasses the real restore entrypoint",
    ],
    [
      '--destination "$restore_root" --restore-db "$restore_database"',
      "production E2E does not bind the verified extraction and isolated database to restore.sh",
    ],
    [
      "--env RESTORE_CREDENTIAL_PROBE=/restore/credential-probe.json",
      "production E2E does not recover the produced credential probe",
    ],
    [
      "--mount \"type=bind,src=$recovery_key,dst=/run/secrets/credential_master_key,readonly\"",
      "production E2E does not bind the protected recovery master key to the reviewed path",
    ],
    [
      "--env RESTORE_CREDENTIAL_MASTER_KEY_PATH=/run/secrets/credential_master_key",
      "production E2E does not preserve the recovery master key for the restore verifier",
    ],
    [
      "--mount \"type=bind,src=$restore_role_secret_root/database_ops_url,dst=/run/secrets/database_url,readonly\" \\\n    --mount \"type=bind,src=$recovery_key,dst=/run/secrets/credential_master_key,readonly\" \\\n    --env DATABASE_URL_FILE=/run/secrets/database_url",
      "production E2E restore smoke does not authenticate through a protected role URL",
    ],
    [
      "--remove-ledger-authority-before-bootstrap",
      "production E2E does not make restore-only authority retries converge safely",
    ],
    [
      "--env RESTORE_NO_ACL_RECONCILIATION=true",
      "production E2E does not scope exact no-ACL reconciliation to the restored bootstrap",
    ],
    [
      "node --import tsx /app/scripts/verify-restored-backup.ts --remove-ledger-authority-before-bootstrap\n       exec node /app/scripts/bootstrap-database-roles.mjs",
      "production E2E does not remove temporary authority before the restored role bootstrap",
    ],
    [
      "--install-ledger-authority",
      "production E2E does not install the restore-only ledger authority",
    ],
    [
      "node /app/scripts/verify-database-role-boundaries.mjs \\\n      --require-application-objects \\\n    >\"$role_bootstrap_diagnostics\" 2>&1 || {\n      tail -n 40 -- \"$role_bootstrap_diagnostics\" >&2\n      fail \"restored database role boundary verification failed\"\n    }",
      "production E2E does not run the full database role boundary verifier",
    ],
    [
      '"$resource_prefix-restore-ledger-authority-installer"',
      "production E2E does not isolate the restore-only ledger authority installer",
    ],
    [
      "--env RESTORE_LEDGER_AUTHORITY_INSTALLER=1",
      "production E2E does not select the reviewed bootstrap-only installer entrypoint",
    ],
    [
      "--mount \"type=bind,src=$restore_role_secret_root/database_bootstrap_url,dst=/run/secrets/database_bootstrap_url,readonly\"",
      "production E2E does not scope the installer to the bootstrap credential",
    ],
    [
      "\"$operations_digest\" node --import tsx /app/scripts/verify-restored-backup.ts \\\n    >\"$smoke_output\" \\",
      "production E2E does not run the real database/app-data/credential restore smoke",
    ],
    [
      '--network "container:$postgres_id" --read-only --cap-drop ALL \\\n    --security-opt no-new-privileges=true --pids-limit 128 --memory 512m --cpus 1 \\\n    --tmpfs /tmp:rw,noexec,nosuid,nodev,size=32m --user 0:0 --workdir /app \\\n    --mount "type=bind,src=$restore_root,dst=/restore,readonly"',
      "production restore smoke is not isolated to the disposable PostgreSQL namespace",
    ],
  ]) {
    requireHarnessFragment(source, fragment, message);
  }
  for (const forbidden of [
    'docker exec "$postgres_id" createdb',
    'docker exec -i "$postgres_id" pg_restore',
    "RESTORE_DATABASE_URL=",
    "CREDENTIAL_MASTER_KEY_FILE=/recovery",
  ]) {
    if (source.includes(forbidden)) {
      fail("production E2E still contains a manual restore bypass");
    }
  }
  const noAclAssignments = [
    ...source.matchAll(/--env RESTORE_NO_ACL_RECONCILIATION=true/gu),
  ];
  if (noAclAssignments.length !== 1) {
    fail("production E2E must scope no-ACL reconciliation to one restored bootstrap");
  }
  const restoreEntrypoint = source.indexOf(
    'scripts/backup/restore.sh" "$archive"',
  );
  const restoredBootstrap = source.indexOf('"$resource_prefix-restore-role-bootstrap"');
  const restoredBoundary = source.indexOf(
    '"$resource_prefix-restore-role-boundary"',
    restoredBootstrap,
  );
  const restoredInstaller = source.indexOf(
    '"$resource_prefix-restore-ledger-authority-installer"',
    restoredBoundary,
  );
  const restoredSmoke = source.indexOf(
    '"$resource_prefix-restore-smoke"',
    restoredInstaller,
  );
  if (restoreEntrypoint < 0 || restoredBootstrap <= restoreEntrypoint
      || restoredBoundary <= restoredBootstrap
      || restoredInstaller <= restoredBoundary
      || restoredSmoke <= restoredInstaller
      || noAclAssignments[0].index <= restoredBootstrap
      || noAclAssignments[0].index >= restoredBoundary) {
    fail("production E2E restore authority order is not bootstrap, boundary, installer, smoke");
  }
  if (source.slice(0, restoreEntrypoint).includes("RESTORE_NO_ACL_RECONCILIATION=true")) {
    fail("production E2E source paths enable restore-only ACL mode");
  }
}

function validatePackageScriptContracts(manifest) {
  if (
    manifest === null ||
    typeof manifest !== "object" ||
    Array.isArray(manifest) ||
    manifest.scripts === null ||
    typeof manifest.scripts !== "object" ||
    Array.isArray(manifest.scripts)
  ) {
    fail("package.json scripts are unavailable");
  }
  if (manifest.scripts["backup:restore-smoke"] !== restoreSmokePackageScript) {
    fail("backup:restore-smoke no longer names the reviewed restore verifier");
  }
  if (manifest.scripts["test:integration"] !== integrationPackageScript) {
    fail("test:integration no longer names the hardened integration supervisor");
  }
  if (
    manifest.scripts["test:integration:vitest"] !== integrationVitestPackageScript
  ) {
    fail("test:integration:vitest no longer names the reviewed integration config");
  }
}

function validateHarnessReviewedRestoreFixtureContract(source) {
  for (const [fragment, message] of [
    [
      "len(entries) != 74",
      "production E2E does not require the exact 74-row reviewed ledger",
    ],
    [
      'entries[-1].get("idx") != 73',
      "production E2E does not require reviewed ledger tail index 73",
    ],
    [
      'entries[-1].get("tag") != "0074_mail_worker_role"',
      "production E2E does not require the reviewed 0074 ledger tail",
    ],
    [
      "--env REQUIRE_COMPLETE_MIGRATION_LEDGER=false",
      "production E2E omits the initial pre-migration role bootstrap",
    ],
    [
      "--mount \"type=bind,src=$repo_root/drizzle,dst=/app/drizzle,readonly\"",
      "production E2E does not mount the exact reviewed migration corpus",
    ],
    [
      "node /app/scripts/migrate-production.mjs",
      "production E2E does not execute the production migration authority",
    ],
    [
      "--mount \"type=bind,src=$source_role_secret_root,dst=/run/secrets,readonly\" \\\n    --env POSTGRES_USER=learncoding --env POSTGRES_DB=learncoding \\\n    --env REQUIRE_COMPLETE_MIGRATION_LEDGER=true",
      "production E2E omits the complete post-migration role bootstrap",
    ],
    [
      "node /app/scripts/verify-database-role-boundaries.mjs \\\n      --require-application-objects \\\n    >\"$role_bootstrap_diagnostics\" 2>&1 || {\n      tail -n 40 -- \"$role_bootstrap_diagnostics\" >&2\n      fail \"source database role boundary verification failed\"\n    }",
      "production E2E omits the full source application-object boundary verifier",
    ],
    [
      "grep -Fxq 'migration_count=74'",
      "production E2E does not attest all 73 reviewed migrations",
    ],
  ]) {
    requireHarnessFragment(source, fragment, message);
  }

  for (const forbidden of [
    "CREATE TABLE drizzle.__drizzle_migrations",
    "INSERT INTO drizzle.__drizzle_migrations",
    "CREATE TABLE public.email_outbox (",
  ]) {
    if (source.includes(forbidden)) {
      fail("production E2E still fabricates a migration ledger over a synthetic schema");
    }
  }
}

function validateHarnessBoundaryVerifierCredentialContract(source) {
  for (const [label, failure] of [
    [
      "source",
      "source database role boundary verification failed",
    ],
    [
      "restored",
      "restored database role boundary verification failed",
    ],
  ]) {
    const failureOffset = source.indexOf(`fail "${failure}"`);
    const blockStart = source.lastIndexOf("docker run", failureOffset);
    if (failureOffset < 0 || blockStart < 0 || blockStart >= failureOffset) {
      fail(`production E2E ${label} boundary verifier block is missing`);
    }
    const block = source.slice(blockStart, failureOffset);
    requireHarnessFragment(
      block,
      "--env DATABASE_BOOTSTRAP_URL_FILE=/run/secrets/database_bootstrap_url",
      `production E2E ${label} boundary verifier omits bootstrap evidence`,
    );
    requireHarnessFragment(
      block,
      "--env DATABASE_APP_URL_FILE=/run/secrets/database_app_url",
      `production E2E ${label} boundary verifier omits the named app credential`,
    );
    if (block.includes("DATABASE_URL_FILE")) {
      fail(
        `production E2E ${label} boundary verifier uses the generic app credential`,
      );
    }
  }
}

function validateRestoreReportV2Contract() {
  for (const [fragment, message] of [
    ["version=2", "restore drill producer still emits a pre-v2 report"],
    ["archive_sha256=$archive_sha256", "v2 report omits archive provenance"],
    [
      "reviewed_migration_ledger_sha256=$reviewed_migration_ledger_sha256",
      "v2 report omits exact reviewed-ledger provenance",
    ],
    [
      "restore_operations_image=$RESTORE_OPERATIONS_IMAGE",
      "v2 report omits immutable operations-image provenance",
    ],
    [
      "restore_postgres_version_num=$restore_database_version_num",
      "v2 report omits restored PostgreSQL provenance",
    ],
    [
      "source_release_git_commit=$source_release_git_commit",
      "v2 report omits source release provenance",
    ],
    [
      "restore_verifier_sha256=$restore_verifier_sha256",
      "v2 report omits restore-verifier provenance",
    ],
  ]) {
    requireHarnessFragment(restoreDrillProducer, fragment, message);
  }
  requireHarnessFragment(
    restoreReportCommon,
    "parse_restore_report_v2()",
    "common backup library does not define the v2 report authority",
  );
  for (const [source, label] of [
    [restoreDrillChecker, "restore reminder"],
    [recoveryEvidenceVerifier, "recovery evidence verifier"],
  ]) {
    requireHarnessFragment(
      source,
      "parse_restore_report_v2",
      `${label} does not reject old or malformed restore reports through the v2 authority`,
    );
  }
}

function normalizeWorkflow(document) {
  const withoutCrLf = document.replaceAll("\r\n", "");
  if (withoutCrLf.includes("\r")) {
    fail("workflow contains a stray bare carriage return");
  }
  if (document.includes("\r\n") && withoutCrLf.includes("\n")) {
    fail("workflow mixes LF and CRLF line endings");
  }
  return document.replaceAll("\r\n", "\n");
}

// Backup CI jobs are PARKED by owner decision (2026-09-26) until backups are rewritten
// with a proven tool; the full job contract below is still enforced, only the gate is off.
const parkedBackupCondition =
  "    if: false # PARKED by owner 2026-09-26 until backups move to a proven tool (was: needs.changes.outputs.backup == 'true')";
const registrationRun = "node infra/tests/backup-ci-registration.test.mjs";
const releaseRollbackRun =
  "npm run test:mail-guarded-delivery-0069:release-rollback";
const releaseProductionRun =
  'sudo -n env "PATH=$PATH" PYTHONDONTWRITEBYTECODE=1 bash infra/tests/release-production.test.sh';
const rollbackProductionRun =
  'sudo -n env "PATH=$PATH" PYTHONDONTWRITEBYTECODE=1 bash infra/tests/rollback-production.test.sh';
const shellSyntaxRun = "bash -n scripts/backup/*.sh infra/tests/*.sh";
const pythonSyntaxRun =
  "python3 -m py_compile scripts/backup/run-managed-deadline.py infra/tests/managed-deadline-stop-channel-linux.py";
const productionE2eRun =
  "CODESTEAD_DISPOSABLE_HOST=1 bash infra/tests/backup-production-e2e.test.sh";
const rootFixturePrefix =
  "sudo env -i PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin HOME=/root LC_ALL=C bash";
const rootFixtureRun = (fixture) => `${rootFixturePrefix} ${fixture}`;
const rootRequiredFixtures = [
  "infra/tests/offsite-recovery.test.sh",
  "infra/tests/offsite-retention.test.sh",
  "infra/tests/recovery-kit.test.sh",
  "infra/tests/recovery-evidence-verifier.test.sh",
];
const requiredBackupRuns = [
  registrationRun,
  shellSyntaxRun,
  pythonSyntaxRun,
  "sudo apt-get update",
  "sudo apt-get install --yes age",
  "npm ci",
  "bash infra/tests/backup-config.test.sh",
  "bash infra/tests/restore-path-safety.test.sh",
  "bash infra/tests/managed-deadline-registration.test.sh",
  "bash infra/tests/managed-deadline-linux.test.sh",
  "bash infra/tests/credential-probe-cleanup.test.sh",
  "bash infra/tests/backup-consistency.test.sh",
  "bash infra/tests/backup-retention.test.sh",
  "bash infra/tests/emergency-backup-atomicity.test.sh",
  "bash infra/tests/backup-publication.test.sh",
  rootFixtureRun("infra/tests/offsite-recovery.test.sh"),
  rootFixtureRun("infra/tests/offsite-retention.test.sh"),
  rootFixtureRun("infra/tests/recovery-kit.test.sh"),
  "bash infra/tests/restore-chronology.test.sh",
  "node infra/tests/restore-drill-contract.test.mjs",
  "npm exec vitest run scripts/verify-restored-backup.test.ts scripts/verify-restored-backup-authority.test.ts",
  rootFixtureRun("infra/tests/recovery-evidence-verifier.test.sh"),
  "bash infra/tests/restore-drill-reminder.test.sh",
  "bash infra/tests/systemd-backup.test.sh",
];
const expectedApplicationRuns = [
  'sudo install -o root -g root -m 0755 "$(command -v node)" /usr/bin/node',
  "npm ci",
  registrationRun,
  "npm run test:github-runner-context:registration",
  releaseRollbackRun,
  "npm run test:migration-ledger",
  "npm run test:database-role-boundaries",
  "npm run test:backup-status-mail-authority:contract",
  "npm run test:email-outbox-writer-inventory",
  "npm run production-load:ci-registration",
  "npm run production-load:test-control:bundle",
  "npm run production-load:fixture-runtime:bundle",
  "npm run production-load:fixture-runtime:systemd",
  "CODESTEAD_DISPOSABLE_HOST=1 npm run production-load:fixture-runtime:lifecycle",
  'sudo env "PATH=$PATH" CODESTEAD_REQUIRE_LINUX_ROOT=1 npm run production-load:test-control:runtime',
  "CODESTEAD_DISPOSABLE_HOST=1 npm run production-load:peer-credentials",
  "CODESTEAD_DISPOSABLE_HOST=1 npm run production-load:disposable-sandbox",
  "npm run lint",
  "npm run typecheck",
  "npm run security:dependencies:known",
  "npm run security:secrets",
  "npm run security:encoding",
  "npm run security:api-surface",
  "npm run architecture:check",
  "npm run ai:eval -- --check",
  "npm run test:auth-boundary",
  "npm run test:coverage",
  "npm run content:brand:check",
  "npm run content:validate",
  "npm run test:practice-pool",
  "npm run projects:catalog:validate",
  "npm run dsa:parity:check",
  "npm run c-cpp:executable:check",
  "npm run java-python:executable:check",
  "npm run ai-code:executable:check",
  "npm run web:executable:check",
  "npm run audit:release",
  "npm run evidence:verify",
  "npm run build",
  "npm audit --omit=dev --audit-level=moderate",
  "node --test scripts/audit-development-dependencies.test.mjs",
  "node scripts/audit-development-dependencies.mjs",
  "node infra/tests/validate-static.mjs",
  "node --test infra/tests/database-secret-ceremony.test.mjs",
  "node --test infra/tests/systemd-documentation.test.mjs",
  "node --test infra/tests/database-least-privilege-static.test.mjs",
  "node --test infra/tests/runtime-validator-ingress-policy.test.mjs",
  "node --test infra/tests/production-load-peer-preflight.test.mjs infra/tests/production-load-postgres-socket.test.mjs infra/tests/production-load-systemd.test.mjs",
  "node --test infra/tests/runner-power-rehearsal-control.test.mjs",
  "node --test infra/tests/ingress-control-ci-registration.test.mjs infra/tests/ingress-systemd.test.mjs",
  "node infra/tests/runtime-validator-structure.test.mjs",
  "node infra/tests/runtime-validator-harness-contract.test.mjs",
  "sudo apt-get update",
  "sudo apt-get install --yes bubblewrap nftables shellcheck",
  "shellcheck --severity=warning infra/ops/capture-recovery-evidence.sh infra/ops/create-database-secrets.sh infra/ops/install-compose-ci.sh infra/ops/release-production.sh infra/ops/rollback-production.sh infra/ops/smoke-production.sh infra/ops/validate-production-load-fixture-runtime.sh infra/ops/validate-production-load-test-control-runtime.sh infra/runner-vm/install-guest.sh infra/tests/compose-release-cli-contract.test.sh infra/tests/power-evidence.test.sh infra/tests/production-load-disposable-sandbox.test.sh infra/tests/production-load-fixture-lifecycle.test.sh infra/tests/production-load-peer-credentials.test.sh infra/tests/production-load-test-control-runtime.test.sh infra/tests/recovery-evidence-entry.test.sh infra/tests/recovery-evidence-main.test.sh infra/tests/release-production.test.sh infra/tests/rollback-production.test.sh infra/tests/runner-firewall.test.sh infra/tests/runner-firewall-packets.test.sh infra/tests/runner-guest-installer.test.sh infra/tests/runner-vm-provision.test.sh infra/tests/smoke-production.test.sh",
  "shellcheck --severity=warning infra/tests/ingress-control-linux.test.sh",
  "shellcheck --severity=warning infra/ops/start-production-stack.sh infra/ops/recover-production-ingress.sh infra/tests/start-production-stack.test.sh infra/tests/start-production-stack-adversarial.test.sh infra/tests/ingress-recovery.test.sh",
  "shellcheck --severity=warning --exclude=SC2034 infra/ops/check-recovery.sh",
  "shellcheck --severity=warning --exclude=SC2128,SC2174,SC2178 infra/tests/power-recovery-check.test.sh",
  "bash -n scripts/backup/*.sh infra/docker/entrypoint.sh infra/ops/*.sh infra/runner/*.sh infra/tests/*.sh",
  "python3 infra/tests/runner-release-tree.test.py",
  "python3 infra/tests/release-tree-packaging.test.py",
  "python3 infra/tests/existing-container-baseline.test.py",
  "python3 infra/tests/capture-existing-containers.test.py",
  "sudo env PYTHONDONTWRITEBYTECODE=1 python3 infra/tests/capture-existing-containers-linux.test.py",
  "python3 infra/tests/test_production_load_browser_journey.py",
  "python3 infra/tests/test_production_load_control.py",
  "python3 infra/tests/test_production_load_peer_credentials.py",
  "sudo -n env PYTHONDONTWRITEBYTECODE=1 bash infra/tests/ingress-control-linux.test.sh",
  "sudo -n env PYTHONDONTWRITEBYTECODE=1 bash infra/tests/start-production-stack.test.sh",
  "sudo -n env PYTHONDONTWRITEBYTECODE=1 bash infra/tests/start-production-stack-adversarial.test.sh",
  "sudo -n env PYTHONDONTWRITEBYTECODE=1 bash infra/tests/ingress-recovery.test.sh",
  "bash infra/tests/runner-vm-provision.test.sh",
  "sudo env PYTHONDONTWRITEBYTECODE=1 bash infra/tests/runner-guest-installer.test.sh",
  "sudo env PYTHONDONTWRITEBYTECODE=1 bash infra/tests/runner-firewall.test.sh",
  "bash infra/tests/install-reviewed-docker-engine.sh",
  "sudo env PYTHONDONTWRITEBYTECODE=1 bash infra/tests/runner-firewall-packets.test.sh",
  "python3 infra/tests/recovery-evidence-helper.test.py",
  "python3 infra/tests/recovery-evidence-provenance.test.py",
  "python3 infra/tests/recovery-evidence-storage-health.test.py",
  "python3 infra/tests/recovery-evidence-atomic.test.py",
  "python3 infra/tests/recovery-evidence-collection.test.py",
  "python3 infra/tests/host-operations-compatibility.test.py",
  "sudo env PYTHONDONTWRITEBYTECODE=1 bash infra/tests/power-evidence.test.sh",
  "sudo env PYTHONDONTWRITEBYTECODE=1 bash infra/tests/power-recovery-check.test.sh",
  "sudo bash infra/tests/systemd-recovery.test.sh",
  "bash infra/tests/postgres-check.test.sh",
  "bash infra/tests/restic-backup.test.sh",
  "bash infra/ops/install-compose-ci.sh",
  "bash infra/tests/smoke-production.test.sh",
  releaseProductionRun,
  rollbackProductionRun,
  "bash infra/tests/redeploy-nuc.test.sh",
  "REQUIRE_COMPOSE_MAJOR=5 bash infra/tests/compose-release-cli-contract.test.sh",
  "sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0",
  "sudo -n env \"PATH=$PATH\" bash infra/tests/runner-reconciliation.test.sh",
  "bash infra/tests/runtime-validator-network-fixture.test.sh",
  "bash infra/tests/runtime-config.test.sh",
  "sudo -n bash infra/tests/cloudflare-runtime-config.test.sh",
  "bash infra/tests/glitchtip-setup.test.sh",
  "docker compose --env-file infra/env/compose.env.example config --quiet",
  "node infra/tests/validate-compose.mjs",
  "docker build --pull=false --tag learncoding-app:ci .",
  "docker build --pull=false --target regrade-worker --tag learncoding-regrade-worker:ci .",
];
// The historical serial `application` job above is now split into parallel jobs.
// expectedApplicationRuns stays the reviewed inventory: every non-setup line must
// land in exactly one new job, except the reviewed replacements listed below.
const rootNodeInstallRun =
  'sudo install -o root -g root -m 0755 "$(command -v node)" /usr/bin/node';
const reviewedDockerEngineRun = "bash infra/tests/install-reviewed-docker-engine.sh";
const infraAptRuns = [
  "sudo apt-get update",
  "sudo apt-get install --yes bubblewrap nftables shellcheck",
];
const applicationSetupRuns = new Set([
  rootNodeInstallRun,
  "npm ci",
  ...infraAptRuns,
  reviewedDockerEngineRun,
]);
const unitShardRun =
  "npx vitest run --coverage --maxWorkers=2 --shard=${{ matrix.shard }}/6 --reporter=blob --reporter=default --outputFile.blob=.vitest-reports/blob-${{ matrix.shard }}-6.json --coverage.thresholds.lines=0 --coverage.thresholds.functions=0 --coverage.thresholds.branches=0 --coverage.thresholds.statements=0";
const unitCoverageMergeRun = "npx vitest run --merge-reports=.vitest-reports --coverage";
// Exact PR-only additions; all historical executable projections stay strict.
const gitleaksProjection = [
  '      - run: if [[ "$GITHUB_EVENT_NAME" == pull_request ]]; then bash scripts/ci/install-gitleaks.sh; fi',
  '      - run: if [[ "$GITHUB_EVENT_NAME" == pull_request ]]; then node --test scripts/ci/gitleaks.test.mjs; fi',
  '      - run: if [[ "$GITHUB_EVENT_NAME" == pull_request ]]; then GITLEAKS_BASE_SHA="$(node -p \'require(process.env.GITHUB_EVENT_PATH).pull_request.base.sha\')" GITLEAKS_HEAD_SHA="$(node -p \'require(process.env.GITHUB_EVENT_PATH).pull_request.head.sha\')" bash scripts/ci/scan-gitleaks.sh; fi',
];
const retiredApplicationRuns = new Map([
  ["npm run test:coverage", [unitShardRun, unitCoverageMergeRun]],
]);
const applicationPartition = new Map([
  [
    "quick",
    [
      registrationRun,
      "npm run test:github-runner-context:registration",
      releaseRollbackRun,
      "npm run test:migration-ledger",
      "npm run test:backup-status-mail-authority:contract",
      "npm run test:email-outbox-writer-inventory",
      "npm run production-load:ci-registration",
      "npm run production-load:test-control:bundle",
      "npm run production-load:fixture-runtime:bundle",
      "npm run production-load:fixture-runtime:systemd",
      "npm run lint",
      "npm run typecheck",
      "npm run security:dependencies:known",
      "npm run security:secrets",
      "npm run security:encoding",
      "npm run security:api-surface",
      "npm run architecture:check",
      "npm run ai:eval -- --check",
      "npm run test:auth-boundary",
      "npm run content:brand:check",
      "npm run content:validate",
      "npm run test:practice-pool",
      "npm run projects:catalog:validate",
      "npm run dsa:parity:check",
      "npm run c-cpp:executable:check",
      "npm run java-python:executable:check",
      "npm run ai-code:executable:check",
      "npm run web:executable:check",
      "npm run audit:release",
      "npm run evidence:verify",
      "npm audit --omit=dev --audit-level=moderate",
      "node --test scripts/audit-development-dependencies.test.mjs",
      "node scripts/audit-development-dependencies.mjs",
      "node infra/tests/validate-static.mjs",
      "node --test infra/tests/database-secret-ceremony.test.mjs",
      "node --test infra/tests/systemd-documentation.test.mjs",
      "node --test infra/tests/database-least-privilege-static.test.mjs",
      "node --test infra/tests/runtime-validator-ingress-policy.test.mjs",
      "node --test infra/tests/production-load-peer-preflight.test.mjs infra/tests/production-load-postgres-socket.test.mjs infra/tests/production-load-systemd.test.mjs",
      "node --test infra/tests/runner-power-rehearsal-control.test.mjs",
      "node --test infra/tests/ingress-control-ci-registration.test.mjs infra/tests/ingress-systemd.test.mjs",
      "node infra/tests/runtime-validator-structure.test.mjs",
      "node infra/tests/runtime-validator-harness-contract.test.mjs",
    ],
  ],
  ["unit", []],
  ["unit-coverage", []],
  [
    "build",
    [
      "npm run build",
      "docker compose --env-file infra/env/compose.env.example config --quiet",
      "node infra/tests/validate-compose.mjs",
    ],
  ],
  [
    "docker-build",
    [
      "docker build --pull=false --tag learncoding-app:ci .",
      "docker build --pull=false --target regrade-worker --tag learncoding-regrade-worker:ci .",
    ],
  ],
  ["db-roles", ["npm run test:database-role-boundaries"]],
  [
    "infra-recovery",
    [
      "python3 infra/tests/existing-container-baseline.test.py",
      "python3 infra/tests/capture-existing-containers.test.py",
      "sudo env PYTHONDONTWRITEBYTECODE=1 python3 infra/tests/capture-existing-containers-linux.test.py",
      "python3 infra/tests/recovery-evidence-helper.test.py",
      "python3 infra/tests/recovery-evidence-provenance.test.py",
      "python3 infra/tests/recovery-evidence-storage-health.test.py",
      "python3 infra/tests/recovery-evidence-atomic.test.py",
      "python3 infra/tests/recovery-evidence-collection.test.py",
      "python3 infra/tests/host-operations-compatibility.test.py",
      "sudo env PYTHONDONTWRITEBYTECODE=1 bash infra/tests/power-evidence.test.sh",
      "sudo env PYTHONDONTWRITEBYTECODE=1 bash infra/tests/power-recovery-check.test.sh",
      "sudo bash infra/tests/systemd-recovery.test.sh",
      "bash infra/tests/postgres-check.test.sh",
      "bash infra/tests/restic-backup.test.sh",
    ],
  ],
  [
    "infra-release",
    [
      "python3 infra/tests/runner-release-tree.test.py",
      "python3 infra/tests/release-tree-packaging.test.py",
      "bash infra/ops/install-compose-ci.sh",
      "bash infra/tests/smoke-production.test.sh",
      releaseProductionRun,
      rollbackProductionRun,
      "bash infra/tests/redeploy-nuc.test.sh",
      "REQUIRE_COMPOSE_MAJOR=5 bash infra/tests/compose-release-cli-contract.test.sh",
    ],
  ],
  [
    "infra-host",
    [
      "CODESTEAD_DISPOSABLE_HOST=1 npm run production-load:fixture-runtime:lifecycle",
      'sudo env "PATH=$PATH" CODESTEAD_REQUIRE_LINUX_ROOT=1 npm run production-load:test-control:runtime',
      "CODESTEAD_DISPOSABLE_HOST=1 npm run production-load:peer-credentials",
      "CODESTEAD_DISPOSABLE_HOST=1 npm run production-load:disposable-sandbox",
      "shellcheck --severity=warning infra/ops/capture-recovery-evidence.sh infra/ops/create-database-secrets.sh infra/ops/install-compose-ci.sh infra/ops/release-production.sh infra/ops/rollback-production.sh infra/ops/smoke-production.sh infra/ops/validate-production-load-fixture-runtime.sh infra/ops/validate-production-load-test-control-runtime.sh infra/runner-vm/install-guest.sh infra/tests/compose-release-cli-contract.test.sh infra/tests/power-evidence.test.sh infra/tests/production-load-disposable-sandbox.test.sh infra/tests/production-load-fixture-lifecycle.test.sh infra/tests/production-load-peer-credentials.test.sh infra/tests/production-load-test-control-runtime.test.sh infra/tests/recovery-evidence-entry.test.sh infra/tests/recovery-evidence-main.test.sh infra/tests/release-production.test.sh infra/tests/rollback-production.test.sh infra/tests/runner-firewall.test.sh infra/tests/runner-firewall-packets.test.sh infra/tests/runner-guest-installer.test.sh infra/tests/runner-vm-provision.test.sh infra/tests/smoke-production.test.sh",
      "shellcheck --severity=warning infra/tests/ingress-control-linux.test.sh",
      "shellcheck --severity=warning infra/ops/start-production-stack.sh infra/ops/recover-production-ingress.sh infra/tests/start-production-stack.test.sh infra/tests/start-production-stack-adversarial.test.sh infra/tests/ingress-recovery.test.sh",
      "shellcheck --severity=warning --exclude=SC2034 infra/ops/check-recovery.sh",
      "shellcheck --severity=warning --exclude=SC2128,SC2174,SC2178 infra/tests/power-recovery-check.test.sh",
      "bash -n scripts/backup/*.sh infra/docker/entrypoint.sh infra/ops/*.sh infra/runner/*.sh infra/tests/*.sh",
      "python3 infra/tests/test_production_load_browser_journey.py",
      "python3 infra/tests/test_production_load_control.py",
      "python3 infra/tests/test_production_load_peer_credentials.py",
      "sudo -n env PYTHONDONTWRITEBYTECODE=1 bash infra/tests/ingress-control-linux.test.sh",
      "sudo -n env PYTHONDONTWRITEBYTECODE=1 bash infra/tests/start-production-stack.test.sh",
      "sudo -n env PYTHONDONTWRITEBYTECODE=1 bash infra/tests/start-production-stack-adversarial.test.sh",
      "sudo -n env PYTHONDONTWRITEBYTECODE=1 bash infra/tests/ingress-recovery.test.sh",
      "bash infra/tests/runner-vm-provision.test.sh",
      "sudo env PYTHONDONTWRITEBYTECODE=1 bash infra/tests/runner-guest-installer.test.sh",
      "sudo env PYTHONDONTWRITEBYTECODE=1 bash infra/tests/runner-firewall.test.sh",
      "sudo env PYTHONDONTWRITEBYTECODE=1 bash infra/tests/runner-firewall-packets.test.sh",
    ],
  ],
  [
    "infra-sandbox",
    [
      "sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0",
      "sudo -n env \"PATH=$PATH\" bash infra/tests/runner-reconciliation.test.sh",
      "bash infra/tests/runtime-validator-network-fixture.test.sh",
      "bash infra/tests/runtime-config.test.sh",
      "sudo -n bash infra/tests/cloudflare-runtime-config.test.sh",
      "bash infra/tests/glitchtip-setup.test.sh",
    ],
  ],
]);

function requireApplicationPartition() {
  const placed = [...applicationPartition.values()].flat();
  if (new Set(placed).size !== placed.length) {
    fail("a historical application step is placed in more than one split job");
  }
  for (const command of placed) {
    if (applicationSetupRuns.has(command)) {
      fail(`setup step ${command} must not be counted as a partitioned gate`);
    }
  }
  const expected = expectedApplicationRuns
    .filter((command) => !applicationSetupRuns.has(command))
    .sort();
  const actual = [...placed, ...retiredApplicationRuns.keys()].sort();
  if (actual.join("\n") !== expected.join("\n")) {
    fail("split CI jobs no longer cover the historical application steps exactly once");
  }
}
requireApplicationPartition();

const reviewedJobNames = [
  "changes",
  "quick",
  "unit",
  "unit-coverage",
  "build",
  "docker-build",
  "db-roles",
  "infra-recovery",
  "infra-release",
  "infra-host",
  "infra-sandbox",
  "ci-ok",
  "application-images",
  "production-topology",
  "backup-safety",
  "backup-production-e2e",
  "postgres-integration",
  "postgres-migrations",
  "postgres-integration-shards",
  "integration-mail-races",
  "curriculum-runtime",
  "curriculum-verify",
  "curriculum-dsa-parity",
  "curriculum-dsa-parity-merge",
  "auth-browser",
  "browser",
];
const aptTimeoutProjection = [
  "      - run: |",
  "          set -Eeuo pipefail",
  "          printf '%s\\n' 'Acquire::http::Timeout \"20\";' 'Acquire::https::Timeout \"20\";' 'Acquire::Retries \"3\";' | sudo tee /etc/apt/apt.conf.d/99timeouts >/dev/null",
  "          for source in /etc/apt/sources.list.d/ubuntu.sources /etc/apt/sources.list; do",
  "            if [[ -f \"$source\" ]]; then",
  "              sudo sed -i 's/azure.archive.ubuntu.com/archive.ubuntu.com/g' \"$source\"",
  "            fi",
  "          done",
];

const checkoutProjection = [
  "      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1",
  "        with:",
  "          persist-credentials: false",
];
const applicationCheckoutProjection = [
  ...checkoutProjection,
  "          fetch-depth: 0",
];
const setupNodeProjection = [
  "      - uses: actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1 # v7.1.0",
  "        with:",
  "          node-version: 22.23.1",
  "          cache: npm",
];
const dockerSetupProjection = [
  "      - uses: ./.github/actions/setup-docker",
];
const dockerSetupAction = [
  "name: Set up Docker with containerd image store",
  "description: Installs Docker and tries once more when the download or start fails.",
  "runs:",
  "  using: composite",
  "  steps:",
  "    - id: first",
  "      continue-on-error: true",
  "      uses: docker/setup-docker-action@3f1ab1ab0e29231562e4db4ca600c1a49653bac6 # v5.7.0",
  "      with:",
  "        set-host: true",
  "        daemon-config: |",
  "          {",
  '            "features": {',
  '              "containerd-snapshotter": true',
  "            }",
  "          }",
  "    - if: steps.first.outcome == 'failure'",
  "      uses: docker/setup-docker-action@3f1ab1ab0e29231562e4db4ca600c1a49653bac6 # v5.7.0",
  "      with:",
  "        set-host: true",
  "        daemon-config: |",
  "          {",
  '            "features": {',
  '              "containerd-snapshotter": true',
  "            }",
  "          }",
];
// Jobs that only execute the runtime images may reuse archives. curriculum-runtime
// scans and records the images, so its projection keeps the uncached build.
const cachedRuntimeBuildProjection = [
  "      - uses: actions/cache@55cc8345863c7cc4c66a329aec7e433d2d1c52a9 # v6.1.0",
  "        with:",
  "          path: ${{ runner.temp }}/runtime-archives",
  "          key: runtime-archives-v1-${{ hashFiles('services/runner/runtime/Dockerfile', 'services/runner/runtime/.dockerignore', 'services/runner/runtime/harness.c', 'services/runner/runtime/images.env', 'services/runner/runtime/manage-images.mjs', 'services/runner/runtime/runtime-operations.mjs') }}",
  "      - run: npm run runtime:build",
  "        working-directory: services/runner",
  "        env:",
  "          RUNTIME_ARCHIVE_CACHE_DIR: ${{ runner.temp }}/runtime-archives",
];
const topologyDockerProjection = [
  "      - run: |",
  "          set -Eeuo pipefail",
  "          expected_endpoint=\u0027unix:///var/run/docker.sock\u0027",
  '          current_context="$(docker context show)"',
  '          current_endpoint="$(docker context inspect --format \u0027{{.Endpoints.docker.Host}}\u0027 "$current_context")"',
  '          effective_endpoint="${DOCKER_HOST:-$current_endpoint}"',
  '          if [[ "$current_endpoint" != "$expected_endpoint" || "$effective_endpoint" != "$expected_endpoint" || ! -S /var/run/docker.sock ]]; then',
  '            echo "The topology job requires the disposable host system Docker socket." \u003e\u00262',
  "            exit 1",
  "          fi",
  '          container_ids="$(docker ps -aq)"',
  '          if [[ -n "$container_ids" ]]; then',
  '            echo "The topology job refuses a host with pre-existing containers." \u003e\u00262',
  "            exit 1",
  "          fi",
  "          readonly docker_package_version=\u00275:29.6.1-1~ubuntu.24.04~noble\u0027",
  "          readonly docker_gpg_sha256=\u00271500c1f56fa9e26b9b8f42452a553675796ade0807cdce11975eb98170b3a570\u0027",
  '          docker_gpg_key="$(mktemp)"',
  '          trap \u0027rm -f -- "$docker_gpg_key"\u0027 EXIT',
  "          curl --fail --silent --show-error --location \\",
  "            https://download.docker.com/linux/ubuntu/gpg \\",
  '            --output "$docker_gpg_key"',
  '          printf \u0027%s  %s\\n\u0027 "$docker_gpg_sha256" "$docker_gpg_key" | sha256sum --check --status',
  "          . /etc/os-release",
  '          [[ "$ID" == ubuntu \u0026\u0026 "$VERSION_CODENAME" == noble ]] || {',
  '            echo "The reviewed Docker package is pinned to Ubuntu 24.04 noble." \u003e\u00262',
  "            exit 1",
  "          }",
  "          sudo install -m 0755 -d /etc/apt/keyrings",
  '          sudo install -m 0644 "$docker_gpg_key" /etc/apt/keyrings/docker.asc',
  "          printf \u0027deb [arch=%s signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu %s stable\\n\u0027 \\",
  '            "$(dpkg --print-architecture)" "$VERSION_CODENAME" \\',
  "            | sudo tee /etc/apt/sources.list.d/docker.list \u003e/dev/null",
  "          conflicting_packages=(",
  "            docker.io docker-doc docker-compose docker-compose-v2 podman-docker",
  "            containerd runc moby-engine moby-cli moby-buildx moby-compose",
  "          )",
  "          installed_conflicts=()",
  '          for package in "${conflicting_packages[@]}"; do',
  '            if dpkg-query -W -f=\u0027${db:Status-Abbrev}\u0027 "$package" 2\u003e/dev/null | grep -q \u0027^ii \u0027; then',
  '              installed_conflicts+=("$package")',
  "            fi",
  "          done",
  "          if ((${#installed_conflicts[@]} \u003e 0)); then",
  '            sudo apt-get remove --yes "${installed_conflicts[@]}"',
  "          fi",
  "          sudo apt-get update",
  '          apt-cache madison docker-ce | awk \u0027{print $3}\u0027 | grep -Fx -- "$docker_package_version" \u003e/dev/null',
  '          apt-cache madison docker-ce-cli | awk \u0027{print $3}\u0027 | grep -Fx -- "$docker_package_version" \u003e/dev/null',
  "          sudo apt-get install --yes --no-install-recommends --allow-downgrades \\",
  "            docker-ce=$docker_package_version \\",
  "            docker-ce-cli=$docker_package_version \\",
  "            containerd.io \\",
  "            docker-buildx-plugin",
  "          sudo systemctl enable --now docker.service",
  "      - run: bash scripts/ci/install-docker-compose.sh",
  "      - run: |",
  "          set -Eeuo pipefail",
  '          [[ "$(docker version --format \u0027{{.Client.Version}}\u0027)" == 29.6.1 ]]',
  '          [[ "$(docker version --format \u0027{{.Server.Version}}\u0027)" == 29.6.1 ]]',
  '          compose_version="$(docker compose version --short)"',
  '          [[ "${compose_version#v}" == 5.3.1 ]]',
  '          current_context="$(docker context show)"',
  '          current_endpoint="$(docker context inspect --format \u0027{{.Endpoints.docker.Host}}\u0027 "$current_context")"',
  '          [[ "$current_endpoint" == unix:///var/run/docker.sock ]]',
  '          [[ "${DOCKER_HOST:-$current_endpoint}" == unix:///var/run/docker.sock ]]',
  "          [[ -S /var/run/docker.sock ]]",
  '          container_ids="$(docker ps -aq)"',
  '          [[ -z "$container_ids" ]]',
];
const trivySetupProjection = [
  // These jobs default to working-directory services/runner.
  "      - run: bash \"$GITHUB_WORKSPACE/scripts/ci/install-trivy.sh\"",
  '      - run: trivy image --cache-dir "$RUNTIME_TRIVY_CACHE_DIR" --download-db-only',
  '      - run: trivy image --cache-dir "$RUNTIME_TRIVY_CACHE_DIR" --download-java-db-only',
];
function runnerCacheInitializationProjection(variable, suffix) {
  return [
    "      - run: |",
    "          set -Eeuo pipefail",
    `          printf '${variable}=%s/${suffix}\\n' "$RUNNER_TEMP" >> "$GITHUB_ENV"`,
  ];
}
const applicationImageTrivyProjection = [
  "      - run: bash scripts/ci/install-trivy.sh",
  '      - run: trivy image --cache-dir "$APP_IMAGE_TRIVY_CACHE_DIR" --download-db-only',
  '      - run: trivy image --cache-dir "$APP_IMAGE_TRIVY_CACHE_DIR" --download-java-db-only',
];
const applicationImageEvidenceUploadProjection = [
  "      - uses: actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7.0.2",
  "        if: always()",
  "        with:",
  "          name: application-image-release-evidence",
  "          path: |",
  "            dist/application-images/application-inspection.json",
  "            dist/application-images/application-images.env",
  "            dist/application-images/application-images.json",
  "            dist/application-images/application-security/**",
  "            dist/application-images/.application-security.failed-*/**",
  "          if-no-files-found: warn",
  "          include-hidden-files: true",
  "          retention-days: 14",
];
function runtimeEvidenceUploadProjection(artifactName) {
  return [
    "      - uses: actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7.0.2",
    "        if: always()",
    "        with:",
    `          name: ${artifactName}`,
    "          path: |",
    "            services/runner/dist/runtime-inspection.json",
    "            services/runner/dist/runtime-images.env",
    "            services/runner/dist/runtime-images.json",
    "            services/runner/dist/runtime-security/**",
    "            services/runner/dist/.runtime-security.failed-*/**",
    "          if-no-files-found: warn",
    "          include-hidden-files: true",
    "          retention-days: 14",
  ];
}

const canonicalPostgresProjection = projectPostgresCiProjectionContract(
  postgresCiProjectionThrough0069,
);

// Files excluded from unit coverage are exercised only by the PostgreSQL
// integration gate, so every one of them must trigger that gate on PRs.
const integrationOnlyCoverageFiles = [
  "src/lib/daily-review/service.ts",
  "src/lib/learning-service/drizzle-store.ts",
  "src/lib/community/service.ts",
  "src/lib/curriculum-publication/admin-service.ts",
  "src/lib/career/service.ts",
  "src/lib/projects/module-project-service.ts",
];
const databasePathFilterProjection = [
  "            database-paths:",
  "              - .github/workflows/ci.yml",
  "              - package.json",
  "              - package-lock.json",
  "              - compose.yaml",
  "              - drizzle/**",
  "              - integration/**",
  "              - vitest.integration.config.ts",
  "              - scripts/**",
  "              - infra/**",
  "              - src/**",
];
function requireIntegrationOnlyFilesGateDatabase() {
  const vitestConfig = readFileSync(resolve(repoRoot, "vitest.config.ts"), "utf8");
  const excludeBlock = /coverage:\s*\{[\s\S]*?exclude:\s*\[([\s\S]*?)\]/u.exec(
    vitestConfig,
  )?.[1];
  if (excludeBlock === undefined) {
    fail("vitest.config.ts coverage.exclude list is missing");
  }
  const excluded = [...excludeBlock.matchAll(/"([^"]+)"/gu)]
    .map((match) => match[1])
    .filter((file) => !file.startsWith("src/lib/db/"))
    .sort();
  if (excluded.join("\n") !== [...integrationOnlyCoverageFiles].sort().join("\n")) {
    fail("every unit-coverage exclusion must be listed in the database path gate");
  }
}
requireIntegrationOnlyFilesGateDatabase();

const reviewedDatabaseGateLines = [...postgresCiRuntimePolicy.databaseGateLines];
// The race suites are excluded from the integration shards by one glob and run
// as matrix parts instead. Every file the glob excludes must be a matrix part,
// so each integration file still runs exactly once.
const mailRacesParts = [...postgresCiRuntimePolicy.mailRacesIntegrationParts];
const mailRacesGlob = "mail-delivery-races-*.integration.test.ts";
const mailRacesFiles = readdirSync(resolve(repoRoot, "integration"))
  .filter((file) => /^mail-delivery-races-[a-z0-9-]+\.integration\.test\.ts$/u.test(file))
  .sort();
if (
  postgresCiRuntimePolicy.mailRacesIntegrationCommand !==
    "npm run test:integration -- integration/mail-delivery-races-${{ matrix.part }}.integration.test.ts" ||
  !postgresCiRuntimePolicy.integrationShardCommand.includes(`! -name '${mailRacesGlob}' `) ||
  mailRacesFiles.join("\n") !==
    mailRacesParts.map((part) => `mail-delivery-races-${part}.integration.test.ts`).sort().join("\n") ||
  readdirSync(resolve(repoRoot, "integration")).includes("mail-delivery-races.integration.test.ts")
) {
  fail("the integration split must run every race suite exactly once, as a matrix part");
}

// The remaining integration files are split into shards of the sorted list by
// 1-based position modulo the shard count. Every shard, 0 included, runs as a
// matrix shard of postgres-integration-shards; together they must partition the
// files: every shard non-empty (an empty argument list would run every file)
// and each file in exactly one shard.
const integrationShardCount = postgresCiRuntimePolicy.integrationShardCount;
const integrationMatrixShards = [...postgresCiRuntimePolicy.integrationMatrixShards];
const shardedIntegrationFiles = readdirSync(resolve(repoRoot, "integration"))
  .filter((file) => /\.integration\.test\.ts$/u.test(file) && !file.startsWith("mail-delivery-races-"))
  .sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
const integrationShardListing =
  "npm run test:integration -- $(find integration -maxdepth 1 -type f -name '*.integration.test.ts' ! -name 'mail-delivery-races-*.integration.test.ts' | LC_ALL=C sort | awk ";
const integrationShards = integrationMatrixShards;
const filesByIntegrationShard = integrationShards.map((shard) =>
  shardedIntegrationFiles.filter((_file, index) => (index + 1) % integrationShardCount === shard));
if (
  !Number.isInteger(integrationShardCount) || integrationShardCount < 2 ||
  integrationShards.join(",") !==
    Array.from({ length: integrationShardCount }, (_value, shard) => shard).join(",") ||
  postgresCiRuntimePolicy.integrationShardCommand !==
    `${integrationShardListing}-v shard=\${{ matrix.shard }} 'NR % ${integrationShardCount} == shard')` ||
  filesByIntegrationShard.some((files) => files.length === 0) ||
  [...filesByIntegrationShard.flat()].sort().join("\n") !== [...shardedIntegrationFiles].sort().join("\n") ||
  new Set(filesByIntegrationShard.flat()).size !== shardedIntegrationFiles.length
) {
  fail("the integration shards must partition every non-race integration file exactly once");
}

const rootNodeInstallProjection = [`      - run: ${rootNodeInstallRun}`];
const playwrightCacheProjection = (suffix) => [
  "      - run: node -e 'const fs = require(\"node:fs\"); const version = require(\"./package-lock.json\").packages[\"node_modules/playwright\"].version; fs.appendFileSync(process.env.GITHUB_OUTPUT, `version=${version}\\n`);'",
  "        id: playwright-version",
  "      - run: |",
  "          sudo install -d -o \"$(id -u)\" -g \"$(id -g)\" /var/cache/apt/archives",
  "          sudo rm -f /etc/apt/apt.conf.d/docker-clean",
  "          printf '%s\\n' 'APT::Keep-Downloaded-Packages \"true\";' 'Binary::apt::APT::Keep-Downloaded-Packages \"true\";' | sudo tee /etc/apt/apt.conf.d/99-ci-cache >/dev/null",
  "          printf 'image=%s\\n' \"$ImageVersion\" >> \"$GITHUB_OUTPUT\"",
  "          printf 'week=%s\\n' \"$(date -u +%G-%V)\" >> \"$GITHUB_OUTPUT\"",
  "        id: apt-cache-config",
  "      - uses: actions/cache@55cc8345863c7cc4c66a329aec7e433d2d1c52a9 # v6.1.0",
  "        with:",
  "          path: /var/cache/apt/archives/*.deb",
  "          key: apt-playwright-v2-${{ runner.os }}-${{ runner.arch }}-${{ steps.apt-cache-config.outputs.image }}-${{ steps.playwright-version.outputs.version }}-" + suffix + "-${{ steps.apt-cache-config.outputs.week }}",
  "          restore-keys: apt-playwright-v2-${{ runner.os }}-${{ runner.arch }}-${{ steps.apt-cache-config.outputs.image }}-${{ steps.playwright-version.outputs.version }}-" + suffix + "-",
  "      - uses: actions/cache@55cc8345863c7cc4c66a329aec7e433d2d1c52a9 # v6.1.0",
  "        id: playwright-cache",
  "        with:",
  "          path: ~/.cache/ms-playwright",
  "          key: playwright-v1-${{ runner.os }}-${{ runner.arch }}-${{ steps.playwright-version.outputs.version }}-" + suffix,
];
const trivyCacheProjection = (directory) => [
  '      - run: echo "day=$(date -u +%F)" >> "$GITHUB_OUTPUT"',
  "        id: trivy-day",
  "      - uses: actions/cache@55cc8345863c7cc4c66a329aec7e433d2d1c52a9 # v6.1.0",
  "        with:",
  `          path: \${{ runner.temp }}/${directory}`,
  "          key: trivy-db-v0.69.3-${{ steps.trivy-day.outputs.day }}",
];
const infraGateLines = [
  "    needs: changes",
  "    if: needs.changes.outputs.infra == 'true'",
];
const partitionRuns = (job) =>
  applicationPartition.get(job).map((command) => `      - run: ${command}`);
const infraShellPrelude = [
  ...setupNodeProjection,
  ...rootNodeInstallProjection,
  "      - run: npm ci",
];
const ciOkNeeds = [
  "changes",
  "quick",
  "unit",
  "unit-coverage",
  "build",
  "docker-build",
  "db-roles",
  "infra-recovery",
  "infra-release",
  "infra-host",
  "infra-sandbox",
  "production-topology",
  "application-images",
  "backup-safety",
  "backup-production-e2e",
  "postgres-integration",
  "postgres-migrations",
  "postgres-integration-shards",
  "integration-mail-races",
  "curriculum-runtime",
  "curriculum-verify",
  "curriculum-dsa-parity",
  "curriculum-dsa-parity-merge",
  "auth-browser",
  "browser",
];
const ciOkScript = [
  "      - run: |",
  "          set -Eeuo pipefail",
  "          gate_of() {",
  '            case "$1" in',
  "              infra-recovery|infra-release|infra-host|infra-sandbox) echo infra ;;",
  "              production-topology) echo topology ;;",
  "              application-images) echo images ;;",
  "              curriculum-runtime|curriculum-verify|curriculum-dsa-parity|curriculum-dsa-parity-merge) echo curriculum ;;",
  "              auth-browser|browser) echo browser ;;",
  "              postgres-integration|postgres-migrations|postgres-integration-shards|integration-mail-races) echo database ;;",
  "              *) echo '' ;;",
  "            esac",
  "          }",
  "          status=0",
  "          while IFS=$'\\t' read -r job result; do",
  '            if [[ "$result" == success ]]; then',
  "              continue",
  "            fi",
  '            if [[ "$result" == skipped ]]; then',
  '              if [[ "$job" == backup-safety || "$job" == backup-production-e2e ]]; then',
  '                echo "$job is parked (if: false)"',
  "                continue",
  "              fi",
  '              gate="$(gate_of "$job")"',
  `              if [[ -n "$gate" && "$(jq -r --arg gate "$gate" '.changes.outputs[$gate] // ""' <<<"$NEEDS_JSON")" == false ]]; then`,
  '                echo "$job skipped: its $gate path filter is false"',
  "                continue",
  "              fi",
  "            fi",
  '            echo "::error::$job finished as $result"',
  "            status=1",
  "          done < <(jq -r 'to_entries[] | [.key, .value.result] | @tsv' <<<\"$NEEDS_JSON\")",
  '          exit "$status"',
  "        env:",
  "          NEEDS_JSON: ${{ toJSON(needs) }}",
];
// ci-ok is the single required check, so it must depend on every other job.
if (
  [...ciOkNeeds].sort().join("\n") !==
  reviewedJobNames.filter((name) => name !== "ci-ok").sort().join("\n")
) {
  fail("ci-ok must need every reviewed CI job");
}
const browserMatrixInclude =
  `        include: \${{ fromJSON(github.event_name == 'pull_request' && '[{"project":"chromium","browser":"chromium","shard":"1/3"},{"project":"chromium","browser":"chromium","shard":"2/3"},{"project":"chromium","browser":"chromium","shard":"3/3"}]' || '[{"project":"chromium","browser":"chromium","shard":"1/3"},{"project":"chromium","browser":"chromium","shard":"2/3"},{"project":"chromium","browser":"chromium","shard":"3/3"},{"project":"firefox","browser":"firefox","shard":"1/1"},{"project":"webkit","browser":"webkit","shard":"1/2"},{"project":"webkit","browser":"webkit","shard":"2/2"},{"project":"tablet-safari","browser":"webkit","shard":"1/1"},{"project":"small-mobile","browser":"webkit","shard":"1/1"},{"project":"mobile-safari","browser":"webkit","shard":"1/2"},{"project":"mobile-safari","browser":"webkit","shard":"2/2"}]') }}`;

const reviewedJobContracts = new Map([
  [
    "changes",
    [
      "    runs-on: ubuntu-24.04",
      "    timeout-minutes: 5",
      "    permissions:",
      "      contents: read",
      "      pull-requests: read",
      "    outputs:",
      "      browser: ${{ github.event_name != 'pull_request' || steps.filter.outputs['browser-paths'] == 'true' }}",
      "      curriculum: ${{ github.event_name != 'pull_request' || steps.filter.outputs['curriculum-paths'] == 'true' }}",
      "      images: ${{ github.event_name != 'pull_request' || steps.filter.outputs['images-paths'] == 'true' }}",
      "      backup: ${{ github.event_name != 'pull_request' || steps.filter.outputs['backup-paths'] == 'true' }}",
      "      topology: ${{ github.event_name != 'pull_request' || steps.filter.outputs['topology-paths'] == 'true' }}",
      "      infra: ${{ github.event_name != 'pull_request' || steps.filter.outputs['infra-paths'] == 'true' }}",
      "      database: ${{ github.event_name != 'pull_request' || steps.filter.outputs['database-paths'] == 'true' }}",
      "    steps:",
      "      - uses: dorny/paths-filter@ceb8a2b8f2d89434be7ff52d3de7ec3738c5cc9d # v4.0.3",
      "        id: filter",
      "        if: github.event_name == 'pull_request'",
      "        with:",
      "          filters: |",
      "            browser-paths:",
      "              - .github/workflows/ci.yml",
      "              - package.json",
      "              - package-lock.json",
      "              - src/**",
      "              - e2e/**",
      "              - public/**",
      "              - content/**",
      "              - scripts/**",
      "              - next.config.*",
      "              - playwright.config.*",
      "              - tsconfig.json",
      "            curriculum-paths:",
      "              - .github/workflows/ci.yml",
      "              - .github/actions/**",
      "              - package.json",
      "              - package-lock.json",
      "              - services/runner/**",
      "              - content/**",
      "              - scripts/**",
      "              - src/lib/content/**",
      "              - docs/evidence/**",
      "            images-paths:",
      "              - .github/workflows/ci.yml",
      "              - .github/actions/**",
      "              - package.json",
      "              - package-lock.json",
      "              - Dockerfile",
      "              - .dockerignore",
      "              - scripts/app-images/**",
      "              - scripts/lib/image-security/**",
      "              - infra/docker/**",
      "              - next.config.*",
      "            backup-paths:",
      "              - .github/workflows/ci.yml",
      "              - compose.yaml",
      "              - scripts/backup/**",
      "              - scripts/verify-restored-backup*",
      "              - infra/**",
      "            topology-paths:",
      "              - .github/workflows/ci.yml",
      "              - compose.yaml",
      "              - Dockerfile",
      "              - drizzle/**",
      "              - scripts/**",
      "              - infra/**",
      "            infra-paths:",
      "              - .github/workflows/**",
      "              - package.json",
      "              - package-lock.json",
      "              - compose.yaml",
      "              - Dockerfile",
      "              - scripts/**",
      "              - infra/**",
      ...databasePathFilterProjection,
    ],
  ],
  [
    "quick",
    [
      "    runs-on: ubuntu-24.04",
      "    timeout-minutes: 20",
      "    steps:",
      ...applicationCheckoutProjection,
      ...setupNodeProjection,
      ...rootNodeInstallProjection,
      ...gitleaksProjection,
      "      - run: node --test scripts/ci/install-playwright-deps.test.mjs",
      "      - run: npm ci",
      ...partitionRuns("quick"),
    ],
  ],
  [
    "unit",
    [
      "    name: \"unit tests (shard ${{ matrix.shard }}/6)\"",
      "    runs-on: ubuntu-24.04",
      "    timeout-minutes: 20",
      "    strategy:",
      "      fail-fast: false",
      "      matrix:",
      "        shard: [1, 2, 3, 4, 5, 6]",
      "    steps:",
      ...checkoutProjection,
      ...setupNodeProjection,
      "      - run: npm ci",
      `      - run: ${unitShardRun}`,
      "      - uses: actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7.0.2",
      "        with:",
      "          name: unit-blob-${{ matrix.shard }}",
      "          path: .vitest-reports/",
      "          if-no-files-found: error",
      "          include-hidden-files: true",
      "          retention-days: 1",
    ],
  ],
  [
    "unit-coverage",
    [
      "    runs-on: ubuntu-24.04",
      "    timeout-minutes: 15",
      "    needs: unit",
      "    steps:",
      ...checkoutProjection,
      ...setupNodeProjection,
      "      - run: npm ci",
      "      - uses: actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333 # v8.0.2",
      "        with:",
      "          pattern: unit-blob-*",
      "          path: .vitest-reports",
      "          merge-multiple: true",
      `      - run: ${unitCoverageMergeRun}`,
    ],
  ],
  [
    "build",
    [
      "    runs-on: ubuntu-24.04",
      "    timeout-minutes: 20",
      "    steps:",
      ...checkoutProjection,
      ...setupNodeProjection,
      "      - run: npm ci",
      ...partitionRuns("build"),
    ],
  ],
  [
    "docker-build",
    [
      "    runs-on: ubuntu-24.04",
      "    timeout-minutes: 30",
      "    steps:",
      ...aptTimeoutProjection,
      ...checkoutProjection,
      `      - run: ${reviewedDockerEngineRun}`,
      ...partitionRuns("docker-build"),
    ],
  ],
  [
    "db-roles",
    [
      "    runs-on: ubuntu-24.04",
      "    timeout-minutes: 20",
      "    steps:",
      ...checkoutProjection,
      ...setupNodeProjection,
      "      - run: npm ci",
      ...partitionRuns("db-roles"),
    ],
  ],
  [
    "infra-recovery",
    [
      "    name: \"infra: power loss & recovery\"",
      "    runs-on: ubuntu-24.04",
      "    timeout-minutes: 30",
      ...infraGateLines,
      "    steps:",
      ...aptTimeoutProjection,
      ...checkoutProjection,
      ...infraShellPrelude,
      ...infraAptRuns.map((command) => `      - run: ${command}`),
      ...partitionRuns("infra-recovery"),
    ],
  ],
  [
    "infra-release",
    [
      "    name: \"infra: release & rollback\"",
      "    runs-on: ubuntu-24.04",
      "    timeout-minutes: 30",
      ...infraGateLines,
      "    steps:",
      ...aptTimeoutProjection,
      ...applicationCheckoutProjection,
      ...infraShellPrelude,
      ...infraAptRuns.map((command) => `      - run: ${command}`),
      ...partitionRuns("infra-release").slice(0, 2),
      `      - run: ${reviewedDockerEngineRun}`,
      ...partitionRuns("infra-release").slice(2),
    ],
  ],
  [
    "infra-host",
    [
      "    name: \"infra: ingress, runner VM & host load tests\"",
      "    runs-on: ubuntu-24.04",
      "    timeout-minutes: 30",
      ...infraGateLines,
      "    steps:",
      ...aptTimeoutProjection,
      ...checkoutProjection,
      ...infraShellPrelude,
      ...partitionRuns("infra-host").slice(0, 4),
      ...infraAptRuns.map((command) => `      - run: ${command}`),
      ...partitionRuns("infra-host").slice(4, -1),
      `      - run: ${reviewedDockerEngineRun}`,
      ...partitionRuns("infra-host").slice(-1),
    ],
  ],
  [
    "infra-sandbox",
    [
      "    name: \"infra: runtime sandbox & config\"",
      "    runs-on: ubuntu-24.04",
      "    timeout-minutes: 30",
      ...infraGateLines,
      "    steps:",
      ...aptTimeoutProjection,
      ...checkoutProjection,
      ...infraShellPrelude,
      ...infraAptRuns.map((command) => `      - run: ${command}`),
      `      - run: ${reviewedDockerEngineRun}`,
      ...partitionRuns("infra-sandbox"),
    ],
  ],
  [
    "postgres-integration-shards",
    [
      '    name: "database: integration files (shard ${{ matrix.shard }})"',
      "    runs-on: ubuntu-24.04",
      "    timeout-minutes: 30",
      ...reviewedDatabaseGateLines,
      "    strategy:",
      "      fail-fast: false",
      "      matrix:",
      `        shard: [${integrationMatrixShards.join(", ")}]`,
      "    steps:",
      ...checkoutProjection,
      ...setupNodeProjection,
      "      - run: npm ci",
      `      - run: ${postgresCiRuntimePolicy.integrationShardCommand}`,
      "        env:",
      "          INTEGRATION_TOPOLOGY: ${{ matrix.shard == 0 && 'full' || 'single' }}",
    ],
  ],
  [
    "integration-mail-races",
    [
      '    name: "database: mail delivery races (${{ matrix.part }})"',
      "    runs-on: ubuntu-24.04",
      "    timeout-minutes: 30",
      ...reviewedDatabaseGateLines,
      "    strategy:",
      "      fail-fast: false",
      "      matrix:",
      `        part: [${mailRacesParts.join(", ")}]`,
      "    steps:",
      ...checkoutProjection,
      ...setupNodeProjection,
      "      - run: npm ci",
      `      - run: ${postgresCiRuntimePolicy.mailRacesIntegrationCommand}`,
      "        env:",
      "          INTEGRATION_TOPOLOGY: single",
    ],
  ],
  [
    "ci-ok",
    [
      "    runs-on: ubuntu-24.04",
      "    timeout-minutes: 5",
      "    needs:",
      ...ciOkNeeds.map((job) => `      - ${job}`),
      "    if: always()",
      "    steps:",
      ...ciOkScript,
    ],
  ],
  [
    "application-images",
    [
      "    runs-on: ubuntu-24.04",
      "    timeout-minutes: 90",
      "    needs: changes",
      "    if: needs.changes.outputs.images == 'true'",
      "    env:",
      "      APP_IMAGE_SOURCE_REPOSITORY: ${{ github.server_url }}/${{ github.repository }}",
      "      APP_IMAGE_SOURCE_REVISION: ${{ github.sha }}",
      "    steps:",
      ...checkoutProjection,
      ...runnerCacheInitializationProjection(
        "APP_IMAGE_TRIVY_CACHE_DIR",
        "application-image-trivy-cache",
      ),
      ...setupNodeProjection,
      "      - run: npm ci",
      ...dockerSetupProjection,
      "      - run: npm run app-images:test",
      "      - run: npm run app-images:build",
      "      - run: npm run app-images:inspect",
      ...trivyCacheProjection("application-image-trivy-cache"),
      ...applicationImageTrivyProjection,
      "      - run: npm run app-images:scan",
      "      - run: npm run app-images:record",
      ...applicationImageEvidenceUploadProjection,
    ],
  ],
  [
    "production-topology",
    [
      "    runs-on: ubuntu-24.04",
      "    timeout-minutes: 45",
      "    needs: changes",
      "    if: needs.changes.outputs.topology == 'true'",
      "    env:",
      '      CODESTEAD_DISPOSABLE_DOCKER_DAEMON: "1"',
      '      CODESTEAD_TOPOLOGY_RESTART_DOCKER: "1"',
      "    steps:",
      ...aptTimeoutProjection,
      ...checkoutProjection,
      ...topologyDockerProjection,
      "      - run: node infra/tests/production-topology-ci-registration.test.mjs",
      "      - run: |",
      "          bash -n infra/tests/production-topology.test.sh infra/tests/production-topology-early-cleanup.test.sh",
      "          bash infra/tests/production-topology-early-cleanup.test.sh",
      "          docker run --rm --network none --read-only --cap-drop ALL --security-opt no-new-privileges:true \\",
      '            --volume "$GITHUB_WORKSPACE:/repo:ro" \\',
      "            koalaman/shellcheck@sha256:61862eba1fcf09a484ebcc6feea46f1782532571a34ed51fedf90dd25f925a8d \\",
      "            --severity=warning /repo/infra/tests/production-topology.test.sh /repo/infra/tests/production-topology-early-cleanup.test.sh",
      "      - run: CODESTEAD_DISPOSABLE_HOST=1 bash infra/tests/production-topology.test.sh",
    ],
  ],
  [
    "backup-safety",
    [
      "    runs-on: ubuntu-24.04",
      "    timeout-minutes: 60",
      "    needs: changes",
      parkedBackupCondition,
      "    steps:",
      ...aptTimeoutProjection,
      ...checkoutProjection,
      ...setupNodeProjection,
      ...requiredBackupRuns.map((command) => `      - run: ${command}`),
    ],
  ],
  [
    "backup-production-e2e",
    [
      "    runs-on: ubuntu-24.04",
      "    timeout-minutes: 30",
      "    needs: changes",
      parkedBackupCondition,
      "    steps:",
      ...aptTimeoutProjection,
      ...checkoutProjection,
      "      - run: bash infra/tests/install-reviewed-docker-engine.sh",
      `      - run: ${productionE2eRun}`,
    ],
  ],
  [
    "postgres-integration",
    [
      canonicalPostgresProjection.runnerLine,
      `    timeout-minutes: ${postgresCiRuntimePolicy.integrationJobTimeoutMinutes}`,
      ...reviewedDatabaseGateLines,
      "    steps:",
      ...checkoutProjection,
      ...setupNodeProjection,
      "      - run: npm ci",
      ...canonicalPostgresProjection.registrationLines,
      "      - run: npm run test:mail-dispatch-binding-0064:roles",
      "      - run: npm run test:mail-provider-correlation-0066:roles",
      "      - run: npm run test:mail-durable-replay-0067:roles",
      "      - run: npm run test:mail-retention-redaction-0068:roles",
      "      - run: npm run test:mail-guarded-delivery-0069:roles",
      canonicalPostgresProjection.dockerPg17PullLine,
      "      - run: docker pull node:22.23.3-alpine3.23@sha256:489418a947387da1c5b4c0c5749c963da56ecaac0ced1da74c67db60e42f2b3a",
      canonicalPostgresProjection.dockerPg17IntegrationLine,
    ],
  ],
  [
    "postgres-migrations",
    [
      '    name: "database: migration harnesses (${{ matrix.postgres }})"',
      canonicalPostgresProjection.runnerLine,
      canonicalPostgresProjection.timeoutLine,
      ...reviewedDatabaseGateLines,
      "    strategy:",
      "      fail-fast: false",
      "      matrix:",
      "        include:",
      "          - postgres: pg17",
      `            packages: ${postgresCiRuntimePolicy.pg17Packages}`,
      "          - postgres: pg18",
      `            packages: ${postgresCiRuntimePolicy.pg18Packages}`,
      "    steps:",
      ...aptTimeoutProjection,
      ...checkoutProjection,
      ...setupNodeProjection,
      "      - run: npm ci",
      "      - run: |",
      "          set -Eeuo pipefail",
      '          key_path="$RUNNER_TEMP/postgresql-pgdg.asc"',
      "          curl --fail --silent --show-error --location \\",
      "            https://www.postgresql.org/media/keys/ACCC4CF8.asc \\",
      '            --output "$key_path"',
      '          fingerprint="$(',
      '            gpg --batch --show-keys --with-colons "$key_path" \\',
      "              | awk -F: '$1 == \"fpr\" { print $10; exit }'",
      '          )"',
      '          [[ "$fingerprint" == B97B0AFCAA1A47F044F244A07FCC7D46ACCC4CF8 ]]',
      "          sudo install -m 0755 -d /usr/share/postgresql-common/pgdg",
      '          sudo install -m 0644 "$key_path" \\',
      "            /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc",
      "          printf '%s\\n' \\",
      "            'Types: deb' \\",
      "            'URIs: https://apt.postgresql.org/pub/repos/apt' \\",
      "            'Suites: noble-pgdg' \\",
      "            'Architectures: amd64' \\",
      "            'Components: main' \\",
      "            'Signed-By: /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc' \\",
      "            | sudo tee /etc/apt/sources.list.d/pgdg.sources >/dev/null",
      "          sudo apt-get update",
      `          ${postgresCiRuntimePolicy.matrixInstallCommand}`,
      "        timeout-minutes: 10",
      ...canonicalPostgresProjection.productionPg17Lines.flatMap((line) => [
        line,
        "        if: matrix.postgres == 'pg17'",
      ]),
      ...canonicalPostgresProjection.targetedPg18Lines.flatMap((line) => [
        line,
        "        if: matrix.postgres == 'pg18'",
      ]),
    ],
  ],
  [
    "curriculum-runtime",
    [
      "    name: \"curriculum: runtime images & scan\"",
      "    runs-on: ubuntu-24.04",
      "    timeout-minutes: 45",
      "    needs: changes",
      "    if: needs.changes.outputs.curriculum == 'true'",
      "    env:",
      "      RUNTIME_LOCAL_RISK_ACCEPTANCE: accept-unsigned-local-buildkit-provenance-v1",
      "      RUNTIME_SOURCE_REPOSITORY: ${{ github.server_url }}/${{ github.repository }}",
      "      RUNTIME_SOURCE_REVISION: ${{ github.sha }}",
      "    steps:",
      ...checkoutProjection,
      ...runnerCacheInitializationProjection(
        "RUNTIME_TRIVY_CACHE_DIR",
        "trivy-cache",
      ),
      ...setupNodeProjection,
      "      - run: npm ci",
      "      - run: npm ci",
      "        working-directory: services/runner",
      ...dockerSetupProjection,
      "      - run: npm run runtime:build",
      "        working-directory: services/runner",
      "      - run: npm run runtime:inspect",
      "        working-directory: services/runner",
      "      - run: npm run runtime:test",
      "        working-directory: services/runner",
      ...trivyCacheProjection("trivy-cache"),
      ...trivySetupProjection,
      "      - run: npm run runtime:scan",
      "        working-directory: services/runner",
      "      - run: npm run runtime:record",
      "        working-directory: services/runner",
      "      - run: npm run curriculum:runtime-pins:check",
      ...runtimeEvidenceUploadProjection("curriculum-runtime-release-evidence"),
    ],
  ],
  [
    "curriculum-verify",
    [
      "    name: \"curriculum: verify ${{ matrix.group }}\"",
      "    runs-on: ubuntu-24.04",
      "    timeout-minutes: 30",
      "    needs: changes",
      "    if: needs.changes.outputs.curriculum == 'true'",
      "    env:",
      "      RUNTIME_LOCAL_RISK_ACCEPTANCE: accept-unsigned-local-buildkit-provenance-v1",
      "      RUNTIME_SOURCE_REPOSITORY: ${{ github.server_url }}/${{ github.repository }}",
      "      RUNTIME_SOURCE_REVISION: ${{ github.sha }}",
      "    strategy:",
      "      fail-fast: false",
      "      matrix:",
      "        include:",
      "          - group: c-cpp",
      "            verify: c-cpp:executable:verify",
      "            apply: c-cpp:executable:evidence:apply",
      "            evidence: docs/evidence/c-cpp-executable-runtime-*.json",
      "          - group: java-python",
      "            verify: java-python:executable:verify",
      "            apply: java-python:executable:evidence:apply",
      "            evidence: docs/evidence/java-python-executable-runtime-*.json",
      "          - group: ai-code",
      "            verify: ai-code:executable:verify",
      "            apply: ai-code:executable:evidence:apply",
      "            evidence: docs/evidence/ai-code-executable-runtime-*.json",
      "          - group: web",
      "            verify: web:executable:verify",
      "            apply: web:executable:evidence:apply",
      "            evidence: docs/evidence/web-executable-runtime-*.json",
      "    steps:",
      ...aptTimeoutProjection,
      ...checkoutProjection,
      ...setupNodeProjection,
      "      - run: npm ci",
      "      - run: npm ci",
      "        working-directory: services/runner",
      ...dockerSetupProjection,
      ...cachedRuntimeBuildProjection,
      "      - run: npm run runtime:inspect",
      "        working-directory: services/runner",
      ...playwrightCacheProjection("chromium"),
      "      - run: bash scripts/ci/install-playwright-deps.sh chromium",
      "        timeout-minutes: 12",
      "      - run: npx playwright install chromium",
      "        if: steps.playwright-cache.outputs.cache-hit != 'true'",
      "        timeout-minutes: 10",
      "      - run: npm run ${{ matrix.verify }}",
      "      - uses: actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7.0.2",
      "        if: failure() && matrix.group == 'web'",
      "        with:",
      "          name: web-evidence-differing-candidate",
      "          path: test-artifacts/web-executable-candidates/**/web-executable-runtime-2026-07-12.json",
      "          if-no-files-found: warn",
      "          retention-days: 14",
      "      - run: npm run ${{ matrix.apply }}",
      "        if: failure()",
      "      - uses: actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7.0.2",
      "        if: failure()",
      "        with:",
      "          name: ${{ matrix.group }}-evidence-regenerated",
      "          path: ${{ matrix.evidence }}",
      "          if-no-files-found: warn",
      "          retention-days: 14",
    ],
  ],
  [
    "curriculum-dsa-parity",
    [
      '    name: "curriculum: DSA parity (shard ${{ matrix.shard }}/2)"',
      "    runs-on: ubuntu-24.04",
      "    timeout-minutes: 30",
      "    needs: changes",
      "    if: needs.changes.outputs.curriculum == 'true'",
      "    env:",
      "      RUNTIME_LOCAL_RISK_ACCEPTANCE: accept-unsigned-local-buildkit-provenance-v1",
      "      RUNTIME_SOURCE_REPOSITORY: ${{ github.server_url }}/${{ github.repository }}",
      "      RUNTIME_SOURCE_REVISION: ${{ github.sha }}",
      "    strategy:",
      "      fail-fast: false",
      "      matrix:",
      "        shard: [1, 2]",
      "    steps:",
      ...checkoutProjection,
      ...setupNodeProjection,
      "      - run: npm ci",
      "      - run: npm ci",
      "        working-directory: services/runner",
      ...dockerSetupProjection,
      ...cachedRuntimeBuildProjection,
      "      - run: npm run runtime:inspect",
      "        working-directory: services/runner",
      "      - run: npm run dsa:parity:verify -- --shard=${{ matrix.shard }}/2",
      "      - uses: actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7.0.2",
      "        if: always()",
      "        with:",
      "          name: dsa-parity-shard-${{ matrix.shard }}",
      "          path: services/runner/dist/dsa-parity-shards/",
      "          if-no-files-found: error",
      "          retention-days: 1",
    ],
  ],
  [
    "curriculum-dsa-parity-merge",
    [
      '    name: "curriculum: DSA parity (merge & evidence)"',
      "    runs-on: ubuntu-24.04",
      "    timeout-minutes: 15",
      "    needs:",
      "      - changes",
      "      - curriculum-dsa-parity",
      "    if: needs.changes.outputs.curriculum == 'true'",
      "    steps:",
      ...checkoutProjection,
      ...setupNodeProjection,
      "      - run: npm ci",
      "      - uses: actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333 # v8.0.2",
      "        with:",
      "          pattern: dsa-parity-shard-*",
      "          path: services/runner/dist/dsa-parity-shards",
      "          merge-multiple: true",
      "      - run: npm run dsa:parity:verify -- --merge-shards=2",
      "      - run: npm run dsa:parity:evidence:apply -- --merge-shards=2",
      "        if: failure()",
      "      - uses: actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7.0.2",
      "        if: failure()",
      "        with:",
      "          name: dsa-parity-evidence-regenerated",
      "          path: docs/evidence/dsa-parity-runtime-*.json",
      "          if-no-files-found: warn",
      "          retention-days: 14",
    ],
  ],
  [
    "auth-browser",
    [
      "    runs-on: ubuntu-24.04",
      "    timeout-minutes: 30",
      "    needs: changes",
      "    if: needs.changes.outputs.browser == 'true'",
      "    steps:",
      ...aptTimeoutProjection,
      ...checkoutProjection,
      ...setupNodeProjection,
      "      - run: npm ci",
      ...playwrightCacheProjection(
        "${{ github.event_name == 'pull_request' && 'chromium' || 'chromium-firefox-webkit' }}",
      ),
      "      - run: bash scripts/ci/install-playwright-deps.sh ${{ github.event_name == 'pull_request' && 'chromium' || 'chromium firefox webkit' }}",
      "        timeout-minutes: 12",
      "      - run: npx playwright install ${{ github.event_name == 'pull_request' && 'chromium' || 'chromium firefox webkit' }}",
      "        if: steps.playwright-cache.outputs.cache-hit != 'true'",
      "        timeout-minutes: 10",
      "      - run: npm run test:browser:auth",
      "        env:",
      "          BROWSER_DURABILITY_PROFILES: ${{ github.event_name == 'pull_request' && 'chromium' || '' }}",
    ],
  ],
  [
    "browser",
    [
      "    runs-on: ubuntu-24.04",
      "    timeout-minutes: 25",
      "    needs: changes",
      "    if: needs.changes.outputs.browser == 'true'",
      "    strategy:",
      "      fail-fast: false",
      "      matrix:",
      browserMatrixInclude,
      "    steps:",
      ...aptTimeoutProjection,
      ...checkoutProjection,
      ...setupNodeProjection,
      "      - run: npm ci",
      ...playwrightCacheProjection("${{ matrix.browser }}"),
      "      - run: bash scripts/ci/install-playwright-deps.sh ${{ matrix.browser }}",
      "        timeout-minutes: 12",
      "      - run: npx playwright install ${{ matrix.browser }}",
      "        if: steps.playwright-cache.outputs.cache-hit != 'true'",
      "        timeout-minutes: 10",
      "      - run: npm run sync:monaco",
      "      - run: npm run test:e2e -- --project=${{ matrix.project }} --shard=${{ matrix.shard }}",
    ],
  ],
]);

function canonicalJobBlocks(lines) {
  const topLevel = lines.filter((line) => /^[^\s#]/.test(line));
  const expectedTopLevel = [
    "name: CI",
    "on:",
    "permissions:",
    "concurrency:",
    "jobs:",
  ];
  if (topLevel.join("\n") !== expectedTopLevel.join("\n")) {
    fail("workflow top-level mapping is not the strict canonical contract");
  }
  const jobsStarts = lines
    .map((line, index) => (line === "jobs:" ? index : -1))
    .filter((index) => index >= 0);
  if (jobsStarts.length !== 1) {
    fail(
      `expected exactly one canonical jobs mapping, found ${jobsStarts.length}`,
    );
  }
  const jobsStart = jobsStarts[0];
  const jobsEnd = lines.length - 1;
  const headers = [];
  for (let index = jobsStart + 1; index < jobsEnd; index += 1) {
    const line = lines[index];
    if (/^  #/.test(line) || !/^  \S/.test(line)) {
      continue;
    }
    const match = /^  ([a-zA-Z0-9_-]+):$/.exec(line);
    if (match === null) {
      fail(`non-canonical job key at workflow line ${index + 1}`);
    }
    headers.push({ name: match[1], index });
  }
  const names = headers.map(({ name }) => name);
  if (new Set(names).size !== names.length) {
    fail("workflow contains a duplicate job key");
  }
  return new Map(
    headers.map(({ name, index }, position) => [
      name,
      lines.slice(index, headers[position + 1]?.index ?? jobsEnd),
    ]),
  );
}

function behavioralJobProjection(block, name) {
  const projection = [];
  let namedStep = false;
  for (const line of block.slice(1)) {
    if (line.trim() === "" || /^\s*#/.test(line)) {
      continue;
    }
    if (/^      - name:\s+\S/.test(line)) {
      if (namedStep) {
        fail(`${name} contains nested named workflow steps`);
      }
      namedStep = true;
      continue;
    }
    if (namedStep) {
      const implementation = /^        (uses|run):\s*(.+?)\s*$/.exec(line);
      if (implementation === null) {
        fail(`${name} named workflow step has no direct implementation`);
      }
      projection.push(`      - ${implementation[1]}: ${implementation[2]}`);
      namedStep = false;
      continue;
    }
    projection.push(line);
  }
  if (namedStep) {
    fail(`${name} ends with an incomplete named workflow step`);
  }
  return projection;
}

function requireReviewedExecutableContracts(blocks) {
  for (const [name, expected] of reviewedJobContracts) {
    const actual = behavioralJobProjection(requireJob(blocks, name), name);
    if (actual.join("\n") !== expected.join("\n")) {
      fail(`${name} executable contract changed`);
    }
  }
}

function requireCanonicalPostgresCiCrossGuard(normalized) {
  try {
    const projection = extractPostgresCiProjection(normalized);
    assertPostgresCiProjectionContract(
      projection,
      postgresCiProjectionThrough0069,
    );
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    fail(`canonical PostgreSQL CI cross-guard changed: ${detail}`);
  }
}

function requireCanonicalWorkflowPreamble(lines) {
  const jobsIndex = lines.indexOf("jobs:");
  const expected = [
    "name: CI",
    "on:",
    "  push:",
    "    branches:",
    "      - main",
    "  pull_request:",
    "  workflow_dispatch:",
    "  schedule:",
    '    - cron: "23 2 * * *"',
    "permissions:",
    "  contents: read",
    "concurrency:",
    "  group: ci-${{ github.ref }}",
    "  cancel-in-progress: ${{ github.ref != 'refs/heads/main' }}",
    "jobs:",
  ];
  const projection = lines
    .slice(0, jobsIndex + 1)
    .filter((line) => line.trim() !== "" && !/^\s*#/.test(line));
  if (jobsIndex < 0 || projection.join("\n") !== expected.join("\n")) {
    fail(
      "workflow triggers and permissions are not the strict blocking contract",
    );
  }
}

function requireJob(blocks, name) {
  const block = blocks.get(name);
  if (block === undefined) {
    fail(`expected exactly one ${name} job, found 0`);
  }
  return block;
}

function validateWorkflow(document) {
  if (
    document.startsWith("\uFEFF") ||
    document.includes("\0") ||
    document.includes("\t")
  ) {
    fail("workflow must be BOM-free, NUL-free, and indentation-tab-free");
  }
  if (!document.endsWith("\n")) {
    fail("workflow must end with a newline");
  }
  const normalized = normalizeWorkflow(document);
  const lines = normalized.split("\n");
  requireCanonicalWorkflowPreamble(lines);
  const blocks = canonicalJobBlocks(lines);
  const actualJobNames = [...blocks.keys()].sort();
  const expectedJobNames = [...reviewedJobNames].sort();
  if (actualJobNames.join("\n") !== expectedJobNames.join("\n")) {
    fail("workflow job set is outside the reviewed executable allowlist");
  }
  requireCanonicalPostgresCiCrossGuard(normalized);
  requireReviewedExecutableContracts(blocks);
  const backup = requireJob(blocks, "backup-safety");

  if (
    !backup.some((line) =>
      /complete unfiltered backup publication suite/i.test(line),
    )
  ) {
    fail(
      "backup-safety timeout must document the complete unfiltered publication suite",
    );
  }
}

function replaceExactly(document, needle, replacement) {
  const pieces = document.split(needle);
  if (pieces.length !== 2) {
    throw new Error(
      `self-test fixture expected exactly one ${JSON.stringify(needle)}`,
    );
  }
  return `${pieces[0]}${replacement}${pieces[1]}`;
}

function replaceHarnessFunctionFragment(
  source,
  functionName,
  needle,
  replacement,
) {
  const body = harnessFunction(
    source,
    functionName,
    `self-test fixture could not find ${functionName}`,
  );
  const replacementBody = replaceExactly(body, needle, replacement);
  return replaceExactly(source, body, replacementBody);
}

function expectRejected(label, document) {
  try {
    validateWorkflow(document);
  } catch (error) {
    if (error instanceof RegistrationError) {
      return;
    }
    throw error;
  }
  throw new Error(`backup CI registration self-test accepted ${label}`);
}

function expectRejectedWithMessage(label, document, expectedMessage) {
  try {
    validateWorkflow(document);
  } catch (error) {
    if (
      error instanceof RegistrationError &&
      error.message.includes(expectedMessage)
    ) {
      return;
    }
    if (error instanceof RegistrationError) {
      throw new Error(
        `backup CI registration self-test rejected ${label} for the wrong reason: ${error.message}`,
      );
    }
    throw error;
  }
  throw new Error(`backup CI registration self-test accepted ${label}`);
}

function expectAccepted(label, document) {
  try {
    validateWorkflow(document);
  } catch (error) {
    if (error instanceof RegistrationError) {
      throw new Error(
        `backup CI registration self-test rejected harmless ${label}: ${error.message}`,
      );
    }
    throw error;
  }
}

function expectHarnessRejected(label, source, validator) {
  try {
    validator(source);
  } catch (error) {
    if (error instanceof RegistrationError) {
      return;
    }
    throw error;
  }
  throw new Error(`backup CI registration self-test accepted harness ${label}`);
}

function runHarnessAdversarialSelfTests(source) {
  for (const [label, needle, replacement] of [
    [
      "long ephemeral root",
      'local stage_root="$test_root/staging" ephemeral_root="/run/bpe"',
      'local stage_root="$test_root/staging" ephemeral_root="$test_root/ephemeral"',
    ],
    [
      "ephemeral tmpfs backing",
      "--tmpfs /run/bpe:rw,noexec,nosuid,nodev,size=16m,mode=0700,uid=0,gid=0",
      "--tmpfs /run/bpe:rw,noexec,nosuid,nodev,size=16m,mode=0755,uid=0,gid=0",
    ],
    [
      "AF_UNIX exact length",
      "${#endpoint_probe} == 78 && ${#endpoint_probe} < 108",
      "${#endpoint_probe} < 108",
    ],
    [
      "ephemeral root ownership",
      '"$(stat -c \'%a:%u\' -- "$root")" == 700:0',
      '"$(stat -c \'%a\' -- "$root")" == 700',
    ],
    [
      "ephemeral residue check",
      '[[ -z "$(find -P "$root" -mindepth 1 -print -quit)" ]]',
      "true",
    ],
  ]) {
    expectHarnessRejected(
      label,
      replaceExactly(source, needle, replacement),
      validateHarnessEphemeralRuntimeContract,
    );
  }
  expectHarnessRejected(
    "self-hosted outer marker",
    replaceExactly(
      source,
      '\n  && "${RUNNER_ENVIRONMENT:-}" == github-hosted ]] \\',
      '\n  && "${RUNNER_ENVIRONMENT:-}" == self-hosted ]] \\',
    ),
    validateHarnessHostedRunnerContract,
  );
  expectHarnessRejected(
    "missing inner hosted-runner marker",
    replaceExactly(
      source,
      '    && "${RUNNER_ENVIRONMENT:-}" == github-hosted ]] \\\n',
      "",
    ),
    validateHarnessHostedRunnerContract,
  );
  expectHarnessRejected(
    "mutable registry execution",
    replaceExactly(
      source,
      '  "$registry_digest")" || fail "loopback registry did not start"',
      '  registry:2)" || fail "loopback registry did not start"',
    ),
    validateHarnessRegistryContract,
  );
  expectHarnessRejected(
    "unverified registry runtime image",
    replaceExactly(
      source,
      '  && "$runtime_image" == "$registry_image_id" \\\n',
      "",
    ),
    validateHarnessRegistryContract,
  );
  for (const [label, needle, replacement] of [
    [
      "credential-probe command path",
      "/app/scripts/backup/create-credential-probe.ts",
      "/app/scripts/backup/other.ts",
    ],
    [
      "credential-probe owner label",
      '"$owner_label" == "${run_id:-}"',
      '"$owner_label" != ""',
    ],
    [
      "credential-probe Compose exclusion",
      '"$compose_project" == "" && "$compose_working_dir" == ""',
      '"$compose_project" == "$PRODUCTION_COMPOSE_PROJECT"',
    ],
    [
      "credential-probe secret bind",
      '"$mount_source" == "$test_root/config/secrets/credential_master_key"',
      '"$mount_source" != ""',
    ],
    [
      "credential-probe output boundary",
      "^([0-9]{8}T[0-9]{6}Z)[.][A-Za-z0-9]{6}/probe-output$",
      "probe-output$",
    ],
    [
      "credential-probe mount cardinality",
      '"$credential_mount_count" == 1 && "$output_mount_count" == 1',
      '"$credential_mount_count" -ge 1',
    ],
    [
      "credential-probe temporal snapshot",
      'docker ps --all --quiet --no-trunc | sort >"$pre_backup_container_ids"',
      ': >"$pre_backup_container_ids"',
    ],
    [
      "credential-probe image-bounded discovery",
      'append_docker_query_lines probe_candidates docker ps --all --quiet --no-trunc \\\n    --filter "ancestor=$operations_digest"',
      "append_docker_query_lines probe_candidates docker ps --all --quiet --no-trunc \\\n    --filter status=running",
    ],
    [
      "credential-probe validated removal route",
      'elif credential_probe_container_is_owned "$id"; then',
      'elif [[ "$name" != "" ]]; then',
    ],
  ]) {
    expectHarnessRejected(
      label,
      replaceExactly(source, needle, replacement),
      validateHarnessCredentialProbeCleanupContract,
    );
  }
  expectHarnessRejected(
    "credential-probe post-toolbox rescan",
    replaceExactly(
      source,
      "remove_owned_credential_probe_containers || cleanup_failed=1",
      ": # credential-probe rescan disabled",
    ),
    validateHarnessCredentialProbeCleanupContract,
  );
  for (const [label, functionName, needle, replacement] of [
    [
      "cleanup final Docker availability",
      "cleanup_test",
      "if ! docker info >/dev/null 2>&1; then\n    cleanup_failed=1\n  else",
      "if false; then\n    cleanup_failed=1\n  else",
    ],
    [
      "cleanup container query status",
      "cleanup_test",
      'append_docker_query_lines candidates docker ps --all --quiet --no-trunc \\\n      --filter "label=$OWNER_LABEL_KEY=$run_id"',
      'append_docker_query_lines candidates docker_missing ps --all --quiet --no-trunc \\\n      --filter "label=$OWNER_LABEL_KEY=$run_id"',
    ],
    [
      "cleanup confirmed container absence",
      "cleanup_test",
      'if ! docker inspect "$id" >/dev/null 2>&1; then\n      docker_object_is_confirmed_absent container "$id" || cleanup_failed=1\n      continue\n    fi',
      'if ! docker inspect "$id" >/dev/null 2>&1; then\n      continue\n    fi',
    ],
    [
      "cleanup final residue status",
      "cleanup_test",
      'docker_query_is_empty docker ps -aq \\\n      --filter "label=$OWNER_LABEL_KEY=$run_id"',
      '[[ -z "$(docker ps -aq --filter "label=$OWNER_LABEL_KEY=$run_id")" ]]',
    ],
    [
      "Docker query collector failure",
      "append_docker_query_lines",
      'output="$("$@")" || return 1',
      'output="$("$@")" || return 0',
    ],
    [
      "final residue query failure",
      "docker_query_is_empty",
      'output="$("$@")" || return 1',
      'output="$("$@")" || return 0',
    ],
    [
      "image ID absence comparison",
      "docker_object_is_confirmed_absent",
      '"$image_id" != "$object_id"',
      "true",
    ],
    [
      "image tag absence comparison",
      "docker_object_is_confirmed_absent",
      '"$repository:$tag" == "$object_id"',
      "true",
    ],
    [
      "image RepoDigest absence comparison",
      "docker_object_is_confirmed_absent",
      '"$repository@$digest" == "$object_id"',
      "true",
    ],
    [
      "credential-probe removal confirmation",
      "remove_owned_credential_probe_containers",
      'docker_object_is_confirmed_absent container "$id" || removal_failed=1',
      'docker inspect "$id" >/dev/null 2>&1 || :',
    ],
    [
      "credential-probe cleanup removal confirmation",
      "cleanup_test",
      'if ! docker rm --force "$id" >/dev/null 2>&1; then\n        docker_object_is_confirmed_absent container "$id" || cleanup_failed=1\n      fi',
      'docker rm --force "$id" >/dev/null 2>&1 || :',
    ],
    [
      "network final residue query",
      "cleanup_test",
      'docker_query_is_empty docker network ls -q --no-trunc \\\n      --filter "label=$OWNER_LABEL_KEY=$run_id" || cleanup_failed=1',
      ": # owner-label network residue query disabled",
    ],
    [
      "volume final residue query",
      "cleanup_test",
      'docker_query_is_empty docker volume ls -q \\\n      --filter "label=$OWNER_LABEL_KEY=$run_id" || cleanup_failed=1',
      ": # owner-label volume residue query disabled",
    ],
    [
      "image final residue query",
      "cleanup_test",
      'docker_query_is_empty docker image ls -aq \\\n      --filter "label=$OWNER_LABEL_KEY=$run_id" || cleanup_failed=1',
      ": # owner-label image residue query disabled",
    ],
  ]) {
    expectHarnessRejected(
      label,
      replaceHarnessFunctionFragment(source, functionName, needle, replacement),
      validateHarnessCleanupEvidenceContract,
    );
  }
  expectHarnessRejected(
    "cleanup Docker-loss proof execution",
    replaceExactly(
      source,
      'assert_cleanup_rejects_docker_loss "$runner_temp"',
      ": # Docker-loss cleanup proof disabled",
    ),
    validateHarnessCleanupEvidenceContract,
  );
}

function withBackupJobLine(document, line) {
  const anchor =
    "  backup-safety:\n    # 60 minutes covers the complete unfiltered backup publication suite and adjacent gates.\n";
  return replaceExactly(document, anchor, `${anchor}${line}\n`);
}

function withBackupStepProperty(document, property) {
  const anchor =
    `          cache: npm\n      - run: ${registrationRun}\n`;
  return replaceExactly(document, anchor, `${anchor}        ${property}\n`);
}

function withApplicationRun(document, command) {
  const anchor =
    "      - run: sudo -n env \"PATH=$PATH\" bash infra/tests/runner-reconciliation.test.sh\n";
  return replaceExactly(document, anchor, `      - run: ${command}\n${anchor}`);
}

function withApplicationJobLine(document, line) {
  const anchor = "  quick:\n";
  return replaceExactly(document, anchor, `${anchor}${line}\n`);
}

function withApplicationStepProperty(document, property) {
  const anchor =
    `      - run: npm ci\n      - run: ${registrationRun}\n`;
  return replaceExactly(document, anchor, `${anchor}        ${property}\n`);
}

function withPostgresIntegrationRun(document, command) {
  const anchor = "      - run: npm run test:mail-dispatch-binding-0064:roles\n";
  return replaceExactly(document, anchor, `      - run: ${command}\n${anchor}`);
}

function withProductionE2eJobLine(document, line) {
  const anchor = "  backup-production-e2e:\n";
  return replaceExactly(document, anchor, `${anchor}${line}\n`);
}

function withProductionE2eStepProperty(document, property) {
  const anchor = `      - run: ${productionE2eRun}\n`;
  return replaceExactly(document, anchor, `${anchor}        ${property}\n`);
}

function runAdversarialSelfTests(document) {
  const harmlessPresentation = replaceExactly(
    replaceExactly(
      replaceExactly(
        replaceExactly(
          document,
          "      - name: Upload curriculum runtime evidence\n",
          "      - name: Preserve curriculum runtime evidence\n",
        ),
        "      - run: npm run lint\n",
        "      - name: Lint application\n        run: npm run lint\n",
      ),
      "  backup-production-e2e:\n",
      "  backup-production-e2e:\n    # This comment does not change gate execution.\n",
    ),
    "  postgres-integration:\n",
    "  postgres-integration:\n    # Human-readable comments do not change executable behavior.\n",
  );
  expectAccepted("workflow comments and step-name edits", harmlessPresentation);
  expectRejected(
    "manual-only workflow trigger",
    replaceExactly(
      document,
      "on:\n  push:\n    branches:\n      - main\n  pull_request:\n  workflow_dispatch:\n",
      "on:\n  workflow_dispatch:\n",
    ),
  );
  expectRejected(
    "pushes to main no longer run every gate",
    replaceExactly(
      document,
      "    branches:\n      - main\n",
      "    branches:\n      - release\n",
    ),
  );
  expectRejected(
    "nightly full-suite schedule removed",
    replaceExactly(document, '  schedule:\n    - cron: "23 2 * * *"\n', ""),
  );
  expectRejected(
    "cancellable main-branch runs",
    replaceExactly(
      document,
      "  cancel-in-progress: ${{ github.ref != 'refs/heads/main' }}\n",
      "  cancel-in-progress: true\n",
    ),
  );
  expectRejected(
    "path-filtered workflow trigger",
    replaceExactly(
      document,
      "  pull_request:\n",
      "  pull_request:\n    paths:\n      - docs/**\n",
    ),
  );
  expectRejected(
    "write-capable workflow permissions",
    replaceExactly(
      document,
      "permissions:\n  contents: read\n",
      "permissions:\n  contents: write\n",
    ),
  );

  const applicationImageCacheInitialization = [
    "      - name: Initialize the runner-local cache path",
    "        run: |",
    "          set -Eeuo pipefail",
    "          printf 'APP_IMAGE_TRIVY_CACHE_DIR=%s/application-image-trivy-cache\\n' \"$RUNNER_TEMP\" >> \"$GITHUB_ENV\"",
    "",
  ].join("\n");
  expectRejected(
    "missing application-images runner cache initialization",
    replaceExactly(document, applicationImageCacheInitialization, ""),
  );
  expectRejected(
    "unreviewed application-images executable",
    replaceExactly(
      document,
      "      - run: npm run app-images:record\n",
      "      - run: npm run app-images:record\n      - run: echo unreviewed\n",
    ),
  );
  for (const jobName of [
    "postgres-integration",
    "postgres-integration-shards",
    "curriculum-runtime",
    "browser",
    "production-topology",
  ]) {
    for (const line of [
      "    needs: application",
      "    if: always()",
      "    continue-on-error: true",
    ]) {
      expectRejectedWithMessage(
        `${jobName} skip control ${line}`,
        replaceExactly(document, `  ${jobName}:\n`, `  ${jobName}:\n${line}\n`),
        jobName === "postgres-integration"
          ? "canonical PostgreSQL CI cross-guard changed"
          : `${jobName} executable contract changed`,
      );
    }
  }

  for (const line of [
    "    needs: application",
    "    if: true",
    "    continue-on-error: false",
    "    strategy:",
    "      matrix:",
    "        shard: [1]",
    "    services: {}",
    "    env: {}",
    "    defaults: {}",
    "    container: alpine:latest",
  ]) {
    expectRejected(
      `production e2e job control ${line}`,
      withProductionE2eJobLine(document, line),
    );
  }
  for (const property of [
    "if: true",
    "continue-on-error: false",
    "env: {}",
    "timeout-minutes: 29",
    "working-directory: .",
  ]) {
    expectRejected(
      `production e2e step control ${property}`,
      withProductionE2eStepProperty(document, property),
    );
  }

  expectRejected(
    "quoted production e2e job key",
    replaceExactly(
      document,
      "  backup-production-e2e:\n",
      '  "backup-production-e2e":\n',
    ),
  );
  expectRejected(
    "anchored production e2e job key",
    replaceExactly(
      document,
      "  backup-production-e2e:\n",
      "  backup-production-e2e: &production-gate\n",
    ),
  );
  expectRejected(
    "aliased production e2e steps",
    replaceExactly(
      document,
      "  backup-production-e2e:\n    runs-on: ubuntu-24.04\n    timeout-minutes: 30\n    needs: changes\n" + parkedBackupCondition + "\n    steps:\n",
      "  backup-production-e2e:\n    runs-on: ubuntu-24.04\n    timeout-minutes: 30\n    needs: changes\n" + parkedBackupCondition + "\n    steps: *production-steps\n",
    ),
  );
  expectRejected(
    "duplicate production e2e job key",
    `${document}  backup-production-e2e:\n    runs-on: windows-latest\n`,
  );
  expectRejected(
    "changed production e2e runner",
    replaceExactly(
      document,
      "  backup-production-e2e:\n    runs-on: ubuntu-24.04\n",
      "  backup-production-e2e:\n    runs-on: ubuntu-latest\n",
    ),
  );
  expectRejected(
    "changed production e2e timeout",
    replaceExactly(
      document,
      "  backup-production-e2e:\n    runs-on: ubuntu-24.04\n    timeout-minutes: 30\n",
      "  backup-production-e2e:\n    runs-on: ubuntu-24.04\n    timeout-minutes: 31\n",
    ),
  );

  const productionStep = `      - run: ${productionE2eRun}`;
  const checkoutStep =
    "      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1";
  const productionCheckout = `${checkoutStep}\n        with:\n          persist-credentials: false`;
  const productionStepsAnchor =
    "  backup-production-e2e:\n    runs-on: ubuntu-24.04\n    timeout-minutes: 30\n    needs: changes\n" + parkedBackupCondition + "\n    steps:\n" + aptTimeoutProjection.join("\n") + "\n";
  expectRejected(
    "missing production e2e run",
    replaceExactly(document, `${productionStep}\n`, ""),
  );
  expectRejected(
    "duplicate production e2e run",
    replaceExactly(
      document,
      productionStep,
      `${productionStep}\n${productionStep}`,
    ),
  );
  const productionEngineStep =
    "      - run: bash infra/tests/install-reviewed-docker-engine.sh";
  expectRejected(
    "reordered production e2e steps",
    replaceExactly(
      document,
      `${productionStepsAnchor}${productionCheckout}\n${productionEngineStep}\n${productionStep}`,
      `${productionStepsAnchor}${productionStep}\n${productionCheckout}\n${productionEngineStep}`,
    ),
  );
  expectRejected(
    "production e2e without the reviewed Docker Engine",
    // Anchored on the job header and checkout: docker-build and the infra-shell
    // jobs run the same installer, and only the production e2e copy is removed.
    replaceExactly(
      document,
      `${productionStepsAnchor}${productionCheckout}\n${productionEngineStep}\n`,
      `${productionStepsAnchor}${productionCheckout}\n`,
    ),
  );
  expectRejected(
    "quoted production e2e command",
    replaceExactly(
      document,
      productionStep,
      `      - run: '${productionE2eRun}'`,
    ),
  );
  expectRejected(
    "wrapped production e2e command",
    replaceExactly(
      document,
      productionStep,
      `      - run: bash -c '${productionE2eRun}'`,
    ),
  );
  expectRejected(
    "production e2e checkout credentials persistence enabled",
    replaceExactly(
      document,
      `${productionStepsAnchor}${productionCheckout}\n${productionEngineStep}`,
      `${productionStepsAnchor}${checkoutStep}\n        with:\n          persist-credentials: true\n${productionEngineStep}`,
    ),
  );
  expectRejected(
    "production e2e checkout credentials setting missing",
    replaceExactly(
      document,
      `${productionStepsAnchor}${productionCheckout}\n${productionEngineStep}`,
      `${productionStepsAnchor}${checkoutStep}\n${productionEngineStep}`,
    ),
  );
  expectRejected(
    "production e2e checkout extra properties",
    replaceExactly(
      document,
      `${productionStepsAnchor}${productionCheckout}\n${productionEngineStep}`,
      `${productionStepsAnchor}${productionCheckout}\n          fetch-depth: 0\n${productionEngineStep}`,
    ),
  );
  for (const indicator of ["|", "|-", "|+", ">", ">-", ">+"]) {
    expectRejected(
      `production e2e ${indicator} block scalar`,
      replaceExactly(
        document,
        productionStep,
        `      - run: ${indicator}\n          ${productionE2eRun}`,
      ),
    );
  }
  expectAccepted(
    "comment mentioning the production e2e command",
    `${document}# Documentation example: ${productionE2eRun}\n`,
  );
  expectRejected(
    "production e2e acknowledgement in another job",
    replaceExactly(
      document,
      "  postgres-integration:\n",
      "  postgres-integration:\n    env:\n      CODESTEAD_DISPOSABLE_HOST: 1\n",
    ),
  );
  const reviewerSplitCarrier = [
    "  reviewer-split:",
    "    runs-on: self-hosted",
    "    steps:",
    '      - run: p=infra/tests/; s=backup-production-e2e.test.sh; k=CODESTEAD_DISPOSABLE; env "${k}_HOST=1" bash "$p$s"',
    "",
  ].join("\n");
  expectRejectedWithMessage(
    "reviewer split self-hosted carrier",
    replaceExactly(
      document,
      "  postgres-integration:\n",
      `${reviewerSplitCarrier}  postgres-integration:\n`,
    ),
    "workflow job set is outside the reviewed executable allowlist",
  );
  expectRejectedWithMessage(
    "fully fragmented carrier in reviewed postgres-integration job",
    withPostgresIntegrationRun(
      document,
      'p=infra/tests/; s=backup-production-; e=e2e.test.sh; k=CODESTEAD_; d=DISPOSABLE; env "${k}${d}_HOST=1" bash "$p$s$e"',
    ),
    "postgres-integration executable contract changed",
  );
  expectRejectedWithMessage(
    "self-hosted postgres integration runner",
    replaceExactly(
      document,
      "  postgres-integration:\n    runs-on: ubuntu-24.04\n",
      "  postgres-integration:\n    runs-on: self-hosted\n",
    ),
    "canonical PostgreSQL CI cross-guard changed",
  );
  expectRejectedWithMessage(
    "actual PostgreSQL Docker downgrade reaches the canonical cross-guard",
    replaceExactly(
      document,
      "docker pull postgres:17-bookworm@sha256:4f736ae292687621d4dbe0d499ffd024a36bd2ee7d8ca6f2ccd4c800f047b394",
      "docker pull postgres:16-bookworm@sha256:4f736ae292687621d4dbe0d499ffd024a36bd2ee7d8ca6f2ccd4c800f047b394",
    ),
    "canonical PostgreSQL CI cross-guard changed: the pinned Docker PostgreSQL 17 integration image must appear exactly once",
  );
  expectRejectedWithMessage(
    "arbitrary PostgreSQL 16 Docker image reaches the canonical cross-guard",
    replaceExactly(
      document,
      "      - run: docker pull postgres:17-bookworm@sha256:4f736ae292687621d4dbe0d499ffd024a36bd2ee7d8ca6f2ccd4c800f047b394\n",
      "      - run: docker pull postgres:17-bookworm@sha256:4f736ae292687621d4dbe0d499ffd024a36bd2ee7d8ca6f2ccd4c800f047b394\n      - run: docker run --rm postgres:16-bookworm\n",
    ),
    "canonical PostgreSQL CI cross-guard changed: PostgreSQL 16 must not appear in the canonical CI matrix",
  );
  expectRejectedWithMessage(
    "extra curriculum runtime command",
    replaceExactly(
      document,
      "      - run: npm run runtime:inspect\n        working-directory: services/runner\n      - run: npm run runtime:test\n",
      "      - run: npm run runtime:inspect\n        working-directory: services/runner\n      - run: echo unreviewed\n      - run: npm run runtime:test\n",
    ),
    "curriculum-runtime executable contract changed",
  );
  expectRejectedWithMessage(
    "extra curriculum verifier command",
    replaceExactly(
      document,
      "      - run: npm run ${{ matrix.verify }}\n",
      "      - run: npm run ${{ matrix.verify }}\n      - run: echo unreviewed\n",
    ),
    "curriculum-verify executable contract changed",
  );
  expectRejectedWithMessage(
    "browser step environment",
    replaceExactly(
      document,
      "      - run: npm run test:e2e -- --project=${{ matrix.project }} --shard=${{ matrix.shard }}\n",
      "      - run: npm run test:e2e -- --project=${{ matrix.project }} --shard=${{ matrix.shard }}\n        env:\n          CODESTEAD_DISPOSABLE_HOST: 1\n",
    ),
    "browser executable contract changed",
  );
  for (const command of [
    "bash infra/tests/backup-production-e2e.test.sh",
    "command bash infra/tests/backup-production-e2e.test.sh",
    "source infra/tests/backup-production-e2e.test.sh",
    'gate=infra/tests/backup-production-e2e.test.sh; bash "$gate"',
    "bash infra/tests/backup-production-*.test.sh",
    "bash infra/tests/backup-*.test.sh",
    "bash infra/tests/*.sh",
  ]) {
    expectRejected(
      `production e2e hidden carrier ${command}`,
      withPostgresIntegrationRun(document, command),
    );
  }
  for (const indicator of ["|", "|-", "|+", ">", ">-", ">+"]) {
    expectRejected(
      `production e2e hidden ${indicator} run carrier`,
      withPostgresIntegrationRun(
        document,
        `${indicator} # must be rejected\n          bash infra/tests/backup-*.test.sh`,
      ),
    );
  }
  expectRejected(
    "mixed LF and CRLF production workflow",
    replaceExactly(document, "name: CI\n", "name: CI\r\n"),
  );
  expectRejected(
    "bare carriage return production workflow",
    replaceExactly(document, "name: CI\n", "name: CI\r"),
  );

  for (const line of [
    "    if: false",
    '    "if": false',
    "    'if': false",
    "    if : false",
    "    needs: application",
    '    "needs": application',
    "    <<: *skip-backup",
    "    << : *skip-backup",
    "    runs-on: ubuntu-24.04",
  ]) {
    expectRejected(
      `backup job control ${line}`,
      withBackupJobLine(document, line),
    );
  }
  for (const property of [
    "if: false",
    '"if": false',
    "'if': false",
    "if : false",
    "continue-on-error: true",
    '"continue-on-error": true',
    "<<: *skip-backup-step",
    "<< : *skip-backup-step",
  ]) {
    expectRejected(
      `backup step control ${property}`,
      withBackupStepProperty(document, property),
    );
  }
  for (const line of [
    "    if: false",
    '    "if": false',
    "    'if': false",
    "    if : false",
    "    needs: postgres-integration",
    '    "needs": postgres-integration',
    "    continue-on-error: true",
    "    <<: *skip-application",
    "    << : *skip-application",
  ]) {
    expectRejected(
      `application job control ${line}`,
      withApplicationJobLine(document, line),
    );
  }
  for (const property of [
    "if: false",
    '"if": false',
    "'if': false",
    "if : false",
    "continue-on-error: true",
    '"continue-on-error": true',
    "working-directory: /tmp",
    "<<: *skip-application-step",
    "<< : *skip-application-step",
  ]) {
    expectRejected(
      `application cross-guard step control ${property}`,
      withApplicationStepProperty(document, property),
    );
  }
  const applicationGateSequence = [
    "      - run: npm ci",
    `      - run: ${registrationRun}`,
    "      - run: npm run test:github-runner-context:registration",
    `      - run: ${releaseRollbackRun}`,
    "      - run: npm run test:migration-ledger",
  ].join("\n");
  expectRejected(
    "missing application backup cross-guard",
    replaceExactly(
      document,
      applicationGateSequence,
      [
        "      - run: npm ci",
        "      - run: npm run test:github-runner-context:registration",
        `      - run: ${releaseRollbackRun}`,
        "      - run: npm run test:migration-ledger",
      ].join("\n"),
    ),
  );
  expectRejected(
    "duplicate application backup cross-guard",
    replaceExactly(
      document,
      applicationGateSequence,
      applicationGateSequence.replace(
        `      - run: ${registrationRun}`,
        `      - run: ${registrationRun}\n      - run: ${registrationRun}`,
      ),
    ),
  );
  expectRejected(
    "missing application 0069 release rollback gate",
    replaceExactly(
      document,
      `      - run: ${releaseRollbackRun}\n`,
      "",
    ),
  );
  expectRejected(
    "reordered application cross-guards",
    replaceExactly(
      document,
      applicationGateSequence,
      [
        "      - run: npm ci",
        `      - run: ${releaseRollbackRun}`,
        `      - run: ${registrationRun}`,
        "      - run: npm run test:github-runner-context:registration",
        "      - run: npm run test:migration-ledger",
      ].join("\n"),
    ),
  );

  for (const [label, reviewed, unsafe] of [
    [
      "release",
      releaseProductionRun,
      "bash infra/tests/release-production.test.sh",
    ],
    [
      "rollback",
      rollbackProductionRun,
      "bash infra/tests/rollback-production.test.sh",
    ],
    [
      "release sudo without non-interactive mode",
      releaseProductionRun,
      'sudo env "PATH=$PATH" bash infra/tests/release-production.test.sh',
    ],
    [
      "rollback sudo without sanitized PATH carrier",
      rollbackProductionRun,
      "sudo -n bash infra/tests/rollback-production.test.sh",
    ],
  ]) {
    expectRejected(
      `unsafe ${label} application fixture`,
      replaceExactly(
        document,
        `      - run: ${reviewed}`,
        `      - run: ${unsafe}`,
      ),
    );
  }
  expectRejected(
    "reordered privileged release and rollback fixtures",
    replaceExactly(
      document,
      [
        `      - run: ${releaseProductionRun}`,
        `      - run: ${rollbackProductionRun}`,
      ].join("\n"),
      [
        `      - run: ${rollbackProductionRun}`,
        `      - run: ${releaseProductionRun}`,
      ].join("\n"),
    ),
  );

  for (const fixture of rootRequiredFixtures) {
    const reviewedRun = `      - run: ${rootFixtureRun(fixture)}`;
    expectRejected(
      `unprivileged root-required fixture ${fixture}`,
      replaceExactly(document, reviewedRun, `      - run: bash ${fixture}`),
    );
    expectRejected(
      `sudo fixture without environment reset ${fixture}`,
      replaceExactly(
        document,
        reviewedRun,
        `      - run: sudo bash ${fixture}`,
      ),
    );
    expectRejected(
      `sudo fixture preserving caller environment ${fixture}`,
      replaceExactly(
        document,
        reviewedRun,
        `      - run: sudo -E bash ${fixture}`,
      ),
    );
    expectRejected(
      `sudo fixture with inherited PATH ${fixture}`,
      replaceExactly(
        document,
        reviewedRun,
        `      - run: sudo env -i "PATH=$PATH" HOME=/root LC_ALL=C bash ${fixture}`,
      ),
    );
    expectRejected(
      `sudo fixture with extra environment ${fixture}`,
      replaceExactly(
        document,
        reviewedRun,
        `      - run: ${rootFixtureRun(fixture)} UNREVIEWED=1`,
      ),
    );
  }

  const syntaxStep = `      - run: ${shellSyntaxRun}`;
  expectRejected(
    "quoted carrier job",
    replaceExactly(
      document,
      syntaxStep,
      `  "carrier":\n    if: false\n    steps:\n${syntaxStep}`,
    ),
  );

  for (const indicator of ["|", "|-", "|+", ">", ">-", ">+"]) {
    const registrationStep = `      - run: ${registrationRun}`;
    const backupRegistrationAnchor =
      `          cache: npm\n${registrationStep}`;
    expectRejected(
      `backup ${indicator} block scalar`,
      replaceExactly(
        document,
        backupRegistrationAnchor,
        `          cache: npm\n      - run: ${indicator} # must be rejected\n          echo bypass\n${registrationStep}`,
      ),
    );
  }

  for (const command of [
    "bash infra/tests/backup-*.test.sh",
    'BACKUP_GATE=infra/tests/backup-retention.test.sh; bash "$BACKUP_GATE"',
    'for gate in infra/tests/backup-*.test.sh; do bash "$gate"; done',
    "bash -c 'bash infra/tests/backup-retention.test.sh'",
    "source infra/tests/backup-retention.test.sh",
    "alias backup_gate='bash infra/tests/backup-retention.test.sh'",
  ]) {
    expectRejected(
      `application backup wrapper ${command}`,
      withApplicationRun(document, command),
    );
  }
  expectRejected(
    "application multiline backup wrapper",
    withApplicationRun(
      document,
      "| # must be rejected\n          bash infra/tests/backup-retention.test.sh",
    ),
  );

  for (const duplicate of [
    '"jobs":\n  backup-safety:\n    runs-on: windows-latest\n',
    "jobs :\n  backup-safety:\n    runs-on: windows-latest\n",
    "jobs:\n  backup-safety:\n    runs-on: windows-latest\n",
    "jobs: &replacement\n  backup-safety:\n    runs-on: windows-latest\n",
    "!str jobs:\n  backup-safety:\n    runs-on: windows-latest\n",
    "<<: *replacement\n",
    "? jobs\n: replacement\n",
  ]) {
    expectRejected(
      `duplicate top-level mapping ${duplicate}`,
      `${document}${duplicate}`,
    );
  }
  expectRejected(
    "anchored canonical jobs mapping",
    replaceExactly(document, "jobs:\n", "jobs: &replacement\n"),
  );
}

function verifyRegistration(document) {
  const normalized = normalizeWorkflow(document);
  validateWorkflow(normalized);
  for (const [label, needle, replacement] of [
    ["missing Gitleaks installer", gitleaksProjection[0], "      - run: echo bypass"],
    ["disabled Gitleaks scan", gitleaksProjection[2], "      - run: true"],
    ["Gitleaks continue-on-error", gitleaksProjection[2], `${gitleaksProjection[2]}\n        continue-on-error: true`],
    ["Gitleaks SHA substitution", gitleaksProjection[2], gitleaksProjection[2].replace(/GITLEAKS_BASE_SHA="[^\n]*?" /, "GITLEAKS_BASE_SHA=HEAD ")],
    ["unexpected quick step", gitleaksProjection[0], `${gitleaksProjection[0]}\n      - run: echo unexpected`],
  ]) {
    expectRejected(label, replaceExactly(normalized, needle, replacement));
  }
  runAdversarialSelfTests(normalized);
}

const dockerSetupActionSource = readFileSync(
  resolve(repoRoot, ".github", "actions", "setup-docker", "action.yml"),
  "utf8",
).replaceAll("\r\n", "\n");
if (dockerSetupActionSource !== `${dockerSetupAction.join("\n")}\n`) {
  fail("the shared Docker setup action changed without review");
}
verifyRegistration(workflow);
verifyRegistration(normalizeWorkflow(workflow).replaceAll("\n", "\r\n"));
validateHarnessHostedRunnerContract(productionE2eHarness);
validateHarnessRegistryContract(productionE2eHarness);
validateHarnessCredentialProbeCleanupContract(productionE2eHarness);
validateHarnessCleanupEvidenceContract(productionE2eHarness);
validateHarnessEphemeralRuntimeContract(productionE2eHarness);
validateHarnessRestoreEntrypointContract(productionE2eHarness);
validatePackageScriptContracts(packageManifest);
validateRestoreReportV2Contract();
validateHarnessReviewedRestoreFixtureContract(productionE2eHarness);
validateHarnessBoundaryVerifierCredentialContract(productionE2eHarness);
runHarnessAdversarialSelfTests(productionE2eHarness);

console.log("backup-ci-registration-tests-ok");
