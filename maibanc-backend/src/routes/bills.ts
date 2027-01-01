import { Router, type Request } from "express";
import { z } from "zod";
import { prisma } from "../db/client";
import { audit, dollars } from "../middleware/audit";
import { attempt, Refusal } from "../middleware/refusal";
import { billStatus, dueAfter, FREQUENCIES, leftToPay, type Frequency } from "../services/bills";
import { addDays, dayInput, daysBetween, dayString, readableDay, today } from "../services/dates";
import { detectRecurring } from "../services/forecastService";
import type { Tx } from "../services/manualTransactions";
import { claimTransaction, countAs, findMatches, releaseTransaction } from "../services/matching";
import { positiveMoney } from "../services/money";

export const billsRouter = Router();

const findOwn = (req: Request<{ id: string }>) =>
  prisma.bill.findFirst({ where: { id: req.params.id, workspaceId: req.workspaceId } });

const matchedTransaction = { select: { id: true, name: true, merchantName: true } } as const;
const payment = (p: {
  id: string; dueDate: Date; paidOn: Date | null; amount: number; transaction: { id: string; name: string; merchantName: string | null } | null;
}) => ({
  id: p.id,
  dueDate: dayString(p.dueDate),
  paidOn: p.paidOn && dayString(p.paidOn),
  amount: p.amount,
  transaction: p.transaction && { id: p.transaction.id, name: p.transaction.merchantName ?? p.transaction.name },
});

/**
 * GET /api/bills?today=YYYY-MM-DD
 * Bills by due date, and regular charges seen in transactions that could be added as bills.
 */
billsRouter.get("/", async (req, res) => {
  const now = today(req);
  const [bills, recurring] = await Promise.all([
    prisma.bill.findMany({
      where: { workspaceId: req.workspaceId },
      include: {
        account: { select: { id: true, name: true, nickname: true } },
        contact: { select: { id: true, name: true } },
        payments: { orderBy: { dueDate: "desc" }, take: 12, include: { transaction: matchedTransaction } },
        parts: { orderBy: { createdAt: "desc" }, include: { transaction: matchedTransaction } },
      },
      orderBy: [{ nextDue: { sort: "asc", nulls: "last" } }, { name: "asc" }],
    }),
    detectRecurring(req.workspaceId),
  ]);
  const known = new Set(bills.map((b) => b.name.toLowerCase()));
  res.json({
    bills: bills.map((b) => ({
      id: b.id,
      name: b.name,
      amount: b.amount,
      category: b.category,
      frequency: b.frequency,
      nextDue: b.nextDue && dayString(b.nextDue),
      remindDays: b.remindDays,
      status: billStatus(b, now),
      account: b.account && { id: b.account.id, name: b.account.nickname ?? b.account.name },
      vendor: b.contact,
      reference: b.reference,
      // When the due date it is at was billed, if it counts as money owed.
      billedOn: b.billedDays === null ? null : dayString(addDays(b.nextDue ?? b.firstDue, -b.billedDays)),
      left: b.nextDue && leftToPay(b),
      payments: b.payments.map(payment),
      parts: b.parts.map(payment),
    })),
    suggestions: recurring
      .filter((r) => !known.has(r.merchant.toLowerCase()))
      .map((r) => ({ name: r.merchant, amount: r.averageAmount, category: r.category, nextDue: dayString(r.nextExpected) })),
  });
});

const fields = {
  name: z.string().trim().min(1).max(80),
  amount: positiveMoney,
  category: z.string().trim().min(1).max(60).nullable(),
  accountId: z.string().nullable(),
  frequency: z.enum(FREQUENCIES),
  nextDue: dayInput,
  remindDays: z.number().int().min(0).max(60),
  contactId: z.string().nullable(),
  reference: z.string().trim().max(60).transform((s) => s || null).nullable(),
  billedOn: dayInput.nullable(),
};
const createSchema = z.object({
  ...fields,
  category: fields.category.default(null),
  accountId: fields.accountId.default(null),
  remindDays: fields.remindDays.default(3),
  contactId: fields.contactId.default(null),
  reference: fields.reference.default(null),
  billedOn: fields.billedOn.default(null),
});

