import { readFile } from "node:fs/promises";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { parseLocalDatabaseUrl } from "../lib/local-database-url.mjs";

const PASSWORD = "a-local-password-with-32-characters";
const valid = `postgresql://learncoding_app:${PASSWORD}@127.0.0.1:5434/learncoding`;

describe("parseLocalDatabaseUrl", () => {
  it("returns the port and the decoded password", () => {
    expect(parseLocalDatabaseUrl(` ${valid} `)).toEqual({ port: 5434, password: PASSWORD });
    expect(parseLocalDatabaseUrl(valid.replace(PASSWORD, `${PASSWORD}%2F%40`)).password).toBe(`${PASSWORD}/@`);
  });

  it("accepts the value in .env.example, so the copied file works as it is", async () => {
    const example = await readFile(path.resolve(process.cwd(), ".env.example"), "utf8");
    const value = /^DATABASE_URL=(.*)$/mu.exec(example)?.[1];
    expect(parseLocalDatabaseUrl(value).port).toBe(5434);
  });

  it.each([
    ["nothing", undefined, /is missing/],
    ["a blank value", "  ", /is missing/],
    ["text that is not a URL", "not a url", /not a valid URL/],
    ["a broken escape in the password", valid.replace(PASSWORD, `${PASSWORD}%zz`), /not a valid URL/],
    ["another protocol", valid.replace("postgresql:", "https:"), /postgresql:\/\/ URL/],
    ["a remote server", valid.replace("127.0.0.1", "db.example.com"), /127\.0\.0\.1 or localhost/],
    ["no port", valid.replace(":5434", ""), /must name a port/],
    ["the old superuser", valid.replace("learncoding_app", "learncoding"), /user learncoding_app/],
    ["another database", valid.replace("5434/learncoding", "5434/postgres"), /end with \/learncoding/],
    ["connection options", `${valid}?options=-c`, /end with \/learncoding/],
    ["a short password", valid.replace(PASSWORD, "short"), /at least 32 characters/],
  ])("refuses %s without printing the password", (_name, value, message) => {
    expect(() => parseLocalDatabaseUrl(value)).toThrow(message);
    try {
      parseLocalDatabaseUrl(value);
    } catch (error) {
      expect((error as Error).message).not.toContain(PASSWORD);
    }
  });
});
