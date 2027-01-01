import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { prisma } from "../db/client";
import { audit, dollars } from "../middleware/audit";
import { dueAfter, FREQUENCIES } from "../services/bills";
import { addDays, dayInput, daysBetween, dayString, today } from "../services/dates";
import {
  copyToInvoice, INVOICE_KINDS, invoiceStatus, invoiceTotals, paidSoFar, returnNumber, takeNumber, type InvoiceKind,
} from "../services/invoices";
import { addTransactionIn, changeTransactionIn, type Tx } from "../services/manualTransactions";
import { claimTransaction, countAs, findMatches, releaseTransaction } from "../services/matching";
import { positiveMoney, round2 } from "../services/money";

/** Invoices and estimates, and what has been paid on them. Nothing here sends anything to the client. */
export const invoicesRouter = Router();

/** Stops a change, with the reason to show. Thrown inside a database transaction, it also undoes what was done so far. */
class Refusal extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}
const NOT_FOUND = () => new Refusal(404, "Invoice not found.");

/** Runs a change, answering a Refusal with its message. */
async function attempt<T>(res: Response, work: () => Promise<T>): Promise<T | undefined> {
  try {
    return await work();
  } catch (err: any) {
    if (err instanceof Refusal) res.status(err.status).json({ error: err.message });
    else if (err?.code === "P2002") res.status(409).json({ error: "That number is already used." });
    else throw err;
    return undefined;
  }
}

/** Loads the invoice in the URL and holds it, so that two payments at once cannot both see it unpaid. */
async function lockOwn(tx: Tx, req: Request<any>) {
  await tx.$queryRaw`SELECT 1 FROM "Invoice" WHERE "id" = ${req.params.id} AND "workspaceId" = ${req.workspaceId} FOR UPDATE`;
  const invoice = await tx.invoice.findFirst({
    where: { id: req.params.id, workspaceId: req.workspaceId },
    include: { contact: true, lines: { orderBy: { position: "asc" } }, payments: true },
  });
  if (!invoice) throw NOT_FOUND();
  return invoice;
}

const title = (i: { kind: string; number: string; contact: { name: string } }) => `${i.kind} ${i.number} for ${i.contact.name}`;
const capital = (s: string) => s[0].toUpperCase() + s.slice(1);

type Listed = {
  id: string; kind: string; number: string; status: string; issueDate: Date; dueDate: Date; total: number; automatic: boolean;
  contact: { id: string; name: string }; payments: { amount: number }[]; repeat: { frequency: string } | null;
};
function summary(i: Listed, now: Date) {
  const paid = paidSoFar(i);
  return {
    id: i.id, kind: i.kind, number: i.number, contact: { id: i.contact.id, name: i.contact.name },
    issueDate: dayString(i.issueDate), dueDate: dayString(i.dueDate), status: invoiceStatus(i, now),
    total: i.total, paid, balance: round2(i.total - paid), automatic: i.automatic, repeats: i.repeat?.frequency ?? null,
  };
}

/** GET /api/invoices?kind=invoice|estimate — newest first. */
invoicesRouter.get("/", async (req, res) => {
  const kind = req.query.kind === "estimate" ? "estimate" : "invoice";
  const invoices = await prisma.invoice.findMany({
    where: { workspaceId: req.workspaceId, kind },
    include: { contact: true, payments: true, repeat: true },
    orderBy: [{ issueDate: "desc" }, { createdAt: "desc" }],
  });
  const now = today(req);
  res.json({ invoices: invoices.map((i) => summary(i, now)) });
});

const optionalText = (max: number) => z.string().trim().max(max).transform((s) => s || null).nullable();
const percent = z.number().min(0).max(100).transform((n) => Math.round(n * 10_000) / 10_000);
const settingsSchema = z
  .object({
    displayName: optionalText(120),
    details: optionalText(1000),
    paymentNote: optionalText(1000),
    invoicePrefix: z.string().trim().max(20),
    estimatePrefix: z.string().trim().max(20),
    nextInvoice: z.number().int().min(1).max(99_999_999),
    nextEstimate: z.number().int().min(1).max(99_999_999),
    dueDays: z.number().int().min(0).max(365),
    taxName: z.string().trim().min(1).max(40),
    taxRate: percent,
    basis: z.enum(["cash", "accrual"]),
  })
  .partial();
