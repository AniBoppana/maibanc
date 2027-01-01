import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { newDatabase, signUp, skip, startApp, url } from "./helpers";

// Tools for running a business, checked against answers worked out by hand.
let app: Awaited<ReturnType<typeof startApp>>;
let prisma: typeof import("../src/db/client").prisma;
let personal = "";
let business = "";
const call = (method: string, path: string, body?: unknown, workspace = business) => app.call(method, path, body, "freelancer", workspace);
async function ok(method: string, path: string, body?: unknown, workspace = business) {
  const res = await call(method, path, body, workspace);
  assert.ok(res.status < 300, `${method} ${path}: ${res.status} ${res.text}`);
  return res.body;
}

before(async () => {
  if (!url) return;
  process.env.DATABASE_URL = await newDatabase("business");
  ({ prisma } = await import("../src/db/client"));
  app = await startApp();
  personal = await signUp(app.call, "freelancer");
  business = (await call("POST", "/api/workspaces", { name: "Studio" }, personal)).body.workspace.id;
});
after(async () => {
  app?.close();
  await prisma?.$disconnect();
});

test("business tools start on in a business and off in Personal, and either can change", { skip }, async () => {
  const shown = async () =>
    (await ok("GET", "/api/workspaces")).workspaces.map((w: any) => [w.name, w.businessTools]);
  assert.deepEqual(await shown(), [["Personal", false], ["Studio", true]]);
  await ok("PATCH", "/api/workspace/business-tools", { enabled: true }, personal);
  assert.deepEqual(await shown(), [["Personal", true], ["Studio", true]]);
});

test("contacts are clients, vendors or both", { skip }, async () => {
  const { contact } = await ok("POST", "/api/contacts", { name: " Acme ", email: "", notes: "Pays late" });
  const printer = (await ok("POST", "/api/contacts", { name: "Printer", isVendor: true })).contact;
  const list = async () => (await ok("GET", "/api/contacts")).contacts.map((c: any) => [c.name, c.isClient, c.isVendor, c.archived, c.email]);
  assert.deepEqual(await list(), [["Acme", true, false, false, null], ["Printer", false, true, false, null]]);

  await ok("PATCH", `/api/contacts/${contact.id}`, { isVendor: true });
  await ok("PATCH", `/api/contacts/${contact.id}`, { archived: true });
  assert.deepEqual((await list())[0], ["Acme", true, true, true, null]);
  assert.equal((await call("PATCH", `/api/contacts/${printer.id}`, { isVendor: false })).status, 400);
  for (const bad of [{ name: "" }, { name: "x", email: "nope" }, { name: "x", isClient: false, isVendor: false }]) {
    assert.equal((await call("POST", "/api/contacts", bad)).status, 400);
  }
  await ok("DELETE", `/api/contacts/${printer.id}`);
  await ok("DELETE", `/api/contacts/${contact.id}`);
});
