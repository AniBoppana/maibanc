import { createHash } from "crypto";
import { parse as parseCsvSync } from "csv-parse/sync";
import ExcelJS from "exceljs";

export type RawRow = Record<string, string>;
// `externalId` is the bank's own transaction id (OFX FITID) when the format has one.
export type ParsedTransaction = { date: string; name: string; amount: number; externalId?: string };

export type PreviewResult =
  | { format: "csv" | "xlsx"; needsMapping: true; headers: string[]; rows: RawRow[]; suggestedMapping: ColumnMapping; suggestedFlipSign: boolean }
  | { format: "ofx" | "qif"; needsMapping: false; transactions: ParsedTransaction[] };

export type ColumnMapping = {
  date: string | null;
  name: string | null;
  // Either `amount` (a single signed column) or both `debit`/`credit` are used, never both schemes at once.
  amount: string | null;
  debit: string | null;
  credit: string | null;
};

const DATE_ALIASES = ["date", "transaction date", "posted date", "posting date", "trans date"];
const NAME_ALIASES = ["description", "name", "payee", "merchant", "transaction", "details", "memo"];
const AMOUNT_ALIASES = ["amount", "transaction amount", "net amount"];
const DEBIT_ALIASES = ["debit", "withdrawal", "withdrawals", "money out", "debit amount"];
const CREDIT_ALIASES = ["credit", "deposit", "deposits", "money in", "credit amount"];

function findColumn(headers: string[], aliases: string[]): string | null {
  const normalized = headers.map((h) => ({ raw: h, clean: h.trim().toLowerCase() }));
  for (const alias of aliases) {
    const hit = normalized.find((h) => h.clean === alias);
    if (hit) return hit.raw;
  }
  for (const alias of aliases) {
    const hit = normalized.find((h) => h.clean.includes(alias));
    if (hit) return hit.raw;
  }
  return null;
}

export function guessColumnMapping(headers: string[]): ColumnMapping {
  const debit = findColumn(headers, DEBIT_ALIASES);
  const credit = findColumn(headers, CREDIT_ALIASES);
  let amount = findColumn(headers, AMOUNT_ALIASES);
  // "Debit Amount" contains "amount" but is only half of a debit/credit pair.
  if (amount !== null && (amount === debit || amount === credit)) amount = null;
  return {
    date: findColumn(headers, DATE_ALIASES),
    name: findColumn(headers, NAME_ALIASES),
    amount,
    debit,
    credit,
  };
}

/** Parses "$1,234.56", "-4.50", "4.50-" and accounting-style "(4.50)". Null if not a number. */
export function parseAmount(raw: string | null | undefined): number | null {
  let text = String(raw ?? "").trim().replace(/\u2212/g, "-");
  let negative = false;
  if (/^\(.*\)$/.test(text)) {
    negative = true;
    text = text.slice(1, -1);
  }
  text = text.replace(/[$,\s]/g, "");
  if (text.endsWith("-")) {
    negative = true;
    text = text.slice(0, -1);
  }
  if (!/^[+-]?(\d+\.?\d*|\.\d+)$/.test(text)) return null;
  const value = parseFloat(text);
  return negative ? -Math.abs(value) : value;
}

/**
 * Normalizes a statement date to YYYY-MM-DD, or null if it isn't a real date.
 * Works on the written digits rather than through `new Date(string)`, which
 * reads "12/01/2026" as server-local midnight and lands on Nov 30 once
 * converted to UTC on any server east of Greenwich.
 */
