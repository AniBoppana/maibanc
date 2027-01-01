import { prisma } from "../db/client";
import { LIABILITY_TYPES } from "./accounts";
import { owedDueDates, paidDate } from "./bills";
import { addDays, addMonths, daysBetween, dayString, monthStart } from "./dates";
import { entriesOf, loadClassified } from "./ledger";
import { addMoney, round2, shareOf, sumMoney, toCents } from "./money";

/**
 * Double-entry books, worked out each time from the records people keep:
 * transactions, invoices, bills and balances. Nothing here is stored, so it can
 * never disagree with them, and the other reports are untouched.
 *
 * Every entry's lines add up to zero (a debit is positive, a credit negative),
 * so whatever day the books are cut off at, they balance.
 *
 *  - Cash basis: income and costs count when the money moves.
 *  - Accrual basis: an invoice counts on its date and a bill on the day it was
 *    billed; paying them only settles what was owed.
 *
 * A payment matched to a bank transaction uses up that much of the
 * transaction, and only the rest of it is counted in its own right.
 */
export type Basis = "cash" | "accrual";
export type Scope = "all" | "business";

type Group = "asset" | "liability" | "equity" | "income" | "expense";
type Line = { account: string; amount: number };
export type Entry = { date: Date; memo: string; lines: Line[] };
type Chart = Map<string, { name: string; group: Group }>;
export type Books = { entries: Entry[]; chart: Chart; possibleDuplicates: { label: string; amount: number; paidOn: string; transaction: string; date: string }[] };

const FIXED: [string, string, Group][] = [
  ["receivable", "Unpaid invoices", "asset"],
  ["received", "Payments received, not matched to a bank transaction", "asset"],
  ["payable", "Unpaid bills", "liability"],
  ["paidOut", "Payments made, not matched to a bank transaction", "liability"],
  ["salesTax", "Sales tax collected, not paid yet", "liability"],
  ["opening", "Opening balances", "equity"],
  ["owner", "Put in, taken out, and transfers", "equity"],
  ["value", "Changes in recorded values", "equity"],
];

/** Opening balances come before everything else. */
const BEFORE_ALL = new Date("1900-01-01");
/** Their value moves without transactions, so their recorded balances are followed. */
const VALUED = ["investment", "asset", "loan"];
const DUPLICATE_DAYS = 10;

const plain = (name: string) => name.toLowerCase().replace(/_/g, " ").trim();

type Payment = { amount: number; paidOn: Date | null; transactionId: string | null; transaction?: { date: Date } | null };

