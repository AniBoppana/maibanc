import { Router } from "express";
import { prisma } from "../db/client";
import { requireAuth } from "../middleware/auth";
import { businessEntries, loadLedger, totals } from "../services/ledger";
import { addMoney, round2 } from "../services/money";
import { estimateAnnualTax } from "../services/taxConstants";

export const taxRouter = Router();

function yearRange(year: number) {
  return { gte: new Date(Date.UTC(year, 0, 1)), lt: new Date(Date.UTC(year + 1, 0, 1)) };
}

/**
 * GET /api/tax/summary?year=2026
 * Year-to-date totals grouped by tax category, plus an estimated-tax
 * projection (federal + CA) based on this year's business income minus
 * expenses, annualized to a full year.
 */
taxRouter.get("/summary", requireAuth, async (req, res) => {
  const year = Number(req.query.year ?? new Date().getFullYear());

  const tagged = await prisma.transaction.findMany({
    where: {
      account: { item: { userId: req.userId! } },
      taxCategory: { not: null },
      date: yearRange(year),
    },
    select: { taxCategory: true, amount: true, date: true },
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
    .map(([taxCategory, { total, count }]) => ({
      taxCategory,
      total: round2(total),
      count,
    }))
    .sort((a, b) => b.total - a.total);

  const now = new Date();
  const dayOfYear = Math.floor((now.getTime() - Date.UTC(year, 0, 1)) / 86_400_000) + 1;
  // Income minus expenses for the business: its accounts, plus anything tagged BUSINESS elsewhere.
  const { gte, lt } = yearRange(year);
  const business = totals(
    businessEntries(await loadLedger(req.userId!, { from: gte, to: new Date(lt.getTime() - 1) }))
  );
  const annualizedNet = year === now.getFullYear() ? (business.net / dayOfYear) * 365 : business.net;

  res.json({
    year,
    summary,
    businessIncome: business.income,
    businessExpenses: business.expenses,
    estimatedTax: estimateAnnualTax(annualizedNet),
  });
});

/**
 * GET /api/tax/export.csv?year=2026
 * CSV of every tax-tagged transaction for the year, for a CPA.
 */
taxRouter.get("/export.csv", requireAuth, async (req, res) => {
  const year = Number(req.query.year ?? new Date().getFullYear());

  const transactions = await prisma.transaction.findMany({
    where: {
      account: { item: { userId: req.userId! } },
      taxCategory: { not: null },
      date: yearRange(year),
    },
    orderBy: { date: "asc" },
    include: { account: { select: { name: true } } },
  });

  const header = ["Date", "Account", "Description", "Category", "Tax Category", "Amount"];
  const rows = transactions.map((t) =>
    [
      t.date.toISOString().slice(0, 10),
      t.account.name,
      t.name,
      t.category ?? "",
      t.taxCategory ?? "",
      t.amount.toFixed(2),
    ]
      .map((field) => `"${String(field).replace(/"/g, '""')}"`)
      .join(",")
  );
  const csv = [header.join(","), ...rows].join("\n");

  res.setHeader("Content-Type", "text/csv");
  res.setHeader("Content-Disposition", `attachment; filename="maibanc-tax-${year}.csv"`);
  res.send(csv);
});
