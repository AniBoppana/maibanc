import { addDays, addMonths } from "./dates";
import { round2, sumMoney } from "./money";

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

type Paid = { dueDate: Date; paidOn: Date | null; amount: number; transaction?: { id: string; date: Date } | null };
export type OwedBill = {
  amount: number;
  frequency: string;
  firstDue: Date;
  nextDue: Date | null;
  billedDays: number | null;
  owedFrom: Date | null;
  payments: Paid[];
  parts: Paid[];
};

/** When a payment happened: the bank's date, once it is matched. */
export const paidDate = (p: { paidOn: Date | null; transaction?: { date: Date } | null }) => p.transaction?.date ?? p.paidOn;

/** What is left of the due date a bill is at. */
export const leftToPay = (bill: { amount: number; nextDue: Date | null; parts: { dueDate: Date; amount: number }[] }) =>
  Math.max(0, round2(bill.amount - sumMoney(bill.parts.filter((p) => p.dueDate.getTime() === bill.nextDue?.getTime()).map((p) => p.amount))));

/**
 * Every due date of a bill that counts as money owed and was billed by `until`,
 * with what was paid on it. A settled one cost what was paid; an open one is
 * expected to cost the bill's amount.
 */
export function owedDueDates(bill: OwedBill, until: Date) {
  const { billedDays, owedFrom } = bill;
  if (billedDays === null || !owedFrom) return [];
  const list: { dueDate: Date; billedOn: Date; amount: number; paid: Paid[] }[] = [];
  const add = (dueDate: Date, settled: Paid | null) => {
    const paid = [...bill.parts.filter((p) => p.dueDate.getTime() === dueDate.getTime()), ...(settled && settled.amount > 0 ? [settled] : [])];
    const total = sumMoney(paid.map((p) => p.amount));
    list.push({ dueDate, billedOn: addDays(dueDate, -billedDays), amount: settled ? total : Math.max(bill.amount, total), paid });
  };
  for (const p of bill.payments) if (p.dueDate >= owedFrom) add(p.dueDate, p);
  const settledDates = new Set(bill.payments.map((p) => p.dueDate.getTime()));
  for (let due = bill.nextDue; due && addDays(due, -billedDays) <= until; due = dueAfter(bill.frequency as Frequency, bill.firstDue, due)) {
    if (due >= owedFrom && !settledDates.has(due.getTime())) add(due, null);
  }
  return list.filter((d) => d.amount > 0);
}