const SETTINGS = {
  displayName: null as string | null, details: null as string | null, paymentNote: null as string | null, invoicePrefix: "INV-", estimatePrefix: "EST-",
  nextInvoice: 1, nextEstimate: 1, dueDays: 30, taxName: "Sales tax", taxRate: 0, basis: "cash",
};

async function settingsOf(workspaceId: string) {
  const [workspace, saved] = await Promise.all([
    prisma.workspace.findUniqueOrThrow({ where: { id: workspaceId } }),
    prisma.businessSettings.findUnique({ where: { workspaceId } }),
  ]);
  const { id: _, workspaceId: __, ...settings } = saved ?? { id: "", workspaceId: "", ...SETTINGS };
  return { ...settings, workspaceName: workspace.name };
}

/** GET /api/invoices/settings — what every invoice carries, the numbering, and the usual terms. */
invoicesRouter.get("/settings", async (req, res) => {
  res.json({ settings: await settingsOf(req.workspaceId) });
});

/** PUT /api/invoices/settings — Body: any of the settings. */
invoicesRouter.put("/settings", async (req, res) => {
  const parsed = settingsSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Check the tax rate, the days to pay and the numbers." });
    return;
  }
  await prisma.businessSettings.upsert({
    where: { workspaceId: req.workspaceId },
    create: { workspaceId: req.workspaceId, ...parsed.data },
    update: parsed.data,
  });
  audit(res, "Changed the invoice settings", req.workspaceId);
  res.json({ settings: await settingsOf(req.workspaceId) });
});

const invoiceSchema = z.object({
  contactId: z.string(),
  number: z.string().trim().min(1).max(40).optional(),
  issueDate: dayInput,
  dueDate: dayInput,
  category: z.string().trim().min(1).max(60).default("Sales"),
  taxName: z.string().trim().min(1).max(40).default("Sales tax"),
  taxRate: percent.default(0),
  discountType: z.enum(["percent", "amount"]).nullable().default(null),
  discountValue: z.number().min(0).lt(1e11).default(0),
  notes: optionalText(2000).default(null),
  lines: z
    .array(
      z.object({
        description: z.string().trim().min(1).max(500),
        quantity: z.number().gt(-1e6).lt(1e6).transform((n) => Math.round(n * 10_000) / 10_000),
        unitPrice: z.number().gt(-1e9).lt(1e9).transform((n) => Math.round(n * 10_000) / 10_000),
        taxable: z.boolean().default(true),
      })
    )
    .min(1)
    .max(100),
});

/** Checks the content of an invoice and works out its amounts. */
async function readInvoice(req: Request<any>, body: unknown) {
  const parsed = invoiceSchema.safeParse(body);
  if (!parsed.success) throw new Refusal(400, "Enter a client, the dates, and a description, quantity and price on every line.");
  const { lines, ...data } = parsed.data;
  if (data.dueDate < data.issueDate) throw new Refusal(400, "The due date is before the invoice date.");
  if (!(await prisma.contact.count({ where: { id: data.contactId, workspaceId: req.workspaceId } }))) throw new Refusal(404, "Client not found.");
  const { amounts, ...totals } = invoiceTotals(parsed.data);
  if (totals.total <= 0 || totals.total >= 1e11) throw new Refusal(400, "The total has to be above zero.");
  return { data: { ...data, ...totals }, lines: lines.map((l, position) => ({ ...l, position, amount: amounts[position] })) };
}

/**
 * POST /api/invoices
 * Body: { kind?, contactId, issueDate, dueDate, lines: [{ description, quantity, unitPrice, taxable? }],
 *         number?, category?, taxName?, taxRate?, discountType?, discountValue?, notes? }
 * Starts a draft. Without a number, it gets the next one.
 */
