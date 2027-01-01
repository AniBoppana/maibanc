import { prisma } from "../db/client";
import { dueAfter, type Frequency } from "./bills";
import { addDays, daysBetween } from "./dates";
import type { Tx } from "./manualTransactions";
import { multiply, percentOf, round2, shareOf, sumMoney } from "./money";

export const INVOICE_KINDS = ["invoice", "estimate"] as const;
export type InvoiceKind = (typeof INVOICE_KINDS)[number];

export type LineInput = { description: string; quantity: number; unitPrice: number; taxable: boolean };
export type TotalsInput = { lines: LineInput[]; taxRate: number; discountType: string | null; discountValue: number };

/**
 * Works out an invoice. The discount comes off before tax; when only some lines
 * are taxed, they bear their share of it.
 */
export function invoiceTotals({ lines, taxRate, discountType, discountValue }: TotalsInput) {
  const amounts = lines.map((l) => multiply(l.quantity, l.unitPrice));
  const subtotal = sumMoney(amounts);
  const discount = discountType === "percent" ? percentOf(subtotal, discountValue) : discountType === "amount" ? round2(discountValue) : 0;
  const taxed = sumMoney(amounts.filter((_, i) => lines[i].taxable));
  const taxedDiscount = subtotal > 0 ? shareOf(discount, taxed, subtotal) : 0;
  const tax = Math.max(0, percentOf(round2(taxed - taxedDiscount), taxRate));
  return { amounts, subtotal, discount, tax, total: round2(subtotal - discount + tax) };
}

export type InvoiceStatus = "draft" | "sent" | "partly_paid" | "paid" | "overdue" | "void" | "accepted" | "declined" | "expired";

export const paidSoFar = (invoice: { payments: { amount: number }[] }) => sumMoney(invoice.payments.map((p) => p.amount));

export function invoiceStatus(
  invoice: { kind: string; status: string; dueDate: Date; total: number; payments: { amount: number }[] },
  today: Date
): InvoiceStatus {
  if (invoice.status !== "sent") return invoice.status as InvoiceStatus;
  const late = invoice.dueDate < today;
  if (invoice.kind === "estimate") return late ? "expired" : "sent";
  const paid = paidSoFar(invoice);
  if (paid >= invoice.total) return "paid";
  if (late) return "overdue";
  return paid > 0 ? "partly_paid" : "sent";
}

const PREFIX = { invoice: "invoicePrefix", estimate: "estimatePrefix" } as const;
const NEXT = { invoice: "nextInvoice", estimate: "nextEstimate" } as const;
const numbered = (prefix: string, n: number) => `${prefix}${String(n).padStart(4, "0")}`;

/** The next free number. The settings row stays locked until the invoice is saved, so none is given out twice. */
export async function takeNumber(tx: Tx, workspaceId: string, kind: InvoiceKind): Promise<string> {
  for (;;) {
    const settings = await tx.businessSettings.upsert({
      where: { workspaceId },
      create: { workspaceId, [NEXT[kind]]: 2 },
      update: { [NEXT[kind]]: { increment: 1 } },
    });
    const number = numbered(settings[PREFIX[kind]], settings[NEXT[kind]] - 1);
    if (!(await tx.invoice.findUnique({ where: { workspaceId_kind_number: { workspaceId, kind, number } } }))) return number;
  }
}

/** Gives back the number of a deleted draft if it was the last one, so that numbers have no needless gaps. */
export async function returnNumber(tx: Tx, invoice: { workspaceId: string; kind: string; number: string }) {
  const kind = invoice.kind as InvoiceKind;
  const settings = await tx.businessSettings.findUnique({ where: { workspaceId: invoice.workspaceId } });
  if (!settings || invoice.number !== numbered(settings[PREFIX[kind]], settings[NEXT[kind]] - 1)) return;
  await tx.businessSettings.updateMany({
    where: { id: settings.id, [NEXT[kind]]: settings[NEXT[kind]] },
    data: { [NEXT[kind]]: { decrement: 1 } },
  });
}

type Content = {
  workspaceId: string;
  contactId: string;
  category: string;
  taxName: string;
  taxRate: number;
  discountType: string | null;
  discountValue: number;
  subtotal: number;
  discount: number;
  tax: number;
  total: number;
  notes: string | null;
  lines: (LineInput & { position: number; amount: number })[];
};

/** A new draft invoice with the same content as an estimate or an earlier invoice. */
export async function copyToInvoice(tx: Tx, source: Content, changes: { issueDate: Date; dueDate: Date; estimateId?: string; automatic?: boolean }) {
  const { workspaceId, contactId, category, taxName, taxRate, discountType, discountValue, subtotal, discount, tax, total, notes } = source;
  return tx.invoice.create({
    data: {
      workspaceId, contactId, category, taxName, taxRate, discountType, discountValue, subtotal, discount, tax, total, notes, ...changes,
      kind: "invoice",
      number: await takeNumber(tx, workspaceId, "invoice"),
      lines: {
        create: source.lines.map(({ position, description, quantity, unitPrice, amount, taxable }) => ({
          position, description, quantity, unitPrice, amount, taxable,
        })),
      },
    },
  });
}

/**
 * Makes the drafts that repeating invoices call for, up to and including
 * `today`. Moving the date on and making the draft happen together, so running
 * twice, or after missed days, gives exactly one draft for each date.
 */
export async function runRepeatingInvoices(today: Date): Promise<number> {
  const due = await prisma.repeatingInvoice.findMany({
    where: { nextDate: { lte: today }, invoice: { status: { not: "void" } } },
    include: { invoice: { include: { lines: true } } },
  });
  let made = 0;
  for (const repeat of due) {
    for (let date: Date | null = repeat.nextDate; date && date <= today && (!repeat.endDate || date <= repeat.endDate); ) {
      const issueDate: Date = date;
      const next = dueAfter(repeat.frequency as Frequency, repeat.firstDate, issueDate);
      if (!next) break;
      await prisma.$transaction(async (tx) => {
        const { count } = await tx.repeatingInvoice.updateMany({ where: { id: repeat.id, nextDate: issueDate }, data: { nextDate: next } });
        if (count === 0) return;
        const term = daysBetween(repeat.invoice.issueDate, repeat.invoice.dueDate);
        await copyToInvoice(tx, repeat.invoice, { issueDate, dueDate: addDays(issueDate, term), automatic: true });
        made++;
      });
      date = next;
    }
  }
  return made;
}

/** The basis asked for, or the one this workspace's statements open with. Null if it is neither. */
export async function basisOf(workspaceId: string, asked: unknown): Promise<"cash" | "accrual" | null> {
  if (asked === undefined) {
    const settings = await prisma.businessSettings.findUnique({ where: { workspaceId } });
    return settings?.basis === "accrual" ? "accrual" : "cash";
  }
  return asked === "cash" || asked === "accrual" ? asked : null;
}
