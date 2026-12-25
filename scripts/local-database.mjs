import { spawnSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";

import { parseLocalDatabaseUrl } from "./lib/local-database-url.mjs";
import {
  POSTGRES_IMAGE,
  POSTGRES_SERVER_ARGUMENTS,
  databaseUrls,
  prepareDatabase,
  randomPassword,
  waitForPostgres,
} from "./lib/prepared-postgres.mjs";

// `npm run db:local`: the PostgreSQL server for `npm run dev`. The data lives in
// a named volume, so the container can be replaced on every run.
const CONTAINER = "codestead-local-postgres";
const VOLUME = "codestead-local-postgres-17";
const OWNER_LABEL = "com.learncoding.purpose";
const OWNER_VALUE = "local-development";
const ADMINISTRATOR = "codestead_local";
const DATABASE = "learncoding";

function docker(args, { input, environment } = {}) {
  const result = spawnSync("docker", args, {
    encoding: "utf8",
    env: { ...process.env, ...environment },
    input,
    windowsHide: true,
  });
  if (result.error) throw new Error("Docker could not be started. Install it and make sure that it is running.");
  if (result.status !== 0) {
    throw new Error(`docker ${args[0]} failed: ${result.stderr.trim() || `exit code ${result.status}`}`);
  }
  return result.stdout.trim();
}

function removePreviousContainer() {
  const owner = docker([
    "container", "ls", "--all",
    "--filter", `name=^/?${CONTAINER}$`,
    "--format", `owner={{.Label "${OWNER_LABEL}"}}`,
  ]);
  if (owner === "") return;
  if (owner !== `owner=${OWNER_VALUE}`) {
    throw new Error(`A container named ${CONTAINER} exists that this command did not create. Rename or remove it first.`);
  }
  // Stop first: PostgreSQL then shuts down cleanly instead of recovering later.
  docker(["container", "stop", CONTAINER]);
  docker(["container", "rm", CONTAINER]);
}

// The image's first start runs a temporary server that has no TCP listener.
async function waitForFinalServer() {
  for (let attempt = 1; attempt <= 120; attempt += 1) {
    const ready = spawnSync(
      "docker",
      ["exec", CONTAINER, "pg_isready", "--quiet", "--host=127.0.0.1", `--username=${ADMINISTRATOR}`],
      { stdio: "ignore", windowsHide: true },
    );
    if (ready.status === 0) return;
    await delay(500);
  }
  throw new Error(`PostgreSQL did not start. Look at the output of: docker logs ${CONTAINER}`);
}

async function main() {
  const { port, password } = parseLocalDatabaseUrl(process.env.DATABASE_URL);
  const administratorPassword = randomPassword();

  removePreviousContainer();
  docker(
    [
      "run", "--detach",
      "--name", CONTAINER,
      "--label", `${OWNER_LABEL}=${OWNER_VALUE}`,
      "--publish", `127.0.0.1:${port}:5432`,
      "--volume", `${VOLUME}:/var/lib/postgresql/data`,
      "--env", `POSTGRES_USER=${ADMINISTRATOR}`,
      "--env", `POSTGRES_DB=${DATABASE}`,
      "--env", "POSTGRES_PASSWORD",
      POSTGRES_IMAGE,
      ...POSTGRES_SERVER_ARGUMENTS,
    ],
    { environment: { POSTGRES_PASSWORD: administratorPassword } },
  );
  await waitForFinalServer();
  // An existing volume still has the password of an earlier run. The socket
  // inside the container needs none, so no administrator password is ever stored.
  docker(
    [
      "exec", "--interactive", CONTAINER,
      "psql", "--quiet", "--no-psqlrc", "--set=ON_ERROR_STOP=1",
      `--username=${ADMINISTRATOR}`, "--dbname=postgres",
    ],
    { input: `ALTER ROLE ${ADMINISTRATOR} PASSWORD '${administratorPassword}';\n` },
  );

  const urls = databaseUrls({
    administrator: ADMINISTRATOR,
    administratorPassword,
    port,
    database: DATABASE,
    passwords: { app: password },
  });
  await waitForPostgres(urls.administrator);
  await prepareDatabase(urls);
  console.log(`The local database is ready on 127.0.0.1:${port}.`);
}

main().catch((error) => {
  console.error(`The local database could not be prepared: ${error instanceof Error ? error.message : "unknown error"}`);
  process.exitCode = 1;
});
