import { Router, type Request } from "express";
import { z } from "zod";
import { prisma } from "../db/client";
import { audit, categoryName, dollars } from "../middleware/audit";
import { ruleMatcher } from "../services/categoryRules";
import { decrypt } from "../services/encryption";
import { syncAllItemsForWorkspace } from "../services/transactionSync";
import { dayInput, readableDay } from "../services/dates";
import { addTransaction, changeTransaction, isManual } from "../services/manualTransactions";
import { moneyInput, sumMoney, toCents } from "../services/money";
import { KINDS } from "../services/ledger";
import { allTags, normalizeTags, renameTag, tagsInput } from "../services/tags";
import { getMonthlySummary } from "../services/forecastService";
import { getAllKnownCategories } from "../services/effectiveCategories";

export const transactionsRouter = Router();

/** The transaction in the URL, if it is in this workspace. */
const findOwn = (req: Request<{ id: string }>) =>
  prisma.transaction.findFirst({ where: { id: req.params.id, account: { workspaceId: req.workspaceId } } });

/** How the audit log refers to a transaction. */
const label = (t: { name: string; amount: number; date: Date }) =>
  `"${t.name}" (${dollars(t.amount)}, ${readableDay(t.date)})`;

const listQuerySchema = z.object({
  category: z.string().optional(),
  from: z.string().optional(),
  to: z.string().optional(),
  search: z.string().optional(),
  tag: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
  cursor: z.string().optional(),
});

/**
 * GET /api/transactions
 * Lists the workspace's transactions, newest first.
 * Supports filtering by category, tag, date range, free-text search, and
 * cursor-based pagination.
 */
transactionsRouter.get("/", async (req, res) => {
  const parsed = listQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }
  const { category, from, to, search, tag, limit, cursor } = parsed.data;

  // Built as an AND array (rather than spreading each condition's own OR key
  // straight into the where object) because category and search each need
  // their own OR clause — spreading two OR keys into one object would let
  // the second silently clobber the first.
  const conditions: object[] = [];
  if (category) {
    // Effective category: the manual override if one exists, else the raw
    // Plaid category. A transaction with a userCategory never matches a
    // filter on its old raw category — the override is meant to replace it.
    conditions.push({ OR: [{ userCategory: category }, { AND: [{ userCategory: null }, { category }] }] });
  }
  if (tag) conditions.push({ tags: { has: tag } });
  if (from || to) {
    conditions.push({
      date: {
        ...(from ? { gte: new Date(from) } : {}),
        ...(to ? { lte: new Date(to) } : {}),
      },
    });
  }
  if (search) {
    conditions.push({
      OR: [
        { name: { contains: search, mode: "insensitive" } },
        { merchantName: { contains: search, mode: "insensitive" } },
      ],
    });
  }

  const transactions = await prisma.transaction.findMany({
    where: {
      account: { workspaceId: req.workspaceId },
      ...(conditions.length > 0 ? { AND: conditions } : {}),
    },
    orderBy: [{ date: "desc" }, { id: "desc" }],
    take: limit,
    ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}),
    include: {
      account: { select: { id: true, name: true, nickname: true, mask: true, type: true } },
      reassignedAccount: { select: { id: true, name: true, nickname: true } },
      splits: true,
      reconciliation: { select: { completedAt: true } },
    },
  });

  res.json({
    transactions: transactions.map(({ reconciliation, ...t }) => ({
      ...t,
      isManual: isManual(t),
      isReconciled: Boolean(reconciliation?.completedAt),
    })),
  });
});

const categoryInput = z.string().trim().min(1).max(60).nullable();
const newTransactionSchema = z.object({
  accountId: z.string(),
  date: dayInput,
  name: z.string().trim().min(1).max(200),
  amount: moneyInput.refine((n) => n !== 0),
  category: categoryInput.optional(),
  tags: tagsInput.optional(),
});

/**
 * POST /api/transactions
 * Body: { accountId, date, name, amount, category?, tags? }
 * Adds a transaction by hand. A positive amount is money out. Without a
 * category, the workspace's rules choose one.
 */
