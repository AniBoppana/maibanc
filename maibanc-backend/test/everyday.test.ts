import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { dueAfter } from "../src/services/bills";
import { addMonths, dayString, monthStart, toDay } from "../src/services/dates";
import { amortize, levelPayment, payoffPlan } from "../src/services/debts";
import { newDatabase, signUp, skip, startApp, url } from "./helpers";

// Everyday finance, checked against answers worked out by hand.

test("a loan payment and schedule match the textbook", () => {
  // $200,000 over 30 years at 6%: the standard example, $1,199.10 a month.
  assert.equal(levelPayment(200_000, 6, 360), 1199.1);
  assert.equal(levelPayment(10_000, 12, 12), 888.49);
  assert.equal(levelPayment(1200, 0, 12), 100);

  const year = amortize({ balance: 10_000, annualRate: 12, payment: 888.49, months: 12, firstPayment: toDay("2026-01-31") })!;
  const row = (n: number) => {
    const { interest, principal, payment, balance } = year.rows[n - 1];
    return [interest, principal, payment, balance];
  };
  // Interest is 1% of what is left: 100.00 of 10,000.00, then 92.12 of 9,211.51.
  assert.deepEqual(row(1), [100, 788.49, 888.49, 9211.51]);
  assert.deepEqual(row(2), [92.12, 796.37, 888.49, 8415.14]);
  assert.deepEqual(row(12), [8.8, 879.67, 888.47, 0]);
  assert.equal(year.rows.length, 12);
  assert.equal(year.totalInterest, 661.86);
  assert.deepEqual(year.rows.slice(0, 3).map((r) => r.date), ["2026-01-31", "2026-02-28", "2026-03-31"]);

  const mortgage = amortize({ balance: 200_000, annualRate: 6, payment: 1199.1, months: 360, firstPayment: toDay("2026-01-01") })!;
  assert.deepEqual([mortgage.rows.length, mortgage.rows[0].principal, mortgage.rows[359].balance], [360, 199.1, 0]);
  assert.equal(mortgage.totalInterest, 231_677.04);
  assert.equal(mortgage.payoffDate, "2055-12-01");

  assert.equal(amortize({ balance: 1000, annualRate: 24, payment: 20, firstPayment: toDay("2026-01-01") }), null, "never pays down");
});

test("snowball and avalanche match plans worked out by hand", () => {
  // $200 a month in all: two minimums of 50, and 100 extra.
  const debts = [
    { id: "a", name: "Card", balance: 300, annualRate: 12, minimumPayment: 50 },
    { id: "b", name: "Loan", balance: 1000, annualRate: 24, minimumPayment: 50 },
  ];
  const start = toDay("2026-02-01");

  // Month   Card after payment   Loan after payment
  //   1     303.00 -> 153.00     1020.00 -> 970.00
  //   2     154.53 ->   4.53      989.40 -> 939.40
  //   3       4.58 ->   0         958.19 -> 762.77   the card's money moves over
  //   4                           778.03 -> 578.03
  //   5                           589.59 -> 389.59
  //   6                           397.38 -> 197.38
  //   7                           201.33 ->   1.33
  //   8                             1.36 ->   0      interest 4.58 + 96.78
  const snowball = payoffPlan(debts, 100, "snowball", start)!;
  assert.deepEqual(snowball.balances.map((b) => b.balance), [1300, 1123, 943.93, 762.77, 578.03, 389.59, 197.38, 1.33, 0]);
  assert.deepEqual(
    [snowball.months, snowball.totalInterest, snowball.monthlyPayment, snowball.payoffDate],
    [8, 101.36, 200, "2026-09-01"]
  );
  assert.deepEqual(snowball.order.map((d) => [d.id, d.months, d.interest]), [["a", 3, 4.58], ["b", 8, 96.78]]);

  // Month   Loan after payment   Card after payment
  //   1     1020.00 -> 870.00    303.00 -> 253.00
  //   2      887.40 -> 737.40    255.53 -> 205.53
  //   3      752.15 -> 602.15    207.59 -> 157.59
  //   4      614.19 -> 464.19    159.17 -> 109.17
  //   5      473.47 -> 323.47    110.26 ->  60.26
  //   6      329.94 -> 179.94     60.86 ->  10.86
  //   7      183.54 ->   0        10.97 ->   0       interest 83.54 + 10.97
  const avalanche = payoffPlan(debts, 100, "avalanche", start)!;
  assert.deepEqual(avalanche.balances.map((b) => b.balance), [1300, 1123, 942.93, 759.74, 573.36, 383.73, 190.8, 0]);
  assert.deepEqual([avalanche.months, avalanche.totalInterest], [7, 94.51]);
  assert.deepEqual(avalanche.order.map((d) => d.id), ["b", "a"]);

  assert.equal(payoffPlan([{ ...debts[1], minimumPayment: 20 }], 0, "avalanche", start), null, "interest takes the whole payment");
  assert.equal(payoffPlan([], 50, "snowball", start)!.months, 0);
});

