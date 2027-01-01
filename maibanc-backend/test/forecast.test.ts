import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { addDays, dayString, toDay } from "../src/services/dates";
import { newDatabase, signUp, skip, startApp, url } from "./helpers";

// What is expected to happen next, checked against answers worked out by hand.

let app: Awaited<ReturnType<typeof startApp>>;
let prisma: typeof import("../src/db/client").prisma;
let forecast: typeof import("../src/services/forecastService");
let workspaceId = "";
const day = toDay("2026-03-15");

const addTransactions = (accountId: string, rows: [string, string, number, string][]) =>
  prisma.transaction.createMany({
    data: rows.map(([date, name, amount, category], i) => ({ accountId, plaidTransactionId: `${accountId}-${i}`, date: toDay(date), name, amount, category })),
  });

before(async () => {
  if (!url) return;
  process.env.DATABASE_URL = await newDatabase("forecast");
  app = await startApp();
  ({ prisma } = await import("../src/db/client"));
  forecast = await import("../src/services/forecastService");
  workspaceId = await signUp(app.call, "planner");
  const item = await prisma.plaidItem.create({ data: { workspaceId, plaidItemId: "bank", accessToken: "x", status: "error" } });
  const bank = await prisma.account.create({ data: { itemId: item.id, workspaceId, plaidAccountId: "bank", name: "Bank", type: "depository", currentBalance: 5000 } });
  await addTransactions(bank.id, [
    ...["2025-12", "2026-01", "2026-02", "2026-03"].flatMap((m): [string, string, number, string][] => [
      [`${m}-01`, "Landlord", 1500, "Rent"],
      [`${m}-01`, "Payroll", -2000, "Income"],
      [`${m}-10`, "Gym", 30, "Fitness"],
    ]),
    ["2025-12-20", "Market", 90, "Groceries"],
    ["2026-01-20", "Market", 120, "Groceries"],
    ["2026-02-20", "Market", 60, "Groceries"],
    ["2026-03-05", "Market", 50, "Groceries"],
    ["2025-12-28", "Payroll", -2000, "Income"],
    ["2026-01-28", "Payroll", -2000, "Income"],
    ["2026-02-28", "Payroll", -2000, "Income"],
    ["2025-12-31", "Streaming", 10, "Fun"],
    ["2026-01-31", "Streaming", 10, "Fun"],
    ["2026-02-28", "Streaming", 10, "Fun"],
    ["2025-11-20", "Old app", 7, "Fun"],
    ["2025-12-20", "Old app", 7, "Fun"],
  ]);
});

after(async () => {
  await prisma?.$disconnect();
  app?.close();
});

test("a monthly charge is expected once a month, on its day, and only from today", { skip }, async () => {
  const items = (from: string, to: string) => forecast.getCalendarItems(workspaceId, toDay(from), toDay(to), day);
  const shown = async (from: string, to: string) => (await items(from, to)).map((i) => `${i.date} ${i.name}`);

  // Rent and the gym are already in March's transactions; "Old app" stopped in December.
  assert.deepEqual(await shown("2026-03-01", "2026-03-31"), ["2026-03-28 Streaming"]);
  assert.deepEqual(await shown("2026-05-01", "2026-05-31"), ["2026-05-01 Landlord", "2026-05-10 Gym", "2026-05-28 Streaming"]);
  assert.deepEqual(await shown("2026-02-01", "2026-02-28"), [], "nothing is predicted in the past");
});

test("bills are on the calendar: paid, overdue and expected", { skip }, async () => {
  const add = (name: string, amount: number, frequency: string, nextDue: string) =>
    app.call("POST", "/api/bills", { name, amount, frequency, nextDue }, "planner");
  const power = (await add("Power", 80, "monthly", "2026-01-31")).body.bill.id;
  await app.call("POST", `/api/bills/${power}/pay`, { dueDate: "2026-01-31", paidOn: "2026-01-30", amount: 82.5 }, "planner");
  await add("Gym", 31, "monthly", "2026-04-10"); // also seen in transactions: shown once
  await add("Cleaner", 40, "biweekly", "2026-04-03");

  const items = async (from: string, to: string) =>
    (await forecast.getCalendarItems(workspaceId, toDay(from), toDay(to), day)).filter((i) => i.kind === "bill").map((i) => [i.date, i.name, i.amount, i.status]);
  assert.deepEqual(await items("2026-01-01", "2026-01-31"), [["2026-01-31", "Power", 82.5, "paid"]]);
  assert.deepEqual(await items("2026-02-01", "2026-02-28"), [["2026-02-28", "Power", 80, "overdue"]]);
  assert.deepEqual(await items("2026-04-01", "2026-04-30"), [
    ["2026-04-03", "Cleaner", 40, "expected"],
    ["2026-04-10", "Gym", 31, "expected"],
    ["2026-04-17", "Cleaner", 40, "expected"],
    ["2026-04-30", "Power", 80, "expected"],
  ]);
  const april = await forecast.getCalendarItems(workspaceId, toDay("2026-04-01"), toDay("2026-04-30"), day);
  assert.equal(april.filter((i) => i.name === "Gym").length, 1);

  const range = (from: string, to: string) => app.call("GET", `/api/forecast/calendar?from=${from}&to=${to}`, undefined, "planner");
  assert.equal((await range("2026-04-01", "2026-04-30")).status, 200);
  assert.equal((await range("2026-04-30", "2026-04-01")).status, 400);
  assert.equal((await range("2026-01-01", "2026-12-31")).status, 400);
});

