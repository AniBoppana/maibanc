import { Router } from "express";
import { prisma } from "../db/client";
import { addDays, dayString, today } from "../services/dates";
import { getBudgetPacing } from "../services/forecastService";
import { billStatus } from "../services/bills";
import { invoiceStatus, paidSoFar } from "../services/invoices";
import { getEffectiveCategoryAmounts } from "../services/effectiveCategories";

export const alertsRouter = Router();

const LOW_BALANCE_THRESHOLD = 100;
const UNUSUAL_SPEND_MULTIPLIER = 3;
const DAY_MS = 24 * 60 * 60 * 1000;

function readableCategory(category: string): string {
  return category
    .toLowerCase()
    .split("_")
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

/**
 * GET /api/alerts
 * Computes alerts on the fly from live data rather than storing them —
 * bills due, invoices to send or chase, low balances, budgets tracking over, and single transactions that are
 * unusually large for their category. In-app only: no email/push, so this
 * is cheap to recompute per request instead of needing a schedule + queue.
 */
alertsRouter.get("/", async (req, res) => {
  const { workspaceId } = req;
  const alerts: { id: string; severity: "warning" | "critical"; message: string }[] = [];

  const day = today(req);
  const bills = await prisma.bill.findMany({ where: { workspaceId, nextDue: { lte: addDays(day, 60) } }, orderBy: { nextDue: "asc" } });
  for (const b of bills) {
    const status = billStatus(b, day);
    if (status !== "overdue" && status !== "due") continue;
    const due = dayString(b.nextDue!);
    const when = b.nextDue!.toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "UTC" });
    alerts.push({
      // The due date is part of the id, so dismissing one reminder doesn't silence the next.
      id: `bill-${b.id}-${due}-${status}`,
      severity: status === "overdue" ? "critical" : "warning",
      message:
        status === "overdue"
          ? `${b.name} of $${b.amount.toFixed(2)} was due on ${when}.`
          : `${b.name} of $${b.amount.toFixed(2)} is due ${due === dayString(day) ? "today" : `on ${when}`}.`,
    });
  }

  const invoices = await prisma.invoice.findMany({
    where: { workspaceId, kind: "invoice", OR: [{ status: "sent", dueDate: { lt: day } }, { status: "draft", automatic: true }] },
    include: { contact: { select: { name: true } }, payments: true },
    orderBy: { dueDate: "asc" },
  });
  for (const i of invoices) {
    if (i.status === "draft") {
      alerts.push({ id: `invoice-draft-${i.id}`, severity: "warning", message: `Invoice ${i.number} for ${i.contact.name} repeats and is ready to check and send.` });
    } else if (invoiceStatus(i, day) === "overdue") {
      const owed = (i.total - paidSoFar(i)).toFixed(2);
      alerts.push({ id: `invoice-${i.id}-${dayString(i.dueDate)}`, severity: "warning", message: `${i.contact.name} still owes $${owed} on invoice ${i.number}, which is overdue.` });
    }
  }

  const accounts = await prisma.account.findMany({
    where: { workspaceId, type: "depository" },
    select: { id: true, name: true, nickname: true, currentBalance: true },
  });
  for (const a of accounts) {
    if (a.currentBalance != null && a.currentBalance < LOW_BALANCE_THRESHOLD) {
      const label = a.nickname ?? a.name;
      alerts.push({
        id: `low-balance-${a.id}`,
        severity: a.currentBalance < 0 ? "critical" : "warning",
        message:
          a.currentBalance < 0
            ? `${label} is overdrawn at $${a.currentBalance.toFixed(2)}.`
            : `${label} is running low at $${a.currentBalance.toFixed(2)}.`,
      });
    }
  }

  const pacing = await getBudgetPacing(workspaceId);
  for (const p of pacing) {
    if (!p.onTrack) {
      alerts.push({
        id: `budget-${p.category}`,
        severity: p.projectedPctOfBudget >= 125 ? "critical" : "warning",
        message: `${readableCategory(p.category)} is projected to hit $${p.projectedMonthEnd.toFixed(2)} this month, over ${p.available === p.budget ? `your $${p.budget.toFixed(2)} budget` : `the $${Math.max(0, p.available).toFixed(2)} available after rollover`}.`,
      });
    }
  }

  const now = new Date();
  const sevenDaysAgo = new Date(now.getTime() - 7 * DAY_MS);
  const threeMonthsAgo = new Date(now);
  threeMonthsAgo.setMonth(threeMonthsAgo.getMonth() - 3);

  const [recent, historical] = await Promise.all([
    getEffectiveCategoryAmounts(workspaceId, { gte: sevenDaysAgo }),
    getEffectiveCategoryAmounts(workspaceId, { gte: threeMonthsAgo, lte: sevenDaysAgo }),
  ]);

  const historicalByCategory = new Map<string, number[]>();
  for (const h of historical) {
    if (h.amount <= 0) continue; // refunds
    if (!historicalByCategory.has(h.category)) historicalByCategory.set(h.category, []);
    historicalByCategory.get(h.category)!.push(h.amount);
  }

  for (const r of recent) {
    const hist = historicalByCategory.get(r.category);
    // Require a few prior transactions before calling anything "unusual" —
    // otherwise a category used for the first time always looks like a spike.
    if (!hist || hist.length < 3) continue;
    const avg = hist.reduce((s, n) => s + n, 0) / hist.length;
    if (avg > 0 && r.amount > avg * UNUSUAL_SPEND_MULTIPLIER) {
      alerts.push({
        id: `unusual-${r.category}-${r.date.getTime()}-${r.amount}`,
        severity: "warning",
        message: `A $${r.amount.toFixed(2)} charge in ${readableCategory(r.category)} is well above your usual ~$${avg.toFixed(2)}.`,
      });
    }
  }

  res.json({ alerts });
});
