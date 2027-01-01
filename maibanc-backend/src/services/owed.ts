import { prisma } from "../db/client";
import { owedDueDates, paidDate } from "./bills";
import { daysBetween, dayString } from "./dates";
import { round2, sumMoney } from "./money";

/** How late money is, by days past the due date. */
export const AGES = [
  { id: "current", label: "Not due yet", from: -Infinity },
  { id: "1-30", label: "1 to 30 days late", from: 1 },
  { id: "31-60", label: "31 to 60 days late", from: 31 },
  { id: "61-90", label: "61 to 90 days late", from: 61 },
  { id: "90+", label: "Over 90 days late", from: 91 },
] as const;
type Age = (typeof AGES)[number]["id"];

type Item = { id: string; who: string; label: string; dueDate: string; total: number; balance: number; daysLate: number; age: Age };

function item(asOf: Date, o: { id: string; who: string; label: string; startsOn: Date; dueDate: Date; amount: number; paid: { on: Date | null; amount: number }[] }): Item {
  const total = o.startsOn <= asOf ? o.amount : 0; // paid before it was billed: a credit until then
  const balance = round2(total - sumMoney(o.paid.filter((p) => p.on && p.on <= asOf).map((p) => p.amount)));
  const daysLate = Math.max(0, daysBetween(o.dueDate, asOf));
  const age = [...AGES].reverse().find((a) => daysLate >= a.from)!.id;
  return { id: o.id, who: o.who, label: o.label, dueDate: dayString(o.dueDate), total, balance, daysLate, age };
}

function aged(items: Item[]) {
  const open = items.filter((i) => i.balance !== 0).sort((a, b) => a.dueDate.localeCompare(b.dueDate));
  return {
    items: open,
    ages: AGES.map(({ id, label }) => ({ id, label, amount: sumMoney(open.filter((i) => i.age === id).map((i) => i.balance)) })),
    total: sumMoney(open.map((i) => i.balance)),
  };
}

/** Money owed to the workspace (invoices) and by it (bills marked as owed) on a day, by how late it is. */
export async function moneyOwed(workspaceId: string, asOf: Date, today: Date) {
  const transaction = { select: { id: true, date: true } } as const;
  const [invoices, bills] = await Promise.all([
    prisma.invoice.findMany({
      where: { workspaceId, kind: "invoice", status: "sent" },
      include: { contact: { select: { name: true } }, payments: { include: { transaction } } },
    }),
    prisma.bill.findMany({
      where: { workspaceId, billedDays: { not: null } },
      include: { contact: { select: { name: true } }, payments: { include: { transaction } }, parts: { include: { transaction } } },
    }),
  ]);
  const until = asOf < today ? asOf : today;
  return {
    asOf: dayString(asOf),
    receivable: aged(
      invoices.map((i) =>
        item(asOf, {
          id: i.id, who: i.contact.name, label: i.number, startsOn: i.issueDate, dueDate: i.dueDate, amount: i.total,
          paid: i.payments.map((p) => ({ on: paidDate(p), amount: p.amount })),
        })
      )
    ),
    payable: aged(
      bills.flatMap((b) =>
        owedDueDates(b, until).map((d) =>
          item(asOf, {
            id: b.id, who: b.contact?.name ?? b.name, label: b.reference ? `${b.name}, ${b.reference}` : b.name, startsOn: d.billedOn, dueDate: d.dueDate, amount: d.amount,
            paid: d.paid.map((p) => ({ on: paidDate(p), amount: p.amount })),
          })
        )
      )
    ),
  };
}
