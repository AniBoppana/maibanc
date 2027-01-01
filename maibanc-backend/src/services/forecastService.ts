import { prisma } from "../db/client";
import { budgetsWithStatus } from "./budgets";
import { getEffectiveCategoryAmounts } from "./effectiveCategories";
import { dueAfter, leftToPay, type Frequency } from "./bills";
import { addDays, addMonths, daysBetween, dayString, monthStart, toDay } from "./dates";
import { paidSoFar } from "./invoices";
import { loadLedger, sumAmounts, totals as ledgerTotals, type LedgerEntry } from "./ledger";
import { addMoney, round2, sumMoney } from "./money";

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Average monthly spend per category over the trailing `months` months.
 * Plaid convention: positive amount = money out. Respects manual category
 * overrides and split transactions (see effectiveCategories.ts).
 */
export async function getCategoryAverages(workspaceId: string, months = 3) {
  const since = new Date();
  since.setMonth(since.getMonth() - months);

  const amounts = await getEffectiveCategoryAmounts(workspaceId, { gte: since });

  const totals = new Map<string, number>();
  for (const a of amounts) {
    totals.set(a.category, addMoney(totals.get(a.category) ?? 0, a.amount));
  }

  return Array.from(totals.entries())
    .filter(([, total]) => total > 0)
    .map(([category, total]) => ({
      category,
      monthlyAverage: round2(total / months),
    }))
    .sort((a, b) => b.monthlyAverage - a.monthlyAverage);
}

/**
 * Detects recurring charges (subscriptions, rent, bills) by grouping on
 * merchant + rounded amount and checking for roughly monthly intervals.
 */
export async function detectRecurring(workspaceId: string, today = toDay(dayString(new Date()))) {
  const since = addMonths(today, -4);

  // Split parts are merged back: a recurring charge recurs as one amount.
  const byTransaction = new Map<string, { amount: number; date: Date; name: string; category: string }>();
  for (const e of await loadLedger(workspaceId, { from: since, to: today })) {
    if (e.kind !== "spend") continue;
    const seen = byTransaction.get(e.transactionId);
    if (seen) seen.amount = addMoney(seen.amount, e.amount);
    else byTransaction.set(e.transactionId, { amount: e.amount, date: e.date, name: e.name, category: e.category });
  }
  const transactions = Array.from(byTransaction.values()).filter((t) => t.amount > 0);

  const groups = new Map<string, typeof transactions>();
  for (const t of transactions) {
    const key = `${t.name}__${Math.round(t.amount)}`;
    groups.set(key, [...(groups.get(key) ?? []), t]);
  }

  const recurring = [];
  for (const [, txns] of groups) {
    if (txns.length < 2) continue;

    const intervals: number[] = [];
    for (let i = 1; i < txns.length; i++) {
      intervals.push((txns[i].date.getTime() - txns[i - 1].date.getTime()) / DAY_MS);
    }
    const avgInterval = intervals.reduce((a: number, b: number) => a + b, 0) / intervals.length;

    if (avgInterval >= 25 && avgInterval <= 35) {
      const last = txns[txns.length - 1];
      recurring.push({
        merchant: last.name,
        category: last.category,
        averageAmount: round2(sumMoney(txns.map((t) => t.amount)) / txns.length),
        occurrences: txns.length,
        lastSeen: last.date,
        // The same day next month. Adding the average gap instead drifts, and can land twice in one month.
        nextExpected: addMonths(last.date, 1),
      });
    }
  }

  return recurring.sort((a, b) => b.averageAmount - a.averageAmount);
}

/**
 * What usually still happens between now and month-end: the average, over up to
 * three past months, of what fell after this day of the month. Rent paid on the
 * 1st is then not expected again on the 2nd. Returns null without a full past month.
 */
async function usualRestOfMonth(workspaceId: string, today: Date) {
  const thisMonth = monthStart(today);
  const entries = await loadLedger(workspaceId, { from: addMonths(thisMonth, -3), to: today });
  const first = entries[0]?.date;
  // A month counts if activity was already being recorded in its first week.
  const months = [1, 2, 3].map((n) => addMonths(thisMonth, -n)).filter((start) => first && first <= addDays(start, 6));
  const oldest = months[months.length - 1];
  const later = entries.filter((e) => oldest && e.date >= oldest && e.date < thisMonth && e.date.getUTCDate() > today.getUTCDate());
  return {
    thisMonth: entries.filter((e) => e.date >= thisMonth),
    average: months.length === 0 ? null : (select: (e: LedgerEntry) => boolean) =>
      daysLeftInMonth(today) === 0 ? 0 : sumAmounts(later.filter(select)) / months.length,
  };
}

const daysLeftInMonth = (today: Date) => daysBetween(today, addMonths(monthStart(today), 1)) - 1;

/**
 * Compares month-to-date spend against each budget, including what rolled over
 * into it, and projects where you'll land by month-end: spent so far, plus what
 * usually follows. Without past months, the current daily pace is used.
 */