invoicesRouter.post("/", async (req, res) => {
  const created = await attempt(res, async () => {
    const kind = z.enum(INVOICE_KINDS).default("invoice").safeParse(req.body?.kind);
    if (!kind.success) throw new Refusal(400, "Choose an invoice or an estimate.");
    const { data, lines } = await readInvoice(req, req.body);
    return prisma.$transaction(async (tx) =>
      tx.invoice.create({
        data: {
          ...data, workspaceId: req.workspaceId, kind: kind.data,
          number: data.number ?? (await takeNumber(tx, req.workspaceId, kind.data)),
          lines: { create: lines },
        },
        include: { contact: true },
      })
    );
  });
  if (!created) return;
  audit(res, `Drafted ${title(created)}, ${dollars(created.total)}`, created.id);
  res.status(201).json({ invoice: { id: created.id, number: created.number, total: created.total } });
});

/** GET /api/invoices/:id — everything needed to show or print it. */
invoicesRouter.get("/:id", async (req, res) => {
  const [invoice, settings] = await Promise.all([
    prisma.invoice.findFirst({
      where: { id: req.params.id, workspaceId: req.workspaceId },
      include: {
        contact: true, repeat: true, lines: { orderBy: { position: "asc" } },
        payments: {
          orderBy: [{ paidOn: "asc" }, { createdAt: "asc" }],
          include: { transaction: { include: { account: { select: { name: true, nickname: true } } } } },
        },
        estimate: { select: { id: true, number: true } },
        invoices: { select: { id: true, number: true } },
      },
    }),
    settingsOf(req.workspaceId),
  ]);
  if (!invoice) {
    res.status(404).json({ error: "Invoice not found." });
    return;
  }
  const { contact, repeat, lines, payments } = invoice;
  res.json({
    invoice: {
      ...summary(invoice, today(req)),
      contact: { id: contact.id, name: contact.name, email: contact.email, address: contact.address },
      category: invoice.category, notes: invoice.notes,
      taxName: invoice.taxName, taxRate: invoice.taxRate, discountType: invoice.discountType, discountValue: invoice.discountValue,
      subtotal: invoice.subtotal, discount: invoice.discount, tax: invoice.tax,
      lines: lines.map(({ description, quantity, unitPrice, amount, taxable }) => ({ description, quantity, unitPrice, amount, taxable })),
      payments: payments.map((p) => ({
        id: p.id, paidOn: dayString(p.paidOn), amount: p.amount, note: p.note, addedTransaction: p.addedTransaction,
        transaction: p.transaction && {
          id: p.transaction.id, name: p.transaction.merchantName ?? p.transaction.name, date: dayString(p.transaction.date),
          account: p.transaction.account.nickname ?? p.transaction.account.name,
        },
      })),
      repeat: repeat && { frequency: repeat.frequency, nextDate: dayString(repeat.nextDate), endDate: repeat.endDate && dayString(repeat.endDate) },
      fromEstimate: invoice.estimate, madeInto: invoice.invoices,
    },
    settings,
  });
});

/** PUT /api/invoices/:id — the same body as for a new one, replacing everything. */
invoicesRouter.put("/:id", async (req, res) => {
  const updated = await attempt(res, async () => {
    const { data, lines } = await readInvoice(req, req.body);
    return prisma.$transaction(async (tx) => {
      const current = await lockOwn(tx, req);
      if (current.status === "void") throw new Refusal(409, "This invoice is void. Make it a draft again to change it.");
      if (data.total < paidSoFar(current)) throw new Refusal(409, `${dollars(paidSoFar(current))} is already paid, so the total cannot be less.`);
      await tx.invoiceLine.deleteMany({ where: { invoiceId: current.id } });
      return tx.invoice.update({ where: { id: current.id }, data: { ...data, lines: { create: lines } }, include: { contact: true } });
    });
  });
  if (!updated) return;
  audit(res, `Changed ${title(updated)}, now ${dollars(updated.total)}`);
  res.json({ invoice: { id: updated.id, number: updated.number, total: updated.total } });
});

