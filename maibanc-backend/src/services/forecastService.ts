import { prisma } from "../db/client";
import { getEffectiveCategoryAmounts } from "./effectiveCategories";
import { loadLedger, totals as ledgerTotals } from "./ledger";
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
export async function detectRecurring(workspaceId: string, months = 4) {
  const since = new Date();
  since.setMonth(since.getMonth() - months);

  // Split parts are merged back: a recurring charge recurs as one amount.
  const byTransaction = new Map<string, { amount: number; date: Date; name: string; category: string }>();
  for (const e of await loadLedger(workspaceId, { from: since })) {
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
        nextExpected: new Date(last.date.getTime() + avgInterval * DAY_MS),
      });
    }
  }

  return recurring.sort((a, b) => b.averageAmount - a.averageAmount);
}

/**
 * Compares month-to-date spend against each budget and projects
 * where you'll land by month-end at the current daily pace.
 */
export async function getBudgetPacing(workspaceId: string) {
  const now = new Date();
  const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
  const daysInMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  const dayOfMonth = now.getDate();

  const [budgets, amounts] = await Promise.all([
    prisma.budget.findMany({ where: { workspaceId } }),
    getEffectiveCategoryAmounts(workspaceId, { gte: startOfMonth }),
  ]);

  const spentByCategory = new Map<string, number>();
  for (const a of amounts) {
    spentByCategory.set(a.category, addMoney(spentByCategory.get(a.category) ?? 0, a.amount));
  }

  return budgets.map((budget: { category: string; amount: number }) => {
    const spentSoFar = spentByCategory.get(budget.category) ?? 0;
    const projected = round2((spentSoFar / dayOfMonth) * daysInMonth);
    const pctOfBudget = budget.amount > 0 ? Math.round((projected / budget.amount) * 100) : 0;

    return {
      category: budget.category,
      budget: budget.amount,
      spentSoFar: round2(spentSoFar),
      projectedMonthEnd: projected,
      projectedPctOfBudget: pctOfBudget,
      onTrack: projected <= budget.amount,
    };
  });
}

/**
 * Projects end-of-month balance using current balances and a linear
 * daily spend/income rate based on month-to-date activity.
 */
export async function getBalanceProjection(workspaceId: string) {
  const accounts = await prisma.account.findMany({
    where: { item: { workspaceId }, type: { in: ["depository"] } },
    select: { currentBalance: true },
  });

  const currentBalance = sumMoney(accounts.map((a) => a.currentBalance));

  const now = new Date();
  const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
  const daysInMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  const dayOfMonth = now.getDate();
  const daysRemaining = daysInMonth - dayOfMonth;

  const month = ledgerTotals(await loadLedger(workspaceId, { from: startOfMonth }));
  const dailySpend = month.expenses / dayOfMonth;
  const dailyIncome = month.income / dayOfMonth;

  const projectedEndOfMonthBalance =
    currentBalance - dailySpend * daysRemaining + dailyIncome * daysRemaining;

  return {
    currentBalance,
    daysRemainingInMonth: daysRemaining,
    projectedRemainingSpend: round2(dailySpend * daysRemaining),
    projectedRemainingIncome: round2(dailyIncome * daysRemaining),
    projectedEndOfMonthBalance: round2(projectedEndOfMonthBalance),
  };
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
