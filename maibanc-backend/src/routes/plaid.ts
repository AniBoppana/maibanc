import { Router } from "express";
import { CountryCode, Products } from "plaid";
import { plaidClient } from "../services/plaidClient";
import { encrypt, decrypt } from "../services/encryption";
import { prisma } from "../db/client";
import { audit } from "../middleware/audit";
import { requireOwner } from "../middleware/auth";
import { syncTransactionsForItem } from "../services/transactionSync";
import { disconnectKeepingHistory, saveLinkedAccounts } from "../services/bankConnections";
import { syncInvestmentsForItem } from "../services/investmentsSync";
import { verifyPlaidWebhook } from "../services/plaidWebhookVerify";

/** Connecting and disconnecting banks is for owners; any member can see what is connected. */
export const plaidRouter = Router();

/** Called by Plaid itself, so it is mounted without signing in. */
export const plaidWebhookRouter = Router();

/**
 * POST /api/plaid/link-token
 * Creates a Link token so the client can open Plaid Link.
 */
plaidRouter.post("/link-token", requireOwner, async (req, res) => {
  audit(res, null);
  try {
    const response = await plaidClient.linkTokenCreate({
      user: { client_user_id: req.userId },
      client_name: process.env.PLAID_CLIENT_NAME ?? "Personal Finance App",
      products: [Products.Transactions, Products.Investments],
      country_codes: [CountryCode.Us],
      language: "en",
      webhook: process.env.PLAID_WEBHOOK_URL || undefined,
      // Required for OAuth institutions (Fidelity, many large brokerages):
      // Plaid navigates the whole tab to the bank's login page, then back to
      // this exact URL. Must also be registered in the Plaid Dashboard under
      // Team Settings -> API -> Allowed redirect URIs.
      redirect_uri: process.env.PLAID_REDIRECT_URI || undefined,
    });
    res.json({ linkToken: response.data.link_token });
  } catch (err: any) {
    console.error("link-token error:", err?.response?.data ?? err);
    res.status(500).json({ error: "Bank linking is unavailable right now. Please try again in a few minutes." });
  }
});

/**
 * POST /api/plaid/link-token/update
 * Creates a Link token in "update mode" for an item that needs
 * re-authentication (e.g. a bank forced a re-login). Reuses the item's
 * existing access token instead of creating a new connection, so accounts,
 * transaction history, and IDs stay the same after the user reconnects.
 */
plaidRouter.post("/link-token/update", requireOwner, async (req, res) => {
  audit(res, null);
  const { itemId } = req.body as { itemId?: string };
  if (!itemId) {
    res.status(400).json({ error: "itemId is required." });
    return;
  }

  const item = await prisma.plaidItem.findFirst({ where: { id: itemId, workspaceId: req.workspaceId } });
  if (!item) {
    res.status(404).json({ error: "Item not found." });
    return;
  }

  try {
    const response = await plaidClient.linkTokenCreate({
      user: { client_user_id: req.userId },
      client_name: process.env.PLAID_CLIENT_NAME ?? "Personal Finance App",
      country_codes: [CountryCode.Us],
      language: "en",
      access_token: decrypt(item.accessToken),
      webhook: process.env.PLAID_WEBHOOK_URL || undefined,
      redirect_uri: process.env.PLAID_REDIRECT_URI || undefined,
    });
    res.json({ linkToken: response.data.link_token });
  } catch (err: any) {
    console.error("link-token update error:", err?.response?.data ?? err);
    res.status(500).json({ error: "This bank could not be reconnected right now. Please try again in a few minutes." });
  }
});

/**
 * POST /api/plaid/exchange-public-token
 * Body: { publicToken: string }
 * Exchanges the short-lived public token from Plaid Link for a permanent
 * access token, stores it encrypted, syncs accounts and initial transactions.
 */
