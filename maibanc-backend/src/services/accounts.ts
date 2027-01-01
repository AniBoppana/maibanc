import { prisma } from "../db/client";
import { encrypt } from "./encryption";
import { round2, sumMoney } from "./money";

// "asset" is a home, vehicle or other possession, valued by hand.
export const ASSET_TYPES = ["depository", "investment", "asset"];
export const LIABILITY_TYPES = ["credit", "loan"];

/** What is owned, what is owed, and the difference. */
export function netWorthOf(accounts: { type: string; currentBalance: number | null }[]) {
  const total = (types: string[]) => sumMoney(accounts.filter((a) => types.includes(a.type)).map((a) => a.currentBalance));
  const totalAssets = total(ASSET_TYPES);
  const totalLiabilities = total(LIABILITY_TYPES);
  return { netWorth: round2(totalAssets - totalLiabilities), totalAssets, totalLiabilities };
}

/**
 * How a transaction moves its account's balance. Amounts are positive for money
 * out, which lowers a bank balance but raises what is owed on a card or loan.
 */
export const balanceEffect = (accountType: string, amount: number) =>
  LIABILITY_TYPES.includes(accountType) ? amount : 0 - amount;

/** Accounts kept by hand or filled from files hang off one placeholder "item" per workspace. */
export async function ensureManualItem(workspaceId: string) {
  const existing = await prisma.plaidItem.findFirst({ where: { workspaceId, status: "manual" } });
  if (existing) return existing;
  return prisma.plaidItem.create({
    data: {
      workspaceId,
      plaidItemId: `manual-${workspaceId}`,
      accessToken: encrypt("manual-import-placeholder"),
      institutionName: "Manually Imported",
      // Deliberately not "active": excludes this item from every Plaid sync
      // loop (transactions, investments), which all filter on status ===
      // "active" — there's no real access token here to sync with.
      status: "manual",
    },
  });
}
