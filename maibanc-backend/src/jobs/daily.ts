import "dotenv/config";
import { prisma } from "../db/client";
import { decrypt } from "../services/encryption";
import { dayString, toDay } from "../services/dates";
import { runRepeatingInvoices } from "../services/invoices";
import { isOtherEnvironment } from "../services/plaidClient";
import { syncInvestmentsForItem } from "../services/investmentsSync";
import { takeDailySnapshot } from "../services/netWorthService";
import { syncTransactionsForItem } from "../services/transactionSync";

/**
 * Once a day: refresh every linked bank, record each workspace's balances so net
 * worth history has no gaps, and draft the invoices that repeat. One bank failing never stops the rest; the
 * job exits non-zero if anything failed, so the scheduler can raise an alarm.
 */
export async function runDaily(): Promise<number> {
  let failures = 0;
  const attempt = async (label: string, work: () => Promise<unknown>) => {
    try {
      await work();
    } catch (err: any) {
      failures++;
      console.error(`${label} failed:`, err?.response?.data ?? err);
    }
  };

  const items = await prisma.plaidItem.findMany({ where: { status: "active" } });
  for (const item of items) {
    let token = "";
    await attempt(`Access to item ${item.id}`, async () => (token = decrypt(item.accessToken)));
    if (!token || isOtherEnvironment(token)) continue;
    await attempt(`Transactions for item ${item.id}`, () => syncTransactionsForItem(item.id, token));
    await attempt(`Investments for item ${item.id}`, () => syncInvestmentsForItem(item.id, token));
  }
  const workspaces = await prisma.workspace.findMany({ select: { id: true } });
  for (const { id } of workspaces) await attempt(`Snapshot for workspace ${id}`, () => takeDailySnapshot(id));
  await attempt("Repeating invoices", () => runRepeatingInvoices(toDay(dayString(new Date()))));

  console.log(`Daily job: ${items.length} banks, ${workspaces.length} workspaces, ${failures} failures`);
  return failures;
}

if (require.main === module) {
  runDaily()
    .then((failures) => (process.exitCode = failures > 0 ? 1 : 0))
    .catch((err) => {
      console.error("Daily job failed:", err);
      process.exitCode = 1;
    })
    .finally(() => prisma.$disconnect());
}
