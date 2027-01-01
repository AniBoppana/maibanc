import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { comparisonPeriod } from "../src/services/books";
import { lineNumber, suggestLine } from "../src/services/scheduleC";
import { newDatabase, signUp, skip, startApp, url } from "./helpers";

// Statements and Schedule C, checked against books kept by hand.
let app: Awaited<ReturnType<typeof startApp>>;
let prisma: typeof import("../src/db/client").prisma;
let personal = "";
let workspace = "";

async function ok(method: string, path: string, body?: unknown, where = workspace) {
  const res = await app.call(method, path, body, "owner", where);
  assert.ok(res.status < 300, `${method} ${path}: ${res.status} ${res.text}`);
  return res.body;
}
const newWorkspace = async (name: string) => (workspace = (await ok("POST", "/api/workspaces", { name }, personal)).workspace.id as string);
const account = async (name: string, currentBalance: number, type = "depository", extra = {}) =>
  (await ok("POST", "/api/accounts", { name, type, currentBalance, ...extra })).account.id as string;
const txn = async (accountId: string, date: string, amount: number, category?: string, extra = {}) =>
  (await ok("POST", "/api/transactions", { accountId, date, amount, name: "Entry", ...(category ? { category } : {}), ...extra })).transaction.id as string;
const client = async (name = "Client") => (await ok("POST", "/api/contacts", { name })).contact.id as string;
async function invoice(contactId: string, issueDate: string, amount: number, extra = {}) {
  const { id } = (await ok("POST", "/api/invoices", { contactId, issueDate, dueDate: issueDate, lines: [{ description: "Work", quantity: 1, unitPrice: amount }], ...extra })).invoice;
  await ok("POST", `/api/invoices/${id}/status`, { status: "sent" });
  return id as string;
}
const pay = (id: string, body: object) => ok("POST", `/api/invoices/${id}/payments`, body);

const profit = async (from: string, to: string, basis: string, scope = "business") => (await ok("GET", `/api/books/profit-loss?from=${from}&to=${to}&basis=${basis}&scope=${scope}`)).period;
const totals = async (from: string, to: string, basis: string, scope?: string) => {
  const p = await profit(from, to, basis, scope);
  return [p.totalIncome, p.totalExpenses, p.netIncome];
};
const sheet = async (asOf: string, basis: string, scope = "business") => {
  const { sheet: s } = await ok("GET", `/api/books/balance-sheet?asOf=${asOf}&basis=${basis}&scope=${scope}`);
  assert.ok(Math.abs(s.totalAssets - s.totalLiabilities - s.totalEquity) < 0.001, `${asOf}, ${basis}: ${JSON.stringify(s)}`);
  return s;
};
const amounts = (rows: { name: string; amount: number }[]) => Object.fromEntries(rows.map((r) => [r.name, r.amount]));

before(async () => {
  if (!url) return;
  process.env.DATABASE_URL = await newDatabase("books");
  ({ prisma } = await import("../src/db/client"));
  app = await startApp();
  personal = await signUp(app.call, "owner");
});
after(async () => {
  app?.close();
  await prisma?.$disconnect();
});

