import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { owedDueDates } from "../src/services/bills";
import { invoiceTotals } from "../src/services/invoices";
import { rateOn } from "../src/services/mileage";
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

const line = (quantity: number, unitPrice: number, taxable = true) => ({ description: "Work", quantity, unitPrice, taxable });

test("invoice amounts match ones worked out by hand", () => {
  const totals = (o: Partial<Parameters<typeof invoiceTotals>[0]>) => {
    const t = invoiceTotals({ lines: [], taxRate: 0, discountType: null, discountValue: 0, ...o });
    return [t.subtotal, t.discount, t.tax, t.total];
  };
  assert.deepEqual(totals({ lines: [line(7.5, 85), line(1, 40)] }), [677.5, 0, 0, 677.5]);
  // 10% off 200.00 leaves 180.00; 8.875% of that is 15.975.
  assert.deepEqual(totals({ lines: [line(2, 100)], taxRate: 8.875, discountType: "percent", discountValue: 10 }), [200, 20, 15.98, 195.98]);
  // Only 100 of 300 is taxed, so it bears a third of the 30 off: 7% of 90.
  assert.deepEqual(totals({ lines: [line(1, 100), line(1, 200, false)], taxRate: 7, discountType: "amount", discountValue: 30 }), [300, 30, 6.3, 276.3]);
  assert.deepEqual(totals({ lines: [line(1, 100), line(1, -25)] }), [75, 0, 0, 75], "a credit line");
});

const addClient = async (name: string, workspace = business) => (await ok("POST", "/api/contacts", { name }, workspace)).contact.id as string;
const addAccount = async (name: string, currentBalance = 0, type = "depository", workspace = business) =>
  (await ok("POST", "/api/accounts", { name, type, currentBalance }, workspace)).account.id as string;
const addTransaction = async (accountId: string, date: string, amount: number, extra = {}, workspace = business) =>
  (await ok("POST", "/api/transactions", { accountId, date, amount, name: "Deposit", ...extra }, workspace)).transaction.id as string;
async function addInvoice(contactId: string, issueDate: string, dueDate: string, amount: number, extra = {}, workspace = business) {
  const { id } = (await ok("POST", "/api/invoices", { contactId, issueDate, dueDate, lines: [line(1, amount)], ...extra }, workspace)).invoice;
  await ok("POST", `/api/invoices/${id}/status`, { status: "sent" }, workspace);
  return id as string;
}
const view = async (id: string, workspace = business) => (await ok("GET", `/api/invoices/${id}`, undefined, workspace)).invoice;
const day = (offset = 0) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

test("invoices are numbered in order, without repeats or needless gaps", { skip }, async () => {
  const client = await addClient("Numbers");
  const draft = (extra = {}) => call("POST", "/api/invoices", { contactId: client, issueDate: "2026-01-01", dueDate: "2026-01-31", lines: [line(1, 10)], ...extra });
  const many = await Promise.all(Array.from({ length: 5 }, () => draft()));
  assert.deepEqual(many.map((r) => r.body.invoice.number).sort(), ["INV-0001", "INV-0002", "INV-0003", "INV-0004", "INV-0005"]);
  const id = (number: string) => many.find((r) => r.body.invoice.number === number)!.body.invoice.id;
  await ok("DELETE", `/api/invoices/${id("INV-0005")}`);
  assert.equal((await draft()).body.invoice.number, "INV-0005", "the last number is given back");
  await ok("DELETE", `/api/invoices/${id("INV-0002")}`);
  assert.equal((await draft()).body.invoice.number, "INV-0006", "an earlier one is not");

  assert.equal((await draft({ number: "2026/7" })).body.invoice.number, "2026/7");
  assert.equal((await draft({ number: "2026/7" })).status, 409);
  await ok("PUT", "/api/invoices/settings", { invoicePrefix: "S-", nextInvoice: 41, taxRate: 8.875 });
  assert.equal((await draft()).body.invoice.number, "S-0041");
  assert.equal((await draft({ kind: "estimate" })).body.invoice.number, "EST-0001");
  const { settings } = await ok("GET", "/api/invoices/settings");
  assert.deepEqual([settings.nextInvoice, settings.taxRate, settings.workspaceName], [42, 8.875, "Studio"]);
  // Another workspace counts for itself.
  const other = await addClient("Other", personal);
  const first = await ok("POST", "/api/invoices", { contactId: other, issueDate: "2026-01-01", dueDate: "2026-01-31", lines: [line(1, 10)] }, personal);
  assert.equal(first.invoice.number, "INV-0001");

  for (const bad of [{ lines: [] }, { dueDate: "2025-12-31" }, { lines: [line(1, 0)] }, { lines: [line(1, 5)], discountType: "amount", discountValue: 6 }]) {
    assert.equal((await draft(bad)).status, 400, JSON.stringify(bad));
  }
  assert.equal((await draft({ contactId: other })).status, 404);
  assert.equal((await call("DELETE", `/api/contacts/${client}`)).status, 409);
});

