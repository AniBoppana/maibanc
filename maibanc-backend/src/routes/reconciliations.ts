import { Router, type Request } from "express";
import { z } from "zod";
import { prisma } from "../db/client";
import { audit, dollars } from "../middleware/audit";
import { balanceEffect } from "../services/accounts";
import { dayInput, dayString } from "../services/dates";
import { lockAccount, type Tx } from "../services/manualTransactions";
import { addMoney, moneyInput } from "../services/money";

/**
 * Checking an account against a bank statement: start with the statement's
 * date and closing balance, tick off the transactions that appear on it, and
 * finish once they explain the closing balance to the cent.
 */
export const reconciliationsRouter = Router();

const findOwn = (req: Request<{ id: string }>) =>
  prisma.reconciliation.findFirst({
    where: { id: req.params.id, account: { item: { workspaceId: req.workspaceId } } },
    include: { account: { select: { id: true, name: true, nickname: true, type: true } } },
  });
type Found = NonNullable<Awaited<ReturnType<typeof findOwn>>>;

/** What is still unexplained: the closing balance, less the opening one and the ticked transactions. */
async function difference(db: Pick<Tx, "transaction">, r: Omit<Found, "account"> & { account: { type: string } }): Promise<number> {
  const { _sum } = await db.transaction.aggregate({ where: { reconciliationId: r.id }, _sum: { amount: true } });
  const explained = addMoney(r.openingBalance, balanceEffect(r.account.type, Number(_sum.amount ?? 0)));
  return addMoney(r.closingBalance, -explained);
}

const summary = (r: Omit<Found, "account">) => ({
  id: r.id,
  accountId: r.accountId,
  statementDate: dayString(r.statementDate),
  openingBalance: r.openingBalance,
  closingBalance: r.closingBalance,
  completedAt: r.completedAt,
});
const accountName = (a: { name: string; nickname: string | null }) => a.nickname ?? a.name;

/**
 * GET /api/reconciliations
 * Past and open reconciliations, latest statement first. `difference` is not
 * zero on a finished one only if the bank has since changed a transaction.
 */
reconciliationsRouter.get("/", async (req, res) => {
  const list = await prisma.reconciliation.findMany({
    where: { account: { item: { workspaceId: req.workspaceId } } },
    include: { account: { select: { name: true, nickname: true, type: true } } },
    orderBy: [{ statementDate: "desc" }, { createdAt: "desc" }],
  });
  res.json({
    reconciliations: await Promise.all(
      list.map(async (r) => ({ ...summary(r), accountName: accountName(r.account), difference: await difference(prisma, r) }))
    ),
  });
});

const startSchema = z.object({
  accountId: z.string(),
  statementDate: dayInput,
  closingBalance: moneyInput,
  openingBalance: moneyInput.optional(),
});

/**
 * POST /api/reconciliations
 * Body: { accountId, statementDate, closingBalance, openingBalance? }
 * Balances are as the statement prints them, so what is owed on a card is
 * positive. After the first one, the opening balance is always the last
 * statement's closing balance.
 */
reconciliationsRouter.post("/", async (req, res) => {
  const parsed = startSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Enter the statement's date and closing balance." });
    return;
  }
  const { accountId, statementDate, closingBalance } = parsed.data;
  const account = await prisma.account.findFirst({ where: { id: accountId, item: { workspaceId: req.workspaceId } } });
  if (!account) {
    res.status(404).json({ error: "Account not found." });
    return;
  }

  const result = await prisma.$transaction(async (tx) => {
    await lockAccount(tx, accountId);
    if (await tx.reconciliation.findFirst({ where: { accountId, completedAt: null } })) {
      return "This account already has a reconciliation in progress. Finish or cancel it first.";
    }
    const last = await tx.reconciliation.findFirst({ where: { accountId }, orderBy: { statementDate: "desc" } });
    if (last && last.statementDate >= statementDate) {
      return `This account is already reconciled up to ${dayString(last.statementDate)}. Choose a later statement.`;
    }
    const openingBalance = last?.closingBalance ?? parsed.data.openingBalance;
    if (openingBalance === undefined) return "Enter the statement's opening balance.";
    return tx.reconciliation.create({ data: { accountId, statementDate, openingBalance, closingBalance } });
  });
  if (typeof result === "string") {
    res.status(400).json({ error: result });
    return;
  }
  audit(res, `Started reconciling ${accountName(account)} to ${dayString(statementDate)}`, result.id);
  res.status(201).json({ reconciliation: summary(result) });
});

/**
 * GET /api/reconciliations/:id
 * The statement, and the transactions that could be on it: settled, dated up to
 * the statement, and not already on an earlier one.
 */
