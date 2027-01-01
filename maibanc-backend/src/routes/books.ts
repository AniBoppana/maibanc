import { Router } from "express";
import { dayInput, today } from "../services/dates";
import { moneyOwed } from "../services/owed";

/** What the workspace owes and is owed, and its financial statements. */
export const booksRouter = Router();

/** GET /api/books/owed?asOf=YYYY-MM-DD — unpaid invoices and bills, by how late they are. */
booksRouter.get("/owed", async (req, res) => {
  const now = today(req);
  const asOf = req.query.asOf === undefined ? { success: true as const, data: now } : dayInput.safeParse(req.query.asOf);
  if (!asOf.success) {
    res.status(400).json({ error: "Use a date like 2026-01-31." });
    return;
  }
  res.json(await moneyOwed(req.workspaceId, asOf.data, now));
});