export async function loadBooks(workspaceId: string, { basis, scope, today }: { basis: Basis; scope: Scope; today: Date }): Promise<Books> {
  const transaction = { select: { id: true, date: true } } as const;
  const [accounts, transactions, invoices, bills] = await Promise.all([
    prisma.account.findMany({ where: { workspaceId }, include: { snapshots: { orderBy: { date: "asc" } } } }),
    loadClassified(workspaceId, {}),
    prisma.invoice.findMany({
      where: { workspaceId, kind: "invoice", status: "sent" },
      include: { contact: { select: { name: true } }, payments: { include: { transaction }, orderBy: { createdAt: "asc" } } },
    }),
    prisma.bill.findMany({
      where: { workspaceId, billedDays: { not: null } },
      include: { payments: { include: { transaction } }, parts: { include: { transaction }, orderBy: { createdAt: "asc" } } },
    }),
  ]);

  const chart: Chart = new Map(FIXED.map(([id, name, group]) => [id, { name, group }]));
  const category = (group: "income" | "expense", name: string) => {
    const id = `${group}:${name}`;
    chart.set(id, { name, group });
    return id;
  };
  const entries: Entry[] = [];
  const post = (date: Date, memo: string, lines: Line[]) => {
    const used = lines.filter((l) => toCents(l.amount) !== 0);
    if (sumMoney(used.map((l) => l.amount)) !== 0) throw new Error(`Entry does not balance: ${memo}`);
    if (used.length > 0) entries.push({ date, memo, lines: used });
  };

  // Paying over sales tax that was collected settles it; it is not a cost.
  const taxed = invoices.filter((i) => i.tax > 0);
  const taxNames = new Set(taxed.length > 0 ? ["sales tax", ...taxed.map((i) => plain(i.taxName))] : []);
  const cost = (name: string) => (taxNames.has(plain(name)) ? "salesTax" : category("expense", name));

  const included = new Map(accounts.filter((a) => scope === "all" || a.isBusiness).map((a) => [a.id, a]));
  for (const a of included.values()) {
    chart.set(`account:${a.id}`, { name: a.nickname ?? a.name, group: LIABILITY_TYPES.includes(a.type) ? "liability" : "asset" });
  }
  /** Where a transaction's money moved: its account, or the owner's own pocket if that account is not in these books. */
  const source = (accountId: string) => (included.has(accountId) ? `account:${accountId}` : "owner");

  // ── Payments ──
  const byId = new Map(transactions.map((t) => [t.id, t]));
  const left = new Map(transactions.map((t) => [t.id, Math.abs(round2(t.amount))]));
  const loose: { direction: 1 | -1; label: string; amount: number; date: Date }[] = [];

  /** Posts a payment: `direction` 1 is money received, -1 money paid. `against` says what it settles. */
  const settle = (p: Payment, direction: 1 | -1, label: string, against: Line[]) => {
    const t = p.transactionId ? byId.get(p.transactionId) : undefined;
    const date = paidDate(p)!;
    const banked = t && Math.sign(t.amount) === -direction ? Math.min(p.amount, left.get(t.id)!) : 0;
    if (t && banked > 0) left.set(t.id, round2(left.get(t.id)! - banked));
    const rest = round2(p.amount - banked);
    if (rest > 0) loose.push({ direction, label, amount: rest, date });
    post(date, label, [
      ...(t ? [{ account: source(t.accountId), amount: direction * banked }] : []),
      { account: direction === 1 ? "received" : "paidOut", amount: direction * rest },
      ...against,
    ]);
  };

  for (const i of invoices) {
    const label = `Invoice ${i.number}, ${i.contact.name}`;
    const income = category("income", i.category);
    const net = round2(i.total - i.tax);
    if (basis === "accrual") {
      post(i.issueDate, label, [
        { account: "receivable", amount: i.total },
        { account: income, amount: -net },
        { account: "salesTax", amount: -i.tax },
      ]);
    }
    let paid = 0;
    const inOrder = [...i.payments].sort((a, b) => paidDate(a)!.getTime() - paidDate(b)!.getTime());
    for (const p of inOrder) {
      // Each payment carries its share of the tax; taking it from the running total leaves no stray cents.
      const tax = round2(shareOf(i.tax, addMoney(paid, p.amount), i.total) - shareOf(i.tax, paid, i.total));
      paid = addMoney(paid, p.amount);
      settle(
        p, 1, `Payment, ${label}`,
        basis === "accrual"
          ? [{ account: "receivable", amount: -p.amount }]
          : [{ account: income, amount: -round2(p.amount - tax) }, { account: "salesTax", amount: -tax }]
      );
    }
  }

  for (const b of bills) {
    const expense = cost(b.category ?? "Uncategorized");
    for (const due of owedDueDates(b, today)) {
      const label = `${b.name}, due ${dayString(due.dueDate)}`;
      if (basis === "accrual") {
        post(due.billedOn, label, [{ account: expense, amount: due.amount }, { account: "payable", amount: -due.amount }]);
      }
      for (const p of due.paid) {
        settle({ ...p, transactionId: p.transaction?.id ?? null }, -1, `Payment, ${label}`, [{ account: basis === "accrual" ? "payable" : expense, amount: p.amount }]);
      }
    }
  }

  // ── Transactions, less what payments used up ──
  for (const t of transactions) {
    const total = round2(t.amount);
    let used = round2(Math.abs(total) - left.get(t.id)!);
    const isOurs = included.has(t.accountId);
    const counts = scope === "all" || t.effectiveAccount.isBusiness || t.taxCategory === "BUSINESS";
    if (!isOurs && !counts) continue;

    // Splits are rounded one by one, so the last takes whatever is left over.
    const parts = entriesOf(t).map((e) => ({ ...e, amount: round2(e.amount) }));
    const last = parts[parts.length - 1];
    last.amount = round2(last.amount + total - sumMoney(parts.map((e) => e.amount)));
    const lines: Line[] = [];
    for (const e of parts) {
      let amount = e.amount;
      if (used > 0 && Math.sign(amount) === Math.sign(total)) {
        const taken = Math.min(used, Math.abs(amount));
        used = round2(used - taken);
        amount = round2(amount - Math.sign(amount) * taken);
      }
      const account = !counts || e.kind === "transfer" ? "owner" : e.kind === "income" ? category("income", e.category) : cost(e.category);
      lines.push({ account, amount });
    }
    const moved = sumMoney(lines.map((l) => l.amount));
    post(t.date, t.merchantName ?? t.name, [{ account: source(t.accountId), amount: -moved }, ...lines]);
  }

  // ── Balances ──
  const byAccount = new Map<string, { date: Date; amount: number }[]>();
  for (const t of transactions) byAccount.set(t.accountId, [...(byAccount.get(t.accountId) ?? []), { date: t.date, amount: -round2(t.amount) }]);
  for (const a of included.values()) {
    const own = `account:${a.id}`;
    const moves = byAccount.get(a.id) ?? [];
    const upTo = (date: Date) => sumMoney(moves.filter((m) => m.date <= date).map((m) => m.amount));
    const debit = (balance: number) => round2(LIABILITY_TYPES.includes(a.type) ? -balance : balance);

    // What was recorded, as of when. An account that stopped updating keeps its last known balance.
    const everything = sumMoney(moves.map((m) => m.amount));
    const lastSnapshot = a.snapshots[a.snapshots.length - 1];
    const now = lastSnapshot && lastSnapshot.date > today ? lastSnapshot.date : today;
    const known = a.snapshots.map((s) => ({ date: s.date, balance: debit(s.balance) }));
    // A current balance already has every transaction in it, even one dated ahead.
    if (a.currentBalance !== null) known.push({ date: now, balance: round2(debit(a.currentBalance) - (everything - upTo(now))) });

    const anchors = VALUED.includes(a.type) ? known : known.slice(-1);
    const opening = anchors.length > 0 ? round2(anchors[0].balance - upTo(anchors[0].date)) : 0;
    post(BEFORE_ALL, `Opening balance, ${a.nickname ?? a.name}`, [{ account: own, amount: opening }, { account: "opening", amount: -opening }]);
    let adjusted = opening;
    for (const k of anchors.slice(1)) {
      const change = round2(k.balance - upTo(k.date) - adjusted);
      adjusted = round2(adjusted + change);
      post(k.date, `New value, ${a.nickname ?? a.name}`, [{ account: own, amount: change }, { account: "value", amount: -change }]);
    }
  }

  entries.sort((a, b) => a.date.getTime() - b.date.getTime());
  return { entries, chart, possibleDuplicates: findDuplicates(loose, transactions, left) };
}