test("a year end, on both bases, matches books kept by hand", { skip }, async () => {
  await newWorkspace("Year end");
  const bank = await account("Checking", 1000); // before any transaction below
  const acme = await client("Acme");
  // 2025. Invoice 1,000 on 10 Dec, 400 of it paid on 20 Dec and 600 on 15 Jan.
  const first = await invoice(acme, "2025-12-10", 1000);
  await pay(first, { transactionId: await txn(bank, "2025-12-20", -400) });
  await pay(first, { transactionId: await txn(bank, "2026-01-15", -600) });
  // Printing, 300, billed 15 Dec and paid 14 Jan. Software, 50, straight from the bank on 5 Dec.
  const bill = (await ok("POST", "/api/bills", { name: "Printing", amount: 300, frequency: "once", nextDue: "2026-01-14", billedOn: "2025-12-15", category: "Printing" })).bill.id;
  await ok("POST", `/api/bills/${bill}/pay`, { dueDate: "2026-01-14", transactionId: await txn(bank, "2026-01-14", 300) });
  await txn(bank, "2025-12-05", 50, "Software");
  // 2026. Invoice 250 on 1 Feb, unpaid.
  await invoice(acme, "2026-02-01", 250);

  // Cash: 400 in and 50 out, then 600 in and 300 out.
  assert.deepEqual(await totals("2025-01-01", "2025-12-31", "cash"), [400, 50, 350]);
  assert.deepEqual(await totals("2026-01-01", "2026-12-31", "cash"), [600, 300, 300]);
  // Accrual: all 1,000 and the printing belong to 2025.
  assert.deepEqual(await totals("2025-01-01", "2025-12-31", "accrual"), [1000, 350, 650]);
  assert.deepEqual(await totals("2026-01-01", "2026-12-31", "accrual"), [250, 0, 250]);
  const december = await profit("2025-12-01", "2025-12-31", "accrual");
  assert.deepEqual([december.income, december.expenses], [[{ category: "Sales", amount: 1000 }], [{ category: "Printing", amount: 300 }, { category: "Software", amount: 50 }]]);

  // 31 December: 1,000 + 400 - 50 in the bank, 600 owed to us, 300 owed by us.
  const end = await sheet("2025-12-31", "accrual");
  assert.deepEqual([amounts(end.assets), amounts(end.liabilities)], [{ Checking: 1350, "Unpaid invoices": 600 }, { "Unpaid bills": 300 }]);
  assert.deepEqual(amounts(end.equity), { "Opening balances": 1000, "Profit this year": 650 });
  const cash = await sheet("2025-12-31", "cash");
  assert.deepEqual([amounts(cash.assets), cash.totalLiabilities, amounts(cash.equity)], [{ Checking: 1350 }, 0, { "Opening balances": 1000, "Profit this year": 350 }]);
  const later = await sheet("2026-06-30", "accrual");
  assert.deepEqual([amounts(later.assets), later.totalLiabilities], [{ Checking: 1650, "Unpaid invoices": 250 }, 0]);
  assert.deepEqual(amounts(later.equity), { "Opening balances": 1000, "Profit from earlier years": 650, "Profit this year": 250 });
  for (const day of ["2024-01-01", "2025-12-04", "2025-12-10", "2025-12-15", "2025-12-20", "2026-01-01", "2026-01-14", "2026-01-15", "2026-02-01"]) {
    for (const basis of ["cash", "accrual"]) await sheet(day, basis);
  }

  // What is unpaid on the balance sheet is what Money Owed lists, on any day.
  for (const day of ["2025-12-09", "2025-12-31", "2026-01-14", "2026-03-01"]) {
    const s = await sheet(day, "accrual");
    const owed = await ok("GET", `/api/books/owed?asOf=${day}`);
    assert.deepEqual([owed.receivable.total, owed.payable.total], [amounts(s.assets)["Unpaid invoices"] ?? 0, amounts(s.liabilities)["Unpaid bills"] ?? 0], day);
  }

  // Cash profit is what the existing report says, and the sheet agrees with the accounts.
  const pnl = (await ok("GET", "/api/reports/business-pnl?from=2025-01-01&to=2026-12-31")).result;
  assert.deepEqual([pnl.totalIncome, pnl.totalExpenses], [1000, 350]);
  const today = new Date().toISOString().slice(0, 10);
  assert.equal((await sheet(today, "cash")).totalAssets, (await ok("GET", "/api/accounts")).netWorth);

  const compared = await ok("GET", "/api/books/profit-loss?from=2026-01-01&to=2026-12-31&basis=accrual&compare=year");
  assert.deepEqual([compared.comparison.from, compared.comparison.to, compared.comparison.netIncome], ["2025-01-01", "2025-12-31", 650]);
  const csv = await ok("GET", "/api/books/profit-loss.csv?from=2026-01-01&to=2026-12-31&basis=accrual&compare=year");
  assert.match(csv, /"Income","Sales",250,1000\r\n/);
  assert.match(csv, /"Expenses","Printing",0,300\r\n/);
  assert.match(csv, /"Net","Net income",250,650$/);
  assert.match(await ok("GET", "/api/books/balance-sheet.csv?asOf=2025-12-31&basis=accrual"), /"Assets","Total assets",1950\r\n/);

  const journal = (await ok("GET", "/api/books/journal.csv?from=2025-01-01&to=2026-12-31&basis=accrual")) as string;
  const rows = journal.split("\r\n").slice(1).map((r) => r.match(/^(\d+),.*,([\d.]*|""),([\d.]*|"")$/)!.slice(1).map((v) => Number(v.replace(/"/g, ""))));
  for (const entry of new Set(rows.map((r) => r[0]))) {
    const mine = rows.filter((r) => r[0] === entry);
    const side = (n: number) => Math.round(mine.reduce((a, r) => a + r[n], 0) * 100);
    assert.equal(side(1), side(2), `entry ${entry}`);
    assert.ok(side(1) > 0);
  }
});

test("a deposit counts once, whichever of it is matched", { skip }, async () => {
  await newWorkspace("Once");
  const bank = await account("Bank", 0);
  const c = await client();
  const id = await invoice(c, "2026-03-01", 100);
  const deposit = await txn(bank, "2026-03-10", -130, "INCOME"); // 100 for the invoice and a 30 tip
  const all = () => totals("2026-03-01", "2026-03-31", "cash");
  assert.deepEqual(await all(), [130, 0, 130]);
  await pay(id, { transactionId: deposit });
  assert.deepEqual(await all(), [130, 0, 130]);
  assert.deepEqual((await profit("2026-03-01", "2026-03-31", "cash")).income, [{ category: "Sales", amount: 100 }, { category: "INCOME", amount: 30 }]);
  assert.deepEqual(await totals("2026-03-01", "2026-03-31", "accrual"), [130, 0, 130]);

  // Recorded but not matched: counted beside the deposit, and pointed out.
  const second = await invoice(c, "2026-03-15", 75);
  await txn(bank, "2026-03-20", -75);
  await pay(second, { amount: 75, paidOn: "2026-03-18" });
  const report = await ok("GET", "/api/books/profit-loss?from=2026-03-01&to=2026-03-31&basis=cash");
  assert.equal(report.period.totalIncome, 280);
  assert.deepEqual(report.possibleDuplicates.map((d: any) => [d.amount, d.paidOn, d.date]), [[75, "2026-03-18", "2026-03-20"]]);
  const s = await sheet("2026-03-31", "cash");
  assert.deepEqual(amounts(s.assets), { Bank: 205, "Payments received, not matched to a bank transaction": 75 });
  const payment = (await ok("GET", `/api/invoices/${second}`)).invoice.payments[0].id;
  const match = (await ok("GET", `/api/invoices/${second}/matches?payment=${payment}`)).matches[0];
  await ok("PATCH", `/api/invoices/${second}/payments/${payment}`, { transactionId: match.id });
  assert.deepEqual(await all(), [205, 0, 205]);
  assert.deepEqual((await ok("GET", "/api/books/balance-sheet")).possibleDuplicates, []);
});

test("sales tax is owed to the state, not earned", { skip }, async () => {
  await newWorkspace("Sales tax");
  const bank = await account("Bank", 0);
  // 100.00 plus 8.875% is 108.88, paid in three parts.
  const id = await invoice(await client(), "2026-01-05", 100, { taxRate: 8.875 });
  for (const [day, amount] of [["2026-01-10", -36.3], ["2026-02-10", -36.29], ["2026-03-10", -36.29]] as const) {
    await pay(id, { transactionId: await txn(bank, day, amount) });
  }
  assert.deepEqual(await totals("2026-01-01", "2026-12-31", "cash"), [100, 0, 100]);
  // 8.88 x 36.30 / 108.88 is 2.96.
  assert.deepEqual(await totals("2026-01-01", "2026-01-31", "cash"), [33.34, 0, 33.34]);
  const owed = async (day: string, basis: string) => amounts((await sheet(day, basis)).liabilities)["Sales tax collected, not paid yet"];
  assert.deepEqual([await owed("2026-01-31", "cash"), await owed("2026-01-31", "accrual"), await owed("2026-03-31", "cash")], [2.96, 8.88, 8.88]);
  await txn(bank, "2026-04-20", 8.88, "SALES_TAX");
  assert.deepEqual(await totals("2026-01-01", "2026-12-31", "accrual"), [100, 0, 100], "paying it over is not a cost");
  assert.equal(await owed("2026-04-30", "accrual"), undefined);
});

test("splits, refunds, transfers, cards and changing values all balance", { skip }, async () => {
  await newWorkspace("Mixed");
  const bank = await account("Bank", 500);
  const card = await account("Card", 120, "credit");
  const fund = await account("Fund", 1000, "investment");
  const c = await client();
  await txn(card, "2026-02-01", 80, "Supplies");
  await txn(card, "2026-02-03", -15, "Supplies"); // returned
  await txn(bank, "2026-02-10", 65, "TRANSFER_OUT"); // pays the card
  await txn(card, "2026-02-10", -65, "TRANSFER_IN");
  const split = await txn(bank, "2026-02-12", -200.01);
  await ok("POST", `/api/transactions/${split}/split`, { splits: [{ category: "Consulting income", amount: -220.01 }, { category: "Bank fees", amount: 20 }] });
  const id = await invoice(c, "2026-02-01", 150);
  await pay(id, { transactionId: split });
  // Worth 1,000 in January and 1,100 at the end of February.
  for (const [day, balance] of [["2026-01-31", 1000], ["2026-02-28", 1100]] as const) await prisma.balanceSnapshot.create({ data: { accountId: fund, date: new Date(day), balance } });

  const p = await profit("2026-02-01", "2026-02-28", "cash");
  assert.deepEqual(p.income, [{ category: "Sales", amount: 150 }, { category: "Consulting income", amount: 70.01 }]);
  assert.deepEqual(p.expenses, [{ category: "Supplies", amount: 65 }, { category: "Bank fees", amount: 20 }]);
  const feb = await sheet("2026-02-28", "cash");
  assert.deepEqual(amounts(feb.assets), { Bank: 635.01, Fund: 1100 });
  assert.deepEqual(amounts(feb.liabilities), { Card: 120 });
  // 1,380 to start with (500 + 1,000 - 120), 100 of growth and 135.01 of profit; the transfer cancels out.
  assert.deepEqual(amounts(feb.equity), { "Opening balances": 1380, "Changes in recorded values": 100, "Profit this year": 135.01 });
  assert.equal(amounts((await sheet("2026-02-27", "cash")).assets).Fund, 1000);
  for (const day of ["2026-01-01", "2026-02-01", "2026-02-03", "2026-02-10", "2026-02-12"]) for (const basis of ["cash", "accrual"]) await sheet(day, basis);
  const now = (await ok("GET", "/api/reports/balance-sheet")).result;
  const today = await sheet(new Date().toISOString().slice(0, 10), "cash");
  assert.deepEqual([today.totalAssets, today.totalLiabilities], [now.totalAssets, now.totalLiabilities]);
});

test("in Personal, the business part stands on its own", { skip }, async () => {
  workspace = personal;
  const home = await account("Home", 100);
  const work = await account("Work", 0, "depository", { isBusiness: true });
  await txn(home, "2026-05-01", 40, "Groceries");
  await txn(work, "2026-05-02", -500, "INCOME");
  const laptop = await txn(home, "2026-05-03", 90, "Software"); // paid personally, for the business
  await ok("PATCH", `/api/transactions/${laptop}/reassign`, { reassignedAccountId: work });
  const ad = await txn(home, "2026-05-04", 10, "Advertising");
  await ok("PATCH", `/api/transactions/${ad}/tax-category`, { taxCategory: "BUSINESS" });
  const dinner = await txn(work, "2026-05-05", 30, "Dining"); // the other way round
  await ok("PATCH", `/api/transactions/${dinner}/reassign`, { reassignedAccountId: home });

  assert.deepEqual(await totals("2026-05-01", "2026-05-31", "cash"), [500, 100, 400]);
  assert.deepEqual(await totals("2026-05-01", "2026-05-31", "cash", "all"), [500, 170, 330]);
  const business = await sheet("2026-05-31", "cash");
  assert.deepEqual(amounts(business.assets), { Work: 470 });
  assert.deepEqual(amounts(business.equity), { "Put in, taken out, and transfers": 70, "Profit this year": 400 }); // 100 put in, 30 taken out
  assert.deepEqual(amounts((await sheet("2026-05-31", "cash", "all")).assets), { Home: -40, Work: 470 });

  // A client who pays into the personal account still pays the business.
  const id = await invoice(await client(), "2026-05-10", 60);
  await pay(id, { transactionId: await txn(home, "2026-05-20", -60) });
  assert.deepEqual(await totals("2026-05-01", "2026-05-31", "cash"), [560, 100, 460]);
  assert.equal(amounts((await sheet("2026-05-31", "cash")).equity)["Put in, taken out, and transfers"], 10);
});

test("bills that repeat are owed one at a time", { skip }, async () => {
  await newWorkspace("Rent");
  const bank = await account("Bank", 5000);
  const id = (await ok("POST", "/api/bills", { name: "Rent", amount: 900, frequency: "monthly", nextDue: "2026-02-01", billedOn: "2026-01-20", category: "Rent" })).bill.id;
  const first = await txn(bank, "2026-02-01", 500);
  await ok("POST", `/api/bills/${id}/pay`, { dueDate: "2026-02-01", transactionId: first, part: true });
  await ok("POST", `/api/bills/${id}/pay`, { dueDate: "2026-02-01", amount: 410, paidOn: "2026-02-03" }); // 10 more than usual
  const owed = async (day: string) => amounts((await sheet(day, "accrual")).liabilities);
  const loose = "Payments made, not matched to a bank transaction";
  assert.deepEqual(await owed("2026-01-19"), {});
  assert.deepEqual(await owed("2026-01-31"), { "Unpaid bills": 910 });
  assert.deepEqual(await owed("2026-02-16"), { [loose]: 410 });
  assert.deepEqual(await owed("2026-02-28"), { "Unpaid bills": 900, [loose]: 410 }); // March's came on 17 February
  assert.deepEqual(await totals("2026-02-01", "2026-02-16", "cash"), [0, 910, -910]);
  assert.deepEqual(await totals("2026-01-01", "2026-01-31", "accrual"), [0, 910, -910]);
});

test("periods are compared like with like", () => {
  const compare = (from: string, to: string, how: "previous" | "year") =>
    Object.values(comparisonPeriod({ from: new Date(from), to: new Date(to) }, how)).map((d) => d.toISOString().slice(0, 10));
  assert.deepEqual(compare("2026-03-01", "2026-03-31", "previous"), ["2026-02-01", "2026-02-28"]);
  assert.deepEqual(compare("2026-02-01", "2026-02-28", "previous"), ["2026-01-01", "2026-01-31"]);
  assert.deepEqual(compare("2026-01-01", "2026-12-31", "previous"), ["2025-01-01", "2025-12-31"]);
  assert.deepEqual(compare("2027-02-01", "2027-02-28", "year"), ["2026-02-01", "2026-02-28"]);
  assert.deepEqual(compare("2029-02-01", "2029-02-28", "year"), ["2028-02-01", "2028-02-29"]);
  assert.deepEqual(compare("2026-03-10", "2026-03-19", "previous"), ["2026-02-28", "2026-03-09"]);
  assert.deepEqual(compare("2026-01-01", "2026-03-15", "year"), ["2025-01-01", "2025-03-15"]);
});

test("Schedule C adds up like the form", { skip }, async () => {
  assert.deepEqual([2024, 2025, 2026, 2027].map((y) => lineNumber("OTHER", y)), ["27a", "27b", "27b", "27b"]);
  assert.deepEqual([2025, 2026].map((y) => [lineNumber("VEHICLE_INTEREST", y), lineNumber("OTHER_INTEREST", y)]), [["16b", "16b"], ["16b", "16c"]]);
  assert.deepEqual([suggestLine("expense", "FOOD_AND_DRINK"), suggestLine("expense", "Health insurance"), suggestLine("expense", "Misc"), suggestLine("income", "INTEREST")], ["MEALS", "NONE", null, null]);

  await newWorkspace("Schedule C");
  const bank = await account("Bank", 0);
  await txn(bank, "2026-01-05", -10_000, "INCOME");
  await txn(bank, "2026-02-05", 300, "Advertising");
  const refund = await txn(bank, "2026-02-06", -50, "Advertising");
  await ok("PATCH", `/api/transactions/${refund}/counts-as`, { countsAs: "spend" });
  await txn(bank, "2026-03-05", 200.01, "Meals");
  await txn(bank, "2026-03-06", 400, "Gas");
  await txn(bank, "2026-03-07", 12, "Parking");
  await txn(bank, "2026-03-08", 1000, "Stock");
  await txn(bank, "2026-03-09", 70, "Misc");
  await txn(bank, "2025-12-31", 999, "Advertising"); // another year
  await ok("POST", "/api/mileage", { date: "2026-05-01", miles: 1000, purpose: "Visits" }); // 725.00
  await ok("POST", "/api/mileage", { date: "2026-05-01", miles: 10, purpose: "Food bank", kind: "charity" });
  const get = async (query = "") => ok("GET", `/api/tax/schedule-c?year=2026${query}`);
  const line = (s: any, number: string) => s.rows.filter((r: any) => r.line === number).reduce((a: number, r: any) => a + Math.round(r.amount * 100), 0) / 100;

  let s = await get();
  assert.deepEqual(s.unassigned.map((c: any) => [c.category, c.amount]), [["Stock", 1000], ["Misc", 70]]);
  await ok("PUT", "/api/tax/lines", { category: "Stock", kind: "expense", line: "COGS_PURCHASES" });
  await ok("PUT", "/api/tax/lines", { category: "Misc", kind: "expense", line: "OTHER" });
  assert.equal((await app.call("PUT", "/api/tax/lines", { category: "Misc", kind: "income", line: "OTHER" }, "owner", workspace)).status, 400);
  s = await get();
  // Receipts 10,000, goods 1,000, ads 250, half of 200.01, mileage 725 + parking 12 and no gas, other 70.
  assert.deepEqual(["1", "4", "7", "8", "9", "24b", "27b", "28", "31"].map((n) => line(s, n)), [10_000, 1000, 9000, 250, 737, 100.01, 70, 1157.01, 7842.99]);
  assert.deepEqual([s.netProfit, s.car.method, s.car.actualCosts, s.unassigned], [7842.99, "mileage", 400, []]);
  s = await get("&car=actual");
  assert.deepEqual([line(s, "9"), s.netProfit], [412, 8167.99]);
  await ok("PUT", "/api/tax/lines", { category: "Misc", kind: "expense", line: null });
  assert.equal((await get()).unassigned.length, 1);

  // An unpaid invoice belongs to the year only on accrual.
  await invoice(await client(), "2026-12-20", 500);
  assert.deepEqual([line(await get(), "1"), line(await get("&basis=accrual"), "1")], [10_000, 10_500]);
  const csv = await ok("GET", "/api/tax/schedule-c.csv?year=2026");
  assert.match(csv, /Review with a tax professional/);
  assert.match(csv, /"8","Advertising",250/);
  assert.match(csv, /"Not assigned","Misc",70/);
});