transactionsRouter.post("/", async (req, res) => {
  const parsed = newTransactionSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Enter a date, a description and an amount other than zero." });
    return;
  }
  const { accountId, date, name, amount, category, tags } = parsed.data;
  const account = await prisma.account.findFirst({
    where: { id: accountId, type: { not: "asset" }, workspaceId: req.workspaceId },
  });
  if (!account) {
    res.status(404).json({ error: "Account not found." });
    return;
  }
  const rules = category ? [] : await prisma.categoryRule.findMany({ where: { workspaceId: req.workspaceId } });
  const transaction = await addTransaction({
    accountId,
    date,
    name,
    amount,
    userCategory: category ?? ruleMatcher(rules)(name),
    tags: await normalizeTags(req.workspaceId, tags ?? []),
  });
  audit(res, `Added ${label(transaction)} to ${account.nickname ?? account.name}`, transaction.id);
  res.status(201).json({ transaction });
});

/** GET /api/transactions/tags — every tag, with how many transactions have it. */
transactionsRouter.get("/tags", async (req, res) => {
  res.json({ tags: await allTags(req.workspaceId) });
});

/**
 * POST /api/transactions/tags/rename
 * Body: { from: string, to: string | null }
 * Renames a tag on every transaction, or removes it if `to` is null.
 */
transactionsRouter.post("/tags/rename", async (req, res) => {
  const parsed = z.object({ from: z.string().min(1), to: tagsInput.element.nullable() }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Enter a tag of up to 40 characters." });
    return;
  }
  const { from, to } = parsed.data;
  const count = await renameTag(req.workspaceId, from, to);
  audit(res, to ? `Renamed the tag "${from}" to "${to}" on ${count} transactions` : `Removed the tag "${from}" from ${count} transactions`);
  res.json({ count });
});

const REFUSALS = {
  missing: [404, "Transaction not found."],
  linked: [400, "This transaction comes from your bank, so its details can't be changed here."],
  reconciled: [409, "This transaction is on a reconciled statement. Undo that reconciliation first."],
  split: [409, "Remove the split before changing the amount."],
} as const;

/**
 * PATCH /api/transactions/:id
 * Body: any of { date, name, amount, category }
 * Changes a transaction that was typed in or imported from a file.
 */
transactionsRouter.patch("/:id", async (req, res) => {
  const parsed = newTransactionSchema.pick({ date: true, name: true, amount: true, category: true }).partial().safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Enter a date, a description and an amount other than zero." });
    return;
  }
  const txn = await findOwn(req);
  const { category, ...rest } = parsed.data;
  const outcome = txn
    ? await changeTransaction(txn.id, txn.accountId, { ...rest, ...(category !== undefined ? { userCategory: category } : {}) })
    : "missing";
  if (outcome !== "ok") {
    const [status, error] = REFUSALS[outcome];
    res.status(status).json({ error });
    return;
  }
  const updated = await prisma.transaction.findUniqueOrThrow({ where: { id: txn!.id } });
  audit(res, `Changed ${label(txn!)} to ${label(updated)}`);
  res.json({ transaction: updated });
});

/** DELETE /api/transactions/:id — one that was typed in or imported from a file. */
transactionsRouter.delete("/:id", async (req, res) => {
  const txn = await findOwn(req);
  const outcome = txn ? await changeTransaction(txn.id, txn.accountId, null) : "missing";
  if (outcome !== "ok") {
    const [status, error] = REFUSALS[outcome];
    res.status(status).json({ error });
    return;
  }
  audit(res, `Deleted ${label(txn!)}`);
  res.status(204).send();
});

/**
 * PATCH /api/transactions/:id/tags
 * Body: { tags: string[] } — replaces the transaction's tags.
 */
transactionsRouter.patch("/:id/tags", async (req, res) => {
  const parsed = z.object({ tags: tagsInput }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Use up to 20 tags of up to 40 characters." });
    return;
  }
  const txn = await findOwn(req);
  if (!txn) {
    res.status(404).json({ error: "Transaction not found." });
    return;
  }
  const tags = await normalizeTags(req.workspaceId, parsed.data.tags);
  const updated = await prisma.transaction.update({ where: { id: txn.id }, data: { tags } });
  audit(res, `Tags of ${label(txn)}: ${tags.join(", ") || "none"}`);
  res.json({ transaction: updated });
});

/**
 * GET /api/transactions/categories
 * Every category the workspace has ever used: Plaid's raw taxonomy, manual
 * overrides, and split categories combined.
 */
