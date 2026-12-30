import "dotenv/config";
import { prisma } from "../db/client";
import { decrypt } from "../services/encryption";
import { plaidClient } from "../services/plaidClient";

/** Run once after the API's address changes: linked banks keep the webhook URL they were created with. */
async function main() {
  const webhook = process.env.PLAID_WEBHOOK_URL;
  if (!webhook) throw new Error("PLAID_WEBHOOK_URL is not set.");
  const items = await prisma.plaidItem.findMany({ where: { status: { notIn: ["manual", "disconnected"] } } });
  for (const item of items) {
    try {
      await plaidClient.itemWebhookUpdate({ access_token: decrypt(item.accessToken), webhook });
      console.log(`Updated item ${item.id}`);
    } catch (err: any) {
      process.exitCode = 1;
      console.error(`Item ${item.id} failed:`, err?.response?.data ?? err);
    }
  }
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
