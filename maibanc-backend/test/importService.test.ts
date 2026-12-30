import assert from "node:assert/strict";
import { test } from "node:test";
import ExcelJS from "exceljs";
import {
  applyMapping, guessColumnMapping, parseAmount, parseCsvBuffer, parseOfxBuffer, parseQifBuffer,
  parseXlsxBuffer, planImport, suggestFlipSign, toIsoDate,
  type ExistingTransaction, type ParsedTransaction, type RawRow,
} from "../src/services/importService";

const CARD_CSV = `Transaction Date,Post Date,Description,Category,Type,Amount,Memo
12/01/2026,12/02/2026,COFFEE SHOP,Food & Drink,Sale,-4.50,
12/01/2026,12/02/2026,COFFEE SHOP,Food & Drink,Sale,-4.50,
12/03/2026,12/03/2026,Payment Thank You,,Payment,100.00,
`;
const CHECKING_CSV = `Details,Posting Date,Description,Amount,Type,Balance,Check or Slip #
DEBIT,12/01/2026,"STORE, INC",-4.50,ACH_DEBIT,100.00,,
CREDIT,12/02/2026,PAYROLL,2000.00,ACH_CREDIT,2100.00,,
`;
const EXPECTED = [
  { date: "2026-12-01", name: "COFFEE SHOP", amount: 4.5 },
  { date: "2026-12-01", name: "COFFEE SHOP", amount: 4.5 },
  { date: "2026-12-03", name: "Payment Thank You", amount: -100 },
];

function auto({ headers, rows }: { headers: string[]; rows: RawRow[] }) {
  const mapping = guessColumnMapping(headers);
  return applyMapping(rows, mapping, suggestFlipSign(rows, mapping));
}
const saved = (rows: { plaidTransactionId: string; date: string; name: string; amount: number }[]): ExistingTransaction[] =>
  rows.map((r) => ({ ...r, date: new Date(r.date) }));

test("Chase card CSV: purchases are spending, payments are not", () => {
  assert.deepEqual(auto(parseCsvBuffer(Buffer.from(CARD_CSV))), EXPECTED);
});

test("Chase checking CSV: trailing commas are tolerated", () => {
  assert.deepEqual(auto(parseCsvBuffer(Buffer.from(CHECKING_CSV))), [
    { date: "2026-12-01", name: "STORE, INC", amount: 4.5 },
    { date: "2026-12-02", name: "PAYROLL", amount: -2000 },
  ]);
});

test("a file that already records spending as positive is not flipped", () => {
  const csv = "Date,Description,Amount\n2026-12-01,A,5\n2026-12-02,B,6\n2026-12-03,Refund,-2\n";
  assert.deepEqual(auto(parseCsvBuffer(Buffer.from(csv))).map((t) => t.amount), [5, 6, -2]);
});

test("Debit Amount / Credit Amount are a pair, whatever their signs", () => {
  const csv = "Date,Description,Debit Amount,Credit Amount\n12/01/2026,A,-5.00,\n12/02/2026,B,,7.00\n12/03/2026,C,,\n";
  const parsed = parseCsvBuffer(Buffer.from(csv));
  assert.equal(guessColumnMapping(parsed.headers).amount, null);
  assert.deepEqual(auto(parsed).map((t) => t.amount), [5, -7]);
});

test("XLSX with real date cells matches the CSV", async () => {
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet("Activity");
  sheet.addRow(["Transaction Date", "Description", "Type", "Amount"]);
  sheet.addRow([new Date(Date.UTC(2026, 11, 1)), "COFFEE SHOP", "Sale", -4.5]);
  sheet.addRow(["12/01/2026", { richText: [{ text: "COFFEE " }, { text: "SHOP" }] }, "Sale", -4.5]);
  sheet.addRow([new Date(Date.UTC(2026, 11, 3)), "Payment Thank You", "Payment", 100]);
  assert.deepEqual(auto(await parseXlsxBuffer(Buffer.from(await book.xlsx.writeBuffer()))), EXPECTED);
});