test("bills keep to their day of the month", () => {
  const from = (first: string, frequency: any, times: number) => {
    const dates = [first];
    for (let i = 0; i < times; i++) dates.push(dayString(dueAfter(frequency, toDay(first), toDay(dates[i]))!));
    return dates;
  };
  assert.deepEqual(from("2027-01-31", "monthly", 3), ["2027-01-31", "2027-02-28", "2027-03-31", "2027-04-30"]);
  assert.deepEqual(from("2026-11-30", "quarterly", 2), ["2026-11-30", "2027-02-28", "2027-05-30"]);
  assert.deepEqual(from("2028-02-29", "yearly", 4).slice(1), ["2029-02-28", "2030-02-28", "2031-02-28", "2032-02-29"]);
  assert.deepEqual(from("2026-12-25", "weekly", 2), ["2026-12-25", "2027-01-01", "2027-01-08"]);
  assert.deepEqual(from("2026-12-25", "biweekly", 1), ["2026-12-25", "2027-01-08"]);
  assert.equal(dueAfter("once", toDay("2026-01-01"), toDay("2026-01-01")), null);
});

let app: Awaited<ReturnType<typeof startApp>>;
let prisma: typeof import("../src/db/client").prisma;
let workspaceId = "";
const today = toDay(dayString(new Date()));
const call = (method: string, path: string, body?: unknown) => app.call(method, path, body, "someone");
async function ok(method: string, path: string, body?: unknown) {
  const res = await call(method, path, body);
  assert.ok(res.status < 300, `${method} ${path}: ${res.status} ${res.text}`);
  return res.body;
}
const addAccount = async (name: string, type: string, currentBalance: number) =>
  (await ok("POST", "/api/accounts", { name, type, currentBalance })).account.id as string;
const balanceOf = async (id: string) => (await ok("GET", "/api/accounts")).accounts.find((a: any) => a.id === id).currentBalance;

before(async () => {
  if (!url) return;
  process.env.DATABASE_URL = await newDatabase("everyday");
  ({ prisma } = await import("../src/db/client"));
  app = await startApp();
  workspaceId = await signUp(app.call, "someone");
});
after(async () => {
  app?.close();
  await prisma?.$disconnect();
});

test("accounts kept by hand follow their transactions", { skip }, async () => {
  const before = await ok("GET", "/api/accounts");
  const cash = await addAccount("Cash", "depository", 100);
  const card = await addAccount("Store card", "credit", 40);
  await addAccount("House", "asset", 250_000);
  const after = await ok("GET", "/api/accounts");
  assert.equal(after.netWorth - before.netWorth, 250_060); // 100 - 40 + 250,000
  assert.equal((await ok("GET", "/api/reports/balance-sheet")).result.netWorth, after.netWorth);

  const add = async (accountId: string, amount: number, extra = {}) =>
    (await ok("POST", "/api/transactions", { accountId, date: dayString(today), name: "Lunch", amount, ...extra })).transaction.id;
  const lunch = await add(cash, 12.3);
  assert.equal(await balanceOf(cash), 87.7);
  await ok("PATCH", `/api/transactions/${lunch}`, { amount: 10.05, name: "Late lunch" });
  assert.equal(await balanceOf(cash), 89.95);
  await ok("DELETE", `/api/transactions/${lunch}`);
  assert.equal(await balanceOf(cash), 100);

  await add(card, 5.25);
  assert.equal(await balanceOf(card), 45.25, "spending raises what is owed");
  await add(card, -45.25, { category: "TRANSFER" });
  assert.equal(await balanceOf(card), 0);

  // Many at once: none is lost.
  await Promise.all(Array.from({ length: 10 }, () => add(cash, 0.1)));
  assert.equal(await balanceOf(cash), 99);

  // What a bank says is not ours to change.
  const item = await prisma.plaidItem.create({ data: { workspaceId, plaidItemId: "bank", accessToken: "x", status: "error" } });
  const linked = await prisma.account.create({ data: { itemId: item.id, workspaceId, plaidAccountId: "bank", name: "Bank", type: "depository", currentBalance: 10 } });
  const fromBank = await prisma.transaction.create({ data: { accountId: linked.id, plaidTransactionId: "bank1", amount: 1, date: today, name: "Fee" } });
  assert.equal((await call("PATCH", `/api/transactions/${fromBank.id}`, { amount: 2 })).status, 400);
  assert.equal((await call("DELETE", `/api/transactions/${fromBank.id}`)).status, 400);
  assert.equal((await call("PATCH", `/api/accounts/${linked.id}`, { currentBalance: 2 })).status, 404);
  await add(linked.id, 3);
  assert.equal(await balanceOf(linked.id), 10);

  for (const bad of [{ amount: 0 }, { amount: 1e15 }, { date: "2026-02-30" }, { name: " " }]) {
    assert.equal((await call("POST", "/api/transactions", { accountId: cash, date: dayString(today), name: "x", amount: 1, ...bad })).status, 400);
  }
});

