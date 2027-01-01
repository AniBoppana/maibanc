import { Router } from "express";
import { dayInput, daysBetween, today } from "../services/dates";
import {
  getCategoryAverages,
  detectRecurring,
  getBudgetPacing,
  getBalanceProjection,
  getCalendarItems,
} from "../services/forecastService";

export const forecastRouter = Router();

/**
 * GET /api/forecast
 * One-stop response for the dashboard. Returns:
 *   - categoryAverages: monthly average spend per category (trailing 3 months)
 *   - recurring: auto-detected subscriptions and recurring bills
 *   - budgetPacing: how each budget is tracking vs month-to-date spend
 *   - balanceProjection: estimated end-of-month balance from what usually still happens this month
 */
forecastRouter.get("/", async (req, res) => {
  try {
    const [categoryAverages, recurring, budgetPacing, balanceProjection] = await Promise.all([
      getCategoryAverages(req.workspaceId),
      detectRecurring(req.workspaceId, today(req)),
      getBudgetPacing(req.workspaceId, today(req)),
      getBalanceProjection(req.workspaceId, today(req)),
    ]);

    res.json({ categoryAverages, recurring, budgetPacing, balanceProjection });
  } catch (err) {
    console.error("Forecast error:", err);
    res.status(500).json({ error: "Failed to compute forecast." });
  }
});

/** GET /api/forecast/calendar?from=YYYY-MM-DD&to=YYYY-MM-DD — bills and expected charges by day, for up to about two months. */
forecastRouter.get("/calendar", async (req, res) => {
  const from = dayInput.safeParse(req.query.from);
  const to = dayInput.safeParse(req.query.to);
  if (!from.success || !to.success || from.data > to.data || daysBetween(from.data, to.data) > 62) {
    res.status(400).json({ error: "Choose a range of up to two months." });
    return;
  }
  res.json({ items: await getCalendarItems(req.workspaceId, from.data, to.data, today(req)) });
});