plaidRouter.post("/exchange-public-token", requireOwner, async (req, res) => {
  const { publicToken } = req.body as { publicToken?: string };
  if (!publicToken) {
    res.status(400).json({ error: "publicToken is required." });
    return;
  }

  try {
    const exchange = await plaidClient.itemPublicTokenExchange({ public_token: publicToken });
    const accessToken = exchange.data.access_token;
    const plaidItemId = exchange.data.item_id;

    const itemInfo = await plaidClient.itemGet({ access_token: accessToken });
    const institutionId = itemInfo.data.item.institution_id ?? null;

    let institutionName: string | null = null;
    if (institutionId) {
      const inst = await plaidClient.institutionsGetById({
        institution_id: institutionId,
        country_codes: [CountryCode.Us],
      });
      institutionName = inst.data.institution.name;
    }

    const item = await prisma.plaidItem.create({
      data: {
        workspaceId: req.workspaceId,
        plaidItemId,
        accessToken: encrypt(accessToken),
        institutionId,
        institutionName,
      },
    });

    const accountsResp = await plaidClient.accountsGet({ access_token: accessToken });
    await saveLinkedAccounts(req, item.id, institutionId, accountsResp.data.accounts);

    // A freshly linked real (non-sandbox) institution often hasn't finished
    // Plaid's own background historical pull yet — /transactions/sync can
    // legitimately come back empty or with PRODUCT_NOT_READY at this exact
    // moment. That's not a failure to link the account (already created
    // above), just a "not ready yet": the SYNC_UPDATES_AVAILABLE webhook (or
    // the manual Sync button) picks up the rest once Plaid finishes. Letting
    // this throw here would 500 the whole response despite the account
    // having linked successfully.
    try {
      await syncTransactionsForItem(item.id, accessToken);
    } catch (err: any) {
      console.error(`Initial transaction sync failed for item ${item.id}:`, err?.response?.data ?? err);
    }
    try {
      await syncInvestmentsForItem(item.id, accessToken);
    } catch (err: any) {
      console.error(`Initial investments sync failed for item ${item.id}:`, err?.response?.data ?? err);
    }

    audit(res, `Connected ${institutionName ?? "a bank"} with ${accountsResp.data.accounts.length} accounts`, item.id);
    res.json({
      itemId: item.id,
      institutionName,
      accountCount: accountsResp.data.accounts.length,
    });
  } catch (err: any) {
    console.error("exchange-public-token error:", err?.response?.data ?? err);
    res.status(500).json({ error: "The bank was not connected. Please try linking it again." });
  }
});

/**
 * GET /api/plaid/items
 * Lists the banks linked in this workspace, and those linked in another one
 * that have accounts here (managedHere: false), with this workspace's accounts.
 */
plaidRouter.get("/items", async (req, res) => {
  const items = await prisma.plaidItem.findMany({
    where: { OR: [{ workspaceId: req.workspaceId }, { accounts: { some: { workspaceId: req.workspaceId } } }] },
    select: {
      id: true,
      workspaceId: true,
      institutionName: true,
      institutionId: true,
      status: true,
      errorCode: true,
      createdAt: true,
      accounts: {
        where: { workspaceId: req.workspaceId },
        select: {
          id: true,
          name: true,
          nickname: true,
          type: true,
          mask: true,
          currentBalance: true,
          isBusiness: true,
        },
      },
    },
  });
  res.json({
    items: items
      .map(({ workspaceId, ...item }) => ({ ...item, managedHere: workspaceId === req.workspaceId }))
      .filter((item) => item.accounts.length > 0 || !["manual", "disconnected"].includes(item.status)),
  });
});

/**
 * DELETE /api/plaid/items/:id?history=keep|delete
 * Revokes the bank connection. History is kept unless deletion is asked for
 * explicitly; for file imports and already disconnected banks, which have no
 * connection left to revoke, deletion is the only thing this can do.
 */
