import { Router, type Request } from "express";
import { z } from "zod";
import { prisma } from "../db/client";
import { audit, dollars } from "../middleware/audit";
import { LIABILITY_TYPES } from "../services/accounts";
import { addMonths, dayInput, dayString, monthStart, today } from "../services/dates";
import { amortize, levelPayment, payoffPlan, type Debt } from "../services/debts";
import { addMoney, moneyInput, positiveMoney, round2, sumMoney } from "../services/money";

/** Cards and loans: what they cost, when they end, and the quickest way out. Estimates, not advice. */
export const debtsRouter = Router();

const debtAccounts = (workspaceId: string, id?: string) =>
  prisma.account.findMany({
    where: { id, type: { in: LIABILITY_TYPES }, item: { workspaceId } },
    include: { debtTerms: true },
    orderBy: { name: "asc" },
  });
type DebtAccount = Awaited<ReturnType<typeof debtAccounts>>[number];

const describe = (a: DebtAccount) => ({
  id: a.id,
  name: a.nickname ?? a.name,
  type: a.type,
  balance: a.currentBalance,
  terms: a.debtTerms && {
    annualRate: a.debtTerms.annualRate,
    minimumPayment: a.debtTerms.minimumPayment,
    originalAmount: a.debtTerms.originalAmount,
    termMonths: a.debtTerms.termMonths,
    firstPaymentDate: a.debtTerms.firstPaymentDate && dayString(a.debtTerms.firstPaymentDate),
  },
});

const extraInput = z.coerce.number().pipe(moneyInput).refine((n) => n >= 0).catch(0);
const nextMonth = (req: Pick<Request, "query">) => addMonths(monthStart(today(req)), 1);

/**
 * GET /api/debts?extra=100
 * Every card and loan, and both payoff plans with `extra` a month on top of the
 * minimums. Debts without a rate and a minimum payment are left out of the plans.
 */
debtsRouter.get("/", async (req, res) => {
  const extra = extraInput.parse(req.query.extra ?? 0);
  const accounts = await debtAccounts(req.workspaceId);
  const ready: Debt[] = accounts
    .filter((a) => a.debtTerms && (a.currentBalance ?? 0) > 0)
    .map((a) => ({
      id: a.id,
      name: a.nickname ?? a.name,
      balance: a.currentBalance!,
      annualRate: a.debtTerms!.annualRate,
      minimumPayment: a.debtTerms!.minimumPayment,
    }));
  const start = nextMonth(req);
  res.json({
    debts: accounts.map(describe),
    total: sumMoney(accounts.map((a) => a.currentBalance)),
    included: ready.map((d) => d.id),
    plans: ready.length === 0 ? null : {
      snowball: payoffPlan(ready, extra, "snowball", start),
      avalanche: payoffPlan(ready, extra, "avalanche", start),
      minimumsOnly: payoffPlan(ready, 0, "avalanche", start),
    },
  });
});

const termsSchema = z
  .object({
    annualRate: z.number().min(0).max(100),
    minimumPayment: positiveMoney.optional(),
    originalAmount: positiveMoney.optional(),
    termMonths: z.number().int().min(1).max(600).optional(),
    firstPaymentDate: dayInput.optional(),
  })
  .refine((t) => [t.originalAmount, t.termMonths, t.firstPaymentDate].every((v) => (v === undefined) === (t.originalAmount === undefined)))
  .refine((t) => t.minimumPayment !== undefined || t.originalAmount !== undefined);

/**
 * PUT /api/debts/:id
 * Body: { annualRate, minimumPayment } for a card, or
 * { annualRate, originalAmount, termMonths, firstPaymentDate, minimumPayment? }
 * for a loan, whose monthly payment is worked out unless given.
 */
debtsRouter.put("/:id", async (req, res) => {
  const parsed = termsSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: "Enter the yearly rate and the monthly payment. For a loan schedule, enter the amount borrowed, number of months and first payment date together.",
    });
    return;
  }
  const [account] = await debtAccounts(req.workspaceId, req.params.id);
  if (!account) {
    res.status(404).json({ error: "Debt not found." });
    return;
  }
  const { annualRate, originalAmount = null, termMonths = null, firstPaymentDate = null } = parsed.data;
  const minimumPayment = parsed.data.minimumPayment ?? levelPayment(originalAmount!, annualRate, termMonths!);
  const data = { annualRate, minimumPayment, originalAmount, termMonths, firstPaymentDate };
  await prisma.debtTerms.upsert({ where: { accountId: account.id }, create: { accountId: account.id, ...data }, update: data });
  audit(res, `Set the terms of ${account.nickname ?? account.name}: ${annualRate}% a year, ${dollars(minimumPayment)} a month`);
  res.json({ debt: describe((await debtAccounts(req.workspaceId, account.id))[0]) });
});

/** DELETE /api/debts/:id — forgets the terms; the account stays. */
debtsRouter.delete("/:id", async (req, res) => {
  const [account] = await debtAccounts(req.workspaceId, req.params.id);
  if (!account?.debtTerms) {
    res.status(404).json({ error: "Debt not found." });
    return;
  }
  await prisma.debtTerms.deleteMany({ where: { accountId: account.id } });
  audit(res, `Removed the terms of ${account.nickname ?? account.name}`);
  res.status(204).send();
});

/**
 * GET /api/debts/:id/schedule?extra=100
 * A loan's original schedule, if its terms include one, and what remains from
 * today's balance with and without paying `extra` each month.
 */
debtsRouter.get("/:id/schedule", async (req, res) => {
  const [account] = await debtAccounts(req.workspaceId, req.params.id);
  if (!account?.debtTerms) {
    res.status(404).json({ error: "Add this debt's rate and payment first." });
    return;
  }
  const { annualRate, minimumPayment: payment, originalAmount, termMonths, firstPaymentDate } = account.debtTerms;
  const extra = extraInput.parse(req.query.extra ?? 0);

  const schedule =
    originalAmount !== null && termMonths !== null && firstPaymentDate !== null
      ? amortize({ balance: originalAmount, annualRate, payment, months: termMonths, firstPayment: firstPaymentDate })
      : null;
  const now = dayString(today(req));
  const paid = schedule?.rows.filter((r) => r.date <= now) ?? [];

  const remaining = (more: number) => {
    const rest = amortize({ balance: Math.max(0, account.currentBalance ?? 0), annualRate, payment, extra: more, firstPayment: nextMonth(req) });
    return rest && { months: rest.rows.length, totalInterest: rest.totalInterest, payoffDate: rest.payoffDate };
  };
  const [asAgreed, withExtra] = [remaining(0), remaining(extra)];
  res.json({
    debt: describe(account),
    schedule: schedule && {
      rows: schedule.rows,
      totalInterest: schedule.totalInterest,
      payoffDate: schedule.payoffDate,
      scheduledBalance: paid.length > 0 ? paid[paid.length - 1].balance : originalAmount,
    },
    remaining: asAgreed,
    withExtra,
    saved: asAgreed && withExtra && {
      months: asAgreed.months - withExtra.months,
      interest: round2(addMoney(asAgreed.totalInterest, -withExtra.totalInterest)),
    },
  });
});