/** DELETE /api/invoices/:id — a draft, or any estimate. An invoice that was sent is made void instead. */
invoicesRouter.delete("/:id", async (req, res) => {
  const deleted = await attempt(res, () =>
    prisma.$transaction(async (tx) => {
      const current = await lockOwn(tx, req);
      if (current.kind === "invoice" && current.status !== "draft") throw new Refusal(409, "Only a draft can be deleted. Make this invoice void instead.");
      await tx.invoice.delete({ where: { id: current.id } });
      await returnNumber(tx, current);
      return current;
    })
  );
  if (!deleted) return;
  audit(res, `Deleted ${title(deleted)}`);
  res.status(204).send();
});

const STATUSES: Record<InvoiceKind, string[]> = {
  invoice: ["draft", "sent", "void"],
  estimate: ["draft", "sent", "accepted", "declined"],
};
const DID: Record<string, string> = { draft: "Made into a draft again:", sent: "Marked as sent:", void: "Made void:", accepted: "Marked as accepted:", declined: "Marked as declined:" };

/** POST /api/invoices/:id/status — Body: { status }. Records what was done with it. An invoice counts from when it is marked sent. */
invoicesRouter.post("/:id/status", async (req, res) => {
  const status = String(req.body?.status);
  const changed = await attempt(res, () =>
    prisma.$transaction(async (tx) => {
      const current = await lockOwn(tx, req);
      if (!STATUSES[current.kind as InvoiceKind].includes(status)) throw new Refusal(400, "Choose one of the listed statuses.");
      if (current.payments.length > 0 && status !== "sent") throw new Refusal(409, "Remove the payments on this invoice first.");
      return tx.invoice.update({ where: { id: current.id }, data: { status }, include: { contact: true } });
    })
  );
  if (!changed) return;
  audit(res, `${DID[status]} ${title(changed)}`);
  res.status(204).send();
});

/** POST /api/invoices/:id/convert — makes a draft invoice, dated today, from an estimate. */
invoicesRouter.post("/:id/convert", async (req, res) => {
  const made = await attempt(res, () =>
    prisma.$transaction(async (tx) => {
      const estimate = await lockOwn(tx, req);
      if (estimate.kind !== "estimate") throw new Refusal(400, "Only an estimate can be made into an invoice.");
      const existing = await tx.invoice.findFirst({ where: { estimateId: estimate.id, status: { not: "void" } } });
      if (existing) throw new Refusal(409, `This estimate is already invoice ${existing.number}.`);
      const settings = await tx.businessSettings.findUnique({ where: { workspaceId: req.workspaceId } });
      const issueDate = today(req);
      const invoice = await copyToInvoice(tx, estimate, { issueDate, dueDate: addDays(issueDate, settings?.dueDays ?? SETTINGS.dueDays), estimateId: estimate.id });
      await tx.invoice.update({ where: { id: estimate.id }, data: { status: "accepted" } });
      return { estimate, invoice };
    })
  );
  if (!made) return;
  audit(res, `Made ${title(made.estimate)} into invoice ${made.invoice.number}`, made.invoice.id);
  res.status(201).json({ invoice: { id: made.invoice.id, number: made.invoice.number } });
});

/** GET /api/invoices/:id/matches — money received that could be a payment on this invoice. */
invoicesRouter.get("/:id/matches", async (req, res) => {
  const invoice = await prisma.invoice.findFirst({
    where: { id: req.params.id, workspaceId: req.workspaceId, kind: "invoice" },
    include: { contact: true, payments: true },
  });
  if (!invoice) {
    res.status(404).json({ error: "Invoice not found." });
    return;
  }
  // For a payment already recorded, its own amount; otherwise what is still owed.
  const payment = invoice.payments.find((p) => p.id === req.query.payment);
  const amount = payment?.amount ?? round2(invoice.total - paidSoFar(invoice));
  const matches = await findMatches(req.workspaceId, { direction: "in", amount, name: invoice.contact.name, from: invoice.issueDate });
  res.json({ matches: matches.map((m) => ({ ...m, date: dayString(m.date) })) });
});

const paymentSchema = z.object({
  paidOn: dayInput.optional(),
  amount: positiveMoney.optional(),
  note: optionalText(200).default(null),
  transactionId: z.string().optional(),
  accountId: z.string().optional(),
});

