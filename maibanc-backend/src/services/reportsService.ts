import { prisma } from "../db/client";
import { businessEntries, loadLedger, monthlyTotals, sumAmounts, totals, totalsByCategory } from "./ledger";
import { addMoney, round2, sumMoney } from "./money";
import { estimateAnnualTax } from "./taxConstants";

export type ReportFilter = { from?: Date; to?: Date; accountIds?: string[] };

function accountScope(workspaceId: string, filter: ReportFilter) {
  return {
    item: { workspaceId },
    ...(filter.accountIds && filter.accountIds.length > 0 ? { id: { in: filter.accountIds } } : {}),
  };
}

function dateScope(filter: ReportFilter) {
  if (!filter.from && !filter.to) return {};
  return {
    date: {
      ...(filter.from ? { gte: filter.from } : {}),
      ...(filter.to ? { lte: filter.to } : {}),
    },
  };
}

function monthsBetween(from?: Date, to?: Date): number {
  if (!from || !to) return 12;
  const months = (to.getUTCFullYear() - from.getUTCFullYear()) * 12 + (to.getUTCMonth() - from.getUTCMonth()) + 1;
  return Math.max(1, months);
}

/** Cash Flow: income vs. expenses per month over the range. Transfers are reported separately, never as either. */
export async function cashFlowReport(workspaceId: string, filter: ReportFilter) {
  const entries = await loadLedger(workspaceId, filter);
  const { income, expenses, net } = totals(entries);
  return {
    monthly: monthlyTotals(entries),
    totalIncome: income,
    totalExpenses: expenses,
    netCashFlow: net,
    transfersExcluded: entries.filter((e) => e.kind === "transfer").length,
  };
}

/** Income & Expense by Category: itemized totals, income and expense kept separate. */
export async function incomeExpenseReport(workspaceId: string, filter: ReportFilter) {
  const entries = await loadLedger(workspaceId, filter);
  const itemize = (kind: "spend" | "income", sign: 1 | -1) =>
    totalsByCategory(entries.filter((e) => e.kind === kind))
      .map(({ category, amount }) => ({ category, total: sign * amount || 0 }))
      .sort((a, b) => b.total - a.total);
  const { income, expenses } = totals(entries);
  return {
    expenses: itemize("spend", 1),
    income: itemize("income", -1),
    totalExpenses: expenses,
    totalIncome: income,
  };
}

/** Spending by Category, net of refunds. Percentages are of the categories with net spending. */
export async function spendingByCategoryReport(workspaceId: string, filter: ReportFilter) {
  const spend = (await loadLedger(workspaceId, filter)).filter((e) => e.kind === "spend");
  const categories = totalsByCategory(spend);
  const positive = sumAmounts(categories.filter((c) => c.amount > 0));
  return {
    categories: categories
      .map((c) => ({ ...c, percent: c.amount > 0 ? Math.round((c.amount / positive) * 1000) / 10 : 0 }))
      .sort((a, b) => b.amount - a.amount),
    total: sumAmounts(spend),
  };
}

/**
 * Balance Sheet: current balances of the selected accounts, grouped into
 * assets/liabilities. Always "as of now" — the data model only keeps
 * historical balances via daily snapshots (see Net Worth), not a fully
 * reconstructable point-in-time balance sheet for an arbitrary past date.
 */
export async function balanceSheetReport(workspaceId: string, filter: ReportFilter) {
  const accounts = await prisma.account.findMany({
    where: accountScope(workspaceId, filter),
    select: { id: true, name: true, nickname: true, type: true, subtype: true, currentBalance: true },
  });

  const assets = accounts.filter((a) => ["depository", "investment"].includes(a.type));
  const liabilities = accounts.filter((a) => ["credit", "loan"].includes(a.type));
  const sum = (list: typeof accounts) => sumMoney(list.map((a) => a.currentBalance));

  return {
    asOf: new Date().toISOString().slice(0, 10),
    assets: assets.map((a) => ({ id: a.id, name: a.nickname ?? a.name, subtype: a.subtype, balance: a.currentBalance ?? 0 })),
    liabilities: liabilities.map((a) => ({ id: a.id, name: a.nickname ?? a.name, subtype: a.subtype, balance: a.currentBalance ?? 0 })),
    totalAssets: sum(assets),
    totalLiabilities: sum(liabilities),
    netWorth: round2(sum(assets) - sum(liabilities)),
  };
}

