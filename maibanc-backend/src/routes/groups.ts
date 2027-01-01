import { Router } from "express";
import { z } from "zod";
import { prisma } from "../db/client";
import { audit } from "../middleware/audit";
import { addMoney, round2, sumMoney } from "../services/money";
import { getEffectiveCategoryAmounts } from "../services/effectiveCategories";

export const groupsRouter = Router();

const memberSchema = z.object({
  type: z.enum(["category", "account"]),
  value: z.string().min(1),
});

const bodySchema = z.object({
  name: z.string().min(1).max(80),
  members: z.array(memberSchema).min(1),
});

async function validateMembers(workspaceId: string, members: { type: string; value: string }[]) {
  const accountIds = members.filter((m) => m.type === "account").map((m) => m.value);
  if (accountIds.length === 0) return true;
  const owned = await prisma.account.count({
    where: { id: { in: accountIds }, item: { workspaceId } },
  });
  return owned === accountIds.length;
}

/**
 * GET /api/groups
 * Each group's total sums its members: an account member contributes its
 * live current balance; a category member contributes that category's
 * effective spend for the current month (the same window Budgets uses for
 * "spent so far"), since categories don't have a balance of their own.
 */
groupsRouter.get("/", async (req, res) => {
  const { workspaceId } = req;
  const groups = await prisma.groupedCategory.findMany({ where: { workspaceId }, orderBy: { createdAt: "asc" } });

  const accountIds = new Set<string>();
  for (const g of groups) {
    for (const m of g.members as { type: string; value: string }[]) {
      if (m.type === "account") accountIds.add(m.value);
    }
  }

  const [accounts, monthSpend] = await Promise.all([
    accountIds.size > 0
      ? prisma.account.findMany({
          where: { id: { in: Array.from(accountIds) }, item: { workspaceId } },
          select: { id: true, name: true, nickname: true, currentBalance: true },
        })
      : Promise.resolve([]),
    getEffectiveCategoryAmounts(workspaceId, { gte: new Date(new Date().getFullYear(), new Date().getMonth(), 1) }),
  ]);
  const accountById = new Map(accounts.map((a) => [a.id, a]));
  const spendByCategory = new Map<string, number>();
  for (const s of monthSpend) {
    spendByCategory.set(s.category, addMoney(spendByCategory.get(s.category) ?? 0, s.amount));
  }

  const result = groups.map((g) => {
    const members = g.members as { type: "category" | "account"; value: string }[];
    const items = members.map((m) => {
      if (m.type === "account") {
        const account = accountById.get(m.value);
        return {
          type: "account" as const,
          value: m.value,
          label: account ? account.nickname ?? account.name : "Unknown account",
          amount: account?.currentBalance ?? 0,
        };
      }
      return {
        type: "category" as const,
        value: m.value,
        label: m.value,
        amount: round2(spendByCategory.get(m.value) ?? 0),
      };
    });
    return {
      id: g.id,
      name: g.name,
      items,
      total: sumMoney(items.map((i) => i.amount)),
    };
  });

  res.json({ groups: result });
});

groupsRouter.post("/", async (req, res) => {
  const parsed = bodySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }
  if (!(await validateMembers(req.workspaceId, parsed.data.members))) {
    res.status(404).json({ error: "One or more account members were not found." });
    return;
  }

  const group = await prisma.groupedCategory.create({
    data: { workspaceId: req.workspaceId, name: parsed.data.name, members: parsed.data.members },
  });
  audit(res, `Added the category group "${group.name}"`, group.id);
  res.status(201).json({ group });
});

groupsRouter.patch("/:id", async (req, res) => {
  const parsed = bodySchema.partial().safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }
  const existing = await prisma.groupedCategory.findFirst({ where: { id: req.params.id, workspaceId: req.workspaceId } });
  if (!existing) {
    res.status(404).json({ error: "Group not found." });
    return;
  }
  if (parsed.data.members && !(await validateMembers(req.workspaceId, parsed.data.members))) {
    res.status(404).json({ error: "One or more account members were not found." });
    return;
  }

  const group = await prisma.groupedCategory.update({
    where: { id: existing.id },
    data: {
      ...(parsed.data.name ? { name: parsed.data.name } : {}),
      ...(parsed.data.members ? { members: parsed.data.members } : {}),
    },
  });
  audit(res, `Changed the category group "${group.name}"`);
  res.json({ group });
});

groupsRouter.delete("/:id", async (req, res) => {
  const existing = await prisma.groupedCategory.findFirst({ where: { id: req.params.id, workspaceId: req.workspaceId } });
  if (!existing) {
    res.status(404).json({ error: "Group not found." });
    return;
  }
  await prisma.groupedCategory.delete({ where: { id: existing.id } });
  audit(res, `Deleted the category group "${existing.name}"`);
  res.status(204).send();
});
