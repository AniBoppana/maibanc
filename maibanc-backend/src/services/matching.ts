import { prisma } from "../db/client";
import { addDays } from "./dates";
import { classify } from "./ledger";
import type { Tx } from "./manualTransactions";
import { round2, sumMoney } from "./money";

/**
 * Matching says that a payment on an invoice or bill and a bank transaction are
 * the same money, so that it is counted once. One transaction can settle
 * several invoices or bills, up to its own amount.
 */
export type Direction = "in" | "out";
type Payments = { amount: number }[];
type Linked = { invoicePayments: Payments; billPayments: Payments; billParts: Payments };

const amounts = { select: { amount: true } } as const;
export const linkedPayments = { invoicePayments: amounts, billPayments: amounts, billParts: amounts } as const;
const linked = (t: Linked) => [...t.invoicePayments, ...t.billPayments, ...t.billParts];

/** How much of a transaction is not matched to anything yet. */
export const unmatchedAmount = (t: Linked & { amount: number }) =>
  round2(Math.abs(t.amount) - sumMoney(linked(t).map((p) => p.amount)));

const sign = (direction: Direction) => (direction === "in" ? { lt: 0 } : { gt: 0 });

/** Transactions that could be this payment, likeliest first. */
export async function findMatches(workspaceId: string, want: { direction: Direction; amount: number; name: string; from: Date }) {
  const rows = await prisma.transaction.findMany({
    where: { account: { workspaceId }, pending: false, amount: sign(want.direction), date: { gte: addDays(want.from, -60) } },
    include: { account: { select: { name: true, nickname: true } }, ...linkedPayments },
    orderBy: { date: "desc" },
    take: 1000,
  });
  const words = want.name.toLowerCase().split(/\W+/).filter((w) => w.length > 2);
  return rows
    .map((t) => {
      const label = t.merchantName ?? t.name;
      const named = words.some((w) => `${t.name} ${label}`.toLowerCase().includes(w));
      const left = unmatchedAmount(t);
      return { id: t.id, date: t.date, name: label, account: t.account.nickname ?? t.account.name, amount: Math.abs(t.amount), left, score: (left === want.amount ? 2 : 0) + (named ? 1 : 0) };
    })
    .filter((t) => t.left > 0)
    .sort((a, b) => b.score - a.score || b.date.getTime() - a.date.getTime())
    .slice(0, 25)
    .map(({ score, ...t }) => ({ ...t, likely: score > 0 }));
}

/**
 * Takes a transaction to match a payment to. The row stays locked until the
 * change is done, so two payments cannot both claim the same money.
 */
export async function claimTransaction(tx: Tx, workspaceId: string, id: string, direction: Direction) {
  await tx.$queryRaw`SELECT 1 FROM "Transaction" WHERE "id" = ${id} FOR UPDATE`;
  const found = await tx.transaction.findFirst({
    where: { id, pending: false, amount: sign(direction), account: { workspaceId } },
    include: { account: { select: { type: true } }, splits: { select: { id: true } }, ...linkedPayments },
  });
  return found && { ...found, left: unmatchedAmount(found) };
}

/**
 * Makes a matched transaction count as income or spending, if the app took it
 * for something else, such as a transfer. The user's own decision stays.
 */
export async function countAs(tx: Tx, t: NonNullable<Awaited<ReturnType<typeof claimTransaction>>>, direction: Direction): Promise<boolean> {
  const wanted = direction === "in" ? "income" : "spend";
  if (t.countsAs || classify([{ ...t, accountType: t.account.type, isSplit: t.splits.length > 0 }])[0] === wanted) return false;
  await tx.transaction.update({ where: { id: t.id }, data: { countsAs: wanted } });
  return true;
}

/** Call after a match is removed: undoes countAs, unless another payment still needs it. */
export async function releaseTransaction(tx: Tx, payment: { transactionId: string | null; setCountsAs: boolean }) {
  if (!payment.transactionId || !payment.setCountsAs) return;
  const t = await tx.transaction.findUnique({ where: { id: payment.transactionId }, include: linkedPayments });
  if (t && linked(t).length === 0) await tx.transaction.update({ where: { id: t.id }, data: { countsAs: null } });
}
