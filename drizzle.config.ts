import { defineConfig } from "drizzle-kit";

// No default: a drizzle-kit run without DATABASE_URL must not silently target
// whatever database answers on localhost. drizzle-kit loads `.env` itself, so
// the local workflow (copy .env.example to .env, then `npm run db:migrate`)
// still works.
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
