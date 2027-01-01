import { Router } from "express";
import { z } from "zod";
import { prisma } from "../db/client";
import { audit, categoryName, dollars } from "../middleware/audit";
import { budgetsWithStatus } from "../services/budgets";
import { monthStart, today } from "../services/dates";
import { positiveMoney } from "../services/money";

export const budgetsRouter = Router();

const budgetSchema = z.object({
  category: z.string().min(1),
  amount: positiveMoney,
  period: z.literal("monthly").default("monthly"),
  rollover: z.boolean().optional(),
});

/**
 * GET /api/budgets
 * Returns all budgets in the workspace, with this month's spending and, for
 * budgets that roll over, what was carried in and is available.
 */
budgetsRouter.get("/", async (req, res) => {
  const budgets = await budgetsWithStatus(req.workspaceId, today(req));
  res.json({ budgets });
});

/**
 * POST /api/budgets
 * Creates or updates a budget for a given category and period.
 * Body: { category: string, amount: number, period?: "monthly", rollover?: boolean }
 * Turning rollover on counts from the current month. What has been carried so
 * far is kept when the amount changes, and dropped when rollover is turned off.
 */
budgetsRouter.post("/", async (req, res) => {
  const parsed = budgetSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }

  const { category, period, amount } = parsed.data;
  const now = today(req);
  const current = (await budgetsWithStatus(req.workspaceId, now)).find((b) => b.category === category && b.period === period);
  const rollover = parsed.data.rollover ?? current?.rollover ?? false;
  // Settle what was carried under the old amount, so the new one only counts from this month.
  const data = {
    amount,
    rollover,
    rolloverFrom: rollover ? monthStart(now) : null,
    carryIn: rollover && current ? current.carried : 0,
  };
  const budget = await prisma.budget.upsert({
    where: { workspaceId_category_period: { workspaceId: req.workspaceId, category, period } },
    create: { workspaceId: req.workspaceId, category, period, ...data },
    update: data,
  });

  audit(res, `Set the ${categoryName(budget.category)} budget to ${dollars(budget.amount)}${rollover ? ", rolling over" : ""}`, budget.id);
  res.status(201).json({ budget });
});

/**
 * DELETE /api/budgets/:id
 * Deletes a budget by id.
 */
budgetsRouter.delete("/:id", async (req, res) => {
  const budget = await prisma.budget.findFirst({ where: { id: req.params.id, workspaceId: req.workspaceId } });
  if (!budget) {
    res.status(404).json({ error: "Budget not found." });
    return;
  }
  await prisma.budget.delete({ where: { id: req.params.id } });
  audit(res, `Deleted the ${categoryName(budget.category)} budget of ${dollars(budget.amount)}`);
  res.status(204).send();
});