test("tags filter lists and reports, and can be renamed and merged", { skip }, async () => {
  const account = await addAccount("Tagged", "depository", 0);
  const add = async (amount: number, tags: string[]) =>
    (await ok("POST", "/api/transactions", { accountId: account, date: dayString(today), name: "Tagged", amount, category: "Travel", tags })).transaction;
  const first = await add(10.1, ["Trip", "trip", " Work "]);
  assert.deepEqual(first.tags, ["Trip", "Work"]);
  assert.deepEqual((await add(20.2, ["TRIP"])).tags, ["Trip"], "keeps the spelling in use");
  await add(40, []);

  assert.equal((await ok("GET", "/api/transactions?tag=Trip")).transactions.length, 2);
  assert.equal((await ok("GET", "/api/reports/cash-flow?tag=Trip")).result.totalExpenses, 30.3);
  assert.equal((await ok("GET", "/api/reports/transaction-detail?tag=Work")).result.count, 1);

  await ok("POST", "/api/transactions/tags/rename", { from: "Trip", to: "Work" });
  assert.deepEqual((await ok("GET", "/api/transactions/tags")).tags, [{ tag: "Work", count: 2 }]);
  await ok("PATCH", `/api/transactions/${first.id}/tags`, { tags: [] });
  await ok("POST", "/api/transactions/tags/rename", { from: "Work", to: null });
  assert.deepEqual((await ok("GET", "/api/transactions/tags")).tags, []);
});

test("a monthly statement reconciles to $0.00", { skip }, async () => {
  // Opening 1,500.00, in 3,000.37, out 1,360.63, closing 3,139.74.
  const csv = [
    "Date,Description,Amount",
    "03/01/2026,PAYROLL,3000.00",
    "03/02/2026,RENT,-1200.00",
    "03/05/2026,GROCERIES,-84.19",
    "03/09/2026,MUSIC,-15.99",
    "03/12/2026,PARKING,-0.10",
    "03/12/2026,PARKING,-0.20",
    "03/20/2026,POWER,-60.15",
    "03/31/2026,INTEREST,0.37",
    "03/31/2026,CHECK 101,-250.00", // written in March, but on April's statement
  ].join("\n");
  const form = new FormData();
  form.append("file", new Blob([csv]), "march.csv");
  const preview = await ok("POST", "/api/imports/preview", form);
  const { accountId, imported } = await ok("POST", "/api/imports/commit", {
    rows: preview.rows, mapping: preview.suggestedMapping, flipSign: true, newAccount: { name: "Statement account", type: "depository" },
  });
  assert.equal(imported, 9);

  const start = { accountId, statementDate: "2026-03-31", closingBalance: 3139.74 };
  assert.equal((await call("POST", "/api/reconciliations", start)).status, 400, "the first one needs an opening balance");
  const { id } = (await ok("POST", "/api/reconciliations", { ...start, openingBalance: 1500 })).reconciliation;
  assert.equal((await call("POST", "/api/reconciliations", { ...start, openingBalance: 1500 })).status, 400, "one at a time");

  const view = () => ok("GET", `/api/reconciliations/${id}`);
  const { transactions, reconciliation } = await view();
  assert.deepEqual([transactions.length, reconciliation.difference], [9, 1639.74]);
  const tick = (ids: string[]) => ok("PUT", `/api/reconciliations/${id}/transactions`, { transactionIds: ids });
  const all: string[] = transactions.map((t: any) => t.id);
  const check = transactions.find((t: any) => t.name === "CHECK 101");
  assert.equal(check.effect, -250);

  assert.equal((await tick(all)).difference, 250);
  const early = await call("POST", `/api/reconciliations/${id}/complete`);
  assert.deepEqual([early.status, early.body.error], [409, "The ticked transactions are still $250.00 away from the statement."]);
  assert.equal((await tick(all.filter((t) => t !== check.id))).difference, 0);
  await ok("POST", `/api/reconciliations/${id}/complete`);

  const done = (await ok("GET", "/api/reconciliations")).reconciliations.find((r: any) => r.id === id);
  assert.deepEqual([done.difference, Boolean(done.completedAt)], [0, true]);

  // Finished means finished, until it is undone.
  const rent = transactions.find((t: any) => t.name === "RENT").id;
  assert.equal((await call("PATCH", `/api/transactions/${rent}`, { amount: 1 })).status, 409);
  assert.equal((await call("DELETE", `/api/transactions/${rent}`)).status, 409);
  await ok("PATCH", `/api/transactions/${rent}`, { category: "Housing" });
  assert.equal((await call("PUT", `/api/reconciliations/${id}/transactions`, { transactionIds: [] })).status, 409);

  // April starts where March ended, and only the check is left to tick.
  const april = (await ok("POST", "/api/reconciliations", { accountId, statementDate: "2026-04-30", openingBalance: 9, closingBalance: 2889.74 })).reconciliation;
  assert.equal(april.openingBalance, 3139.74);
  const left = (await ok("GET", `/api/reconciliations/${april.id}`)).transactions;
  assert.deepEqual(left.map((t: any) => t.name), ["CHECK 101"]);
  assert.equal((await ok("PUT", `/api/reconciliations/${april.id}/transactions`, { transactionIds: [check.id, rent] })).ticked, 1);
  await ok("POST", `/api/reconciliations/${april.id}/complete`);
  assert.equal((await call("DELETE", `/api/reconciliations/${id}`)).status, 409, "April depends on March");
  await ok("DELETE", `/api/reconciliations/${april.id}`);
  await ok("DELETE", `/api/reconciliations/${id}`);
  await ok("DELETE", `/api/transactions/${rent}`);
});