const ownsAccount = async (req: Request<any>, accountId: string | null | undefined) =>
  !accountId || (await prisma.account.count({ where: { id: accountId, workspaceId: req.workspaceId } })) === 1;

const ownsVendor = async (req: Request<any>, contactId: string | null | undefined) =>
  !contactId || (await prisma.contact.count({ where: { id: contactId, workspaceId: req.workspaceId } })) === 1;

/** How long before its due date a bill arrives; null if it arrives after, or so long before that it must be a mistake. */
function billedDaysOf(billedOn: Date, due: Date) {
  const days = daysBetween(billedOn, due);
  return days >= 0 && days <= 366 ? days : null;
}
const BILLED_LATE = "The bill date has to be on or before the due date, and within a year of it.";

/**
 * POST /api/bills
 * Body: { name, amount, frequency, nextDue, category?, accountId?, remindDays?, contactId?, reference?, billedOn? }
 * With billedOn, the bill counts as money owed from that day (services/bills.ts).
 */
billsRouter.post("/", async (req, res) => {
  const parsed = createSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Enter a name, an amount above zero, and a due date." });
    return;
  }
  if (!(await ownsAccount(req, parsed.data.accountId))) {
    res.status(404).json({ error: "Account not found." });
    return;
  }
  if (!(await ownsVendor(req, parsed.data.contactId))) {
    res.status(404).json({ error: "Vendor not found." });
    return;
  }
  const { billedOn, ...data } = parsed.data;
  const billedDays = billedOn && billedDaysOf(billedOn, data.nextDue);
  if (billedOn && billedDays === null) {
    res.status(400).json({ error: BILLED_LATE });
    return;
  }
  const bill = await prisma.bill.create({
    data: { ...data, workspaceId: req.workspaceId, firstDue: data.nextDue, billedDays, owedFrom: billedOn ? data.nextDue : null },
  });
  audit(res, `Added the bill "${bill.name}" of ${dollars(bill.amount)}, due ${readableDay(parsed.data.nextDue)}`, bill.id);
  res.status(201).json({ bill: { id: bill.id } });
});

/**
 * PATCH /api/bills/:id — any of the same fields. A new due date or frequency
 * restarts the schedule from there. Setting billedOn on a bill that was only a
 * reminder makes it count as money owed from its next due date on.
 */
billsRouter.patch("/:id", async (req, res) => {
  const parsed = z.object(fields).partial().safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Check the amount and the due date." });
    return;
  }
  const bill = await findOwn(req);
  if (!bill || !(await ownsAccount(req, parsed.data.accountId))) {
    res.status(404).json({ error: bill ? "Account not found." : "Bill not found." });
    return;
  }
  if (!(await ownsVendor(req, parsed.data.contactId))) {
    res.status(404).json({ error: "Vendor not found." });
    return;
  }
  const { billedOn, ...data } = parsed.data;
  const due = data.nextDue ?? bill.nextDue ?? bill.firstDue;
  const billedDays = billedOn ? billedDaysOf(billedOn, due) : billedOn;
  if (billedOn && billedDays === null) {
    res.status(400).json({ error: BILLED_LATE });
    return;
  }
  const owed = billedDays === undefined ? bill.billedDays !== null : billedDays !== null;
  const owedFrom = !owed ? null : bill.owedFrom && bill.owedFrom < due ? bill.owedFrom : due;
  const restart = data.nextDue ?? (data.frequency && data.frequency !== bill.frequency ? bill.nextDue : null);
  await prisma.$transaction([
    prisma.bill.update({
      where: { id: bill.id },
      data: { ...data, billedDays, owedFrom, ...(restart ? { firstDue: restart, nextDue: restart } : {}) },
    }),
    // What was already paid on this due date goes with it.
    ...(restart && bill.nextDue ? [prisma.billPartPayment.updateMany({ where: { billId: bill.id, dueDate: bill.nextDue }, data: { dueDate: restart } })] : []),
  ]);
  audit(res, `Changed the bill "${parsed.data.name ?? bill.name}"`);
  res.status(204).send();
});

