import { Router } from "express";
import { z } from "zod";
import { prisma } from "../db/client";
import { audit, categoryName, dollars } from "../middleware/audit";

export const budgetsRouter = Router();

const budgetSchema = z.object({
  category: z.string().min(1),
  amount: z.number().positive(),
  period: z.literal("monthly").default("monthly"),
});

/**
 * GET /api/budgets
 * Returns all budgets in the workspace.
 */
budgetsRouter.get("/", async (req, res) => {
  const budgets = await prisma.budget.findMany({ where: { workspaceId: req.workspaceId } });
  res.json({ budgets });
});

/**
 * POST /api/budgets
 * Creates or updates a budget for a given category and period.
 * Body: { category: string, amount: number, period?: "monthly" }
 */
budgetsRouter.post("/", async (req, res) => {
  const parsed = budgetSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }

  const budget = await prisma.budget.upsert({
    where: {
      workspaceId_category_period: {
        workspaceId: req.workspaceId,
        category: parsed.data.category,
        period: parsed.data.period,
      },
    },
    create: { workspaceId: req.workspaceId, ...parsed.data },
    update: { amount: parsed.data.amount },
  });

  audit(res, `Set the ${categoryName(budget.category)} budget to ${dollars(budget.amount)}`, budget.id);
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
