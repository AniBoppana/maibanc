import { prisma } from "../db/client";
import { categoryName } from "../middleware/audit";
import { loadBooks, profitAndLoss, type Basis } from "./books";
import { yearRange } from "./dates";
import { mileageYear } from "./mileage";
import { percentOf, round2, sumMoney } from "./money";

/**
 * The lines of Schedule C (Form 1040), checked against the IRS's own forms for
 * 2023 to 2026. Numbers that changed between those years are worked out below;
 * categories are tied to the key, so a renumbered form keeps the user's choices.
 */
const LINES = {
  RECEIPTS: ["1", "Gross receipts or sales"],
  RETURNS: ["2", "Returns and allowances"],
  OTHER_INCOME: ["6", "Other income"],
  COGS_PURCHASES: ["36", "Goods bought for resale"],
  COGS_LABOR: ["37", "Cost of labor, in cost of goods sold"],
  COGS_MATERIALS: ["38", "Materials and supplies, in cost of goods sold"],
  COGS_OTHER: ["39", "Other costs of goods sold"],
  ADVERTISING: ["8", "Advertising"],
  CAR: ["9", "Car and truck expenses"],
  PARKING: ["9", "Parking and tolls"],
  COMMISSIONS: ["10", "Commissions and fees"],
  CONTRACT_LABOR: ["11", "Contract labor"],
  DEPLETION: ["12", "Depletion"],
  DEPRECIATION: ["13", "Depreciation and section 179"],
  BENEFITS: ["14", "Employee benefit programs"],
  INSURANCE: ["15", "Insurance (other than health)"],
  MORTGAGE_INTEREST: ["16a", "Mortgage interest paid to banks"],
  VEHICLE_INTEREST: ["16b", "Vehicle loan interest"],
  OTHER_INTEREST: ["16c", "Other interest"],
  LEGAL: ["17", "Legal and professional services"],
  OFFICE: ["18", "Office expense"],
  PENSION: ["19", "Pension and profit-sharing plans"],
  RENT_EQUIPMENT: ["20a", "Rent or lease: vehicles, machinery, equipment"],
  RENT_PROPERTY: ["20b", "Rent or lease: other business property"],
  REPAIRS: ["21", "Repairs and maintenance"],
  SUPPLIES: ["22", "Supplies"],
  TAXES: ["23", "Taxes and licenses"],
  TRAVEL: ["24a", "Travel"],
  MEALS: ["24b", "Deductible meals"],
  UTILITIES: ["25", "Utilities"],
  WAGES: ["26", "Wages"],
  ENERGY: ["27a", "Energy efficient commercial buildings deduction"],
  OTHER: ["27b", "Other expenses"],
  HOME: ["30", "Business use of your home"],
  NONE: ["", "Not on Schedule C"],
} as const;
export type LineKey = keyof typeof LINES;

const FORM_YEARS = { first: 2023, last: 2026 };
/** The form whose numbers are used: the year's own, or the nearest one checked. */
const formYear = (year: number) => Math.min(FORM_YEARS.last, Math.max(FORM_YEARS.first, year));

/** A line's number on the form for a year. */
export function lineNumber(key: LineKey, year: number): string {
  const form = formYear(year);
  // Vehicle loan interest got a line of its own in 2026.
  if (form < 2026 && (key === "VEHICLE_INTEREST" || key === "OTHER_INTEREST")) return "16b";
  // These two changed places in 2025.
  if (form < 2025 && key === "OTHER") return "27a";
  if (form < 2025 && key === "ENERGY") return "27b";
  return LINES[key][0];
}
export const lineName = (key: LineKey) => LINES[key][1];

const INCOME_KEYS: LineKey[] = ["RECEIPTS", "OTHER_INCOME", "NONE"];
const COGS_KEYS: LineKey[] = ["COGS_PURCHASES", "COGS_LABOR", "COGS_MATERIALS", "COGS_OTHER"];
const DEDUCTIONS = (Object.keys(LINES) as LineKey[]).filter((k) => !INCOME_KEYS.includes(k) && !COGS_KEYS.includes(k) && k !== "RETURNS" && k !== "HOME");
export const LINE_KEYS: Record<"income" | "expense", LineKey[]> = {
  income: INCOME_KEYS,
  expense: [...DEDUCTIONS, "HOME", ...COGS_KEYS, "RETURNS", "NONE"],
};

