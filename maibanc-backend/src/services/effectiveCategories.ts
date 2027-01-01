import { prisma } from "../db/client";
import { loadLedger } from "./ledger";

export type CategoryAmount = { category: string; amount: number; date: Date };

/**
 * Spending by category: purchases as positive amounts and refunds as negative
 * ones, with splits and manual categories applied and transfers left out.
 */
export async function getEffectiveCategoryAmounts(
  workspaceId: string,
  range: { gte?: Date; lte?: Date } = {}
): Promise<CategoryAmount[]> {
  const entries = await loadLedger(workspaceId, { from: range.gte, to: range.lte });
  return entries.filter((e) => e.kind === "spend");
}

/** Every category name the workspace has ever used — Plaid's raw taxonomy plus manual overrides and split categories. */
export async function getAllKnownCategories(workspaceId: string): Promise<string[]> {
  const [raw, userCats, splitCats] = await Promise.all([
    prisma.transaction.findMany({
      where: { account: { item: { workspaceId } }, category: { not: null } },
      select: { category: true },
      distinct: ["category"],
    }),
    prisma.transaction.findMany({
      where: { account: { item: { workspaceId } }, userCategory: { not: null } },
      select: { userCategory: true },
      distinct: ["userCategory"],
    }),
    prisma.transactionSplit.findMany({
      where: { transaction: { account: { item: { workspaceId } } } },
      select: { category: true },
      distinct: ["category"],
    }),
  ]);

  const set = new Set<string>();
  raw.forEach((r) => r.category && set.add(r.category));
  userCats.forEach((r) => r.userCategory && set.add(r.userCategory));
  splitCats.forEach((r) => set.add(r.category));

  return Array.from(set).sort();
}