/**
 * POST /api/invoices/:id/payments
 * Body: { amount?, paidOn?, note?, transactionId? | accountId? }
 * Records money received. With transactionId it is that bank transaction, or
 * part of it. With accountId it is added as a transaction to an account kept by
 * hand, such as cash. With neither it is only a record, to match later.
 */
invoicesRouter.post("/:id/payments", async (req: Request<{ id: string }>, res) => {
  const parsed = paymentSchema.safeParse(req.body);
  if (!parsed.success || (parsed.data.transactionId && parsed.data.accountId)) {
    res.status(400).json({ error: "Check the amount and the date." });
    return;
  }
  const { transactionId, accountId, note } = parsed.data;
  const done = await attempt(res, () =>
    prisma.$transaction(async (tx) => {
      const invoice = await lockOwn(tx, req);
      if (invoice.kind !== "invoice" || invoice.status !== "sent") throw new Refusal(409, "Mark the invoice as sent before recording a payment.");
      const owed = round2(invoice.total - paidSoFar(invoice));
      if (owed <= 0) throw new Refusal(409, "This invoice is already paid.");

      const matched = transactionId ? await claimTransaction(tx, req.workspaceId, transactionId, "in") : null;
      if (transactionId && !matched) throw new Refusal(404, "Transaction not found.");
      const amount = parsed.data.amount ?? Math.min(owed, matched?.left ?? owed);
      if (amount > owed) throw new Refusal(409, `Only ${dollars(owed)} is still owed on this invoice.`);
      if (matched && (amount > matched.left || amount <= 0)) throw new Refusal(409, `Only ${dollars(matched.left)} of that transaction is not matched yet.`);
      const paidOn = matched?.date ?? parsed.data.paidOn ?? today(req);

      let added: string | null = null;
      if (accountId) {
        const account = await tx.account.findFirst({ where: { id: accountId, workspaceId: req.workspaceId, type: "depository", item: { status: "manual" } } });
        if (!account) throw new Refusal(404, "Account not found.");
        added = (
          await addTransactionIn(tx, {
            accountId, date: paidOn, amount: -amount, name: `Payment from ${invoice.contact.name}, ${invoice.number}`.slice(0, 200),
            userCategory: invoice.category, countsAs: "income",
          })
        ).id;
      }
      const payment = await tx.invoicePayment.create({
        data: {
          invoiceId: invoice.id, paidOn, amount, note, transactionId: matched?.id ?? added, addedTransaction: added !== null,
          setCountsAs: matched ? await countAs(tx, matched, "in") : false,
        },
      });
      return { invoice, payment };
    })
  );
  if (!done) return;
  audit(res, `Recorded ${dollars(done.payment.amount)} received for ${title(done.invoice)}`, done.invoice.id);
  res.status(201).json({ payment: { id: done.payment.id, amount: done.payment.amount } });
});

const findPayment = (invoice: Awaited<ReturnType<typeof lockOwn>>, id: string) => {
  const payment = invoice.payments.find((p) => p.id === id);
  if (!payment) throw new Refusal(404, "Payment not found.");
  return payment;
};

/** PATCH /api/invoices/:id/payments/:paymentId — Body: { transactionId: string | null }. Matches a recorded payment, or undoes the match. */
invoicesRouter.patch("/:id/payments/:paymentId", async (req: Request<{ id: string; paymentId: string }>, res) => {
  const parsed = z.object({ transactionId: z.string().nullable() }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Choose a transaction." });
    return;
  }
  const { transactionId } = parsed.data;
  const done = await attempt(res, () =>
    prisma.$transaction(async (tx) => {
      const invoice = await lockOwn(tx, req);
      const payment = findPayment(invoice, req.params.paymentId);
      if (payment.addedTransaction && payment.transactionId) throw new Refusal(409, "This payment added its own transaction. Undo the payment instead.");
      await tx.invoicePayment.update({ where: { id: payment.id }, data: { transactionId: null, setCountsAs: false, addedTransaction: false } });
      await releaseTransaction(tx, payment);
      if (!transactionId) return invoice;
      const matched = await claimTransaction(tx, req.workspaceId, transactionId, "in");
      if (!matched) throw new Refusal(404, "Transaction not found.");
      if (payment.amount > matched.left) throw new Refusal(409, `Only ${dollars(matched.left)} of that transaction is not matched yet.`);
      await tx.invoicePayment.update({
        where: { id: payment.id },
        data: { transactionId, paidOn: matched.date, setCountsAs: await countAs(tx, matched, "in") },
      });
      return invoice;
    })
  );
  if (!done) return;
  audit(res, `${transactionId ? "Matched" : "Unmatched"} a payment on ${title(done)} ${transactionId ? "to" : "from"} a bank transaction`);
  res.status(204).send();
});

