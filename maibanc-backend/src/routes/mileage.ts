import { Router, type Request } from "express";
import { z } from "zod";
import { prisma } from "../db/client";
import { audit } from "../middleware/audit";
import { sendCsv } from "../services/csv";
import { dayInput, dayString, readableDay, yearOf } from "../services/dates";
import { irsRates, mileageYear, rateOn, TRIP_KINDS, type TripKind } from "../services/mileage";

/** The mileage log, and the rates it is worth. */
export const mileageRouter = Router();

const trip = (t: { id: string; date: Date; kind: string; miles: number; origin: string | null; destination: string | null; purpose: string }) => ({
  id: t.id, date: dayString(t.date), kind: t.kind, miles: t.miles, origin: t.origin, destination: t.destination, purpose: t.purpose,
});

/** GET /api/mileage?year=2026 — the year's trips, rates and totals. */
mileageRouter.get("/", async (req, res) => {
  const year = yearOf(req);
  if (!year) {
    res.status(400).json({ error: "Use a year like 2026." });
    return;
  }
  const { trips, own, totals } = await mileageYear(req.workspaceId, year);
  res.json({
    year,
    trips: trips.map(trip),
    totals,
    ownRates: own.map((r) => ({ id: r.id, kind: r.kind, from: dayString(r.effectiveFrom), rate: r.rate })),
    irsRates: irsRates(year),
  });
});

/** GET /api/mileage/export.csv?year=2026 — the log, with the rate for each trip and the totals. */
mileageRouter.get("/export.csv", async (req, res) => {
  const year = yearOf(req);
  if (!year) {
    res.status(400).json({ error: "Use a year like 2026." });
    return;
  }
  const { trips, own, totals } = await mileageYear(req.workspaceId, year);
  sendCsv(res, `maibanc-mileage-${year}.csv`, [
    ["Date", "Type", "Purpose", "From", "To", "Miles", "Rate per mile"],
    ...[...trips].reverse().map((t) => [dayString(t.date), t.kind, t.purpose, t.origin, t.destination, t.miles, rateOn(t.kind as TripKind, t.date, own)?.rate]),
    [],
    ["Total", "Type", "", "", "", "Miles", "Amount"],
    ...totals.filter((t) => t.miles > 0).map((t) => ["Total", t.kind, "", "", "", t.miles, t.amount]),
  ]);
});

const place = z.string().trim().max(200).transform((s) => s || null).nullable();
const fields = z.object({
  date: dayInput,
  kind: z.enum(TRIP_KINDS),
  miles: z.number().gt(0).max(100_000).transform((n) => Math.round(n * 100) / 100).refine((n) => n > 0),
  origin: place,
  destination: place,
  purpose: z.string().trim().min(1).max(200),
});
const INVALID = "Enter the date, the miles and what the trip was for.";
const label = (t: { miles: number; date: Date; purpose: string }) => `${t.miles} miles on ${readableDay(t.date)}, "${t.purpose}"`;

const findOwn = (req: Request<{ id: string }>) => prisma.mileageTrip.findFirst({ where: { id: req.params.id, workspaceId: req.workspaceId } });

/** POST /api/mileage — Body: { date, miles, purpose, kind?, origin?, destination? } */
mileageRouter.post("/", async (req, res) => {
  const parsed = fields.extend({ kind: fields.shape.kind.default("business"), origin: place.default(null), destination: place.default(null) }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: INVALID });
    return;
  }
  const created = await prisma.mileageTrip.create({ data: { ...parsed.data, workspaceId: req.workspaceId } });
  audit(res, `Logged ${label(created)}`, created.id);
  res.status(201).json({ trip: trip(created) });
});

const rateSchema = z.object({
  kind: z.enum(TRIP_KINDS),
  from: dayInput,
  rate: z.number().min(0).max(10).transform((n) => Math.round(n * 10_000) / 10_000),
});

/** PUT /api/mileage/rates — Body: { kind, from, rate }. Your own dollars per mile, from a day to the end of that year. */
mileageRouter.put("/rates", async (req, res) => {
  const parsed = rateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Enter a rate per mile and the day it starts." });
    return;
  }
  const { kind, from, rate } = parsed.data;
  const key = { workspaceId: req.workspaceId, kind, effectiveFrom: from };
  const saved = await prisma.mileageRate.upsert({ where: { workspaceId_kind_effectiveFrom: key }, create: { ...key, rate }, update: { rate } });
  audit(res, `Set the ${kind} mileage rate to $${rate} a mile from ${readableDay(from)}`, saved.id);
  res.json({ rate: { id: saved.id } });
});

/** DELETE /api/mileage/rates/:id — goes back to the IRS rate. */
mileageRouter.delete("/rates/:id", async (req, res) => {
  const rate = await prisma.mileageRate.findFirst({ where: { id: req.params.id, workspaceId: req.workspaceId } });
  if (!rate) {
    res.status(404).json({ error: "Rate not found." });
    return;
  }
  await prisma.mileageRate.delete({ where: { id: rate.id } });
  audit(res, `Removed the ${rate.kind} mileage rate from ${readableDay(rate.effectiveFrom)}`);
  res.status(204).send();
});

/** PATCH /api/mileage/:id — any of the same fields as a new trip. */
mileageRouter.patch("/:id", async (req, res) => {
  const parsed = fields.partial().safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: INVALID });
    return;
  }
  const current = await findOwn(req);
  if (!current) {
    res.status(404).json({ error: "Trip not found." });
    return;
  }
  const updated = await prisma.mileageTrip.update({ where: { id: current.id }, data: parsed.data });
  audit(res, `Changed the trip ${label(current)} to ${label(updated)}`);
  res.json({ trip: trip(updated) });
});

/** DELETE /api/mileage/:id */
mileageRouter.delete("/:id", async (req, res) => {
  const current = await findOwn(req);
  if (!current) {
    res.status(404).json({ error: "Trip not found." });
    return;
  }
  await prisma.mileageTrip.delete({ where: { id: current.id } });
  audit(res, `Deleted the trip ${label(current)}`);
  res.status(204).send();
});
