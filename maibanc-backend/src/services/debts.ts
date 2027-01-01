import { addMonths, dayString } from "./dates";
import { round2, toCents } from "./money";

/**
 * Loan schedules and payoff plans. Everything is counted in whole cents, and
 * interest is rounded to the cent every month, as lenders do.
 */
const MAX_MONTHS = 1200;

const monthlyInterest = (balance: number, annualRate: number) => Math.round((balance * annualRate) / 1200);

/** The level payment, to the nearest cent, that clears a loan in `months`. */
export function levelPayment(principal: number, annualRate: number, months: number): number {
  const r = annualRate / 1200;
  return round2(r === 0 ? principal / months : (principal * r) / (1 - (1 + r) ** -months));
}

export type ScheduleRow = { number: number; date: string; payment: number; interest: number; principal: number; balance: number };

/**
 * Month by month from a balance to zero. With `months`, the payment of that
 * number also clears the few cents that rounding leaves over. Returns null if
 * the payment does not even cover the interest, because then the loan never ends.
 */
export function amortize(opts: {
  balance: number;
  annualRate: number;
  payment: number;
  extra?: number;
  months?: number;
  firstPayment: Date;
}): { rows: ScheduleRow[]; totalInterest: number; payoffDate: string | null } | null {
  let balance = toCents(opts.balance);
  const monthly = toCents(opts.payment) + toCents(opts.extra ?? 0);
  const rows: ScheduleRow[] = [];
  let totalInterest = 0;
  while (balance > 0) {
    const interest = monthlyInterest(balance, opts.annualRate);
    if (monthly <= interest || rows.length >= MAX_MONTHS) return null;
    const due = balance + interest;
    const isLast = due <= monthly || (rows.length + 1 === opts.months && due < 2 * monthly);
    const payment = isLast ? due : monthly;
    balance = due - payment;
    totalInterest += interest;
    rows.push({
      number: rows.length + 1,
      date: dayString(addMonths(opts.firstPayment, rows.length)),
      payment: payment / 100,
      interest: interest / 100,
      principal: (payment - interest) / 100,
      balance: balance / 100,
    });
  }
  return { rows, totalInterest: totalInterest / 100, payoffDate: rows.length ? rows[rows.length - 1].date : null };
}

export type Debt = { id: string; name: string; balance: number; annualRate: number; minimumPayment: number };
export type Strategy = "snowball" | "avalanche";

/**
 * Pays every minimum, and puts everything else on one debt at a time: the
 * smallest balance first (snowball) or the highest rate first (avalanche). The
 * monthly total stays the same throughout, so a cleared debt's payment moves on
 * to the next. Returns null if that total never clears the debts.
 */
export function payoffPlan(debts: Debt[], extra: number, strategy: Strategy, firstPayment: Date) {
  const order = debts
    .filter((d) => toCents(d.balance) > 0)
    .map((d) => ({ ...d, left: toCents(d.balance), minimum: toCents(d.minimumPayment), interest: 0, paidOff: 0 }))
    .sort((a, b) =>
      strategy === "snowball"
        ? a.left - b.left || b.annualRate - a.annualRate
        : b.annualRate - a.annualRate || a.left - b.left
    );
  const budget = order.reduce((sum, d) => sum + d.minimum, toCents(extra));
  const owed = () => order.reduce((sum, d) => sum + d.left, 0);
  const balances = [{ month: 0, balance: owed() / 100 }];

  let month = 0;
  while (owed() > 0) {
    month++;
    if (month > MAX_MONTHS) return null;
    let available = budget;
    for (const d of order) {
      const interest = monthlyInterest(d.left, d.annualRate);
      d.left += interest;
      d.interest += interest;
      const payment = Math.min(d.minimum, d.left);
      d.left -= payment;
      available -= payment;
    }
    for (const d of order) {
      const payment = Math.min(available, d.left);
      d.left -= payment;
      available -= payment;
      if (d.left === 0 && d.paidOff === 0) d.paidOff = month;
    }
    balances.push({ month, balance: owed() / 100 });
  }

  return {
    months: month,
    monthlyPayment: budget / 100,
    totalInterest: order.reduce((sum, d) => sum + d.interest, 0) / 100,
    payoffDate: month > 0 ? dayString(addMonths(firstPayment, month - 1)) : null,
    order: order.map((d) => ({
      id: d.id,
      name: d.name,
      months: d.paidOff,
      payoffDate: dayString(addMonths(firstPayment, d.paidOff - 1)),
      interest: d.interest / 100,
    })),
    balances,
  };
}