export async function getBudgetPacing(workspaceId: string, today = toDay(dayString(new Date()))) {
  const budgets = await budgetsWithStatus(workspaceId, today);
  if (budgets.length === 0) return [];
  const { average } = await usualRestOfMonth(workspaceId, today);

  return budgets.map((budget) => {
    const rest = average
      ? Math.max(0, average((e) => e.kind === "spend" && e.category === budget.category))
      : (budget.spentSoFar / today.getUTCDate()) * daysLeftInMonth(today);
    const projected = round2(budget.spentSoFar + rest);
    // Overspending carried in can leave nothing at all to spend.
    const pctOfBudget = budget.available > 0 ? Math.round((projected / budget.available) * 100) : projected > 0 ? 999 : 0;

    return {
      category: budget.category,
      budget: budget.amount,
      available: budget.available,
      spentSoFar: budget.spentSoFar,
      projectedMonthEnd: projected,
      projectedPctOfBudget: pctOfBudget,
      onTrack: projected <= Math.max(0, budget.available),
    };
  });
}

/** Projects the end-of-month balance of bank accounts from today's balance and what usually still comes in and goes out. */
export async function getBalanceProjection(workspaceId: string, today = toDay(dayString(new Date()))) {
  const accounts = await prisma.account.findMany({
    where: { workspaceId, type: { in: ["depository"] } },
    select: { currentBalance: true },
  });
  const currentBalance = sumMoney(accounts.map((a) => a.currentBalance));
  const daysRemaining = daysLeftInMonth(today);

  const { thisMonth, average } = await usualRestOfMonth(workspaceId, today);
  const soFar = ledgerTotals(thisMonth);
  const atThisPace = (amount: number) => (amount / today.getUTCDate()) * daysRemaining;
  const spend = round2(average ? average((e) => e.kind === "spend") : atThisPace(soFar.expenses));
  const income = round2(average ? -average((e) => e.kind === "income") || 0 : atThisPace(soFar.income));

  return {
    currentBalance,
    daysRemainingInMonth: daysRemaining,
    projectedRemainingSpend: spend,
    projectedRemainingIncome: income,
    projectedEndOfMonthBalance: round2(currentBalance - spend + income),
  };
}

export type CalendarItem = { date: string; name: string; amount: number; kind: "bill" | "invoice" | "recurring"; status: "paid" | "overdue" | "expected"; invoiceId?: string };

// A charge not seen for this long has probably been cancelled.
const RECURRING_STALE_DAYS = 45;

/**
 * Bills, unpaid invoices and expected recurring charges that fall within `from` to `to`. A charge
 * that is also a bill shows once, as the bill. Recurring charges are only ever
 * predicted from today on: what already happened is in the transactions.
 */
export async function getCalendarItems(workspaceId: string, from: Date, to: Date, today: Date): Promise<CalendarItem[]> {
  const [bills, recurring, invoices] = await Promise.all([
    prisma.bill.findMany({ where: { workspaceId }, include: { payments: { where: { dueDate: { gte: from, lte: to }, paidOn: { not: null } } }, parts: true } }),
    detectRecurring(workspaceId, today),
    prisma.invoice.findMany({
      where: { workspaceId, kind: "invoice", status: "sent", dueDate: { gte: from, lte: to } },
      include: { contact: { select: { name: true } }, payments: { select: { amount: true } } },
    }),
  ]);

  const items: CalendarItem[] = [];
  for (const bill of bills) {
    for (const p of bill.payments) {
      const earlier = bill.parts.filter((x) => x.dueDate.getTime() === p.dueDate.getTime()).map((x) => x.amount);
      items.push({ date: dayString(p.dueDate), name: bill.name, amount: sumMoney([p.amount, ...earlier]), kind: "bill", status: "paid" });
    }
    for (let due = bill.nextDue; due && due <= to; due = dueAfter(bill.frequency as Frequency, bill.firstDue, due)) {
      if (due >= from) items.push({ date: dayString(due), name: bill.name, amount: due === bill.nextDue ? leftToPay(bill) : bill.amount, kind: "bill", status: due < today ? "overdue" : "expected" });
    }
  }

  for (const invoice of invoices) {
    const amount = round2(invoice.total - paidSoFar(invoice));
    if (amount > 0) {
      items.push({ date: dayString(invoice.dueDate), name: `${invoice.contact.name}, ${invoice.number}`, amount, kind: "invoice", status: invoice.dueDate < today ? "overdue" : "expected", invoiceId: invoice.id });
    }
  }

  const billed = new Set(bills.map((b) => b.name.toLowerCase()));
  for (const r of recurring) {
    if (billed.has(r.merchant.toLowerCase()) || daysBetween(r.lastSeen, today) > RECURRING_STALE_DAYS) continue;
    for (let n = 1, due = r.nextExpected; due <= to; due = addMonths(r.lastSeen, ++n)) {
      if (due >= from && due >= today) items.push({ date: dayString(due), name: r.merchant, amount: r.averageAmount, kind: "recurring", status: "expected" });
    }
  }
  return items.sort((a, b) => a.date.localeCompare(b.date) || a.kind.localeCompare(b.kind) || b.amount - a.amount);
}

/**
 * Groups transactions by calendar month and sums by category.
 * Returns the last `months` months for the month-over-month chart.
 */
export async function getMonthlySummary(workspaceId: string, months = 6) {
  const since = new Date();
  since.setMonth(since.getMonth() - months);

  const amounts = await getEffectiveCategoryAmounts(workspaceId, { gte: since });

  const byMonth = new Map<string, Record<string, number>>();
  for (const a of amounts) {
    const month = a.date.toISOString().slice(0, 7); // "YYYY-MM"
    if (!byMonth.has(month)) byMonth.set(month, {});
    const entry = byMonth.get(month)!;
    entry[a.category] = addMoney(entry[a.category] ?? 0, a.amount);
  }

  return Array.from(byMonth.entries()).map(([month, categories]) => ({ month, categories }));
}
