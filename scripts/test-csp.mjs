import { spawnSync, spawn } from "node:child_process";
import { randomBytes, randomUUID, createHmac } from "node:crypto";
import pg from "pg";
import {
  POSTGRES_IMAGE,
  POSTGRES_SERVER_ARGUMENTS,
  databaseUrls,
  prepareDatabase,
  randomPassword,
  waitForPostgres,
} from "./lib/prepared-postgres.mjs";

// Disposable PostgreSQL and the production migrator keep this browser check
// independent of developer databases, credentials and stored release evidence.
const container = `codestead-csp-${randomUUID()}`;
const secret = "local-csp-verification-only-secret-32-bytes";
const administratorPassword = randomPassword();
let urls = {};
// Child output and errors may quote a connection URL or its password.
const redact = (text) => [
  administratorPassword,
  ...Object.values(urls).flatMap((url) => [url, new URL(url).password]),
].reduce((clean, value) => clean.replaceAll(value, "[redacted]"), text);
function docker(args, env = process.env) {
  const result = spawnSync("docker", args, { encoding: "utf8", env, windowsHide: true });
  if (result.status !== 0) throw new Error(`CSP fixture Docker command failed: ${args[0]}`);
  return result.stdout.trim();
}
let started = false;
async function runNode(args, env) {
  const child = spawn(process.execPath, args, { env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { output += chunk; });
  const status = await new Promise((resolve, reject) => { child.once("error", reject); child.once("exit", resolve); });
  if (status !== 0) {
    output = redact(output);
    if (env.CSP_SESSION_COOKIE) output = output.replaceAll(env.CSP_SESSION_COOKIE, "[redacted]");
    process.stderr.write(output);
    throw new Error("CSP verification command failed");
  }
}
try {
  const buildEnvironment = {
    ...process.env, APP_URL: "https://localhost:3130", BETTER_AUTH_SECRET: secret,
    LOST_DEVICE_PROOF_KEY: "local-csp-verification-only-proof-32-bytes",
    GOOGLE_CLIENT_ID: "csp-test.apps.googleusercontent.com", GOOGLE_CLIENT_SECRET: "csp-test-only",
  };
  await runNode(["node_modules/tsx/dist/cli.mjs", "scripts/sync-monaco-assets.ts"], buildEnvironment);
  await runNode(["node_modules/next/dist/bin/next", "build"], buildEnvironment);
  docker(["run", "--detach", "--rm", "--name", container, "--publish", "127.0.0.1::5432", "--tmpfs", "/var/lib/postgresql/data:rw,nosuid,nodev,size=512m", "--env", "POSTGRES_DB=learncoding_integration", "--env", "POSTGRES_USER=codestead_ui", "--env", "POSTGRES_PASSWORD", POSTGRES_IMAGE, ...POSTGRES_SERVER_ARGUMENTS], { ...process.env, POSTGRES_PASSWORD: administratorPassword });
  started = true;
  const port = docker(["port", container, "5432/tcp"]).split(":").at(-1);
  urls = databaseUrls({ administrator: "codestead_ui", administratorPassword, port, database: "learncoding_integration" });
  await waitForPostgres(urls.administrator);
  await prepareDatabase(urls);
  const client = new pg.Client({ connectionString: urls.app });
  const token = randomBytes(32).toString("hex");
  try {
    await client.connect();
    await client.query(`INSERT INTO "user" (id,name,email,email_verified,status,must_change_password,two_factor_enabled,adult_confirmed_at,created_at,updated_at) VALUES ('csp-learner','CSP Learner','csp@example.invalid',true,'active',false,true,now(),now(),now())`);
    await client.query(`INSERT INTO learner_profile (user_id,selected_tracks,onboarding_step,onboarding_completed_at) VALUES ('csp-learner','["python"]'::jsonb,'complete',now())`);
    await client.query(`INSERT INTO session (id,user_id,token,expires_at,mfa_verified_at,created_at,updated_at) VALUES ('csp-session','csp-learner',$1,now()+interval '1 hour',now(),now(),now())`, [token]);
  } finally { await client.end(); }
  const cookie = encodeURIComponent(`${token}.${createHmac("sha256", secret).update(token).digest("base64")}`);
  await runNode(["node_modules/@playwright/test/cli.js", "test", "--config", "playwright.csp.config.ts"], {
    ...process.env, DATABASE_URL: urls.app, CSP_SESSION_COOKIE: cookie,
  });
} catch (error) {
  console.error(`CSP browser fixture failed: ${redact(error instanceof Error ? error.message : "unknown error")}`);
  process.exitCode = 1;
} finally {
  if (started) docker(["rm", "--force", container]);
}
