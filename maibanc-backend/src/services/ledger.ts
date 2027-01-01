import { prisma } from "../db/client";
import { round2, sumMoney, toCents } from "./money";

/**
 * The one place that decides what a transaction *means*. Every total in the
 * app (reports, budgets, forecast, tax, P&L) is built from these entries, so
 * they can't disagree about what counts as income or spending.
 *
 *  - transfer: money moving between the user's own accounts, including paying a
 *    credit card. The card purchases were already counted, so this counts as neither.
 *  - spend: positive amounts are purchases, negative amounts are refunds.
 *  - income: negative amounts (money in).
 *
 * Amounts keep the app-wide sign: positive = money out.
 */
export type Kind = (typeof KINDS)[number];

export type ClassifiableTransaction = {
  amount: number;
  date: Date;
  name: string;
  merchantName: string | null;
  category: string | null;
  categoryDetailed: string | null;
  userCategory: string | null;
  countsAs?: string | null; // the user's own decision, which beats every rule below
  accountType: string;
  isSplit: boolean;
};

export type LedgerEntry = {
  transactionId: string;
  accountId: string;
  date: Date;
  name: string;
  category: string;
  taxCategory: string | null;
  isBusiness: boolean;
  kind: Kind;
  amount: number;
};

const DAY_MS = 86_400_000;
const PAIR_WINDOW_DAYS = 5;

// Plaid files cash through these under TRANSFER_*, but it is really money earned or spent.
const NOT_REALLY_TRANSFERS = new Set(["TRANSFER_IN_DEPOSIT", "TRANSFER_OUT_WITHDRAWAL"]);
const CARD_PAYMENT = "LOAN_PAYMENTS_CREDIT_CARD_PAYMENT";
const UNINFORMATIVE = new Set(["", "OTHER", "UNCATEGORIZED"]);
const TRANSFER_CATEGORY = /^(transfers?|credit card payments?)\b/i;
const INCOME_CATEGORY = /\b(income|salary|payroll|wages?|paychecks?|interest|dividends?|revenue|sales)\b/i;
const CARD_PAYMENT_NAME = /\b(payment|pymt|autopay|auto pay)\b/i;

// The app's and Plaid's own names for spending. Money coming in under one of these is a refund.
const SPENDING_CATEGORY =
  /^(food|groceries|entertainment|shopping|transportation|travel|bills|rent|insurance|health|medical|personal care|education|subscriptions|gifts|general merchandise|general services|home improvement|bank fees|government)\b/i;

const words = (category: string) => category.replace(/_/g, " ");

export const KINDS = ["income", "spend", "transfer"] as const;
const decided = (t: { countsAs?: string | null }) => KINDS.find((k) => k === t.countsAs);

function kindOf(t: ClassifiableTransaction, category: string | null): Kind {
  const raw = (t.category ?? "").toUpperCase();
  const isCard = t.accountType === "credit";
  const chosenByUser = category !== null && category !== t.category;

  if (chosenByUser) {
    if (TRANSFER_CATEGORY.test(words(category))) return "transfer";
  } else {
    const detail = t.categoryDetailed ?? "";
    if (detail === CARD_PAYMENT) return "transfer";
    if (raw.startsWith("TRANSFER") && !NOT_REALLY_TRANSFERS.has(detail)) return "transfer";
    // The receiving side of a card or loan payment.
    if (t.amount < 0 && t.accountType === "loan") return "transfer";
    if (t.amount < 0 && isCard) {
      if (raw === "LOAN_PAYMENTS") return "transfer";
      if (UNINFORMATIVE.has(raw) && CARD_PAYMENT_NAME.test(t.name)) return "transfer";
    }
  }

  if (t.amount >= 0) return "spend";
  if (category !== null && INCOME_CATEGORY.test(words(category))) return "income";
  // Money back onto a card, or in a spending category, is a refund.
  if (isCard || (chosenByUser && SPENDING_CATEGORY.test(words(category)))) return "spend";
  return UNINFORMATIVE.has(raw) || raw === "INCOME" || raw.startsWith("TRANSFER") ? "income" : "spend";
}

/**
 * Classifies a set of transactions together. Seeing them together matters for
 * card payments: the bank side may only say "CHASE EPAY", so it is recognised by
 * an equal payment arriving on one of the user's cards within a few days.
 */