test("an invoice is paid in parts, and never by more than is owed", { skip }, async () => {
  const client = await addClient("Parts");
  const id = (await ok("POST", "/api/invoices", { contactId: client, issueDate: day(-5), dueDate: day(5), lines: [line(1, 100)] })).invoice.id;
  const pay = (body: unknown) => call("POST", `/api/invoices/${id}/payments`, body);
  const state = async () => {
    const i = await view(id);
    return [i.status, i.paid, i.balance];
  };
  assert.equal((await pay({ amount: 10 })).status, 409, "not while it is a draft");
  await ok("POST", `/api/invoices/${id}/status`, { status: "sent" });
  assert.deepEqual(await state(), ["sent", 0, 100]);
  assert.equal((await pay({ amount: 33.33 })).status, 201);
  assert.deepEqual(await state(), ["partly_paid", 33.33, 66.67]);
  assert.equal((await pay({ amount: 66.68 })).status, 409);
  // Someone who opens it after the due date sees it as late.
  assert.equal((await ok("GET", `/api/invoices/${id}?today=${day(1)}`)).invoice.status, "partly_paid");
  await prisma.invoice.update({ where: { id }, data: { dueDate: new Date(day(-1)) } });
  assert.equal((await state())[0], "overdue");
  assert.ok((await ok("GET", "/api/alerts")).alerts.some((a: any) => a.message.startsWith("Parts still owes $66.67")));

  // Two people record the rest at the same moment: one of them gets it.
  const both = await Promise.all([pay({ amount: 66.67 }), pay({ amount: 66.67 })]);
  assert.deepEqual(both.map((r) => r.status).sort(), [201, 409]);
  assert.deepEqual(await state(), ["paid", 100, 0]);

  const content = { contactId: client, issueDate: day(-5), dueDate: day(5) };
  assert.equal((await call("PUT", `/api/invoices/${id}`, { ...content, lines: [line(1, 99)] })).status, 409, "less than was paid");
  await ok("PUT", `/api/invoices/${id}`, { ...content, lines: [line(1, 120)] });
  assert.deepEqual(await state(), ["partly_paid", 100, 20]);
  assert.equal((await call("POST", `/api/invoices/${id}/status`, { status: "void" })).status, 409);
  assert.equal((await call("DELETE", `/api/invoices/${id}`)).status, 409);
  for (const p of (await view(id)).payments) await ok("DELETE", `/api/invoices/${id}/payments/${p.id}`);
  await ok("POST", `/api/invoices/${id}/status`, { status: "void" });
  assert.deepEqual(await state(), ["void", 0, 120]);
});

