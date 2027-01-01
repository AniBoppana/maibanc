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
