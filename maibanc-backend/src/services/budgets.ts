import { prisma } from "../db/client";
import { addMonths, dayString, monthStart } from "./dates";
import { loadLedger } from "./ledger";
import { addMoney, round2 } from "./money";

type RolloverBudget = { category: string; amount: number; rollover: boolean; rolloverFrom: Date | null; carryIn: number };

/** What is carried into the month starting `thisMonth`: each earlier month's budget, less what it spent. */
export function carriedInto(thisMonth: Date, budget: RolloverBudget, spentIn: (month: string) => number): number {
  if (!budget.rollover || !budget.rolloverFrom) return 0;
  let carried = budget.carryIn;
  for (let month = budget.rolloverFrom; month < thisMonth; month = addMonths(month, 1)) {
    carried = addMoney(addMoney(carried, budget.amount), -spentIn(dayString(month).slice(0, 7)));
  }
  return round2(carried);
}

/** Every budget with this month's spending, what was carried in, and what that makes available. */
export async function budgetsWithStatus(workspaceId: string, today = new Date()) {
  const thisMonth = monthStart(today);
  const budgets = await prisma.budget.findMany({ where: { workspaceId }, orderBy: { category: "asc" } });
  const from = budgets.reduce((first, b) => (b.rollover && b.rolloverFrom && b.rolloverFrom < first ? b.rolloverFrom : first), thisMonth);

  const spent = new Map<string, number>();
  for (const e of budgets.length > 0 ? await loadLedger(workspaceId, { from }) : []) {
    if (e.kind !== "spend") continue;
    const key = `${dayString(e.date).slice(0, 7)} ${e.category}`;
    spent.set(key, addMoney(spent.get(key) ?? 0, e.amount));
  }
  return budgets.map((b) => {
    const spentIn = (month: string) => spent.get(`${month} ${b.category}`) ?? 0;
    const carried = carriedInto(thisMonth, b, spentIn);
    return { ...b, carried, available: round2(b.amount + carried), spentSoFar: round2(spentIn(dayString(thisMonth).slice(0, 7))) };
  });
}