test("a payment matched to a bank transaction is the same money", { skip }, async () => {
  const client = await addClient("Matcher LLC");
  const bank = await addAccount("Matching bank", 1000);
  const income = async () => (await ok("GET", "/api/reports/cash-flow?from=2026-03-01&to=2026-03-31")).result.totalIncome;
  const deposit = await addTransaction(bank, "2026-03-20", -300, { name: "MATCHER LLC ACH" });
  const other = await addTransaction(bank, "2026-03-25", -300, { name: "SOMEONE ELSE" });
  const before = await income();
  const first = await addInvoice(client, "2026-03-01", "2026-03-31", 250);
  const second = await addInvoice(client, "2026-03-02", "2026-03-31", 100);

  const { matches } = await ok("GET", `/api/invoices/${first}/matches`);
  assert.deepEqual([matches[0].id, matches[0].left, matches[0].likely], [deposit, 300, true]);
  // One deposit for two invoices: 250 of it settles the first, and only 50 is left for the second.
  await ok("POST", `/api/invoices/${first}/payments`, { transactionId: deposit });
  const paid = await view(first);
  assert.deepEqual([paid.status, paid.payments[0].paidOn, paid.payments[0].transaction.account], ["paid", "2026-03-20", "Matching bank"]);
  assert.equal((await call("POST", `/api/invoices/${second}/payments`, { transactionId: deposit, amount: 50.01 })).status, 409);
  await ok("POST", `/api/invoices/${second}/payments`, { transactionId: deposit });
  assert.deepEqual([(await view(second)).paid, (await view(second)).balance], [50, 50]);
  assert.ok(!(await ok("GET", `/api/invoices/${second}/matches`)).matches.some((m: any) => m.id === deposit), "used up");
  assert.equal(await income(), before, "reports count the deposit, not the payments");

  // Recorded first, and matched when the bank catches up.
  await ok("POST", `/api/invoices/${second}/payments`, { amount: 50, paidOn: "2026-03-24" });
  const waiting = (await view(second)).payments[1];
  assert.equal(waiting.transaction, null);
  await ok("PATCH", `/api/invoices/${second}/payments/${waiting.id}`, { transactionId: other });
  assert.equal((await view(second)).payments[1].paidOn, "2026-03-25");
  await ok("PATCH", `/api/invoices/${second}/payments/${waiting.id}`, { transactionId: null });
  assert.equal((await view(second)).payments[1].transaction, null);

  // Deleting the transaction keeps the payment.
  await ok("DELETE", `/api/transactions/${other}`);
  assert.equal((await view(second)).status, "paid");
});

test("matching corrects what the app took for a transfer, and undoing puts it back", { skip }, async () => {
  const client = await addClient("Transfer client");
  const bank = await addAccount("Zelle bank");
  const txn = await addTransaction(bank, "2026-04-02", -80, { category: "TRANSFER_IN" });
  const income = async () => (await ok("GET", "/api/reports/cash-flow?from=2026-04-01&to=2026-04-30")).result.totalIncome;
  assert.equal(await income(), 0);
  const id = await addInvoice(client, "2026-04-01", "2026-04-30", 80);
  await ok("POST", `/api/invoices/${id}/payments`, { transactionId: txn });
  assert.equal(await income(), 80);
  await ok("DELETE", `/api/invoices/${id}/payments/${(await view(id)).payments[0].id}`);
  assert.equal(await income(), 0);
});

test("cash received can be added to an account kept by hand", { skip }, async () => {
  const client = await addClient("Cash client");
  const cash = await addAccount("Cash box", 20);
  const balance = async () => (await ok("GET", "/api/accounts")).accounts.find((a: any) => a.id === cash).currentBalance;
  const id = await addInvoice(client, "2026-05-01", "2026-05-31", 75, { category: "Travel" });
  await ok("POST", `/api/invoices/${id}/payments`, { accountId: cash, amount: 30.5, paidOn: "2026-05-04" });
  assert.equal(await balance(), 50.5);
  assert.equal((await ok("GET", "/api/reports/cash-flow?from=2026-05-01&to=2026-05-31")).result.totalIncome, 30.5);
  const [payment] = (await view(id)).payments;
  assert.equal((await call("PATCH", `/api/invoices/${id}/payments/${payment.id}`, { transactionId: null })).status, 409);
  await ok("DELETE", `/api/invoices/${id}/payments/${payment.id}`);
  assert.equal(await balance(), 20);
});