test("QFX: SGML and XML forms, entities, FITIDs, Windows-1252", () => {
  const sgml = "OFXHEADER:100\r\n<OFX><BANKTRANLIST><STMTTRN>\r\n<TRNTYPE>DEBIT\r\n<DTPOSTED>20261201120000[0:GMT]\r\n<TRNAMT>-4.50\r\n<FITID>1\r\n<NAME>A &amp; B CAF\xc9\r\n</STMTTRN></BANKTRANLIST></OFX>";
  assert.deepEqual(parseOfxBuffer(Buffer.from(sgml, "latin1")), [
    { date: "2026-12-01", name: "A & B CAFÉ", amount: 4.5, externalId: "1" },
  ]);
  const xml = "<OFX><STMTTRN><DTPOSTED>20261203</DTPOSTED><TRNAMT>100.00</TRNAMT><FITID>2</FITID><NAME></NAME><MEMO>Pay</MEMO></STMTTRN></OFX>";
  assert.deepEqual(parseOfxBuffer(Buffer.from(xml)), [{ date: "2026-12-03", name: "Pay", amount: -100, externalId: "2" }]);
});

test("QIF: apostrophe years, thousands separators, missing final terminator", () => {
  const qif = "!Type:CCard\nD12/ 1'26\nT-1,234.50\nPSHOP\n^\nD12/03/2026\nT100.00\nPPAY";
  assert.deepEqual(parseQifBuffer(Buffer.from(qif)), [
    { date: "2026-12-01", name: "SHOP", amount: 1234.5 },
    { date: "2026-12-03", name: "PAY", amount: -100 },
  ]);
});

test("dates and amounts", () => {
  assert.equal(toIsoDate("12/01/2026"), "2026-12-01");
  assert.equal(toIsoDate("1/2/26"), "2026-01-02");
  assert.equal(toIsoDate("2026-12-01T00:00:00Z"), "2026-12-01");
  assert.equal(toIsoDate("Dec 1, 2026"), "2026-12-01");
  assert.equal(toIsoDate("25/12/2026"), "2026-12-25");
  for (const bad of ["", "pending", "13/45/2026", "02/30/2026"]) assert.equal(toIsoDate(bad), null, bad);
  assert.deepEqual(["$1,234.56", "(4.50)", "4.50-", "\u22124.50", ".5"].map(parseAmount), [1234.56, -4.5, -4.5, -4.5, 0.5]);
  for (const bad of ["", "n/a", "12 abc"]) assert.equal(parseAmount(bad), null, bad);
});

test("re-import adds nothing; identical same-day purchases both survive", () => {
  const first = planImport("acct", EXPECTED, []);
  assert.equal(first.toCreate.length, 3);
  assert.equal(new Set(first.toCreate.map((t) => t.plaidTransactionId)).size, 3);
  assert.deepEqual(planImport("acct", EXPECTED, saved(first.toCreate)), { toCreate: [], duplicates: 3 });
  // Same statement, one more identical purchase than before.
  const again = planImport("acct", [...EXPECTED, EXPECTED[0]], saved(first.toCreate));
  assert.equal(again.toCreate.length, 1);
  assert.ok(!first.toCreate.some((t) => t.plaidTransactionId === again.toCreate[0].plaidTransactionId));
  // The same statement in a different account is not a duplicate.
  assert.equal(planImport("other", EXPECTED, []).toCreate.length, 3);
});

test("FITIDs: distinct ids are kept, repeats and rows already present from a CSV are not", () => {
  const coffee = (externalId: string): ParsedTransaction => ({ ...EXPECTED[0], externalId });
  const first = planImport("acct", [coffee("1"), coffee("2"), coffee("2")], []);
  assert.equal(first.toCreate.length, 2);
  assert.equal(planImport("acct", [coffee("1"), coffee("3")], saved(first.toCreate)).toCreate.length, 1);
  const fromCsv = planImport("acct", EXPECTED, []);
  assert.equal(planImport("acct", [coffee("1"), coffee("2")], saved(fromCsv.toCreate)).toCreate.length, 0);
  // Rows imported by the old code, which used random ids, are recognised too.
  const legacy = saved([{ ...EXPECTED[0], plaidTransactionId: "manual-random-uuid" }]);
  assert.equal(planImport("acct", EXPECTED, legacy).toCreate.length, 2);
});
