import type { AccountBase } from "plaid";
import { prisma } from "../db/client";
import { encrypt } from "./encryption";
import { toCents } from "./money";

const KEPT_PREFIX = "kept-";

const matchKey = (accountId: string, date: string, amount: number, name: string) =>
  JSON.stringify([accountId, date, toCents(amount), name]);

/**
 * Unlinks a bank but keeps its accounts and transactions. Balances and holdings
 * are cleared, because nothing will update them again; pending transactions go
 * too, because they will never settle. Kept rows get a prefixed id so that a
 * later reconnect can recognise them (see loadKeptTransactions).
 */
export async function disconnectKeepingHistory(itemId: string) {
  const inItem = { account: { itemId } };
  await prisma.$transaction([
    prisma.transaction.deleteMany({ where: { ...inItem, pending: true } }),
    prisma.$executeRaw`
      UPDATE "Transaction" SET "plaidTransactionId" = ${KEPT_PREFIX} || "plaidTransactionId"
      WHERE "accountId" IN (SELECT "id" FROM "Account" WHERE "itemId" = ${itemId})
        AND "plaidTransactionId" NOT LIKE 'manual-%' AND "plaidTransactionId" NOT LIKE 'kept-%'`,
    prisma.holding.deleteMany({ where: inItem }),
    prisma.account.updateMany({ where: { itemId }, data: { currentBalance: null, availableBalance: null } }),
    prisma.plaidItem.update({
      where: { id: itemId },
      data: { status: "disconnected", errorCode: null, cursor: null, accessToken: encrypt("disconnected") },
    }),
  ]);
}

/**
 * Saves a newly linked bank's accounts. If the user disconnected this bank
 * before and kept its history, the matching account is picked up again rather
 * than duplicated. Plaid issues new account ids on every link, so accounts are
 * matched on type, last digits and name, and only when exactly one fits.
 */
export async function saveLinkedAccounts(
  { workspaceId, isBusinessWorkspace }: { workspaceId: string; isBusinessWorkspace: boolean },
  itemId: string,
  institutionId: string | null,
  accounts: AccountBase[]
) {
  const previous = institutionId
    ? await prisma.account.findMany({ where: { item: { workspaceId, institutionId, status: "disconnected" } } })
    : [];
  const reused = new Set<string>();

  for (const acct of accounts) {
    const data = {
      plaidAccountId: acct.account_id,
      itemId,
      name: acct.name,
      officialName: acct.official_name ?? null,
      type: acct.type,
      subtype: acct.subtype ?? null,
      mask: acct.mask ?? null,
      currentBalance: acct.balances.current ?? null,
      availableBalance: acct.balances.available ?? null,
      isoCurrencyCode: acct.balances.iso_currency_code ?? "USD",
    };
    const matches = previous.filter(
      (p) =>
        !reused.has(p.id) &&
        p.type === data.type &&
        p.subtype === data.subtype &&
        p.mask !== null &&
        p.mask === data.mask &&
        p.name === data.name
    );
    if (matches.length === 1) {
      reused.add(matches[0].id);
      await prisma.account.update({ where: { id: matches[0].id }, data });
    } else {
      await prisma.account.create({ data: { ...data, workspaceId, isBusiness: isBusinessWorkspace } });
    }
  }

  await prisma.plaidItem.deleteMany({ where: { workspaceId, status: "disconnected", accounts: { none: {} } } });
}

/** Index of kept transactions, handed out at most once each so identical purchases stay separate. */
export async function loadKeptTransactions(accountIds: string[]) {
  const rows = await prisma.transaction.findMany({
    where: { accountId: { in: accountIds }, plaidTransactionId: { startsWith: KEPT_PREFIX } },
    select: { id: true, accountId: true, date: true, amount: true, name: true },
  });
  const index = new Map<string, string[]>();
  for (const r of rows) {
    const key = matchKey(r.accountId, r.date.toISOString().slice(0, 10), r.amount, r.name);
    index.set(key, [...(index.get(key) ?? []), r.id]);
  }
  return {
    take: (accountId: string, t: { date: string; amount: number; name: string }) =>
      index.get(matchKey(accountId, t.date, t.amount, t.name))?.pop() ?? null,
  };
}