test("an accepted estimate becomes one invoice", { skip }, async () => {
  const client = await addClient("Estimates");
  const { id } = (await ok("POST", "/api/invoices", {
    kind: "estimate", contactId: client, issueDate: "2026-01-01", dueDate: "2026-01-15", lines: [line(2, 50), line(1, 9.99, false)], taxRate: 10,
  })).invoice;
  await ok("POST", `/api/invoices/${id}/status`, { status: "sent" });
  assert.equal((await view(id)).status, "expired");
  assert.equal((await call("POST", `/api/invoices/${id}/payments`, { amount: 5 })).status, 409);
  const both = await Promise.all([1, 2].map(() => call("POST", `/api/invoices/${id}/convert`)));
  assert.deepEqual(both.map((r) => r.status).sort(), [201, 409]);
  const made = await view(both.find((r) => r.status === 201)!.body.invoice.id);
  assert.deepEqual([made.status, made.total, made.tax, made.issueDate, made.dueDate, made.lines.length], ["draft", 119.99, 10, day(), day(30), 2]);
  assert.deepEqual([made.fromEstimate.id, (await view(id)).status], [id, "accepted"]);
});

test("repeating invoices make one draft for each date, even after missed days", { skip }, async () => {
  const { runRepeatingInvoices } = await import("../src/services/invoices");
  const client = await addClient("Retainer");
  const id = await addInvoice(client, "2027-01-31", "2027-02-10", 500);
  await ok("PUT", `/api/invoices/${id}/repeat`, { frequency: "monthly", nextDate: "2027-02-28", endDate: "2027-05-15" });
  const run = (d: string) => runRepeatingInvoices(new Date(d));
  assert.equal(await run("2027-02-27"), 0);
  const twice = await Promise.all([run("2027-03-31"), run("2027-03-31")]);
  assert.equal(twice[0] + twice[1], 2, "February and March, once each");
  assert.equal(await run("2027-12-31"), 1, "April; May's would be after the end");
  const drafts = (await ok("GET", "/api/invoices")).invoices.filter((i: any) => i.contact.name === "Retainer" && i.status === "draft");
  assert.deepEqual(drafts.map((i: any) => [i.issueDate, i.dueDate, i.total, i.automatic]), [
    ["2027-04-30", "2027-05-10", 500, true], ["2027-03-31", "2027-04-10", 500, true], ["2027-02-28", "2027-03-10", 500, true],
  ]);
  assert.equal((await call("PUT", `/api/invoices/${id}/repeat`, { frequency: "monthly", nextDate: "2020-01-01" })).status, 400);
  await ok("DELETE", `/api/invoices/${id}/repeat`);
  assert.equal((await view(id)).repeat, null);
});

test("moving an account undoes matches that would cross workspaces", { skip }, async () => {
  const client = await addClient("Mover");
  const bank = await addAccount("Moving bank");
  const txn = await addTransaction(bank, "2026-06-02", -60);
  const id = await addInvoice(client, "2026-06-01", "2026-06-30", 60);
  await ok("POST", `/api/invoices/${id}/payments`, { transactionId: txn });
  await ok("PATCH", `/api/accounts/${bank}/workspace`, { workspaceId: personal });
  const invoice = await view(id);
  assert.deepEqual([invoice.status, invoice.payments[0].transaction], ["paid", null]);
});

const addBill = async (body: object) => (await ok("POST", "/api/bills", { frequency: "once", ...body })).bill.id as string;
const findBill = async (id: string) => (await ok("GET", "/api/bills")).bills.find((b: any) => b.id === id);