billsRouter.delete("/:id", async (req, res) => {
  const bill = await findOwn(req);
  if (!bill) {
    res.status(404).json({ error: "Bill not found." });
    return;
  }
  await prisma.bill.delete({ where: { id: bill.id } });
  audit(res, `Deleted the bill "${bill.name}"`);
  res.status(204).send();
});

const settleSchema = z.object({
  dueDate: dayInput,
  paidOn: dayInput.optional(),
  amount: positiveMoney.optional(),
  transactionId: z.string().optional(),
  part: z.boolean().optional(),
});

/** Loads the bill in the URL and holds it until the change is done. */
async function lockOwn(tx: Tx, req: Request<any>) {
  await tx.$queryRaw`SELECT 1 FROM "Bill" WHERE "id" = ${req.params.id} AND "workspaceId" = ${req.workspaceId} FOR UPDATE`;
  const bill = await tx.bill.findFirst({
    where: { id: req.params.id, workspaceId: req.workspaceId },
    include: { payments: { orderBy: { dueDate: "desc" } }, parts: { orderBy: { createdAt: "desc" } } },
  });
  if (!bill) throw new Refusal(404, "Bill not found.");
  return bill;
}

async function claim(tx: Tx, req: Request<any>, transactionId: string) {
  const matched = await claimTransaction(tx, req.workspaceId, transactionId, "out");
  if (!matched) throw new Refusal(404, "Transaction not found.");
  return matched;
}
const notEnough = (left: number) => new Refusal(409, `Only ${dollars(left)} of that transaction is not matched yet.`);

/**
 * POST /api/bills/:id/pay  — Body: { dueDate, paidOn?, amount?, transactionId?, part? }
 * POST /api/bills/:id/skip — Body: { dueDate }
 * Settles one due date and moves the bill to its next. Naming the due date
 * means a second click cannot settle the one after it. Pays nobody: it is a
 * record. With transactionId it is that bank transaction, or some of it. With
 * part, an amount below what is left leaves the due date open.
 */
for (const action of ["pay", "skip"] as const) {
  billsRouter.post(`/:id/${action}`, async (req: Request<{ id: string }>, res) => {
    const parsed = settleSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Check the amount and the dates." });
      return;
    }
    const { dueDate, transactionId, part } = parsed.data;
    const done = await attempt(res, () =>
      prisma.$transaction(async (tx) => {
        const bill = await lockOwn(tx, req);
        if (bill.nextDue?.getTime() !== dueDate.getTime()) throw new Refusal(409, "That due date is already settled.");
        const nextDue = dueAfter(bill.frequency as Frequency, bill.firstDue, dueDate);
        const key = { billId: bill.id, dueDate };
        let paid = { paidOn: null as Date | null, amount: 0, transactionId: null as string | null, setCountsAs: false };
        if (action === "pay") {
          const left = leftToPay(bill);
          const matched = transactionId ? await claim(tx, req, transactionId) : null;
          const amount = parsed.data.amount ?? (matched ? Math.min(matched.left, left) : left);
          if (matched && (amount > matched.left || matched.left <= 0)) throw notEnough(matched.left);
          paid = {
            paidOn: matched?.date ?? parsed.data.paidOn ?? today(req),
            amount,
            transactionId: matched?.id ?? null,
            setCountsAs: matched ? await countAs(tx, matched, "out") : false,
          };
          if (part && amount < left) {
            await tx.billPartPayment.create({ data: { ...key, ...paid, paidOn: paid.paidOn! } });
            return { bill, amount, nextDue: dueDate, part: true };
          }
        }
        await tx.bill.update({ where: { id: bill.id }, data: { nextDue } });
        await tx.billPayment.upsert({ where: { billId_dueDate: key }, create: { ...key, ...paid }, update: paid });
        return { bill, amount: paid.amount, nextDue, part: false };
      })
    );
    if (!done) return;
    const which = `"${done.bill.name}" due ${readableDay(dueDate)}`;
    audit(
      res,
      action === "skip" ? `Skipped ${which}` : done.part ? `Recorded ${dollars(done.amount)} paid towards ${which}` : `Marked ${which} as paid, ${dollars(done.amount)}`
    );
    res.json({ nextDue: done.nextDue && dayString(done.nextDue) });
  });
}