transactionsRouter.get("/categories", async (req, res) => {
  const categories = await getAllKnownCategories(req.workspaceId);
  res.json({ categories });
});

/**
 * GET /api/transactions/monthly-summary
 * Groups transactions by month and sums by category (for the chart).
 */
transactionsRouter.get("/monthly-summary", async (req, res) => {
  const months = Number(req.query.months ?? 6);
  const summary = await getMonthlySummary(req.workspaceId, months);
  res.json({ summary });
});

const TAX_CATEGORIES = [
  "DEDUCTIBLE",
  "BUSINESS",
  "CHARITABLE",
  "MEDICAL",
  "EDUCATION",
  "HOME_OFFICE",
  "MILEAGE_TRAVEL",
] as const;

const taxTagSchema = z.object({
  taxCategory: z.enum(TAX_CATEGORIES).nullable(),
});

/**
 * PATCH /api/transactions/:id/tax-category
 * Body: { taxCategory: one of TAX_CATEGORIES | null }
 * Tags (or clears) a transaction's tax category for the Tax Report.
 */
transactionsRouter.patch("/:id/tax-category", async (req, res) => {
  const parsed = taxTagSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }

  const txn = await findOwn(req);
  if (!txn) {
    res.status(404).json({ error: "Transaction not found." });
    return;
  }

  const updated = await prisma.transaction.update({
    where: { id: req.params.id },
    data: { taxCategory: parsed.data.taxCategory },
  });
  audit(res, `Tax tag of ${label(txn)}: ${categoryName(txn.taxCategory ?? "none")} to ${categoryName(updated.taxCategory ?? "none")}`);
  res.json({ transaction: updated });
});

const categorySchema = z.object({
  category: z.string().min(1).max(60).nullable(),
  createRule: z.boolean().optional(),
});

/**
 * PATCH /api/transactions/:id/category
 * Body: { category: string | null, createRule?: boolean }
 * Sets a manual category override (wins over Plaid's raw category
 * everywhere it's displayed or aggregated). With createRule: true, also
 * saves a CategoryRule so future transactions from the same merchant are
 * categorized automatically.
 */
transactionsRouter.patch("/:id/category", async (req, res) => {
  const parsed = categorySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }

  const txn = await findOwn(req);
  if (!txn) {
    res.status(404).json({ error: "Transaction not found." });
    return;
  }

  const updated = await prisma.transaction.update({
    where: { id: req.params.id },
    data: { userCategory: parsed.data.category },
  });

  let appliedTo = 0;
  if (parsed.data.createRule && parsed.data.category) {
    const matchValue = txn.merchantName ?? txn.name;
    await prisma.categoryRule.create({
      data: { workspaceId: req.workspaceId, matchValue, category: parsed.data.category },
    });

    // Also apply retroactively to this merchant's other prior transactions —
    // otherwise "always categorize X this way" only ever affects new syncs,
    // which reads as broken when you check the transactions you already have.
    const { count } = await prisma.transaction.updateMany({
      where: {
        account: { workspaceId: req.workspaceId },
        id: { not: txn.id },
        userCategory: null,
        OR: [
          { name: { contains: matchValue, mode: "insensitive" } },
          { merchantName: { contains: matchValue, mode: "insensitive" } },
        ],
      },
      data: { userCategory: parsed.data.category },
    });
    appliedTo = count;
  }

  audit(
    res,
    `Category of ${label(txn)}: ${categoryName(txn.userCategory ?? txn.category ?? "none")} to ${categoryName(updated.userCategory ?? updated.category ?? "none")}` +
      (parsed.data.createRule && parsed.data.category ? `, with a rule applied to ${appliedTo} others` : "")
  );
  res.json({ transaction: updated, appliedTo });
});

/**
 * PATCH /api/transactions/:id/counts-as
 * Body: { countsAs: "income" | "spend" | "transfer" | null }
 * Decides what a transaction counts as in every report, or with null leaves it
 * to the app. "spend" on money coming in is a refund.
 */