/** Recorded payments that look like a bank transaction nobody matched them to, and so may be counted twice. */
function findDuplicates(
  loose: { direction: 1 | -1; label: string; amount: number; date: Date }[],
  transactions: { id: string; amount: number; date: Date; name: string; merchantName: string | null }[],
  left: Map<string, number>
): Books["possibleDuplicates"] {
  const taken = new Set<string>();
  return loose.flatMap((p) => {
    const t = transactions.find(
      (x) =>
        !taken.has(x.id) && Math.sign(x.amount) === -p.direction && left.get(x.id) === p.amount && Math.abs(daysBetween(x.date, p.date)) <= DUPLICATE_DAYS
    );
    if (!t) return [];
    taken.add(t.id);
    return [{ label: p.label, amount: p.amount, paidOn: dayString(p.date), transaction: t.merchantName ?? t.name, date: dayString(t.date) }];
  });
}

// ── Statements ──

/** Totals by account over the entries that `wanted` picks, as debits. */
function sums(books: Books, wanted: (e: Entry) => boolean) {
  const lines = new Map<string, number[]>();
  for (const e of books.entries) {
    if (!wanted(e)) continue;
    for (const l of e.lines) {
      const list = lines.get(l.account);
      if (list) list.push(l.amount);
      else lines.set(l.account, [l.amount]);
    }
  }
  return new Map(Array.from(lines, ([account, amounts]) => [account, sumMoney(amounts)]));
}

