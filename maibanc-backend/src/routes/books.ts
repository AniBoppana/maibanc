import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { categoryName } from "../middleware/audit";
import { balanceSheet, comparisonPeriod, loadBooks, profitAndLoss, type Books } from "../services/books";
import { sendCsv } from "../services/csv";
import { dayInput, dayString, today } from "../services/dates";
import { basisOf } from "../services/invoices";
import { moneyOwed } from "../services/owed";

/** What the workspace owes and is owed, and its financial statements. */
export const booksRouter = Router();

const BAD_DATES = "Check the dates, and choose cash or accrual.";

/** GET /api/books/owed?asOf=YYYY-MM-DD — unpaid invoices and bills, by how late they are. */
booksRouter.get("/owed", async (req, res) => {
  const now = today(req);
  const asOf = dayInput.optional().safeParse(req.query.asOf);
  if (!asOf.success) {
    res.status(400).json({ error: BAD_DATES });
    return;
  }
  res.json(await moneyOwed(req.workspaceId, asOf.data ?? now, now));
});

/**
 * The books a statement asks for: ?basis=cash|accrual and, in a Personal
 * workspace, ?scope=business (the default: business accounts, and anything
 * tagged Business) or all.
 */
async function openBooks(req: Request) {
  const basis = await basisOf(req.workspaceId, req.query.basis);
  const asked = z.enum(["all", "business"]).default("business").safeParse(req.query.scope);
  if (!basis || !asked.success) return null;
  const scope = req.isBusinessWorkspace ? ("all" as const) : asked.data;
  return { basis, scope, books: await loadBooks(req.workspaceId, { basis, scope, today: today(req) }) };
}

const periodSchema = z
  .object({ from: dayInput, to: dayInput, compare: z.enum(["none", "previous", "year"]).default("none") })
  .refine((p) => p.from <= p.to);

async function profitLossFor(req: Request) {
  const parsed = periodSchema.safeParse(req.query);
  const opened = parsed.success ? await openBooks(req) : null;
  if (!parsed.success || !opened) return null;
  const { compare, ...period } = parsed.data;
  const other = compare === "none" ? null : comparisonPeriod(period, compare);
  const describe = (p: { from: Date; to: Date }) => ({ from: dayString(p.from), to: dayString(p.to), ...profitAndLoss(opened.books, p) });
  return {
    basis: opened.basis, scope: opened.scope,
    period: describe(period), comparison: other && describe(other),
    possibleDuplicates: opened.books.possibleDuplicates,
  };
}

const refuse = (res: Response) => res.status(400).json({ error: BAD_DATES });

/** GET /api/books/profit-loss?from=&to=&basis=&compare=none|previous|year&scope= */
booksRouter.get("/profit-loss", async (req, res) => {
  const report = await profitLossFor(req);
  if (!report) refuse(res);
  else res.json(report);
});

/** Two lists of named amounts side by side, in the order of the first. */
function sideBySide<T extends { amount: number }>(now: T[], then: T[] | undefined, key: (r: T) => string) {
  const earlier = new Map(then?.map((r) => [key(r), r]));
  const rows = now.map((r) => {
    const match = earlier.get(key(r));
    earlier.delete(key(r));
    return { row: r, now: r.amount, then: match?.amount ?? 0 };
  });
  return [...rows, ...Array.from(earlier.values(), (r) => ({ row: r, now: 0, then: r.amount }))];
}

/** GET /api/books/profit-loss.csv — the same, as a spreadsheet. */
booksRouter.get("/profit-loss.csv", async (req, res) => {
  const report = await profitLossFor(req);
  if (!report) {
    refuse(res);
    return;
  }
  const { period, comparison } = report;
  const pair = (now: number, then: number | undefined) => (comparison ? [now, then ?? 0] : [now]);
  const list = (section: string, kind: "income" | "expenses") =>
    sideBySide(period[kind], comparison?.[kind], (r) => r.category).map((r) => [section, categoryName(r.row.category), ...pair(r.now, r.then)]);
  sendCsv(res, `maibanc-profit-and-loss-${period.from}-to-${period.to}.csv`, [
    [`Profit and loss, ${report.basis} basis`],
    ["Section", "Category", `${period.from} to ${period.to}`, ...(comparison ? [`${comparison.from} to ${comparison.to}`] : [])],
    ...list("Income", "income"),
    ["Income", "Total income", ...pair(period.totalIncome, comparison?.totalIncome)],
    ...list("Expenses", "expenses"),
    ["Expenses", "Total expenses", ...pair(period.totalExpenses, comparison?.totalExpenses)],
    ["Net", "Net income", ...pair(period.netIncome, comparison?.netIncome)],
  ]);
});