/** Transaction Detail: the raw filtered ledger, newest first. */
export async function transactionDetailReport(workspaceId: string, filter: ReportFilter) {
  const transactions = await prisma.transaction.findMany({
    where: { account: accountScope(workspaceId, filter), ...dateScope(filter) },
    orderBy: [{ date: "desc" }, { id: "desc" }],
    take: 1000,
    include: { account: { select: { id: true, name: true, nickname: true } } },
  });

  return {
    transactions: transactions.map((t) => ({
      id: t.id,
      date: t.date,
      account: t.account.nickname ?? t.account.name,
      name: t.name,
      category: t.userCategory ?? t.category,
      taxCategory: t.taxCategory,
      amount: t.amount,
    })),
    count: transactions.length,
  };
}

/** Tax Summary: totals by tax category over an arbitrary range, same categories used for the tax export CSV. */
export async function taxSummaryReport(workspaceId: string, filter: ReportFilter) {
  const tagged = await prisma.transaction.findMany({
    where: { account: accountScope(workspaceId, filter), taxCategory: { not: null }, ...dateScope(filter) },
    select: { taxCategory: true, amount: true },
  });

  const byCategory = new Map<string, { total: number; count: number }>();
  for (const t of tagged) {
    const key = t.taxCategory!;
    const entry = byCategory.get(key) ?? { total: 0, count: 0 };
    entry.total = addMoney(entry.total, t.amount);
    entry.count += 1;
    byCategory.set(key, entry);
  }

  const summary = Array.from(byCategory.entries())
    .map(([taxCategory, { total, count }]) => ({ taxCategory, total: round2(total), count }))
    .sort((a, b) => b.total - a.total);

  const business = totals(businessEntries(await loadLedger(workspaceId, filter)));
  const annualizedNet = (business.net / monthsBetween(filter.from, filter.to)) * 12;

  return {
    summary,
    businessIncome: business.income,
    businessExpenses: business.expenses,
    estimatedTax: estimateAnnualTax(annualizedNet),
  };
}

/** Business P&L: income vs. expenses for business-attributed accounts over an arbitrary range. */
export async function businessPnlReport(workspaceId: string, filter: ReportFilter) {
  const entries = await loadLedger(workspaceId, { ...filter, businessOnly: true });
  const { income, expenses, net } = totals(entries);
  return {
    monthly: monthlyTotals(entries),
    totalIncome: income,
    totalExpenses: expenses,
    netIncome: net,
    transfersExcluded: entries.filter((e) => e.kind === "transfer").length,
    estimatedTax: estimateAnnualTax((net / monthsBetween(filter.from, filter.to)) * 12),
  };
}

/** Budget vs. Actual: each budget's cap against effective spend for the selected range. */
export async function budgetVsActualReport(workspaceId: string, filter: ReportFilter) {
  const [budgets, rows] = await Promise.all([
    prisma.budget.findMany({ where: { workspaceId } }),
    loadLedger(workspaceId, filter),
  ]);

  const spentByCategory = new Map(
    totalsByCategory(rows.filter((r) => r.kind === "spend")).map((c) => [c.category, c.amount])
  );

  const items = budgets.map((b) => {
    const actual = spentByCategory.get(b.category) ?? 0;
    return {
      category: b.category,
      budget: b.amount,
      actual,
      difference: round2(b.amount - actual),
      overBudget: actual > b.amount,
    };
  });

  return { items };
}

export const REPORT_TYPES = [
  "cash-flow",
  "income-expense",
  "spending-by-category",
  "balance-sheet",
  "transaction-detail",
  "tax-summary",
  "business-pnl",
  "budget-vs-actual",
] as const;
export type ReportType = (typeof REPORT_TYPES)[number];

export async function runReport(type: ReportType, workspaceId: string, filter: ReportFilter) {
  switch (type) {
    case "cash-flow":
      return cashFlowReport(workspaceId, filter);
    case "income-expense":
      return incomeExpenseReport(workspaceId, filter);
    case "spending-by-category":
      return spendingByCategoryReport(workspaceId, filter);
    case "balance-sheet":
      return balanceSheetReport(workspaceId, filter);
    case "transaction-detail":
      return transactionDetailReport(workspaceId, filter);
    case "tax-summary":
      return taxSummaryReport(workspaceId, filter);
    case "business-pnl":
      return businessPnlReport(workspaceId, filter);
    case "budget-vs-actual":
      return budgetVsActualReport(workspaceId, filter);
  }
}
