import { z } from "zod";

/**
 * Exact arithmetic on money held as numbers. Amounts are stored with four
 * decimals, so rounding each step to four gives the true sum: floating point
 * error never gets the chance to build up.
 */
const UNITS = 10_000;

const toUnits = (n: number) => Math.sign(n) * Math.round(Math.abs(n) * UNITS);

/** Whole cents, halves rounded away from zero. */
export const toCents = (n: number) => Math.sign(n) * Math.round(Math.abs(toUnits(n)) / 100) || 0;

export const round2 = (n: number) => toCents(n) / 100;

/** Exact a + b, for running totals. */
export const addMoney = (a: number, b: number | null | undefined) => (toUnits(a) + toUnits(b ?? 0)) / UNITS;

/** Exact sum, to the cent. Missing amounts count as nothing. */
export const sumMoney = (amounts: (number | null | undefined)[]) =>
  round2(amounts.reduce<number>((units, n) => units + toUnits(n ?? 0), 0) / UNITS);

/** An amount typed by a person: whole cents, and small enough to store and add exactly. */
export const moneyInput = z.number().finite().gt(-1e11).lt(1e11).transform(round2);
export const positiveMoney = moneyInput.refine((n) => n > 0, "Enter an amount above zero.");

/** Exact a × b of two amounts with up to four decimals, to the cent, halves rounded away from zero. */
export function multiply(a: number, b: number): number {
  const product = BigInt(toUnits(a)) * BigInt(toUnits(b)); // in 1/100,000,000ths
  const half = BigInt(500_000) * BigInt(product < 0 ? -1 : 1);
  return Number((product + half) / BigInt(1_000_000)) / 100;
}

/** `percent` % of an amount, to the cent. */
export function percentOf(amount: number, percent: number): number {
  const product = BigInt(toUnits(amount)) * BigInt(toUnits(percent));
  const half = BigInt(50_000_000) * BigInt(product < 0 ? -1 : 1);
  return Number((product + half) / BigInt(100_000_000)) / 100;
}

/** The part / whole share of an amount, to the cent. `whole` is above zero. */
export function shareOf(amount: number, part: number, whole: number): number {
  const twice = BigInt(toCents(amount)) * BigInt(toCents(part)) * BigInt(2);
  const divisor = BigInt(toCents(whole));
  return Number((twice + (twice < 0 ? -divisor : divisor)) / (divisor * BigInt(2))) / 100;
}