plaidRouter.delete("/items/:id", requireOwner, async (req, res) => {
  const item = await prisma.plaidItem.findFirst({ where: { id: req.params.id, workspaceId: req.workspaceId } });
  if (!item) {
    res.status(404).json({ error: "Item not found." });
    return;
  }
  const linked = item.status !== "manual" && item.status !== "disconnected";
  const deleteHistory = req.query.history === "delete";
  if (!linked && !deleteHistory) {
    res.status(400).json({ error: "This account is not linked to a bank. Its history can only be deleted." });
    return;
  }

  if (linked) {
    try {
      await plaidClient.itemRemove({ access_token: decrypt(item.accessToken) });
    } catch (err: any) {
      // Proceed locally even if Plaid revocation fails
      console.error(`Plaid item removal failed for item ${item.id}:`, err?.response?.data ?? err);
    }
  }
  // Accounts moved to another workspace keep their history whatever is chosen here.
  const elsewhere = await prisma.account.count({ where: { itemId: item.id, workspaceId: { not: req.workspaceId } } });
  if (deleteHistory && elsewhere === 0) {
    await prisma.plaidItem.delete({ where: { id: item.id } });
  } else {
    if (linked) await disconnectKeepingHistory(item.id);
    if (deleteHistory) await prisma.account.deleteMany({ where: { itemId: item.id, workspaceId: req.workspaceId } });
  }
  const bank = item.institutionName ?? "a bank";
  audit(res, deleteHistory ? `Deleted ${bank} and all its history` : `Disconnected ${bank}, keeping its history`);
  res.status(204).send();
});

/**
 * POST /api/plaid/items/:id/reconnected
 * Called by the client right after Plaid Link's update-mode flow reports
 * success, to clear the item's error state immediately rather than waiting
 * on the next webhook.
 */
plaidRouter.post("/items/:id/reconnected", requireOwner, async (req, res) => {
  const item = await prisma.plaidItem.findFirst({ where: { id: req.params.id, workspaceId: req.workspaceId } });
  if (!item) {
    res.status(404).json({ error: "Item not found." });
    return;
  }
  await prisma.plaidItem.update({
    where: { id: item.id },
    data: { status: "active", errorCode: null },
  });
  audit(res, `Reconnected ${item.institutionName ?? "a bank"}`);
  res.status(204).send();
});

/**
 * POST /api/plaid/webhook
 * Plaid calls this when new transaction data is ready or an item errors.
 * Verifies Plaid's signature (Plaid-Verification header) before trusting
 * the payload — see services/plaidWebhookVerify.ts.
 */
plaidWebhookRouter.post("/", async (req, res) => {
  const verified = await verifyPlaidWebhook(req.header("Plaid-Verification"), req.rawBody);
  if (!verified) {
    res.status(401).json({ error: "Invalid webhook signature." });
    return;
  }

  const { webhook_type, webhook_code, item_id, error } = req.body ?? {};

  try {
    if (
      webhook_type === "TRANSACTIONS" &&
      (webhook_code === "SYNC_UPDATES_AVAILABLE" || webhook_code === "DEFAULT_UPDATE")
    ) {
      const item = await prisma.plaidItem.findUnique({ where: { plaidItemId: item_id } });
      if (item) {
        const accessToken = decrypt(item.accessToken);
        await syncTransactionsForItem(item.id, accessToken);
      }
    }

    if (webhook_type === "ITEM" && webhook_code === "ERROR") {
      await prisma.plaidItem.updateMany({
        where: { plaidItemId: item_id },
        data: { status: "error", errorCode: error?.error_code ?? null },
      });
    }

    if (webhook_type === "ITEM" && webhook_code === "PENDING_EXPIRATION") {
      await prisma.plaidItem.updateMany({
        where: { plaidItemId: item_id },
        data: { status: "expiring" },
      });
    }

    res.sendStatus(200);
  } catch (err) {
    console.error("Webhook handling error:", err);
    // Plaid retries anything other than a 200, and every step above is safe to repeat.
    res.sendStatus(500);
  }
});
