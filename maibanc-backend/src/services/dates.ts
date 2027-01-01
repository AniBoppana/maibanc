import type { Request } from "express";
import { z } from "zod";

/**
 * Calendar days, held as midnight UTC like transaction dates. They mean the
 * same day everywhere, whatever the server's or the viewer's time zone.
 */
const DAY_MS = 86_400_000;
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

export const toDay = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
export const dayString = (d: Date) => d.toISOString().slice(0, 10);
/** "Mar 5, 2026", for people to read. */
export const readableDay = (d: Date) => d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
export const addDays = (d: Date, days: number) => new Date(d.getTime() + days * DAY_MS);
export const daysBetween = (from: Date, to: Date) => Math.round((to.getTime() - from.getTime()) / DAY_MS);
export const monthStart = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1));

/** The same day `months` later, or that month's last day if it is shorter. */
export function addMonths(d: Date, months: number): Date {
  const first = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + months, 1));
  const daysInMonth = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  first.setUTCDate(Math.min(d.getUTCDate(), daysInMonth));
  return first;
}

/** A real calendar day, as YYYY-MM-DD. */
export const dayInput = z
  .string()
  .regex(ISO_DAY, "Use a date like 2026-01-31.")
  .refine((s) => !Number.isNaN(toDay(s).getTime()) && dayString(toDay(s)) === s, "That date does not exist.")
  .transform(toDay);

/**
 * Today for the person asking, sent as ?today=YYYY-MM-DD. The server's own day
 * is used if it is missing, or too far off to be a time zone difference.
 */
export function today(req: Pick<Request, "query">): Date {
  const here = toDay(dayString(new Date()));
  const parsed = dayInput.safeParse(req.query.today);
  return parsed.success && Math.abs(daysBetween(here, parsed.data)) <= 1 ? parsed.data : here;
}

/** The year asked for with ?year=, or the one it is for the person asking. Null if it is not a year. */
export function yearOf(req: Pick<Request, "query">): number | null {
  if (req.query.year === undefined) return today(req).getUTCFullYear();
  const year = Number(req.query.year);
  return Number.isInteger(year) && year >= 1900 && year <= 2200 ? year : null;
}
export const yearRange = (year: number) => ({ from: toDay(`${year}-01-01`), to: toDay(`${year}-12-31`) });
