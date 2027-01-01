import { prisma } from "../db/client";
import { dayString, toDay, yearRange } from "./dates";
import { multiply, sumMoney } from "./money";

export const TRIP_KINDS = ["business", "medical", "charity"] as const;
export type TripKind = (typeof TRIP_KINDS)[number];

/**
 * The IRS standard mileage rates, in dollars a mile. Checked on 1 January 2027
 * against irs.gov/tax-professionals/standard-mileage-rates (2023 to 2026) and
 * IRS news release IR-2026-155 (2027). Each holds until the next, but never
 * past its own year: a year without a published rate has none.
 */
export const IRS_RATES: ({ from: string } & Record<TripKind, number>)[] = [
  { from: "2023-01-01", business: 0.655, medical: 0.22, charity: 0.14 },
  { from: "2024-01-01", business: 0.67, medical: 0.21, charity: 0.14 },
  { from: "2025-01-01", business: 0.7, medical: 0.21, charity: 0.14 },
  { from: "2026-01-01", business: 0.725, medical: 0.205, charity: 0.14 },
  { from: "2026-07-01", business: 0.76, medical: 0.235, charity: 0.14 },
  { from: "2027-01-01", business: 0.765, medical: 0.225, charity: 0.14 },
];

type OwnRate = { kind: string; effectiveFrom: Date; rate: number };
export type Rate = { from: string; rate: number; source: "irs" | "own" };

/** The rate for a drive: the workspace's own if it set one for that year, otherwise the IRS's. */
export function rateOn(kind: TripKind, date: Date, own: OwnRate[]): Rate | null {
  const day = dayString(date);
  const latest = (rates: Rate[]) =>
    rates.filter((r) => r.from <= day && r.from.slice(0, 4) === day.slice(0, 4)).sort((a, b) => b.from.localeCompare(a.from))[0] ?? null;
  return (
    latest(own.filter((r) => r.kind === kind).map((r) => ({ from: dayString(r.effectiveFrom), rate: r.rate, source: "own" }))) ??
    latest(IRS_RATES.map((r) => ({ from: r.from, rate: r[kind], source: "irs" })))
  );
}

/** Miles and what they come to, by kind and rate. Miles are added up first and multiplied once. */
export function mileageTotals(trips: { kind: string; date: Date; miles: number }[], own: OwnRate[]) {
  return TRIP_KINDS.map((kind) => {
    const groups = new Map<string, { rate: Rate | null; miles: number[] }>();
    for (const t of trips.filter((trip) => trip.kind === kind)) {
      const rate = rateOn(kind, t.date, own);
      const key = JSON.stringify(rate);
      groups.set(key, { rate, miles: [...(groups.get(key)?.miles ?? []), t.miles] });
    }
    const parts = Array.from(groups.values()).map(({ rate, miles }) => {
      const total = sumMoney(miles);
      return { miles: total, rate, amount: rate ? multiply(total, rate.rate) : 0 };
    });
    parts.sort((a, b) => (a.rate?.from ?? "").localeCompare(b.rate?.from ?? ""));
    return {
      kind,
      miles: sumMoney(parts.map((p) => p.miles)),
      amount: sumMoney(parts.map((p) => p.amount)),
      missingRate: parts.some((p) => !p.rate),
      parts,
    };
  });
}

export async function mileageYear(workspaceId: string, year: number) {
  const { from, to } = yearRange(year);
  const [trips, own] = await Promise.all([
    prisma.mileageTrip.findMany({ where: { workspaceId, date: { gte: from, lte: to } }, orderBy: [{ date: "desc" }, { createdAt: "desc" }] }),
    prisma.mileageRate.findMany({ where: { workspaceId, effectiveFrom: { gte: from, lte: to } }, orderBy: { effectiveFrom: "asc" } }),
  ]);
  return { trips, own, totals: mileageTotals(trips, own) };
}

/** The IRS rates that apply in a year, for showing next to the user's own. */
export const irsRates = (year: number) => IRS_RATES.filter((r) => toDay(r.from).getUTCFullYear() === year);
