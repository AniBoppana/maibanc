import { Router, type Request } from "express";
import { z } from "zod";
import { prisma } from "../db/client";
import { audit, dollars } from "../middleware/audit";
import { billStatus, dueAfter, FREQUENCIES, type Frequency } from "../services/bills";
import { dayInput, dayString, today, readableDay } from "../services/dates";
import { detectRecurring } from "../services/forecastService";
import { positiveMoney } from "../services/money";

export const billsRouter = Router();

const findOwn = (req: Request<{ id: string }>) =>
  prisma.bill.findFirst({ where: { id: req.params.id, workspaceId: req.workspaceId } });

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
        payments: { orderBy: { dueDate: "desc" }, take: 12 },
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
      payments: b.payments.map((p) => ({ dueDate: dayString(p.dueDate), paidOn: p.paidOn && dayString(p.paidOn), amount: p.amount })),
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
};
const createSchema = z.object({
  ...fields,
  category: fields.category.default(null),
  accountId: fields.accountId.default(null),
  remindDays: fields.remindDays.default(3),
});

const ownsAccount = async (req: Request<any>, accountId: string | null | undefined) =>
  !accountId || (await prisma.account.count({ where: { id: accountId, workspaceId: req.workspaceId } })) === 1;

/** POST /api/bills — Body: { name, amount, frequency, nextDue, category?, accountId?, remindDays? } */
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
  const bill = await prisma.bill.create({
    data: { ...parsed.data, workspaceId: req.workspaceId, firstDue: parsed.data.nextDue },
  });
  audit(res, `Added the bill "${bill.name}" of ${dollars(bill.amount)}, due ${readableDay(parsed.data.nextDue)}`, bill.id);
  res.status(201).json({ bill: { id: bill.id } });
});

/** PATCH /api/bills/:id — any of the same fields. A new due date or frequency restarts the schedule from there. */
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
  const restart = parsed.data.nextDue ?? (parsed.data.frequency && parsed.data.frequency !== bill.frequency ? bill.nextDue : null);
  await prisma.bill.update({ where: { id: bill.id }, data: { ...parsed.data, ...(restart ? { firstDue: restart, nextDue: restart } : {}) } });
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

const settleSchema = z.object({ dueDate: dayInput, paidOn: dayInput.optional(), amount: positiveMoney.optional() });

/**
 * POST /api/bills/:id/pay  — Body: { dueDate, paidOn?, amount? }
 * POST /api/bills/:id/skip — Body: { dueDate }
 * Settles one due date and moves the bill to its next. Naming the due date
 * means a second click cannot settle the one after it. Pays nobody: it is a record.
 */
for (const action of ["pay", "skip"] as const) {
  billsRouter.post(`/:id/${action}`, async (req: Request<{ id: string }>, res) => {
    const parsed = settleSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Check the amount and the dates." });
      return;
    }
    const bill = await findOwn(req);
    if (!bill) {
      res.status(404).json({ error: "Bill not found." });
      return;
    }
    const { dueDate } = parsed.data;
    const nextDue = dueAfter(bill.frequency as Frequency, bill.firstDue, dueDate);
    const settled = {
      paidOn: action === "pay" ? parsed.data.paidOn ?? today(req) : null,
      amount: action === "pay" ? parsed.data.amount ?? bill.amount : 0,
    };
    const done = await prisma.$transaction(async (tx) => {
      const { count } = await tx.bill.updateMany({ where: { id: bill.id, nextDue: dueDate }, data: { nextDue } });
      if (count === 0) return false;
      await tx.billPayment.upsert({
        where: { billId_dueDate: { billId: bill.id, dueDate } },
        create: { billId: bill.id, dueDate, ...settled },
        update: settled,
      });
      return true;
    });
    if (!done) {
      res.status(409).json({ error: "That due date is already settled." });
      return;
    }
    audit(
      res,
      action === "pay"
        ? `Marked "${bill.name}" due ${readableDay(dueDate)} as paid, ${dollars(settled.amount)}`
        : `Skipped "${bill.name}" due ${readableDay(dueDate)}`
    );
    res.json({ nextDue: nextDue && dayString(nextDue) });
  });
}

/** POST /api/bills/:id/undo — takes back the latest payment or skip, making it due again. */
billsRouter.post("/:id/undo", async (req, res) => {
  const bill = await findOwn(req);
  if (!bill) {
    res.status(404).json({ error: "Bill not found." });
    return;
  }
  const last = await prisma.billPayment.findFirst({ where: { billId: bill.id }, orderBy: { dueDate: "desc" } });
  if (!last) {
    res.status(409).json({ error: "There is nothing to undo." });
    return;
  }
  await prisma.$transaction([
    prisma.billPayment.deleteMany({ where: { id: last.id } }),
    prisma.bill.update({ where: { id: bill.id }, data: { nextDue: last.dueDate } }),
  ]);
  audit(res, `Made "${bill.name}" due ${readableDay(last.dueDate)} unpaid again`);
  res.json({ nextDue: dayString(last.dueDate) });
});
