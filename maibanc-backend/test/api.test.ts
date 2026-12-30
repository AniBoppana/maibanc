import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";

// Runs the real app against a real, disposable Postgres. `npm run test:db` sets one up.
const url = process.env.TEST_DATABASE_URL;
const skip = !url && "TEST_DATABASE_URL is not set";
if (url) {
  assert.ok(["localhost", "127.0.0.1"].includes(new URL(url).hostname), "tests only run against a local database");
  Object.assign(process.env, {
    DATABASE_URL: url,
    NODE_ENV: "development",
    CLERK_SECRET_KEY: "sk_test_dummy",
    CLERK_PUBLISHABLE_KEY: `pk_test_${Buffer.from("example.clerk.accounts.dev$").toString("base64")}`,
    PLAID_CLIENT_ID: "x",
    PLAID_SECRET: "x",
    PLAID_ENV: "sandbox",
    ENCRYPTION_KEY: Buffer.alloc(32).toString("base64"),
  });
}

let base = "";
let close = () => {};
let prisma: typeof import("../src/db/client").prisma;
let plaid: any;
const YEAR = new Date().getUTCFullYear() - 1; // a complete year, so nothing is annualized
const ids: Record<string, string> = {};

async function call(method: string, path: string, body?: unknown, user = "user_a") {
  const res = await fetch(base + path, {
    method,
    headers: { "X-Dev-User-Id": user, ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, body: text.startsWith("{") ? JSON.parse(text) : text };
}
const report = async (type: string, extra = "") =>
  (await call("GET", `/api/reports/${type}?from=${YEAR}-01-01&to=${YEAR}-12-31${extra}`)).body.result;

before(async () => {
  if (!url) return;
  ({ prisma } = await import("../src/db/client"));
  plaid = (await import("../src/services/plaidClient")).plaidClient;
  const { encrypt } = await import("../src/services/encryption");
  await prisma.user.deleteMany();
  await prisma.user.createMany({ data: [{ id: "user_a" }, { id: "user_b" }] });
  const item = await prisma.plaidItem.create({
    data: { userId: "user_a", plaidItemId: "item1", accessToken: encrypt("token"), institutionId: "ins_1", institutionName: "Bank" },
  });
  ids.item = item.id;
  for (const [key, type, isBusiness, balance] of [
    ["checking", "depository", false, 1000], ["card", "credit", false, 200], ["biz", "depository", true, 5000],
  ] as const) {
    const a = await prisma.account.create({
      data: { itemId: item.id, plaidAccountId: `p-${key}`, name: key, type, subtype: key, mask: "1234", isBusiness, currentBalance: balance },
    });
    ids[key] = a.id;
  }
  // Worked by hand. Personal: income 3000; food 100 - 30 refund = 70; rent 1200; the 100 card payment is neither.
  // Business: income 10000; software 2500; an owner's draw of 1000 is neither.
  const rows: [string, string, number, string | null, string?][] = [
    ["checking", "03-01", -3000, "INCOME"],
    ["checking", "03-02", 1200, "RENT_AND_UTILITIES"],
    ["card", "03-03", 100, "FOOD_AND_DRINK"],
    ["card", "03-05", -30, "FOOD_AND_DRINK"],
    ["checking", "03-10", 100, "LOAN_PAYMENTS"],
    ["card", "03-11", -100, "LOAN_PAYMENTS"],
    ["biz", "04-01", -10000, "INCOME"],
    ["biz", "04-02", 2500, "GENERAL_SERVICES"],
    ["biz", "04-03", 1000, "TRANSFER_OUT"],
    ["checking", "04-04", -1000, "TRANSFER_IN"],
  ];
  await prisma.transaction.createMany({
    data: rows.map(([account, day, amount, category], i) => ({
      plaidTransactionId: `t${i}`, accountId: ids[account], date: new Date(`${YEAR}-${day}`), amount, category, name: `Row ${i}`,
    })),
  });
  const { app } = await import("../src/app");
  const server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  close = () => { server.closeAllConnections(); server.close(); };
});
after(async () => {
  close();
  await prisma?.$disconnect();
});

test("every report agrees with the hand-worked answer", { skip }, async () => {
  const cash = await report("cash-flow");
  assert.deepEqual([cash.totalIncome, cash.totalExpenses, cash.netCashFlow, cash.transfersExcluded], [13000, 3770, 9230, 4]);
  assert.deepEqual(cash.monthly.map((m: any) => [m.income, m.expenses, m.net]), [[3000, 1270, 1730], [10000, 2500, 7500]]);

  const ie = await report("income-expense");
  assert.deepEqual([ie.totalIncome, ie.totalExpenses], [13000, 3770]);
  assert.equal(ie.expenses.find((c: any) => c.category === "FOOD_AND_DRINK").total, 70);

  const spending = await report("spending-by-category");
  assert.equal(spending.total, 3770);
  assert.ok(!spending.categories.some((c: any) => /TRANSFER|LOAN/.test(c.category)));

  const pnl = await report("business-pnl");
  assert.deepEqual([pnl.totalIncome, pnl.totalExpenses, pnl.netIncome], [10000, 2500, 7500]);

  await call("POST", "/api/budgets", { category: "FOOD_AND_DRINK", amount: 80 });
  const [budget] = (await report("budget-vs-actual")).items;
  assert.deepEqual([budget.actual, budget.difference, budget.overBudget], [70, 10, false]);

  const onlyCard = await report("cash-flow", `&accountIds=${ids.card}`);
  assert.deepEqual([onlyCard.totalIncome, onlyCard.totalExpenses], [0, 70]);
});

test("tax estimate uses business income minus expenses", { skip }, async () => {
  const tax = async () => (await call("GET", `/api/tax/summary?year=${YEAR}`)).body;
  assert.equal((await tax()).estimatedTax.annualNetIncome, 7500);
  assert.equal((await report("tax-summary")).estimatedTax.annualNetIncome, 7500);

  // Expenses alone never produce tax.
  await prisma.transaction.updateMany({ where: { plaidTransactionId: "t6" }, data: { pending: true } });
  const loss = await tax();
  assert.deepEqual([loss.businessIncome, loss.businessExpenses, loss.estimatedTax.totalAnnualTax], [0, 2500, 0]);
  await prisma.transaction.updateMany({ where: { plaidTransactionId: "t6" }, data: { pending: false } });
});

test("splits and manual categories flow into reports", { skip }, async () => {
  const rent = await prisma.transaction.findUniqueOrThrow({ where: { plaidTransactionId: "t1" } });
  await call("POST", `/api/transactions/${rent.id}/split`, { splits: [{ category: "Rent", amount: 1000 }, { category: "TRANSFER", amount: 200 }] });
  assert.equal((await report("cash-flow")).totalExpenses, 3570);
  await call("DELETE", `/api/transactions/${rent.id}/split`);
  const moved = await prisma.transaction.findUniqueOrThrow({ where: { plaidTransactionId: "t9" } });
  await call("PATCH", `/api/transactions/${moved.id}/category`, { category: "Consulting income" });
  assert.equal((await report("cash-flow")).totalIncome, 14000);
  await call("PATCH", `/api/transactions/${moved.id}/category`, { category: null });
});

test("rules apply to imported rows, and re-importing adds none", { skip }, async () => {
  await call("POST", "/api/category-rules", { matchValue: "zoom", category: "Software" });
  const transactions = [{ date: `${YEAR}-06-01`, name: "ZOOM.US 888", amount: 15, externalId: "f1" }];
  const first = await call("POST", "/api/imports/commit", { newAccount: { name: "Old card", type: "credit" }, transactions });
  assert.deepEqual([first.status, first.body.imported], [201, 1]);
  const again = await call("POST", "/api/imports/commit", { accountId: first.body.accountId, transactions });
  assert.deepEqual([again.body.imported, again.body.duplicates], [0, 1]);
  const [row] = await prisma.transaction.findMany({ where: { accountId: first.body.accountId } });
  assert.equal(row.userCategory, "Software");
  const manual = await prisma.plaidItem.findFirstOrThrow({ where: { status: "manual" } });
  assert.equal((await call("DELETE", `/api/plaid/items/${manual.id}`)).status, 400); // never deleted by default
  assert.equal((await call("DELETE", `/api/plaid/items/${manual.id}?history=delete`)).status, 204);
});

test("one user cannot see or change another's data", { skip }, async () => {
  const txn = await prisma.transaction.findUniqueOrThrow({ where: { plaidTransactionId: "t0" } });
  assert.equal((await call("GET", "/api/transactions", undefined, "user_b")).body.transactions.length, 0);
  assert.equal((await call("GET", "/api/reports/cash-flow", undefined, "user_b")).body.result.totalIncome, 0);
  assert.equal((await call("PATCH", `/api/transactions/${txn.id}/category`, { category: "X" }, "user_b")).status, 404);
  assert.equal((await call("DELETE", `/api/plaid/items/${ids.item}?history=delete`, undefined, "user_b")).status, 404);
  assert.equal((await call("POST", "/api/imports/commit", { accountId: ids.checking, transactions: [{ date: "2026-01-01", name: "x", amount: 1 }] }, "user_b")).status, 404);
});

test("an unexpected database error is a 500, and the server keeps running", { skip }, async () => {
  const original = prisma.budget.findMany;
  (prisma.budget as any).findMany = async () => { throw new Error("simulated"); };
  const failed = await call("GET", "/api/budgets");
  (prisma.budget as any).findMany = original;
  assert.equal(failed.status, 500);
  assert.equal(typeof failed.body.error, "string");
  assert.equal((await call("GET", "/api/budgets")).status, 200);
});

test("disconnecting keeps history; reconnecting picks it up without duplicates", { skip }, async () => {
  const before = await report("cash-flow");
  const old = await prisma.transaction.findUniqueOrThrow({ where: { plaidTransactionId: "t2" } });
  await call("PATCH", `/api/transactions/${old.id}/category`, { category: "Dining" });
  let revoked = 0;
  plaid.itemRemove = async () => { revoked++; return {}; };
  assert.equal((await call("DELETE", `/api/plaid/items/${ids.item}`)).status, 204);
  assert.equal(revoked, 1);
  assert.equal((await report("cash-flow")).totalExpenses, before.totalExpenses);
  const accounts = (await call("GET", "/api/accounts")).body;
  assert.deepEqual([accounts.accounts.length, accounts.netWorth], [3, 0]);

  // Link again: Plaid gives new item, account and transaction ids for the same data.
  const rows = await prisma.transaction.findMany({ where: { account: { itemId: ids.item } } });
  const accountsNow = await prisma.account.findMany({ where: { itemId: ids.item } });
  const newId = new Map(accountsNow.map((a) => [a.id, `new-${a.name}`]));
  plaid.itemPublicTokenExchange = async () => ({ data: { access_token: "t2", item_id: "item2" } });
  plaid.itemGet = async () => ({ data: { item: { institution_id: "ins_1" } } });
  plaid.institutionsGetById = async () => ({ data: { institution: { name: "Bank" } } });
  plaid.accountsGet = async () => ({
    data: { accounts: accountsNow.map((a) => ({ account_id: newId.get(a.id), name: a.name, type: a.type, subtype: a.subtype, mask: a.mask, balances: { current: 10 } })) },
  });
  plaid.investmentsHoldingsGet = async () => ({ data: { securities: [], holdings: [] } });
  plaid.transactionsSync = async () => ({
    data: {
      added: rows.map((r, i) => ({
        transaction_id: `again-${i}`, account_id: newId.get(r.accountId), amount: r.amount, date: r.date.toISOString().slice(0, 10),
        name: r.name, personal_finance_category: { primary: r.category }, pending: false,
      })),
      modified: [], removed: [], has_more: false, next_cursor: "c",
    },
  });
  assert.equal((await call("POST", "/api/plaid/exchange-public-token", { publicToken: "x" })).status, 200);
  assert.equal(await prisma.transaction.count({ where: { account: { item: { userId: "user_a" } } } }), rows.length);
  assert.equal(await prisma.account.count({ where: { item: { userId: "user_a" } } }), 3);
  assert.equal((await prisma.transaction.findUniqueOrThrow({ where: { id: old.id } })).userCategory, "Dining");
  assert.equal(await prisma.account.count({ where: { id: ids.biz, isBusiness: true, currentBalance: 10 } }), 1);
  assert.equal((await report("cash-flow")).totalExpenses, before.totalExpenses);
});

test("the daily job records balances for everyone, even when one bank fails", { skip }, async () => {
  const { runDaily } = await import("../src/jobs/daily");
  plaid.transactionsSync = async () => { throw new Error("bank down"); };
  assert.equal(await runDaily(), 1);
  assert.equal(await prisma.balanceSnapshot.count(), 3);
});
