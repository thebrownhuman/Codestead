import { defineConfig } from "drizzle-kit";

// No default: a drizzle-kit run without DATABASE_URL must not silently target
// whatever database answers on localhost. drizzle-kit loads `.env` itself.
// Migrations are not applied with drizzle-kit: they need the reviewed roles, so
// `npm run db:local` runs them for a local database.
const url = process.env.DATABASE_URL?.trim();
if (!url) {
  throw new Error(
    "DATABASE_URL is required for drizzle-kit. Set it in .env (see .env.example) or in the environment.",
  );
}

export default defineConfig({
  dialect: "postgresql",
  schema: "./src/lib/db/schema.ts",
  out: "./drizzle",
  dbCredentials: { url },
  strict: true,
  verbose: true,
});