async function balanceSheetFor(req: Request) {
  const parsed = z.object({ asOf: dayInput.optional(), compareTo: dayInput.optional() }).safeParse(req.query);
  const opened = parsed.success ? await openBooks(req) : null;
  if (!parsed.success || !opened) return null;
  const { asOf = today(req), compareTo } = parsed.data;
  return {
    basis: opened.basis, scope: opened.scope,
    sheet: balanceSheet(opened.books, asOf), comparison: compareTo ? balanceSheet(opened.books, compareTo) : null,
    possibleDuplicates: opened.books.possibleDuplicates,
  };
}

/** GET /api/books/balance-sheet?asOf=&basis=&compareTo=&scope= */
booksRouter.get("/balance-sheet", async (req, res) => {
  const report = await balanceSheetFor(req);
  if (!report) refuse(res);
  else res.json(report);
});

/** GET /api/books/balance-sheet.csv — the same, as a spreadsheet. */
booksRouter.get("/balance-sheet.csv", async (req, res) => {
  const report = await balanceSheetFor(req);
  if (!report) {
    refuse(res);
    return;
  }
  const { sheet, comparison } = report;
  const pair = (now: number, then: number | undefined) => (comparison ? [now, then ?? 0] : [now]);
  const list = (section: string, kind: "assets" | "liabilities" | "equity") =>
    sideBySide(sheet[kind], comparison?.[kind], (r) => r.id).map((r) => [section, r.row.name, ...pair(r.now, r.then)]);
  sendCsv(res, `maibanc-balance-sheet-${sheet.asOf}.csv`, [
    [`Balance sheet, ${report.basis} basis`],
    ["Section", "Name", sheet.asOf, ...(comparison ? [comparison.asOf] : [])],
    ...list("Assets", "assets"),
    ["Assets", "Total assets", ...pair(sheet.totalAssets, comparison?.totalAssets)],
    ...list("Liabilities", "liabilities"),
    ["Liabilities", "Total liabilities", ...pair(sheet.totalLiabilities, comparison?.totalLiabilities)],
    ...list("Equity", "equity"),
    ["Equity", "Total equity", ...pair(sheet.totalEquity, comparison?.totalEquity)],
  ]);
});

const accountName = (books: Books, id: string) => {
  const { name, group } = books.chart.get(id)!;
  return group === "income" || group === "expense" ? `${group === "income" ? "Income" : "Expense"}: ${categoryName(name)}` : name;
};

/** GET /api/books/journal.csv?from=&to=&basis=&scope= — every double entry behind the statements, for an accountant. */
booksRouter.get("/journal.csv", async (req, res) => {
  const parsed = periodSchema.safeParse(req.query);
  const opened = parsed.success ? await openBooks(req) : null;
  if (!parsed.success || !opened) {
    refuse(res);
    return;
  }
  const { from, to } = parsed.data;
  const entries = opened.books.entries.filter((e) => e.date >= from && dayString(e.date) <= dayString(to));
  sendCsv(res, `maibanc-journal-${dayString(from)}-to-${dayString(to)}.csv`, [
    ["Entry", "Date", "Description", "Account", "Debit", "Credit"],
    ...entries.flatMap((e, i) =>
      e.lines.map((l) => [i + 1, dayString(e.date), e.memo, accountName(opened.books, l.account), l.amount > 0 ? l.amount : null, l.amount < 0 ? -l.amount : null])
    ),
  ]);
});
