import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { newDatabase, signUp, skip, startApp, url } from "./helpers";

// One bank login holding personal and business accounts.
let app: Awaited<ReturnType<typeof startApp>>;
let prisma: typeof import("../src/db/client").prisma;
let personal = "";
let business = "";
let item = "";
const account: Record<string, string> = {};
const day = new Date().toISOString().slice(0, 10);
const call = (method: string, path: string, body?: unknown, workspace = personal, user = "freelancer") =>
  app.call(method, path, body, user, workspace);
const move = (id: string, to: string, from = personal) => call("PATCH", `/api/accounts/${id}/workspace`, { workspaceId: to }, from);
const names = async (workspace: string) =>
  (await call("GET", "/api/accounts", undefined, workspace)).body.accounts.map((a: any) => a.name).sort();

before(async () => {
  if (!url) return;
  process.env.DATABASE_URL = await newDatabase("workspaces");
  ({ prisma } = await import("../src/db/client"));
  const { encrypt } = await import("../src/services/encryption");
  const plaid: any = (await import("../src/services/plaidClient")).plaidClient;
  plaid.itemRemove = async () => ({});
  plaid.accountsGet = async () => ({ data: { accounts: [] } });
  plaid.transactionsSync = async () => ({
    data: {
      added: ["home", "work"].map((a) => ({ transaction_id: `new-${a}`, account_id: `p-${a}`, amount: 30, date: day, name: "ADOBE", pending: false })),
      modified: [], removed: [], has_more: false, next_cursor: "c",
    },
  });
  app = await startApp();
  personal = await signUp(app.call, "freelancer");
  business = (await call("POST", "/api/workspaces", { name: "Studio" })).body.workspace.id;
  item = (await prisma.plaidItem.create({
    data: { workspaceId: personal, plaidItemId: "bank", accessToken: encrypt("token"), institutionId: "ins", institutionName: "Bank" },
  })).id;
  for (const name of ["home", "work"]) {
    account[name] = (await prisma.account.create({
      data: { itemId: item, workspaceId: personal, plaidAccountId: `p-${name}`, name, type: "depository", currentBalance: 100 },
    })).id;
  }
});
after(async () => {
  if (!url) return;
  app.close();
  await prisma.$disconnect();
});

test("an account moves with its history and keeps updating from the same bank login", { skip }, async () => {
  const txn = async (accountId: string, id: string, extra = {}) =>
    (await prisma.transaction.create({ data: { accountId, plaidTransactionId: id, amount: -500, date: new Date(day), name: "Client", ...extra } })).id;
  const paid = await txn(account.work, "t1", { tags: ["acme"] });
  const crossed = await txn(account.home, "t2", { reassignedAccountId: account.work });
  const bill = (await call("POST", "/api/bills", { name: "Rent", amount: 5, frequency: "monthly", nextDue: day, accountId: account.work })).body;

  assert.equal((await move(account.work, business)).status, 204);
  assert.deepEqual([await names(personal), await names(business)], [["home"], ["work"]]);
  assert.equal((await prisma.transaction.findUniqueOrThrow({ where: { id: crossed } })).reassignedAccountId, null);
  assert.equal((await prisma.bill.findFirstOrThrow()).accountId, null, JSON.stringify(bill));

  // The business sees the history, tags and income; Personal no longer does.
  const list = async (w: string) => (await call("GET", "/api/transactions", undefined, w)).body.transactions.map((t: any) => t.id);
  assert.deepEqual([await list(personal), await list(business)], [[crossed], [paid]]);
  assert.deepEqual((await call("GET", "/api/transactions/tags", undefined, business)).body.tags, [{ tag: "acme", count: 1 }]);
  assert.equal((await call("GET", "/api/transactions/tags")).body.tags.length, 0);

  // Each workspace's own rules apply to what arrives, and both can ask for an update.
  await call("POST", "/api/category-rules", { matchValue: "adobe", category: "Software" }, business);
  await call("POST", "/api/category-rules", { matchValue: "adobe", category: "Hobby" });
  assert.equal((await call("POST", "/api/transactions/sync", undefined, business)).status, 200);
  const category = async (id: string) => (await prisma.transaction.findUniqueOrThrow({ where: { plaidTransactionId: id } })).userCategory;
  assert.deepEqual([await category("new-home"), await category("new-work")], ["Hobby", "Software"]);

  // The connection is managed where it was linked.
  const banks = async (w: string) =>
    (await call("GET", "/api/plaid/items", undefined, w)).body.items.map((i: any) => [i.managedHere, i.accounts.map((a: any) => a.name)]);
  assert.deepEqual([await banks(personal), await banks(business)], [[[true, ["home"]]], [[false, ["work"]]]]);
  assert.equal((await call("DELETE", `/api/plaid/items/${item}?history=delete`, undefined, business)).status, 404);
  const log = async (w: string) => (await call("GET", "/api/workspace/audit-log", undefined, w)).body.entries.map((e: any) => e.summary);
  assert.ok((await log(personal)).includes("Moved the account work to Studio"));
  assert.ok((await log(business)).includes("Moved the account work here"));
});

test("accounts only move where the person can edit", { skip }, async () => {
  const stranger = await signUp(app.call, "stranger");
  assert.equal((await move(account.home, stranger)).status, 400);
  assert.equal((await move(account.home, personal)).status, 400);
  assert.equal((await move(account.work, business)).status, 404, "it is not in Personal any more");
  const me = await prisma.user.findUniqueOrThrow({ where: { clerkId: "freelancer" } });
  await prisma.membership.create({ data: { workspaceId: stranger, userId: me.id, role: "viewer" } });
  assert.equal((await move(account.home, stranger)).status, 400);
  assert.deepEqual(await names(stranger), []);
});

test("an account kept by hand moves too, unless its name is taken there", { skip }, async () => {
  const add = async (w: string) => (await call("POST", "/api/accounts", { name: "Cash", type: "depository", currentBalance: 5 }, w)).body.account.id;
  const cash = await add(personal);
  const taken = await add(business);
  assert.equal((await move(cash, business)).status, 409);
  await call("DELETE", `/api/accounts/${taken}`, undefined, business);
  assert.equal((await move(cash, business)).status, 204);
  assert.equal((await call("PATCH", `/api/accounts/${cash}`, { currentBalance: 9 }, business)).status, 200);
});

test("removing a bank with its history spares accounts that moved away", { skip }, async () => {
  assert.equal((await call("DELETE", `/api/plaid/items/${item}?history=delete`)).status, 204);
  assert.deepEqual([await names(personal), await names(business)], [[], ["Cash", "work"]]);
  assert.equal(await prisma.transaction.count({ where: { accountId: account.work } }), 2);
  assert.deepEqual((await call("GET", "/api/plaid/items")).body.items, []);
});

test("the user's decision on what a transaction counts as reaches the reports", { skip }, async () => {
  const report = async () =>
    (await call("GET", `/api/reports/income-expense?from=${day}&to=${day}`, undefined, business)).text;
  const before = await report();
  const txn = await prisma.transaction.findFirstOrThrow({ where: { accountId: account.work, amount: 30 } });
  assert.equal((await call("PATCH", `/api/transactions/${txn.id}/counts-as`, { countsAs: "gift" }, business)).status, 400);
  assert.equal((await call("PATCH", `/api/transactions/${txn.id}/counts-as`, { countsAs: "transfer" }, business)).status, 200);
  assert.notEqual(await report(), before);
  await call("PATCH", `/api/transactions/${txn.id}/counts-as`, { countsAs: null }, business);
  assert.equal(await report(), before);
});