// Only where a category's name makes its line fairly clear. The first match wins.
const SUGGESTIONS: [RegExp, LineKey][] = [
  [/\b(health|medical|dental|income tax|donations?|charit\w*|personal|owner)\b/, "NONE"],
  [/\b(advertising|ads|marketing)\b/, "ADVERTISING"],
  [/\b(parking|tolls?)\b/, "PARKING"],
  [/\b(gas|fuel|gasoline|car|auto|vehicle|transportation)\b/, "CAR"],
  [/\b(contractors?|contract labor|subcontract\w*|freelancers?)\b/, "CONTRACT_LABOR"],
  [/\b(commissions?|processing fees?|merchant fees?|platform fees?)\b/, "COMMISSIONS"],
  [/\binsurance\b/, "INSURANCE"],
  [/\binterest\b/, "OTHER_INTEREST"],
  [/\b(legal|accounting|accountant|bookkeeping|professional services?)\b/, "LEGAL"],
  [/\b(office|postage|shipping|printing)\b/, "OFFICE"],
  [/\b(equipment (rental|lease)|rental equipment)\b/, "RENT_EQUIPMENT"],
  [/^(rent|office rent|studio rent|coworking)$/, "RENT_PROPERTY"],
  [/\b(repairs?|maintenance)\b/, "REPAIRS"],
  [/\bsupplies\b/, "SUPPLIES"],
  [/\b(licen[cs]es?|permits?|business tax(es)?)\b/, "TAXES"],
  [/\b(travel|hotels?|lodging|flights?|airfare)\b/, "TRAVEL"],
  [/\b(meals?|food and drink|restaurants?|dining)\b/, "MEALS"],
  [/^(utilities|phone|telephone|internet|electricity|phone and internet)$/, "UTILITIES"],
  [/\b(wages|payroll)\b/, "WAGES"],
  [/\b(software|subscriptions|bank fees|education|training)\b/, "OTHER"],
];

/** The line a category most likely belongs on, or null if its name doesn't say. */
export function suggestLine(kind: "income" | "expense", category: string): LineKey | null {
  const name = category.toLowerCase().replace(/_/g, " ").trim();
  if (kind === "income") return /\b(interest|dividends?|gifts?|loans?)\b/.test(name) ? null : "RECEIPTS";
  return SUGGESTIONS.find(([pattern]) => pattern.test(name))?.[1] ?? null;
}

/** Half of business meals is deductible, for most businesses (Schedule C instructions, line 24b). */
const MEALS_PERCENT = 50;

type Options = { year: number; basis: Basis; car?: "mileage" | "actual"; isBusinessWorkspace: boolean; today: Date };
type Category = { category: string; kind: "income" | "expense"; amount: number; line: LineKey | null; chosen: boolean };
type Row = { line: string; label: string; amount: number; categories: { category: string; amount: number }[]; note?: string; total?: true };

