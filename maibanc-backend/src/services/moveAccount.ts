import { prisma } from "../db/client";
import { ensureManualItem } from "./accounts";

/**
 * Puts an account, with its transactions and history, in another workspace. A
 * linked account keeps updating through the bank connection it came from.
 * Links that would now cross workspaces are undone: transactions attributed to
 * an account on the other side, bills and goals tied to this one, and payments
 * matched to its transactions, which stay recorded and can be matched again.
 * Returns null if the name is taken among the accounts kept by hand there.
 */
export async function moveAccount(accountId: string, target: { id: string; isBusiness: boolean }) {
  const account = await prisma.account.findUniqueOrThrow({ where: { id: accountId }, include: { item: true } });
  let itemId = account.itemId;
  if (account.item.status === "manual") {
    itemId = (await ensureManualItem(target.id)).id;
    if (await prisma.account.findFirst({ where: { itemId, name: account.name, id: { not: accountId } } })) return null;
  }
  const [moved] = await prisma.$transaction([
    prisma.account.update({ where: { id: accountId }, data: { workspaceId: target.id, itemId, isBusiness: target.isBusiness } }),
    prisma.transaction.updateMany({
      where: { OR: [{ accountId, reassignedAccountId: { not: null } }, { reassignedAccountId: accountId }] },
      data: { reassignedAccountId: null },
    }),
    prisma.invoicePayment.updateMany({
      where: { transaction: { accountId } },
      data: { transactionId: null, addedTransaction: false, setCountsAs: false },
    }),
    prisma.billPayment.updateMany({ where: { transaction: { accountId } }, data: { transactionId: null, setCountsAs: false } }),
    prisma.billPartPayment.updateMany({ where: { transaction: { accountId } }, data: { transactionId: null, setCountsAs: false } }),
    prisma.bill.updateMany({ where: { accountId }, data: { accountId: null } }),
    prisma.savingsGoal.updateMany({ where: { linkedAccountId: accountId }, data: { linkedAccountId: null } }),
  ]);
  return moved;
}
