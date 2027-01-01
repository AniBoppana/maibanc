import { plaidClient } from "./plaidClient";
import { prisma } from "../db/client";
import { ruleMatcher } from "./categoryRules";
import { loadKeptTransactions } from "./bankConnections";

/**
 * Refreshes stored balances for every account under a Plaid Item from a
 * live Plaid call. Nothing else in the app ever updates currentBalance
 * after the account is first linked — GET /api/accounts is a pure DB read
 * — so without this, a real-world balance change never reaches Maibanc no
 * matter how long you wait.
 */
async function refreshAccountBalances(itemDbId: string, accessToken: string) {
  const resp = await plaidClient.accountsGet({ access_token: accessToken });
  await Promise.all(
    resp.data.accounts.map((acct) =>
      prisma.account.updateMany({
        where: { plaidAccountId: acct.account_id, itemId: itemDbId },
        data: {
          currentBalance: acct.balances.current ?? null,
          availableBalance: acct.balances.available ?? null,
        },
      })
    )
  );
}

/**
 * Syncs transactions for a single Plaid Item using the cursor-based
 * /transactions/sync endpoint. Stores the cursor after each run so
 * subsequent syncs are fast and incremental.
 */
export async function syncTransactionsForItem(itemDbId: string, accessToken: string) {
  const item = await prisma.plaidItem.findUnique({
    where: { id: itemDbId },
    include: { accounts: true },
  });
  if (!item) return;

  // Balances aren't part of /transactions/sync's response at all, so this
  // has to be a separate call. Runs first and independently of the
  // transaction loop below so a Plaid hiccup on one doesn't block the other.
  try {
    await refreshAccountBalances(itemDbId, accessToken);
  } catch (err: any) {
    console.error(`Balance refresh failed for item ${itemDbId}:`, err?.response?.data ?? err);
  }

  const accountIdByPlaidId = new Map(
    item.accounts.map((a: { plaidAccountId: string; id: string }) => [a.plaidAccountId, a.id])
  );

  // One login's accounts can be in different workspaces, each with its own rules.
  const rules = await prisma.categoryRule.findMany({ where: { workspaceId: { in: item.accounts.map((a) => a.workspaceId) } } });
  const matchRule = new Map(
    item.accounts.map((a) => [a.id, ruleMatcher(rules.filter((r) => r.workspaceId === a.workspaceId))])
  );
  const kept = await loadKeptTransactions(item.accounts.map((a) => a.id));

  let cursor: string | undefined = item.cursor ?? undefined;
  let hasMore = true;

  while (hasMore) {
    const resp = await plaidClient.transactionsSync({
      access_token: accessToken,
      cursor,
    });

    const { added, modified, removed, has_more, next_cursor } = resp.data;

    for (const txn of [...added, ...modified]) {
      const accountId = accountIdByPlaidId.get(txn.account_id);
      if (!accountId) continue;

      // History kept from before a disconnect comes back under new ids. Adopt the
      // old row, with its categories and splits, instead of adding a second copy.
      const keptId = kept.take(accountId, txn);
      if (keptId) {
        const already = await prisma.transaction.findUnique({ where: { plaidTransactionId: txn.transaction_id } });
        if (!already) {
          await prisma.transaction.update({ where: { id: keptId }, data: { plaidTransactionId: txn.transaction_id } });
        }
      }

      await prisma.transaction.upsert({
        where: { plaidTransactionId: txn.transaction_id },
        create: {
          plaidTransactionId: txn.transaction_id,
          accountId,
          amount: txn.amount,
          isoCurrencyCode: txn.iso_currency_code ?? "USD",
          date: new Date(txn.date),
          name: txn.name,
          merchantName: txn.merchant_name ?? null,
          category: txn.personal_finance_category?.primary ?? txn.category?.[0] ?? null,
          categoryDetailed: txn.personal_finance_category?.detailed ?? null,
          userCategory: matchRule.get(accountId)!(txn.name, txn.merchant_name ?? null),
          pending: txn.pending,
        },
        update: {
          amount: txn.amount,
          date: new Date(txn.date),
          name: txn.name,
          merchantName: txn.merchant_name ?? null,
          category: txn.personal_finance_category?.primary ?? txn.category?.[0] ?? null,
          categoryDetailed: txn.personal_finance_category?.detailed ?? null,
          pending: txn.pending,
        },
      });
    }

    if (removed.length > 0) {
      await prisma.transaction.deleteMany({
        where: { plaidTransactionId: { in: removed.map((r) => r.transaction_id) } },
      });
    }

    cursor = next_cursor;
    hasMore = has_more;
  }

  // Persist the cursor so the next sync is incremental
  await prisma.plaidItem.update({
    where: { id: itemDbId },
    data: { cursor },
  });
}

/**
 * Syncs every active item with accounts in a workspace.
 * Used by the manual /api/transactions/sync endpoint.
 */
export async function syncAllItemsForWorkspace(workspaceId: string, decryptFn: (s: string) => string) {
  const items = await prisma.plaidItem.findMany({ where: { status: "active", accounts: { some: { workspaceId } } } });
  for (const item of items) {
    await syncTransactionsForItem(item.id, decryptFn(item.accessToken));
  }
  return items.length;
}