export type Period = { from: Date; to: Date };

/** Income and costs by category over a period. */
export function profitAndLoss(books: Books, { from, to }: Period) {
  const totals = sums(books, (e) => e.date >= from && e.date < addDays(to, 1));
  const group = (wanted: "income" | "expense", sign: 1 | -1) =>
    Array.from(totals)
      .filter(([account, amount]) => books.chart.get(account)!.group === wanted && amount !== 0)
      .map(([account, amount]) => ({ category: books.chart.get(account)!.name, amount: sign * amount }))
      .sort((a, b) => b.amount - a.amount || a.category.localeCompare(b.category));
  const income = group("income", -1);
  const expenses = group("expense", 1);
  const totalIncome = sumMoney(income.map((r) => r.amount));
  const totalExpenses = sumMoney(expenses.map((r) => r.amount));
  return { income, expenses, totalIncome, totalExpenses, netIncome: round2(totalIncome - totalExpenses) };
}

/** What is owned and owed at the end of a day, and the equity that explains the difference. */
export function balanceSheet(books: Books, asOf: Date) {
  const end = addDays(asOf, 1);
  const totals = sums(books, (e) => e.date < end);
  const group = (wanted: Group, sign: 1 | -1) =>
    Array.from(books.chart)
      .filter(([id, a]) => a.group === wanted && (id.startsWith("account:") || (totals.get(id) ?? 0) !== 0))
      .map(([id, a]) => ({ id, name: a.name, amount: sign * (totals.get(id) ?? 0) || 0 }));
  const yearStart = new Date(Date.UTC(asOf.getUTCFullYear(), 0, 1));
  const earlier = profitAndLoss(books, { from: BEFORE_ALL, to: addDays(yearStart, -1) }).netIncome;
  const thisYear = profitAndLoss(books, { from: yearStart, to: asOf }).netIncome;
  const assets = group("asset", 1);
  const liabilities = group("liability", -1);
  const equity = [
    ...group("equity", -1),
    { id: "earlier", name: "Profit from earlier years", amount: earlier },
    { id: "thisYear", name: "Profit this year", amount: thisYear },
  ].filter((r) => r.amount !== 0);
  const total = (rows: { amount: number }[]) => sumMoney(rows.map((r) => r.amount));
  return { asOf: dayString(asOf), assets, liabilities, equity, totalAssets: total(assets), totalLiabilities: total(liabilities), totalEquity: total(equity) };
}

/** The period to compare with: the one just before, or the same one a year earlier. Whole months are compared with whole months. */
export function comparisonPeriod({ from, to }: Period, compare: "previous" | "year"): Period {
  const endsMonth = addDays(to, 1).getUTCDate() === 1;
  const wholeMonths = from.getUTCDate() === 1 && endsMonth;
  const monthEnd = (d: Date) => addDays(addMonths(monthStart(d), 1), -1);
  const back = (months: number): Period => {
    const end = addMonths(to, -months);
    return { from: addMonths(from, -months), to: endsMonth ? monthEnd(end) : end };
  };
  if (compare === "year") return back(12);
  if (wholeMonths) return back((to.getUTCFullYear() - from.getUTCFullYear()) * 12 + to.getUTCMonth() - from.getUTCMonth() + 1);
  const length = daysBetween(from, to) + 1;
  return { from: addDays(from, -length), to: addDays(from, -1) };
}