test("a vendor's bill is paid in parts, each matched or not", { skip }, async () => {
  const vendor = (await ok("POST", "/api/contacts", { name: "Print shop", isVendor: true })).contact.id;
  const bank = await addAccount("Bill bank", 1000);
  const transfer = await addTransaction(bank, "2026-07-10", 40, { category: "TRANSFER_OUT", name: "PRINT SHOP" });
  const spent = async () => (await ok("GET", "/api/reports/cash-flow?from=2026-07-01&to=2026-07-31")).result.totalExpenses;
  const due = { name: "Brochures", amount: 100, nextDue: "2026-07-31", category: "Advertising", contactId: vendor };
  assert.equal((await call("POST", "/api/bills", { ...due, frequency: "once", billedOn: "2026-08-01" })).status, 400);
  const id = await addBill({ ...due, billedOn: "2026-07-01", reference: "A-9" });
  const state = async () => {
    const b = await findBill(id);
    return [b.nextDue, b.left, b.parts.length, b.payments.length];
  };
  assert.deepEqual([(await findBill(id)).billedOn, (await findBill(id)).vendor.name], ["2026-07-01", "Print shop"]);
  assert.equal((await ok("GET", `/api/bills/${id}/matches`)).matches[0].id, transfer);

  await ok("POST", `/api/bills/${id}/pay`, { dueDate: "2026-07-31", transactionId: transfer, part: true });
  assert.deepEqual(await state(), ["2026-07-31", 60, 1, 0]);
  assert.equal(await spent(), 40, "a transfer that paid a bill is spending");
  const more = (amount: number) => call("POST", `/api/bills/${id}/pay`, { dueDate: "2026-07-31", amount, part: true, paidOn: "2026-07-20" });
  const both = await Promise.all([more(60), more(60)]);
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 409], "the last part settles it, once");
  assert.deepEqual(await state(), [null, null, 1, 1]);

  const other = await addTransaction(bank, "2026-07-21", 50);
  const last = (await findBill(id)).payments[0];
  assert.equal((await call("PATCH", `/api/bills/${id}/payments/${last.id}`, { transactionId: other })).status, 409, "60 is more than 50");
  await ok("POST", `/api/bills/${id}/undo`);
  assert.deepEqual(await state(), ["2026-07-31", 60, 1, 0]);
  await ok("POST", `/api/bills/${id}/undo`);
  assert.deepEqual(await state(), ["2026-07-31", 100, 0, 0]);
  assert.equal(await spent(), 50, "no longer matched, so a transfer again");
  assert.equal((await call("DELETE", `/api/contacts/${vendor}`)).status, 409);
});

test("due dates count as owed from when they were billed", () => {
  const d = (s: string) => new Date(s);
  const rent = {
    amount: 900, frequency: "monthly", firstDue: d("2026-01-31"), nextDue: d("2026-03-31"), billedDays: 10, owedFrom: d("2026-02-28"), parts: [],
    payments: [
      { dueDate: d("2026-02-28"), paidOn: d("2026-02-27"), amount: 910 },
      { dueDate: d("2026-01-31"), paidOn: d("2026-01-31"), amount: 900 }, // before it counted as owed
    ],
  };
  const list = (until: string) => owedDueDates(rent, d(until)).map((o) => [o.dueDate, o.billedOn].map((x) => x.toISOString().slice(5, 10)).concat(String(o.amount)));
  const settled = ["02-28", "02-18", "910"];
  assert.deepEqual(list("2026-03-20"), [settled]);
  assert.deepEqual(list("2026-05-01"), [settled, ["03-31", "03-21", "900"], ["04-30", "04-20", "900"]]);
  assert.deepEqual(owedDueDates({ ...rent, billedDays: null }, d("2026-05-01")), [], "only a reminder");
});

test("money owed is sorted by how late it is", { skip }, async () => {
  const studio = (await call("POST", "/api/workspaces", { name: "Ageing" }, personal)).body.workspace.id;
  const client = await addClient("Slow", studio);
  // As of 30 June 2026: due 30 June, 1 day, 30, 31, 61 and 91 days before it.
  for (const [due, amount] of [["2026-06-30", 1], ["2026-06-29", 20], ["2026-05-31", 300], ["2026-05-30", 4000], ["2026-04-30", 50_000], ["2026-03-31", 600_000.5]] as const) {
    await addInvoice(client, "2026-03-01", due, amount, {}, studio);
  }
  const partly = await addInvoice(client, "2026-06-01", "2026-06-29", 100, {}, studio);
  await ok("POST", `/api/invoices/${partly}/payments`, { amount: 30, paidOn: "2026-06-15" }, studio);
  await ok("POST", `/api/invoices/${partly}/payments`, { amount: 70, paidOn: "2026-07-01" }, studio);
  await ok("POST", "/api/bills", { name: "Supplies", amount: 75, frequency: "once", nextDue: "2026-06-15", billedOn: "2026-06-01" }, studio);
  await ok("POST", "/api/bills", { name: "Only a reminder", amount: 9, frequency: "once", nextDue: "2026-06-15" }, studio);

  const { receivable, payable } = await ok("GET", "/api/books/owed?asOf=2026-06-30", undefined, studio);
  assert.deepEqual(receivable.ages.map((a: any) => a.amount), [1, 390, 4000, 50_000, 600_000.5]);
  assert.equal(receivable.total, 654_391.5);
  assert.deepEqual([payable.ages.map((a: any) => a.amount), payable.total], [[0, 75, 0, 0, 0], 75]);
  // The day after, the 70 has arrived.
  assert.equal((await ok("GET", "/api/books/owed?asOf=2026-07-01", undefined, studio)).receivable.total, 654_321.5);
  assert.equal((await call("GET", "/api/books/owed?asOf=soon", undefined, studio)).status, 400);
});

