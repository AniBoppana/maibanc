import "dotenv/config";
import { prisma } from "../db/client";
import { decrypt } from "../services/encryption";
import { isOtherEnvironment, plaidClient } from "../services/plaidClient";

/** Run once after the API's address changes: linked banks keep the webhook URL they were created with. */
export async function updateWebhooks(): Promise<number> {
  let failures = 0;
  const webhook = process.env.PLAID_WEBHOOK_URL;
  if (!webhook) throw new Error("PLAID_WEBHOOK_URL is not set.");
  const items = await prisma.plaidItem.findMany({ where: { status: { notIn: ["manual", "disconnected"] } } });
  for (const item of items) {
    try {
      if (isOtherEnvironment(decrypt(item.accessToken))) continue;
      await plaidClient.itemWebhookUpdate({ access_token: decrypt(item.accessToken), webhook });
      console.log(`Updated item ${item.id}`);
    } catch (err: any) {
      failures++;
      console.error(`Item ${item.id} failed:`, err?.response?.data ?? err);
    }
  }
  return failures;
}

if (require.main === module) {
  updateWebhooks()
    .then((failures) => (process.exitCode = failures > 0 ? 1 : 0))
    .catch((err) => {
      console.error(err);
      process.exitCode = 1;
    })
    .finally(() => prisma.$disconnect());
}