test("a card statement reconciles on what is owed", { skip }, async () => {
  const card = await addAccount("Reconciled card", "credit", 0);
  const ids = [];
  for (const amount of [19.99, 0.01, -50]) {
    ids.push((await ok("POST", "/api/transactions", { accountId: card, date: "2026-03-10", name: "x", amount })).transaction.id);
  }
  // Owed 80.00, spent 20.00, paid 50.00: owes 50.00.
  const { id } = (await ok("POST", "/api/reconciliations", { accountId: card, statementDate: "2026-03-31", openingBalance: 80, closingBalance: 50 })).reconciliation;
  assert.equal((await ok("PUT", `/api/reconciliations/${id}/transactions`, { transactionIds: ids })).difference, 0);
  await ok("POST", `/api/reconciliations/${id}/complete`);
});

test("bills remind, settle once, and move on", { skip }, async () => {
  const at = (days: number) => dayString(new Date(today.getTime() + days * 86_400_000));
  const add = async (name: string, nextDue: string, frequency = "monthly") =>
    (await ok("POST", "/api/bills", { name, amount: 45.5, frequency, nextDue, remindDays: 3 })).bill.id;
  const late = await add("Late bill", at(-2));
  await add("Soon bill", at(3));
  await add("Later bill", at(4));
  const once = await add("One-time bill", at(0), "once");

  const reminders = async () => (await ok("GET", "/api/alerts")).alerts.filter((a: any) => a.id.startsWith("bill-")).map((a: any) => [a.message.split(" of ")[0], a.severity]);
  assert.deepEqual(await reminders(), [["Late bill", "critical"], ["One-time bill", "warning"], ["Soon bill", "warning"]]);
  const bills = async () => new Map<string, any>((await ok("GET", "/api/bills")).bills.map((b: any) => [b.name, b]));
  assert.equal((await bills()).get("Later bill").status, "upcoming");
  // Someone west of the server may still be on the day before.
  const yesterday = (await ok("GET", `/api/bills?today=${at(-1)}`)).bills.find((b: any) => b.name === "Soon bill");
  assert.equal(yesterday.status, "upcoming");

  const clicks = await Promise.all([1, 2].map(() => call("POST", `/api/bills/${late}/pay`, { dueDate: at(-2), amount: 44 })));
  assert.deepEqual(clicks.map((c) => c.status).sort(), [200, 409]);
  const next = dayString(addMonths(toDay(at(-2)), 1));
  let bill = (await bills()).get("Late bill");
  assert.deepEqual([bill.nextDue, bill.payments.map(({ id: _, ...p }: any) => p)], [next, [{ dueDate: at(-2), paidOn: at(0), amount: 44, transaction: null }]]);
  await ok("POST", `/api/bills/${late}/undo`);
  bill = (await bills()).get("Late bill");
  assert.deepEqual([bill.nextDue, bill.payments], [at(-2), []]);

  await ok("POST", `/api/bills/${once}/skip`, { dueDate: at(0) });
  assert.deepEqual([(await bills()).get("One-time bill").status, (await bills()).get("One-time bill").nextDue], ["settled", null]);
});

