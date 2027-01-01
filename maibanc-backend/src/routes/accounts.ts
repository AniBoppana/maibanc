import { randomUUID } from "node:crypto";
import { Router, type Request } from "express";
import { z } from "zod";
import { prisma } from "../db/client";
import { audit, dollars, recordAudit } from "../middleware/audit";
import { requireOwner } from "../middleware/auth";
import { ensureManualItem, netWorthOf } from "../services/accounts";
import { moveAccount } from "../services/moveAccount";
import { moneyInput } from "../services/money";

export const accountsRouter = Router();

/**
 * GET /api/accounts
 * Returns all accounts in the workspace with current balances.
 * Also returns a computed net worth (assets minus liabilities).
 */
accountsRouter.get("/", async (req, res) => {
  const accounts = await prisma.account.findMany({
    where: { workspaceId: req.workspaceId },
    include: {
      item: { select: { institutionName: true, status: true } },
    },
    orderBy: { type: "asc" },
  });

  res.json({
    accounts,
    ...netWorthOf(accounts),
  });
});

const manualSchema = z.object({
  name: z.string().trim().min(1).max(80),
  type: z.enum(["depository", "credit", "loan", "investment", "asset"]),
  subtype: z.string().trim().min(1).max(40).optional(),
  currentBalance: moneyInput,
  isBusiness: z.boolean().optional(),
});

/**
 * POST /api/accounts
 * Body: { name, type, currentBalance, subtype?, isBusiness? }
 * Adds an account kept by hand, such as cash, a private loan, or an asset with
 * its value. What is owed on a card or loan is a positive balance.
 */
accountsRouter.post("/", async (req, res) => {
  const parsed = manualSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Enter a name, a type and a balance." });
    return;
  }
  const { isBusiness, ...data } = parsed.data;
  const item = await ensureManualItem(req.workspaceId);
  if (await prisma.account.findFirst({ where: { itemId: item.id, name: data.name } })) {
    res.status(409).json({ error: `You already have an account named "${data.name}". Use a different name.` });
    return;
  }
  const account = await prisma.account.create({
    data: { ...data, workspaceId: req.workspaceId, itemId: item.id, plaidAccountId: `manual-${randomUUID()}`, isBusiness: req.isBusinessWorkspace || (isBusiness ?? false) },
  });
  audit(res, `Added the account ${account.name} with a balance of ${dollars(account.currentBalance ?? 0)}`, account.id);
  res.status(201).json({ account });
});

/** The account in the URL, if it is in this workspace and kept by hand. */
const findManual = (req: Request<{ id: string }>) =>
  prisma.account.findFirst({ where: { id: req.params.id, workspaceId: req.workspaceId, item: { status: "manual" } } });
const NOT_MANUAL = "Account not found, or kept up to date by a bank.";

/**
 * PATCH /api/accounts/:id
 * Body: { currentBalance: number }
 * Corrects the balance, or updates the value, of an account kept by hand.
 */
accountsRouter.patch("/:id", async (req, res) => {
  const parsed = manualSchema.pick({ currentBalance: true }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Enter a balance." });
    return;
  }
  const account = await findManual(req);
  if (!account) {
    res.status(404).json({ error: NOT_MANUAL });
    return;
  }
  const updated = await prisma.account.update({ where: { id: account.id }, data: parsed.data });
  audit(
    res,
    `Changed the balance of ${account.nickname ?? account.name} from ${account.currentBalance === null ? "none" : dollars(account.currentBalance)} to ${dollars(parsed.data.currentBalance)}`
  );
  res.json({ account: updated });
});

/** DELETE /api/accounts/:id — an account kept by hand, with all its transactions. */
accountsRouter.delete("/:id", requireOwner, async (req: Request<{ id: string }>, res) => {
  const account = await findManual(req);
  if (!account) {
    res.status(404).json({ error: NOT_MANUAL });
    return;
  }
  await prisma.account.delete({ where: { id: account.id } });
  audit(res, `Deleted the account ${account.nickname ?? account.name} and its transactions`);
  res.status(204).send();
});

/**
 * PATCH /api/accounts/:id/business
 * Body: { isBusiness: boolean }
 * Flags an account as business (vs. personal) for the Business P&L page.
 */
accountsRouter.patch("/:id/business", async (req, res) => {
  const { isBusiness } = req.body as { isBusiness?: boolean };
  if (typeof isBusiness !== "boolean") {
    res.status(400).json({ error: "isBusiness must be a boolean." });
    return;
  }
  if (req.isBusinessWorkspace && !isBusiness) {
    res.status(400).json({ error: "Every account in a business workspace is a business account." });
    return;
  }

  const account = await prisma.account.findFirst({
    where: { id: req.params.id, workspaceId: req.workspaceId },
  });
  if (!account) {
    res.status(404).json({ error: "Account not found." });
    return;
  }

  const updated = await prisma.account.update({
    where: { id: req.params.id },
    data: { isBusiness },
  });
  audit(res, `Marked ${account.nickname ?? account.name} as ${isBusiness ? "business" : "personal"}`);
  res.json({ account: updated });
});

/**
 * PATCH /api/accounts/:id/nickname
 * Body: { nickname: string | null }
 * Sets (or clears, with null) a display nickname for an account — purely
 * cosmetic, never sent to Plaid, never affects sync.
 */
accountsRouter.patch("/:id/nickname", async (req, res) => {
  const { nickname } = req.body as { nickname?: string | null };
  if (nickname !== null && typeof nickname !== "string") {
    res.status(400).json({ error: "nickname must be a string or null." });
    return;
  }
  const trimmed = nickname?.trim() || null;

  const account = await prisma.account.findFirst({
    where: { id: req.params.id, workspaceId: req.workspaceId },
  });
  if (!account) {
    res.status(404).json({ error: "Account not found." });
    return;
  }

  const updated = await prisma.account.update({
    where: { id: req.params.id },
    data: { nickname: trimmed },
  });
  audit(res, trimmed ? `Renamed ${account.nickname ?? account.name} to ${trimmed}` : `Cleared the nickname of ${account.name}`);
  res.json({ account: updated });
});

/**
 * PATCH /api/accounts/:id/workspace
 * Body: { workspaceId: string }
 * Moves an account to another workspace, such as from Personal to a business
 * when both are under one bank login. Needs an owner here, and someone who can
 * edit there.
 */
accountsRouter.patch("/:id/workspace", requireOwner, async (req: Request<{ id: string }>, res) => {
  const { workspaceId } = req.body as { workspaceId?: unknown };
  const account = await prisma.account.findFirst({ where: { id: req.params.id, workspaceId: req.workspaceId } });
  if (!account) {
    res.status(404).json({ error: "Account not found." });
    return;
  }
  const membership =
    typeof workspaceId === "string"
      ? await prisma.membership.findFirst({
          where: { workspaceId, userId: req.userId, role: { in: ["owner", "bookkeeper"] } },
          include: { workspace: true },
        })
      : null;
  if (!membership || membership.workspaceId === req.workspaceId) {
    res.status(400).json({ error: "Choose another workspace that you can edit." });
    return;
  }
  const { workspace } = membership;
  const name = account.nickname ?? account.name;
  if (!(await moveAccount(account.id, { id: workspace.id, isBusiness: workspace.personalForUserId === null }))) {
    res.status(409).json({ error: `${workspace.name} already has an account named "${account.name}".` });
    return;
  }
  await recordAudit(req, workspace.id, `Moved the account ${name} here`, account.id);
  audit(res, `Moved the account ${name} to ${workspace.name}`, account.id);
  res.status(204).send();
});