transactionsRouter.patch("/:id/counts-as", async (req, res) => {
  const parsed = z.object({ countsAs: z.enum(KINDS).nullable() }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Choose income, spending, transfer or automatic." });
    return;
  }
  const txn = await findOwn(req);
  if (!txn) {
    res.status(404).json({ error: "Transaction not found." });
    return;
  }
  const updated = await prisma.transaction.update({ where: { id: txn.id }, data: parsed.data });
  audit(res, `${label(txn)} counts as ${updated.countsAs === "spend" ? "spending" : updated.countsAs ?? "whatever the app decides"}`);
  res.json({ transaction: updated });
});

const reassignSchema = z.object({
  reassignedAccountId: z.string().nullable(),
});

/**
 * PATCH /api/transactions/:id/reassign
 * Body: { reassignedAccountId: string | null }
 * Attributes a transaction to a different account for bookkeeping (e.g. a
 * business expense accidentally charged to a personal card). The real
 * Plaid transaction and account are never touched — this only changes
 * which account Business P&L and per-account views attribute it to.
 */
transactionsRouter.patch("/:id/reassign", async (req, res) => {
  const parsed = reassignSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }

  const txn = await findOwn(req);
  if (!txn) {
    res.status(404).json({ error: "Transaction not found." });
    return;
  }

  let targetName = "its own account";
  if (parsed.data.reassignedAccountId) {
    const target = await prisma.account.findFirst({
      where: { id: parsed.data.reassignedAccountId, workspaceId: req.workspaceId },
    });
    if (!target) {
      res.status(404).json({ error: "Target account not found." });
      return;
    }
    targetName = target.nickname ?? target.name;
  }

  const updated = await prisma.transaction.update({
    where: { id: req.params.id },
    data: { reassignedAccountId: parsed.data.reassignedAccountId },
  });
  audit(res, `Attributed ${label(txn)} to ${targetName}`);
  res.json({ transaction: updated });
});

const splitSchema = z.object({
  splits: z
    .array(z.object({ category: z.string().min(1).max(60), amount: z.number() }))
    .min(2, "A split needs at least two allocations."),
});

/**
 * POST /api/transactions/:id/split
 * Body: { splits: [{ category, amount }, ...] } — amounts must sum to the
 * transaction's own amount. Replaces any existing splits.
 */
transactionsRouter.post("/:id/split", async (req, res) => {
  const parsed = splitSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }

  const txn = await findOwn(req);
  if (!txn) {
    res.status(404).json({ error: "Transaction not found." });
    return;
  }

  const sum = sumMoney(parsed.data.splits.map((s) => s.amount));
  if (toCents(sum) !== toCents(txn.amount)) {
    res.status(400).json({ error: `Splits must sum to $${txn.amount.toFixed(2)}, got $${sum.toFixed(2)}.` });
    return;
  }

  await prisma.$transaction([
    prisma.transactionSplit.deleteMany({ where: { transactionId: txn.id } }),
    prisma.transactionSplit.createMany({
      data: parsed.data.splits.map((s) => ({ transactionId: txn.id, category: s.category, amount: s.amount })),
    }),
  ]);

  const withSplits = await prisma.transaction.findUnique({
    where: { id: txn.id },
    include: { splits: true },
  });
  audit(res, `Split ${label(txn)}: ${parsed.data.splits.map((s) => `${categoryName(s.category)} ${dollars(s.amount)}`).join(", ")}`);
  res.json({ transaction: withSplits });
});

/**
 * DELETE /api/transactions/:id/split
 * Clears any splits, reverting the transaction to its own single category.
 */
transactionsRouter.delete("/:id/split", async (req, res) => {
  const txn = await findOwn(req);
  if (!txn) {
    res.status(404).json({ error: "Transaction not found." });
    return;
  }

  await prisma.transactionSplit.deleteMany({ where: { transactionId: txn.id } });
  audit(res, `Removed the split from ${label(txn)}`);
  res.status(204).send();
});

/**
 * POST /api/transactions/sync
 * Manually re-syncs all connected items.
 */
transactionsRouter.post("/sync", async (req, res) => {
  audit(res, null); // fetches what the banks already have
  try {
    const itemCount = await syncAllItemsForWorkspace(req.workspaceId, decrypt);
    res.json({ syncedItems: itemCount });
  } catch (err: any) {
    console.error("Manual sync error:", err?.response?.data ?? err);
    res.status(500).json({ error: "Your transactions could not be updated. Please try again in a few minutes." });
  }
});