test("unpaid invoices, and bills partly paid, show what is left", { skip }, async () => {
  const client = (await app.call("POST", "/api/contacts", { name: "Acme", isClient: true }, "planner")).body.contact.id;
  const invoice = async (dueDate: string, unitPrice: number) => {
    const made = await app.call("POST", "/api/invoices", { contactId: client, issueDate: "2026-06-01", dueDate, lines: [{ description: "Work", quantity: 1, unitPrice }] }, "planner");
    return made.body.invoice.id as string;
  };
  const late = await invoice("2026-06-05", 500);
  const paid = await invoice("2026-06-20", 200);
  await invoice("2026-06-25", 900); // still a draft
  for (const id of [late, paid]) assert.equal((await app.call("POST", `/api/invoices/${id}/status`, { status: "sent" }, "planner")).status, 204);
  await app.call("POST", `/api/invoices/${late}/payments`, { amount: 120, paidOn: "2026-06-10" }, "planner");
  await app.call("POST", `/api/invoices/${paid}/payments`, { amount: 200, paidOn: "2026-06-10" }, "planner");
  const printer = (await app.call("POST", "/api/bills", { name: "Printer", amount: 300, frequency: "once", nextDue: "2026-06-28" }, "planner")).body.bill.id;
  await app.call("POST", `/api/bills/${printer}/pay`, { dueDate: "2026-06-28", amount: 100, paidOn: "2026-06-10", part: true }, "planner");

  const shown = async () =>
    (await forecast.getCalendarItems(workspaceId, toDay("2026-06-01"), toDay("2026-06-30"), toDay("2026-06-15")))
      .filter((i) => i.kind === "invoice" || i.name === "Printer").map((i) => [i.date, i.name, i.amount, i.status]);
  assert.deepEqual(await shown(), [["2026-06-05", "Acme, INV-0001", 380, "overdue"], ["2026-06-28", "Printer", 200, "expected"]]);
  await app.call("POST", `/api/bills/${printer}/pay`, { dueDate: "2026-06-28", paidOn: "2026-06-12" }, "planner");
  assert.deepEqual((await shown())[1], ["2026-06-28", "Printer", 300, "paid"]);
});

test("month-end estimates use what usually follows, not today's pace", { skip }, async () => {
  // After the 15th, the past three months had groceries of 90 + 120 + 60, streaming of 30, and the
  // old app's last 7: 307 / 3 = 102.33 out. In: one payroll of 2,000.
  const projection = await forecast.getBalanceProjection(workspaceId, day);
  assert.deepEqual(projection, {
    currentBalance: 5000, daysRemainingInMonth: 16, projectedRemainingSpend: 102.33, projectedRemainingIncome: 2000, projectedEndOfMonthBalance: 6897.67,
  });
  const lastDay = await forecast.getBalanceProjection(workspaceId, toDay("2026-03-31"));
  assert.deepEqual([lastDay.daysRemainingInMonth, lastDay.projectedEndOfMonthBalance], [0, 5000]);

  for (const [category, amount] of [["Rent", 1500], ["Groceries", 130]]) await app.call("POST", "/api/budgets", { category, amount }, "planner");
  const pacing = await forecast.getBudgetPacing(workspaceId, day);
  assert.deepEqual(pacing.map((p) => [p.category, p.spentSoFar, p.projectedMonthEnd, p.onTrack]), [
    ["Groceries", 50, 140, false], // 50 + 270 / 3
    ["Rent", 1500, 1500, true], // paid on the 1st, so not expected again
  ]);
});

test("net worth history adds up for cards, and a new wallet does not erase it", { skip }, async () => {
  const owner = await signUp(app.call, "history");
  const today = toDay(dayString(new Date()));
  const ago = (n: number) => dayString(addDays(today, -n));
  const item = await prisma.plaidItem.create({ data: { workspaceId: owner, plaidItemId: "bank2", accessToken: "x", status: "error" } });
  const account = (name: string, type: string, currentBalance: number) =>
    prisma.account.create({ data: { itemId: item.id, workspaceId: owner, plaidAccountId: name, name, type, currentBalance } });
  const bank = await account("checking", "depository", 1000);
  const card = await account("card", "credit", 300);
  await addTransactions(bank.id, [[ago(20), "Shop", 50, "Shopping"], [ago(5), "Shop", 100, "Shopping"]]);
  await addTransactions(card.id, [[ago(20), "Shop", 10, "Shopping"], [ago(5), "Shop", 200, "Shopping"]]);
  const wallet = (await app.call("POST", "/api/accounts", { name: "Wallet", type: "depository", currentBalance: 20 }, "history")).body.account.id;
  await app.call("POST", "/api/transactions", { accountId: wallet, date: ago(0), name: "Snack", amount: 5 }, "history");

  const { series } = (await app.call("GET", "/api/networth/history?days=30", undefined, "history")).body;
  const on = (date: string) => { const d = series.find((x: any) => x.date === date); return [d.totalAssets, d.totalLiabilities, d.netWorth]; };
  assert.equal(series[0].date, ago(20));
  assert.deepEqual(on(ago(0)), [1015, 300, 715]);
  assert.deepEqual(on(ago(6)), [1120, 100, 1020], "before spending 100 from the bank and 200 on the card");
});
