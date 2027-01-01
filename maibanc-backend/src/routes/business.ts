import { Router } from "express";
import { prisma } from "../db/client";
import { requireAuth } from "../middleware/auth";
import { businessPnlReport } from "../services/reportsService";
import { estimateAnnualTax } from "../services/taxConstants";

export const businessRouter = Router();

/**
 * GET /api/business/pnl?months=12
 * Income vs. expenses per month for accounts flagged isBusiness, plus a
 * quarterly estimated-tax figure (federal + CA) from the trailing 12
 * months' real net income, annualized.
 */
businessRouter.get("/pnl", requireAuth, async (req, res) => {
  const months = Math.min(24, Math.max(1, Number(req.query.months ?? 12)));
  const since = new Date();
  since.setMonth(since.getMonth() - months);

  const [report, businessAccounts] = await Promise.all([
    businessPnlReport(req.userId!, { from: since }),
    prisma.account.count({ where: { item: { userId: req.userId! }, isBusiness: true } }),
  ]);

  res.json({
    ...report,
    hasBusinessAccounts: businessAccounts > 0,
    estimatedTax: estimateAnnualTax((report.netIncome / months) * 12),
  });
});