export function toIsoDate(raw: string): string | null {
  const text = raw.trim();
  const build = (y: number, m: number, d: number) => {
    const date = new Date(Date.UTC(y, m - 1, d));
    const real = date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
    return real ? date.toISOString().slice(0, 10) : null;
  };

  let m = text.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:$|[T\s])/);
  if (m) return build(+m[1], +m[2], +m[3]);
  m = text.match(/^(\d{4})(\d{2})(\d{2})(?!\d)/) ?? text.match(/^(\d{4})(\d{2})(\d{2})\d{6}/);
  if (m) return build(+m[1], +m[2], +m[3]);
  // US order (M/D/Y), including QIF's "12/ 1'26". Falls back to D/M/Y only when M/D is impossible.
  m = text.match(/^(\d{1,2})\s*[-/.]\s*(\d{1,2})\s*[-/.']\s*(\d{4}|\d{2})(?!\d)/);
  if (m) {
    const year = m[3].length === 2 ? (+m[3] >= 70 ? 1900 : 2000) + +m[3] : +m[3];
    return build(year, +m[1], +m[2]) ?? build(year, +m[2], +m[1]);
  }
  // Written-out dates such as "Dec 1, 2026": read back in the same zone they were parsed in.
  if (/[a-z]{3}/i.test(text)) {
    const parsed = new Date(text);
    if (!Number.isNaN(parsed.getTime())) return build(parsed.getFullYear(), parsed.getMonth() + 1, parsed.getDate());
  }
  return null;
}

const SPEND_TYPE = /\b(sale|purchase|debit|fee|withdrawal|check)\b/i;
const TYPE_ALIASES = ["type", "transaction type", "details"];

/**
 * Whether a single signed column records spending as negative (Chase and most
 * US banks do) and so needs flipping to this app's positive-means-spend
 * convention. Prefers rows the bank itself labels as spending; otherwise
 * assumes most rows on a statement are spending. Only a suggestion: the user
 * still sees the preview and can override it.
 */
export function suggestFlipSign(rows: RawRow[], mapping: ColumnMapping): boolean {
  if (!mapping.amount || rows.length === 0) return false;
  const headers = Object.keys(rows[0]);
  const typeColumns = headers.filter((h) => TYPE_ALIASES.includes(h.trim().toLowerCase()));
  const amounts = rows
    .map((row) => ({
      amount: parseAmount(row[mapping.amount!]),
      isSpend: typeColumns.some((c) => SPEND_TYPE.test((row[c] ?? "").replace(/_/g, " "))),
    }))
    .filter((r): r is { amount: number; isSpend: boolean } => r.amount !== null && r.amount !== 0);
  const labelled = amounts.filter((r) => r.isSpend);
  const sample = labelled.length > 0 ? labelled : amounts;
  return sample.filter((r) => r.amount < 0).length > sample.length / 2;
}

/** Statement files are UTF-8 or, for many OFX/QIF exports, Windows-1252. */
function decodeText(buffer: Buffer): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buffer);
  } catch {
    return new TextDecoder("windows-1252").decode(buffer);
  }
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, body: string) => {
    if (body[0] !== "#") return ENTITIES[body.toLowerCase()] ?? whole;
    const code = /^#x/i.test(body) ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}

export function detectFormat(filename: string): "csv" | "xlsx" | "ofx" | "qif" | null {
  const ext = filename.toLowerCase().split(".").pop();
  if (ext === "csv") return "csv";
  if (ext === "xlsx") return "xlsx";
  if (ext === "ofx" || ext === "qfx") return "ofx";
  if (ext === "qif") return "qif";
  return null;
}

export function parseCsvBuffer(buffer: Buffer): { headers: string[]; rows: RawRow[] } {
  const records: RawRow[] = parseCsvSync(decodeText(buffer), {
    columns: true,
    skip_empty_lines: true,
    trim: true,
    bom: true,
    // Chase checking exports end every data row with a comma the header lacks.
    relax_column_count: true,
    relax_quotes: true,
  });
  const headers = records.length > 0 ? Object.keys(records[0]) : [];
  return { headers, rows: records };
}

export async function parseXlsxBuffer(buffer: Buffer): Promise<{ headers: string[]; rows: RawRow[] }> {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer as any);
  const sheet = workbook.worksheets[0];
  if (!sheet) return { headers: [], rows: [] };

  const headerRow = sheet.getRow(1);
  const headers: string[] = [];
  headerRow.eachCell({ includeEmpty: false }, (cell, colNumber) => {
    headers[colNumber - 1] = cell.text.trim();
  });
  // Blank header cells would otherwise be holes in the array, i.e. null in JSON.
  for (let i = 0; i < headers.length; i++) headers[i] ||= `Column ${i + 1}`;

  const rows: RawRow[] = [];
  sheet.eachRow((row, rowNumber) => {
    if (rowNumber === 1) return;
    const obj: RawRow = {};
    let hasValue = false;
    headers.forEach((header, i) => {
      const cell = row.getCell(i + 1);
      let value = cell.value;
      if (value instanceof Date) value = value.toISOString().slice(0, 10);
      else if (value && typeof value === "object" && "result" in (value as any)) value = (value as any).result;
      else if (value && typeof value === "object") value = cell.text; // rich text, hyperlinks
      if (value instanceof Date) value = value.toISOString().slice(0, 10);
      const str = value == null ? "" : String(value).trim();
      if (str) hasValue = true;
      obj[header] = str;
    });
    if (hasValue) rows.push(obj);
  });

  return { headers, rows };
}

