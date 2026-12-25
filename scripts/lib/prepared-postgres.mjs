import { randomBytes } from "node:crypto";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import pg from "pg";

import { runDatabaseRoleBootstrap } from "../bootstrap-database-roles.mjs";
import { runProductionMigration } from "../migrate-production.mjs";

// The one way to turn an empty PostgreSQL server into a Codestead database
// outside production: create the reviewed roles, migrate as the migrator, then
// reconcile the roles against the finished schema. `drizzle-kit migrate` cannot
// do this, because the migrations expect those roles to exist.
export const POSTGRES_IMAGE =
  "postgres:17-alpine@sha256:742f40ea20b9ff2ff31db5458d127452988a2164df9e17441e191f3b72252193";

// Each role bootstrap waits out authentication_timeout, which is 60 s by default.
export const POSTGRES_SERVER_ARGUMENTS = Object.freeze(["-c", "authentication_timeout=5s"]);

const LOGINS = Object.freeze({
  app: "learncoding_app",
  migrator: "learncoding_migrator",
  worker: "learncoding_worker",
  mailWorker: "learncoding_mail_worker",
  ops: "learncoding_ops",
  backupReporter: "learncoding_backup_reporter",
});

export function randomPassword() {
  return randomBytes(32).toString("hex");
}

/**
 * Builds one connection URL per role. Every role except the administrator gets
 * a random password unless `passwords` names one.
 */
export function databaseUrls({ administrator, administratorPassword, port, database, passwords = {} }) {
  const url = (username, password) => {
    const built = new URL(`postgresql://127.0.0.1:${port}/${database}`);
    built.username = username;
    built.password = encodeURIComponent(password);
    return built.href;
  };
  return {
    administrator: url(administrator, administratorPassword),
    ...Object.fromEntries(
      Object.entries(LOGINS).map(([role, username]) => [role, url(username, passwords[role] ?? randomPassword())]),
    ),
  };
}

export async function waitForPostgres(connectionString, { attempts = 60, intervalMs = 500 } = {}) {
  for (let attempt = 1; ; attempt += 1) {
    const client = new pg.Client({ connectionString, connectionTimeoutMillis: 5_000 });
    try {
      await client.connect();
      return;
    } catch (error) {
      if (attempt >= attempts) throw new Error("PostgreSQL did not accept a connection in time", { cause: error });
    } finally {
      await client.end().catch(() => {});
    }
    await delay(intervalMs);
  }
}

// The role bootstrap only accepts the Compose service name in its URLs. It takes
// the credentials from them; the connection itself comes from the pools below.
function composeUrl(connectionString) {
  const url = new URL(connectionString);
  url.hostname = "postgres";
  url.port = "5432";
  return url.href;
}

async function reconcileRoles(urls, requireCompleteMigrationLedger) {
  const administrator = new URL(urls.administrator);
  const maintenance = new URL(urls.administrator);
  maintenance.pathname = "/postgres";
  await runDatabaseRoleBootstrap({
    postgresUser: administrator.username,
    postgresDatabase: administrator.pathname.slice(1),
    databaseBootstrapUrl: composeUrl(urls.administrator),
    databaseAppUrl: composeUrl(urls.app),
    databaseMigratorUrl: composeUrl(urls.migrator),
    databaseWorkerUrl: composeUrl(urls.worker),
    databaseMailWorkerUrl: composeUrl(urls.mailWorker),
    databaseOpsUrl: composeUrl(urls.ops),
    databaseBackupReporterUrl: composeUrl(urls.backupReporter),
    requireCompleteMigrationLedger,
    lockTimeoutMs: 10_000,
    cleanupTimeoutMs: 5_000,
    pool: new pg.Pool({ connectionString: urls.administrator, max: 1 }),
    clusterAdministrationPool: new pg.Pool({ connectionString: maintenance.href, max: 1 }),
  });
}

/** Safe to repeat: a second run applies new migrations and keeps the data. */
export async function prepareDatabase(urls) {
  await reconcileRoles(urls, false);
  await runProductionMigration({
    connectionString: urls.migrator,
    migrationsFolder: path.resolve("drizzle"),
    requiredPostgresMajor: 17,
  });
  await reconcileRoles(urls, true);
}