export async function scheduleC(workspaceId: string, { year, basis, car, isBusinessWorkspace, today }: Options) {
  const [books, mileage, saved] = await Promise.all([
    loadBooks(workspaceId, { basis, scope: isBusinessWorkspace ? "all" : "business", today }),
    mileageYear(workspaceId, year),
    prisma.categoryTaxLine.findMany({ where: { workspaceId } }),
  ]);
  const { income, expenses } = profitAndLoss(books, yearRange(year));
  const choices = new Map(saved.map((c) => [`${c.kind}:${c.category}`, c.line as LineKey]));
  const place = (kind: "income" | "expense") => (r: { category: string; amount: number }): Category => {
    const choice = choices.get(`${kind}:${r.category}`);
    return { ...r, kind, line: choice ?? suggestLine(kind, r.category), chosen: choice !== undefined };
  };
  const categories = [...income.map(place("income")), ...expenses.map(place("expense"))];

  // The standard mileage rate stands in for what the car really cost, so only one of the two counts.
  const business = mileage.totals.find((t) => t.kind === "business")!;
  const method = car ?? (business.miles > 0 ? "mileage" : "actual");
  const on = (key: LineKey) => categories.filter((c) => c.line === key);
  const sum = (key: LineKey) => sumMoney(on(key).map((c) => c.amount));
  const row = (key: LineKey, amount = sum(key), note?: string): Row => ({
    line: lineNumber(key, year), label: lineName(key), amount, categories: on(key).map(({ category, amount: a }) => ({ category, amount: a })), ...(note ? { note } : {}),
  });
  const total = (line: string, label: string, amount: number): Row => ({ line, label, amount, categories: [], total: true });

  const netReceipts = round2(sum("RECEIPTS") - sum("RETURNS"));
  const cogsRows = COGS_KEYS.map((k) => row(k));
  const cogs = sumMoney(cogsRows.map((r) => r.amount));
  const grossProfit = round2(netReceipts - cogs);
  const grossIncome = round2(grossProfit + sum("OTHER_INCOME"));

  const deductions = DEDUCTIONS.map((key) => {
    if (key === "CAR" && method === "mileage") {
      return { ...row(key, business.amount, `${business.miles.toLocaleString("en-US")} business miles at the standard rate`), categories: [] };
    }
    if (key === "MEALS") return row(key, percentOf(sum(key), MEALS_PERCENT), `${MEALS_PERCENT}% of $${sum(key).toFixed(2)}`);
    return row(key);
  });
  const totalExpenses = sumMoney(deductions.map((r) => r.amount));
  const tentative = round2(grossIncome - totalExpenses);
  const used = (r: Row) => r.total || r.amount !== 0 || r.categories.length > 0;
  const rows = [
    row("RECEIPTS"), row("RETURNS"), total("3", "Receipts less returns", netReceipts),
    ...cogsRows, total("4", "Cost of goods sold", cogs), total("5", "Gross profit", grossProfit),
    row("OTHER_INCOME"), total("7", "Gross income", grossIncome),
    // In the order of the form for this year.
    ...deductions.sort((a, b) => a.line.localeCompare(b.line, "en", { numeric: true })),
    total("28", "Total expenses", totalExpenses), total("29", "Tentative profit or loss", tentative),
    row("HOME"), total("31", "Net profit or loss", round2(tentative - sum("HOME"))),
  ];
  return {
    year, formYear: formYear(year), basis,
    rows: rows.filter(used),
    netProfit: round2(tentative - sum("HOME")),
    car: { method, miles: business.miles, mileageAmount: business.amount, missingRate: business.missingRate, actualCosts: sum("CAR") },
    categories,
    unassigned: categories.filter((c) => c.line === null),
    possibleDuplicates: books.possibleDuplicates.length,
    options: (["income", "expense"] as const).flatMap((kind) =>
      LINE_KEYS[kind].map((key) => ({ kind, key, line: lineNumber(key, year), label: lineName(key) }))
    ),
  };
}

/** The summary as spreadsheet rows, with the categories behind each line. */
export function scheduleCRows(s: Awaited<ReturnType<typeof scheduleC>>) {
  return [
    [`Schedule C estimate for ${s.year}, ${s.basis} basis. Review with a tax professional before filing.`],
    [`Line numbers are from the ${s.formYear} form.`],
    [],
    ["Line", "Description", "Amount", "Note"],
    ...s.rows.map((r) => [r.line, r.label, r.amount, r.note]),
    [],
    ["Line", "Category", "Recorded amount", "Chosen by"],
    ...s.categories
      .filter((c) => c.line !== null)
      .map((c) => [lineNumber(c.line!, s.year) || "None", categoryName(c.category), c.amount, c.chosen ? "You" : "Suggestion"]),
    ...s.unassigned.map((c) => ["Not assigned", categoryName(c.category), c.amount, ""]),
  ];
}