/**
 * OFX/QFX: tag-value SGML (OFX 1.x, often no closing tags) or XML (OFX 2.x) —
 * either way, matching "<TAG>value up to the next tag or line end" handles
 * both. Sign convention: OFX's TRNAMT is negative for money out, positive
 * for money in — the opposite of this app's internal convention (positive
 * = spend), so it's flipped here at the parse boundary.
 */
export function parseOfxBuffer(buffer: Buffer): ParsedTransaction[] {
  const text = decodeText(buffer);
  const blocks = text.split(/<STMTTRN>/i).slice(1).map((b) => b.split(/<\/(?:STMTTRN|BANKTRANLIST)>/i)[0]);
  const transactions: ParsedTransaction[] = [];

  for (const block of blocks) {
    const field = (tag: string) => {
      const m = block.match(new RegExp(`<${tag}>([^<\r\n]*)`, "i"));
      return m ? decodeEntities(m[1]).trim() || null : null;
    };

    const date = toIsoDate(field("DTPOSTED") ?? "");
    // OFX allows a comma as the decimal separator.
    const rawAmount = parseAmount((field("TRNAMT") ?? "").replace(/^([^.,]*),(\d{1,2})$/, "$1.$2"));
    if (!date || rawAmount === null) continue;

    const externalId = field("FITID");
    transactions.push({
      date,
      name: field("NAME") ?? field("PAYEE") ?? field("MEMO") ?? "Imported transaction",
      amount: 0 - rawAmount,
      ...(externalId ? { externalId } : {}),
    });
  }

  return transactions;
}

/**
 * QIF: line-based, one field per line, records separated by a line
 * containing only "^". D=date, T/U=amount, P=payee, M=memo. Same sign flip
 * as OFX — QIF also records money out as negative.
 */
export function parseQifBuffer(buffer: Buffer): ParsedTransaction[] {
  const lines = decodeText(buffer).split(/\r?\n/);
  const transactions: ParsedTransaction[] = [];
  let current: { date?: string; amount?: number; payee?: string; memo?: string } = {};

  // A final record is sometimes left without its "^" terminator.
  for (const line of [...lines, "^"]) {
    if (!line) continue;
    const code = line[0];
    const value = line.slice(1).trim();
    if (code === "^") {
      if (current.date && current.amount != null) {
        transactions.push({
          date: current.date,
          name: current.payee || current.memo || "Imported transaction",
          amount: 0 - current.amount,
        });
      }
      current = {};
      continue;
    }
    if (code === "D") {
      current.date = toIsoDate(value) ?? undefined;
    } else if (code === "T" || code === "U") {
      current.amount = parseAmount(value) ?? undefined;
    } else if (code === "P") {
      current.payee = value;
    } else if (code === "M") {
      current.memo = value;
    }
  }

  return transactions;
}

