const MIN_PASSWORD_BYTES = 32;

/**
 * Reads the port and the application password that `npm run db:local` must set
 * up. Messages never contain the value: it holds a password.
 */
export function parseLocalDatabaseUrl(value) {
  const fail = (reason) => {
    throw new Error(`DATABASE_URL in .env ${reason}. See the example in .env.example.`);
  };
  const trimmed = value?.trim();
  if (!trimmed) fail("is missing");

  let url;
  let password;
  try {
    url = new URL(trimmed);
    password = decodeURIComponent(url.password);
  } catch {
    fail("is not a valid URL");
  }
  if (url.protocol !== "postgresql:" && url.protocol !== "postgres:") fail("must be a postgresql:// URL");
  // This command creates and changes the server behind the URL, so it must
  // never be pointed at anything but this computer.
  if (url.hostname !== "127.0.0.1" && url.hostname !== "localhost") fail("must use the host 127.0.0.1 or localhost");
  if (!url.port) fail("must name a port");
  if (url.username !== "learncoding_app") fail("must use the user learncoding_app");
  if (url.pathname !== "/learncoding" || url.search || url.hash) fail("must end with /learncoding");
  if (Buffer.byteLength(password, "utf8") < MIN_PASSWORD_BYTES) {
    fail(`must have a password of at least ${MIN_PASSWORD_BYTES} characters`);
  }
  return { port: Number(url.port), password };
}
