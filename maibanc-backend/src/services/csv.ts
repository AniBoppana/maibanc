import type { Response } from "express";

type Cell = string | number | null | undefined;

/**
 * Text is always quoted. A spreadsheet would run text starting with = + - or @
 * as a formula, and names come from banks and clients, so those get a leading '.
 */
const cell = (value: Cell) => {
  if (typeof value === "number") return String(value);
  const text = value ?? "";
  return `"${(/^[=+\-@\t\r]/.test(text) ? `'${text}` : text).replace(/"/g, '""')}"`;
};

export const toCsv = (rows: Cell[][]) => rows.map((row) => row.map(cell).join(",")).join("\r\n");

export function sendCsv(res: Response, filename: string, rows: Cell[][]) {
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
  res.send(toCsv(rows));
}