test("budgets carry over what is left, and what was overspent", { skip }, async () => {
  const account = await addAccount("Groceries", "depository", 0);
  const month = (back: number) => addMonths(monthStart(today), -back);
  const card = await addAccount("Groceries card", "credit", 0);
  const spend = (back: number, amount: number, accountId = account) =>
    ok("POST", "/api/transactions", { accountId, date: dayString(month(back)), name: "Shop", amount, category: "Groceries" });
  await spend(3, 999); // before rollover began
  await spend(2, 80);
  await spend(1, 130);
  await spend(1, -5, card); // a refund
  await spend(0, 20.25);
  const budget = async () => (await ok("GET", "/api/budgets")).budgets.find((b: any) => b.category === "Groceries");
  const numbers = async () => {
    const { amount, carried, available, spentSoFar } = await budget();
    return [amount, carried, available, spentSoFar];
  };

  await ok("POST", "/api/budgets", { category: "Groceries", amount: 100 });
  assert.deepEqual(await numbers(), [100, 0, 100, 20.25]);
  await ok("POST", "/api/budgets", { category: "Groceries", amount: 100, rollover: true });
  assert.deepEqual(await numbers(), [100, 0, 100, 20.25], "starts from this month");

  // As if it had been turned on two months ago: 20 left, then 25 over.
  await prisma.budget.updateMany({ where: { category: "Groceries" }, data: { rolloverFrom: month(2) } });
  assert.deepEqual(await numbers(), [100, -5, 95, 20.25]);
  const pacing = (await ok("GET", "/api/forecast")).budgetPacing.find((p: any) => p.category === "Groceries");
  assert.deepEqual([pacing.budget, pacing.available], [100, 95]);

  // A new amount applies from now on; the past keeps its own.
  await ok("POST", "/api/budgets", { category: "Groceries", amount: 200 });
  assert.deepEqual(await numbers(), [200, -5, 195, 20.25]);
  await ok("POST", "/api/budgets", { category: "Groceries", amount: 200, rollover: false });
  assert.deepEqual(await numbers(), [200, 0, 200, 20.25]);
});

test("debt terms, schedules and plans through the API", { skip }, async () => {
  const loan = await addAccount("Car loan", "loan", 1000);
  const visa = await addAccount("Visa", "credit", 300);
  await addAccount("No terms yet", "credit", 10);
  await ok("PUT", `/api/debts/${visa}`, { annualRate: 12, minimumPayment: 50 });
  await ok("PUT", `/api/debts/${loan}`, { annualRate: 24, minimumPayment: 50 });
  const { plans, included, debts } = await ok("GET", "/api/debts?extra=100");
  assert.equal(included.length, 2);
  assert.ok(debts.length > 2);
  assert.deepEqual([plans.snowball.totalInterest, plans.avalanche.totalInterest], [101.36, 94.51]);

  const start = dayString(addMonths(monthStart(today), -1));
  assert.equal((await call("PUT", `/api/debts/${loan}`, { annualRate: 12, originalAmount: 10_000 })).status, 400, "half a schedule");
  const { debt } = await ok("PUT", `/api/debts/${loan}`, { annualRate: 12, originalAmount: 10_000, termMonths: 12, firstPaymentDate: start });
  assert.equal(debt.terms.minimumPayment, 888.49);
  await ok("PATCH", `/api/accounts/${loan}`, { currentBalance: 8415.14 });
  const plan = await ok("GET", `/api/debts/${loan}/schedule?extra=1000`);
  assert.equal(plan.schedule.rows.length, 12);
  assert.equal(plan.schedule.scheduledBalance, 8415.14, "two payments in");
  // 10 payments left; with 1,888.49 a month: 6610.80, 4788.42, 2947.81, 1088.80, then 1,099.69.
  assert.deepEqual([plan.remaining.months, plan.withExtra.months, plan.withExtra.totalInterest], [10, 5, 238.51]);
  await ok("DELETE", `/api/debts/${visa}`);
  assert.equal((await call("GET", `/api/debts/${visa}/schedule`)).status, 404);
});