test("the rate for a drive depends on its day and whose rate applies", () => {
  const on = (date: string, own: any[] = [], kind: any = "business") => rateOn(kind, new Date(date), own)?.rate ?? null;
  // From irs.gov: 72.5 cents until June 2026, 76 from July, 76.5 in 2027.
  assert.deepEqual(["2025-12-31", "2026-06-30", "2026-07-01", "2026-12-31", "2027-01-01"].map((d) => on(d)), [0.7, 0.725, 0.76, 0.76, 0.765]);
  assert.deepEqual([on("2026-07-01", [], "medical"), on("2026-07-01", [], "charity")], [0.235, 0.14]);
  assert.deepEqual([on("2028-01-01"), on("2022-12-31")], [null, null], "no rate is made up");
  const own = [{ kind: "business", effectiveFrom: new Date("2026-03-01"), rate: 0.6 }];
  assert.deepEqual(["2026-02-28", "2026-03-01", "2026-12-31", "2027-01-01"].map((d) => on(d, own)), [0.725, 0.6, 0.6, 0.765], "one's own rate lasts the year");
});

test("mileage adds up by rate", { skip }, async () => {
  const add = (date: string, miles: number, extra = {}) => ok("POST", "/api/mileage", { date, miles, purpose: "Client visit", ...extra });
  await add("2026-06-30", 100.4);
  await add("2026-07-01", 10);
  const trip = (await add("2026-07-02", 20.3)).trip.id;
  await add("2026-07-02", 50, { kind: "charity", purpose: "=Food bank" });
  const year = async (y = 2026) => (await ok("GET", `/api/mileage?year=${y}`)).totals.map((t: any) => [t.kind, t.miles, t.amount]);
  // 100.4 at 0.725 is 72.79; 30.3 at 0.76 is 23.028; 50 at 0.14 is 7.
  assert.deepEqual(await year(), [["business", 130.7, 95.82], ["medical", 0, 0], ["charity", 50, 7]]);
  const { id } = (await ok("PUT", "/api/mileage/rates", { kind: "business", from: "2026-01-01", rate: 0.5 })).rate;
  assert.deepEqual((await year())[0], ["business", 130.7, 65.35]);
  await ok("DELETE", `/api/mileage/rates/${id}`);
  await ok("PATCH", `/api/mileage/${trip}`, { miles: 20 });
  assert.deepEqual((await year())[0], ["business", 130.4, 95.59]);

  await add("2028-01-05", 9);
  assert.equal((await ok("GET", "/api/mileage?year=2028")).totals[0].missingRate, true);
  const csv = (await call("GET", "/api/mileage/export.csv?year=2026")).text;
  assert.match(csv, /"2026-06-30","business","Client visit","","",100.4,0.725/);
  assert.match(csv, /"'=Food bank"/, "never a formula");
  for (const bad of [{ miles: 0 }, { date: "2026-02-30" }, { purpose: "" }, { kind: "fun" }]) {
    assert.equal((await call("POST", "/api/mileage", { date: "2026-01-01", miles: 1, purpose: "x", ...bad })).status, 400);
  }
});