export function classify(transactions: ClassifiableTransaction[]): Kind[] {
  const kinds = transactions.map((t) => decided(t) ?? kindOf(t, t.userCategory ?? t.category));

  const payable = new Map<number, number[]>();
  transactions.forEach((t, i) => {
    const raw = (t.category ?? "").toUpperCase();
    const couldBeCardPayment =
      t.accountType === "depository" &&
      t.amount > 0 &&
      kinds[i] === "spend" &&
      !decided(t) &&
      !t.userCategory &&
      !t.isSplit &&
      !t.categoryDetailed &&
      (UNINFORMATIVE.has(raw) || raw === "LOAN_PAYMENTS");
    if (!couldBeCardPayment) return;
    const cents = toCents(t.amount);
    payable.set(cents, [...(payable.get(cents) ?? []), i]);
  });

  transactions.forEach((t, i) => {
    if (t.accountType !== "credit" || t.amount >= 0 || kinds[i] !== "transfer") return;
    const candidates = payable.get(toCents(-t.amount)) ?? [];
    let best = -1;
    let bestGap = PAIR_WINDOW_DAYS * DAY_MS + 1;
    candidates.forEach((index, position) => {
      const gap = Math.abs(transactions[index].date.getTime() - t.date.getTime());
      if (gap < bestGap) {
        bestGap = gap;
        best = position;
      }
    });
    if (best >= 0) kinds[candidates.splice(best, 1)[0]] = "transfer";
  });

  return kinds;
}

export type LedgerFilter = { from?: Date; to?: Date; accountIds?: string[]; tag?: string; businessOnly?: boolean };

/** Transactions with what each means, and the account it is attributed to. */
export async function loadClassified(workspaceId: string, filter: LedgerFilter) {
  const margin = PAIR_WINDOW_DAYS * DAY_MS;
  const accountSelect = { select: { id: true, type: true, isBusiness: true } } as const;
  const rows = await prisma.transaction.findMany({
    where: {
      account: { workspaceId },
      pending: false,
      date: {
        ...(filter.from ? { gte: new Date(filter.from.getTime() - margin) } : {}),
        ...(filter.to ? { lte: new Date(filter.to.getTime() + margin) } : {}),
      },
    },
    include: { account: accountSelect, reassignedAccount: accountSelect, splits: true },
    orderBy: { date: "asc" },
  });

  const kinds = classify(rows.map((t) => ({ ...t, accountType: t.account.type, isSplit: t.splits.length > 0 })));
  const wanted = filter.accountIds?.length ? new Set(filter.accountIds) : null;

  return rows
    .map((t, i) => ({ ...t, kind: kinds[i], effectiveAccount: t.reassignedAccount ?? t.account }))
    .filter(
      (t) =>
        (!filter.from || t.date >= filter.from) &&
        (!filter.to || t.date <= filter.to) &&
        (!filter.tag || t.tags.includes(filter.tag)) &&
        (!wanted || wanted.has(t.effectiveAccount.id)) &&
        (!filter.businessOnly || t.effectiveAccount.isBusiness)
    );
}

type Classified = Awaited<ReturnType<typeof loadClassified>>[number];

/** One entry for a transaction, or one per split. */
export function entriesOf(t: Classified): LedgerEntry[] {
  const common = {
    transactionId: t.id,
    accountId: t.effectiveAccount.id,
    date: t.date,
    name: t.merchantName ?? t.name,
    taxCategory: t.taxCategory,
    isBusiness: t.effectiveAccount.isBusiness,
  };
  if (t.splits.length === 0) {
    return [{ ...common, category: t.userCategory ?? t.category ?? "Uncategorized", kind: t.kind, amount: t.amount }];
  }
  return t.splits.map((s) => ({
    ...common,
    category: s.category,
    kind: decided(t) ?? kindOf({ ...t, amount: s.amount, accountType: t.account.type, isSplit: true }, s.category),
    amount: s.amount,
  }));
}

/** One entry per transaction, or per split for split transactions. */
export async function loadLedger(workspaceId: string, filter: LedgerFilter = {}): Promise<LedgerEntry[]> {
  return (await loadClassified(workspaceId, filter)).flatMap(entriesOf);
}

export const sumAmounts = (entries: { amount: number }[]) => sumMoney(entries.map((e) => e.amount));

export function totals(entries: LedgerEntry[]) {
  // `|| 0` turns -0 into 0.
  const income = -sumAmounts(entries.filter((e) => e.kind === "income")) || 0;
  const expenses = sumAmounts(entries.filter((e) => e.kind === "spend"));
  return { income, expenses, net: round2(income - expenses) };
}

export function monthlyTotals(entries: LedgerEntry[]) {
  const byMonth = new Map<string, LedgerEntry[]>();
  for (const e of entries) {
    if (e.kind === "transfer") continue;
    const month = e.date.toISOString().slice(0, 7);
    byMonth.set(month, [...(byMonth.get(month) ?? []), e]);
  }
  return Array.from(byMonth.entries())
    .map(([month, list]) => ({ month, ...totals(list) }))
    .sort((a, b) => a.month.localeCompare(b.month));
}

export function totalsByCategory(entries: LedgerEntry[]) {
  const byCategory = new Map<string, LedgerEntry[]>();
  for (const e of entries) byCategory.set(e.category, [...(byCategory.get(e.category) ?? []), e]);
  return Array.from(byCategory.entries()).map(([category, list]) => ({ category, amount: sumAmounts(list) }));
}

/** Entries that belong to the business: on a business account, or tagged BUSINESS on a personal one. */
export const businessEntries = (entries: LedgerEntry[]) =>
  entries.filter((e) => e.isBusiness || e.taxCategory === "BUSINESS");
