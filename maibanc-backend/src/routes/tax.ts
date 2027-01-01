import { Router, type Request } from "express";
import { z } from "zod";
import { prisma } from "../db/client";
import { audit, categoryName } from "../middleware/audit";
import { sendCsv } from "../services/csv";
import { today, yearOf } from "../services/dates";
import { basisOf } from "../services/invoices";
import { LINE_KEYS, lineName, scheduleC, scheduleCRows, type LineKey } from "../services/scheduleC";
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
taxRouter.get("/summary", async (req, res) => {
  const year = Number(req.query.year ?? new Date().getFullYear());

  const tagged = await prisma.transaction.findMany({
    where: {
      account: { workspaceId: req.workspaceId },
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
    businessEntries(await loadLedger(req.workspaceId, { from: gte, to: new Date(lt.getTime() - 1) }))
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
taxRouter.get("/export.csv", async (req, res) => {
  const year = Number(req.query.year ?? new Date().getFullYear());

  const transactions = await prisma.transaction.findMany({
    where: {
      account: { workspaceId: req.workspaceId },
      taxCategory: { not: null },
      date: yearRange(year),
    },
    orderBy: [{ date: "asc" }, { id: "asc" }],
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

/** What Schedule C is asked for: ?year=&basis=cash|accrual&car=mileage|actual. Null if it makes no sense. */
async function scheduleCOptions(req: Request) {
  const year = yearOf(req);
  const basis = await basisOf(req.workspaceId, req.query.basis);
  const car = z.enum(["mileage", "actual"]).optional().safeParse(req.query.car);
  return year && basis && car.success ? { year, basis, car: car.data, isBusinessWorkspace: req.isBusinessWorkspace, today: today(req) } : null;
}
const BAD_OPTIONS = "Choose a year, and cash or accrual.";

/**
 * GET /api/tax/schedule-c?year=2026&basis=cash&car=mileage
 * The year's business income and costs on the lines of Schedule C. An estimate
 * to go over with a tax professional, not a return.
 */
taxRouter.get("/schedule-c", async (req, res) => {
  const options = await scheduleCOptions(req);
  if (!options) {
    res.status(400).json({ error: BAD_OPTIONS });
    return;
  }
  res.json(await scheduleC(req.workspaceId, options));
});

/** GET /api/tax/schedule-c.csv — the same, as a spreadsheet. */
taxRouter.get("/schedule-c.csv", async (req, res) => {
  const options = await scheduleCOptions(req);
  if (!options) {
    res.status(400).json({ error: BAD_OPTIONS });
    return;
  }
  sendCsv(res, `maibanc-schedule-c-${options.year}.csv`, scheduleCRows(await scheduleC(req.workspaceId, options)));
});

const lineSchema = z.object({
  category: z.string().min(1).max(200),
  kind: z.enum(["income", "expense"]),
  line: z.string().nullable(),
});

/** PUT /api/tax/lines — Body: { category, kind, line | null }. Chooses a category's line; null goes back to the suggestion. */
taxRouter.put("/lines", async (req, res) => {
  const parsed = lineSchema.safeParse(req.body);
  if (!parsed.success || (parsed.data.line !== null && !LINE_KEYS[parsed.data.kind].includes(parsed.data.line as LineKey))) {
    res.status(400).json({ error: "Choose one of the listed lines." });
    return;
  }
  const { category, kind, line } = parsed.data;
  const key = { workspaceId: req.workspaceId, kind, category };
  if (line) {
    await prisma.categoryTaxLine.upsert({ where: { workspaceId_kind_category: key }, create: { ...key, line }, update: { line } });
  } else await prisma.categoryTaxLine.deleteMany({ where: key });
  audit(res, `Tax line of ${categoryName(category)} (${kind}): ${line ? lineName(line as LineKey) : "suggested"}`);
  res.status(204).send();
});