/**
 * Applies a confirmed column mapping to raw rows, normalizing to
 * {date, name, amount}. Debit/credit columns are unambiguous (debit -
 * credit always matches this app's positive-means-spend convention), but a
 * single signed-amount column's convention varies by bank — many export
 * negative-for-spend (a checkbook-register feel), the opposite of Plaid's
 * convention used internally here. `flipSign` lets the caller correct for
 * that after checking the preview rather than silently guessing.
 */
export function applyMapping(rows: RawRow[], mapping: ColumnMapping, flipSign = false): ParsedTransaction[] {
  const result: ParsedTransaction[] = [];
  for (const row of rows) {
    const rawDate = mapping.date ? row[mapping.date] : null;
    const name = mapping.name ? row[mapping.name] : null;
    if (!rawDate || !name) continue;

    let amount: number | null = null;
    if (mapping.amount) {
      const v = parseAmount(row[mapping.amount]);
      if (v !== null) amount = flipSign ? 0 - v : v;
    } else if (mapping.debit || mapping.credit) {
      // Magnitudes only: some banks also sign the debit column.
      const debit = mapping.debit ? parseAmount(row[mapping.debit]) : null;
      const credit = mapping.credit ? parseAmount(row[mapping.credit]) : null;
      if (debit !== null || credit !== null) amount = Math.abs(debit ?? 0) - Math.abs(credit ?? 0);
    }
    if (amount == null) continue;

    const date = toIsoDate(rawDate);
    if (!date) continue;

    result.push({ date, name, amount });
  }
  return result;
}

const FITID_PREFIX = "manual-fitid-";

export type ExistingTransaction = { plaidTransactionId: string; date: Date; name: string; amount: number };
export type PlannedTransaction = ParsedTransaction & { plaidTransactionId: string };

const hash = (...parts: (string | number)[]) =>
  createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 40);

const contentKey = (t: { date: string; name: string; amount: number }) =>
  JSON.stringify([t.date, Math.round(t.amount * 100), t.name.trim().replace(/\s+/g, " ").toLowerCase()]);

/**
 * Drops transactions the account already has and gives the rest stable ids, so
 * importing the same (or an overlapping) statement twice adds nothing.
 *
 * The bank's own id wins when there is one. Otherwise rows match on date,
 * amount and description by *count*: two identical coffees on one day are two
 * real transactions, and stay two however often the file is imported.
 */
export function planImport(
  accountId: string,
  incoming: ParsedTransaction[],
  existing: ExistingTransaction[]
): { toCreate: PlannedTransaction[]; duplicates: number } {
  const usedIds = new Set(existing.map((t) => t.plaidTransactionId));
  // Rows already identified by a FITID can't stand in for a different FITID.
  const available = { any: new Map<string, number>(), withoutFitid: new Map<string, number>() };
  const bump = (map: Map<string, number>, key: string, by: number) => map.set(key, (map.get(key) ?? 0) + by);
  for (const t of existing) {
    const key = contentKey({ ...t, date: t.date.toISOString().slice(0, 10) });
    bump(available.any, key, 1);
    if (!t.plaidTransactionId.startsWith(FITID_PREFIX)) bump(available.withoutFitid, key, 1);
  }

  const toCreate: PlannedTransaction[] = [];
  const seen = new Map<string, number>();
  for (const t of incoming) {
    const key = contentKey(t);
    if (t.externalId) {
      const id = FITID_PREFIX + hash(accountId, t.externalId);
      if (usedIds.has(id)) continue;
      if ((available.withoutFitid.get(key) ?? 0) > 0) {
        bump(available.withoutFitid, key, -1);
        continue;
      }
      usedIds.add(id);
      toCreate.push({ ...t, plaidTransactionId: id });
      continue;
    }
    bump(seen, key, 1);
    const occurrence = seen.get(key)!;
    if (occurrence <= (available.any.get(key) ?? 0)) continue;
    toCreate.push({ ...t, plaidTransactionId: `manual-${hash(accountId, key, occurrence)}` });
  }
  return { toCreate, duplicates: incoming.length - toCreate.length };
}
