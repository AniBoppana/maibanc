import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { prisma, type Db } from "../db/client";
import { balanceEffect } from "./accounts";

/** Inside a database transaction started from our client. */
export type Tx = Parameters<Parameters<Db["$transaction"]>[0]>[0];

/** Typed in, or imported from a file: not owned by a bank connection, so people may change them. */
const MANUAL_PREFIX = "manual-";
export const isManual = (t: { plaidTransactionId: string }) => t.plaidTransactionId.startsWith(MANUAL_PREFIX);

/** Makes changes that depend on an account's transactions wait for each other. */
export const lockAccount = (tx: Pick<Tx, "$queryRaw">, accountId: string) =>
  tx.$queryRaw`SELECT 1 FROM "Account" WHERE "id" = ${accountId} FOR UPDATE`;

/**
 * Accounts kept by hand follow their transactions: each one added, changed or
 * removed by hand moves the balance. A linked account's balance comes from the
 * bank, and an account without a balance stays without one.
 */
async function moveBalance(tx: Tx, accountId: string, amountChange: number) {
  const account = await tx.account.findUniqueOrThrow({ where: { id: accountId }, include: { item: { select: { status: true } } } });
  if (account.item.status !== "manual" || account.currentBalance === null || amountChange === 0) return;
  await tx.account.update({
    where: { id: accountId },
    data: { currentBalance: { increment: balanceEffect(account.type, amountChange) } },
  });
}

type NewTransaction = Omit<Prisma.TransactionUncheckedCreateInput, "plaidTransactionId" | "amount"> & { amount: number };

/** Adds a transaction as part of a larger change. */
export async function addTransactionIn(tx: Tx, data: NewTransaction) {
  await lockAccount(tx, data.accountId);
  const created = await tx.transaction.create({ data: { ...data, plaidTransactionId: `${MANUAL_PREFIX}entry-${randomUUID()}` } });
  await moveBalance(tx, data.accountId, data.amount);
  return created;
}

export const addTransaction = (data: NewTransaction) => prisma.$transaction((tx) => addTransactionIn(tx, data));

type Change = { amount?: number; date?: Date; name?: string; userCategory?: string | null } | null;
type Outcome = "ok" | "missing" | "linked" | "reconciled" | "split";

/**
 * Changes a transaction, or deletes it if `data` is null. Refuses what would
 * contradict the bank, a finished reconciliation, or the transaction's splits.
 */
export const changeTransaction = (id: string, accountId: string, data: Change): Promise<Outcome> =>
  prisma.$transaction((tx) => changeTransactionIn(tx, id, accountId, data));

/** The same, as part of a larger change. */
export async function changeTransactionIn(tx: Tx, id: string, accountId: string, data: Change): Promise<Outcome> {
  await lockAccount(tx, accountId);
  const current = await tx.transaction.findUnique({
    where: { id },
    include: { reconciliation: { select: { completedAt: true } }, splits: { select: { id: true } } },
  });
  if (!current) return "missing";
  if (!isManual(current)) return "linked";
  const movesMoney = !data || data.amount !== undefined || data.date !== undefined;
  if (movesMoney && current.reconciliation?.completedAt) return "reconciled";
  if (data?.amount !== undefined && data.amount !== current.amount && current.splits.length > 0) return "split";

  if (data) await tx.transaction.update({ where: { id }, data });
  else await tx.transaction.delete({ where: { id } });
  await moveBalance(tx, accountId, data ? (data.amount ?? current.amount) - current.amount : -current.amount);
  return "ok";
}