/** DELETE /api/invoices/:id/payments/:paymentId — also removes the transaction, if the payment added it. */
invoicesRouter.delete("/:id/payments/:paymentId", async (req: Request<{ id: string; paymentId: string }>, res) => {
  const done = await attempt(res, () =>
    prisma.$transaction(async (tx) => {
      const invoice = await lockOwn(tx, req);
      const payment = findPayment(invoice, req.params.paymentId);
      await tx.invoicePayment.delete({ where: { id: payment.id } });
      await releaseTransaction(tx, payment);
      const added = payment.addedTransaction && payment.transactionId ? await tx.transaction.findUnique({ where: { id: payment.transactionId } }) : null;
      if (added && (await changeTransactionIn(tx, added.id, added.accountId, null)) === "reconciled") {
        throw new Refusal(409, "This payment is on a reconciled statement. Undo that reconciliation first.");
      }
      return { invoice, payment };
    })
  );
  if (!done) return;
  audit(res, `Removed a payment of ${dollars(done.payment.amount)} from ${title(done.invoice)}`);
  res.status(204).send();
});

const repeatSchema = z.object({
  frequency: z.enum(FREQUENCIES).refine((f) => f !== "once"),
  nextDate: dayInput,
  endDate: dayInput.nullable().default(null),
});

/** PUT /api/invoices/:id/repeat — Body: { frequency, nextDate, endDate? }. Makes a draft copy on each date. */
invoicesRouter.put("/:id/repeat", async (req: Request<{ id: string }>, res) => {
  const parsed = repeatSchema.safeParse(req.body);
  // A date far back would make a pile of old drafts at once.
  if (!parsed.success || daysBetween(parsed.data.nextDate, today(req)) > 31 || (parsed.data.endDate && parsed.data.endDate < parsed.data.nextDate)) {
    res.status(400).json({ error: "Choose how often, the next date, and an end date after it." });
    return;
  }
  const { frequency, nextDate, endDate } = parsed.data;
  const done = await attempt(res, () =>
    prisma.$transaction(async (tx) => {
      const invoice = await lockOwn(tx, req);
      if (invoice.kind !== "invoice" || invoice.status === "void") throw new Refusal(409, "Only an invoice that is not void can repeat.");
      // Counting from the invoice itself keeps the 31st after a February in between.
      const follows = dueAfter(frequency, invoice.issueDate, invoice.issueDate)?.getTime() === nextDate.getTime();
      const data = { frequency, firstDate: follows ? invoice.issueDate : nextDate, nextDate, endDate };
      await tx.repeatingInvoice.upsert({ where: { invoiceId: invoice.id }, create: { invoiceId: invoice.id, ...data }, update: data });
      return invoice;
    })
  );
  if (!done) return;
  audit(res, `Set ${title(done)} to repeat ${frequency} from ${dayString(nextDate)}`);
  res.status(204).send();
});

/** DELETE /api/invoices/:id/repeat — stops it. The invoices already made stay. */
invoicesRouter.delete("/:id/repeat", async (req: Request<{ id: string }>, res) => {
  const done = await attempt(res, () =>
    prisma.$transaction(async (tx) => {
      const invoice = await lockOwn(tx, req);
      await tx.repeatingInvoice.deleteMany({ where: { invoiceId: invoice.id } });
      return invoice;
    })
  );
  if (!done) return;
  audit(res, `Stopped repeating ${title(done)}`);
  res.status(204).send();
});
