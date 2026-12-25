import { expect, it, vi } from "vitest";

// The app shell is part of every signed-in page. Whatever it imports, every
// page downloads, so these heavy libraries must not be reachable from it.
vi.mock("zod", () => { throw new Error("zod is part of the app shell"); });
vi.mock("react-markdown", () => { throw new Error("react-markdown is part of the app shell"); });

it("keeps the schema library and the Markdown renderer out of the app shell", async () => {
  await expect(import("../app-shell")).resolves.toHaveProperty("AppShell");
}, 30_000);

it("keeps the schema library out of the Contact admin button", async () => {
  await expect(import("@/components/product/contact-admin")).resolves.toHaveProperty("ContactAdminButton");
});
