import { addDays, addMonths } from "./dates";

export const FREQUENCIES = ["once", "weekly", "biweekly", "monthly", "quarterly", "yearly"] as const;
export type Frequency = (typeof FREQUENCIES)[number];

const STEP_DAYS: Partial<Record<Frequency, number>> = { weekly: 7, biweekly: 14 };
const STEP_MONTHS: Partial<Record<Frequency, number>> = { monthly: 1, quarterly: 3, yearly: 12 };

/** The due date after `due`, counting from the first one. Null for a one-time bill. */
export function dueAfter(frequency: Frequency, firstDue: Date, due: Date): Date | null {
  const days = STEP_DAYS[frequency];
  if (days) return addDays(due, days);
  const step = STEP_MONTHS[frequency];
  if (!step) return null;
  const elapsed = (due.getUTCFullYear() - firstDue.getUTCFullYear()) * 12 + due.getUTCMonth() - firstDue.getUTCMonth();
  return addMonths(firstDue, elapsed + step);
}

export type BillStatus = "overdue" | "due" | "upcoming" | "settled";

export function billStatus(bill: { nextDue: Date | null; remindDays: number }, today: Date): BillStatus {
  if (!bill.nextDue) return "settled";
  if (bill.nextDue < today) return "overdue";
  return bill.nextDue <= addDays(today, bill.remindDays) ? "due" : "upcoming";
}