reconciliationsRouter.get("/:id", async (req, res) => {
  const found = await findOwn(req);
  if (!found) {
    res.status(404).json({ error: "Reconciliation not found." });
    return;
  }
  const transactions = await prisma.transaction.findMany({
    where: {
      accountId: found.accountId,
      OR: [
        { reconciliationId: found.id },
        ...(found.completedAt ? [] : [{ reconciliationId: null, pending: false, date: { lte: found.statementDate } }]),
      ],
    },
    orderBy: [{ date: "desc" }, { id: "desc" }],
    take: 1000,
  });
  res.json({
    reconciliation: { ...summary(found), accountName: accountName(found.account), difference: await difference(prisma, found) },
    transactions: transactions.map((t) => ({
      id: t.id,
      date: dayString(t.date),
      name: t.name,
      // As the statement shows it: what the transaction does to the balance.
      effect: balanceEffect(found.account.type, t.amount) || 0,
      ticked: t.reconciliationId === found.id,
    })),
  });
});

/**
 * PUT /api/reconciliations/:id/transactions
 * Body: { transactionIds: string[] } — everything ticked; anything left out is unticked.
 */
reconciliationsRouter.put("/:id/transactions", async (req, res) => {
  const parsed = z.object({ transactionIds: z.array(z.string()).max(5000) }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "transactionIds must be a list." });
    return;
  }
  const found = await findOwn(req);
  if (!found) {
    res.status(404).json({ error: "Reconciliation not found." });
    return;
  }
  const ids = Array.from(new Set(parsed.data.transactionIds));
  const result = await prisma.$transaction(async (tx) => {
    await lockAccount(tx, found.accountId);
    const current = await tx.reconciliation.findUnique({ where: { id: found.id } });
    if (!current || current.completedAt) return "This reconciliation is already finished.";
    await tx.transaction.updateMany({ where: { reconciliationId: found.id, id: { notIn: ids } }, data: { reconciliationId: null } });
    const { count } = await tx.transaction.updateMany({
      where: {
        id: { in: ids },
        accountId: found.accountId,
        pending: false,
        OR: [{ reconciliationId: null }, { reconciliationId: found.id }],
      },
      data: { reconciliationId: found.id },
    });
    // Some may have been ticked elsewhere or deleted meanwhile; the page reloads to show what is left.
    return { difference: await difference(tx, found), ticked: count };
  });
  if (typeof result === "string") {
    res.status(409).json({ error: result });
    return;
  }
  audit(res, null); // finishing is what gets recorded
  res.json(result);
});

/** POST /api/reconciliations/:id/complete — only at a difference of exactly $0.00. */
reconciliationsRouter.post("/:id/complete", async (req, res) => {
  const found = await findOwn(req);
  if (!found) {
    res.status(404).json({ error: "Reconciliation not found." });
    return;
  }
  const problem = await prisma.$transaction(async (tx) => {
    await lockAccount(tx, found.accountId);
    const current = await tx.reconciliation.findUnique({ where: { id: found.id } });
    if (!current || current.completedAt) return "This reconciliation is already finished.";
    const off = await difference(tx, found);
    if (off !== 0) return `The ticked transactions are still ${dollars(off)} away from the statement.`;
    await tx.reconciliation.update({ where: { id: found.id }, data: { completedAt: new Date() } });
    return null;
  });
  if (problem) {
    res.status(409).json({ error: problem });
    return;
  }
  audit(res, `Reconciled ${accountName(found.account)} to ${dayString(found.statementDate)} at ${dollars(found.closingBalance)}`);
  res.status(204).send();
});

/**
 * DELETE /api/reconciliations/:id
 * Cancels an open one, or undoes the latest finished one. Transactions are only unticked.
 */
reconciliationsRouter.delete("/:id", async (req, res) => {
  const found = await findOwn(req);
  if (!found) {
    res.status(404).json({ error: "Reconciliation not found." });
    return;
  }
  const removed = await prisma.$transaction(async (tx) => {
    await lockAccount(tx, found.accountId);
    const later = await tx.reconciliation.count({ where: { accountId: found.accountId, statementDate: { gt: found.statementDate } } });
    if (later > 0) return false;
    await tx.reconciliation.deleteMany({ where: { id: found.id } });
    return true;
  });
  if (!removed) {
    res.status(409).json({ error: "Undo the later statement first." });
    return;
  }
  audit(res, `${found.completedAt ? "Undid" : "Cancelled"} the reconciliation of ${accountName(found.account)} to ${dayString(found.statementDate)}`);
  res.status(204).send();
});