/** POST /api/bills/:id/undo — takes back the latest payment or skip, making it due again. */
billsRouter.post("/:id/undo", async (req, res) => {
  const done = await attempt(res, () =>
    prisma.$transaction(async (tx) => {
      const bill = await lockOwn(tx, req);
      const part = bill.parts.find((p) => p.dueDate.getTime() === bill.nextDue?.getTime());
      const last = part ?? bill.payments[0];
      if (!last) throw new Refusal(409, "There is nothing to undo.");
      if (part) await tx.billPartPayment.delete({ where: { id: part.id } });
      else {
        await tx.billPayment.delete({ where: { id: last.id } });
        await tx.bill.update({ where: { id: bill.id }, data: { nextDue: last.dueDate } });
      }
      await releaseTransaction(tx, last);
      return { bill, last, part: Boolean(part) };
    })
  );
  if (!done) return;
  const due = dayString(done.last.dueDate);
  audit(res, done.part ? `Took back ${dollars(done.last.amount)} paid towards "${done.bill.name}" due ${due}` : `Made "${done.bill.name}" due ${due} unpaid again`);
  res.json({ nextDue: due });
});

/** GET /api/bills/:id/matches — money spent that could be a payment on this bill (`?payment=` for one already recorded). */
billsRouter.get("/:id/matches", async (req, res) => {
  const bill = await prisma.bill.findFirst({
    where: { id: req.params.id, workspaceId: req.workspaceId },
    include: { contact: true, payments: true, parts: true },
  });
  if (!bill) {
    res.status(404).json({ error: "Bill not found." });
    return;
  }
  const recorded = [...bill.payments, ...bill.parts].find((p) => p.id === req.query.payment);
  const matches = await findMatches(req.workspaceId, {
    direction: "out",
    amount: recorded?.amount ?? leftToPay(bill),
    name: `${bill.name} ${bill.contact?.name ?? ""}`,
    from: addDays(recorded?.dueDate ?? bill.nextDue ?? bill.firstDue, -(bill.billedDays ?? 0)),
  });
  res.json({ matches: matches.map((m) => ({ ...m, date: dayString(m.date) })) });
});

/** PATCH /api/bills/:id/payments/:paymentId — Body: { transactionId: string | null }. Matches a recorded payment, or undoes the match. */
billsRouter.patch("/:id/payments/:paymentId", async (req: Request<{ id: string; paymentId: string }>, res) => {
  const parsed = z.object({ transactionId: z.string().nullable() }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Choose a transaction." });
    return;
  }
  const { transactionId } = parsed.data;
  const done = await attempt(res, () =>
    prisma.$transaction(async (tx) => {
      const bill = await lockOwn(tx, req);
      const full = bill.payments.find((p) => p.id === req.params.paymentId && p.paidOn);
      const payment = full ?? bill.parts.find((p) => p.id === req.params.paymentId);
      if (!payment) throw new Refusal(404, "Payment not found.");
      const save = (data: { transactionId: string | null; setCountsAs: boolean; paidOn?: Date }) =>
        full ? tx.billPayment.update({ where: { id: payment.id }, data }) : tx.billPartPayment.update({ where: { id: payment.id }, data });
      await save({ transactionId: null, setCountsAs: false });
      await releaseTransaction(tx, payment);
      if (!transactionId) return bill;
      const matched = await claim(tx, req, transactionId);
      if (payment.amount > matched.left) throw notEnough(matched.left);
      await save({ transactionId, paidOn: matched.date, setCountsAs: await countAs(tx, matched, "out") });
      return bill;
    })
  );
  if (!done) return;
  audit(res, `${transactionId ? "Matched" : "Unmatched"} a payment on "${done.name}" ${transactionId ? "to" : "from"} a bank transaction`);
  res.status(204).send();
});
