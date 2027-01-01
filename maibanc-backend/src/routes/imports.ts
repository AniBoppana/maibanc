import { randomUUID } from "crypto";
import { json, Router } from "express";
import multer from "multer";
import { z } from "zod";
import { prisma } from "../db/client";
import { audit } from "../middleware/audit";
import { ruleMatcher } from "../services/categoryRules";
import { encrypt } from "../services/encryption";
import {
  applyMapping,
  detectFormat,
  planImport,
  suggestFlipSign,
  guessColumnMapping,
  parseCsvBuffer,
  parseOfxBuffer,
  parseQifBuffer,
  parseXlsxBuffer,
} from "../services/importService";

export const importsRouter = Router();

const NO_TRANSACTIONS = "No transactions were found in this file. Check that the export covers the right dates.";

// AWS Lambda accepts 6 MB per request, and file uploads grow by a third on the way in.
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 4 * 1024 * 1024 } });

/**
 * POST /api/imports/preview
 * multipart/form-data, field "file". Detects the format and parses it.
 * CSV/XLSX come back needing a column mapping (bank export column names
 * vary too much to guess blindly); OFX/QFX/QIF are unambiguous formats and
 * come back with transactions already normalized.
 */
importsRouter.post("/preview", upload.single("file"), async (req, res) => {
  audit(res, null); // nothing is saved yet
  if (!req.file) {
    res.status(400).json({ error: "No file uploaded." });
    return;
  }

  if (/\.xls$/i.test(req.file.originalname)) {
    res.status(400).json({
      error: "Older Excel files (.xls) aren't supported. Open it in Excel, save it as .xlsx or .csv, and upload that.",
    });
    return;
  }

  const format = detectFormat(req.file.originalname);
  if (!format) {
    res.status(400).json({
      error: "Unsupported file type. Accepted: .csv, .xlsx, .ofx, .qfx, .qif",
    });
    return;
  }

  try {
    if (format === "csv" || format === "xlsx") {
      const { headers, rows } =
        format === "csv" ? parseCsvBuffer(req.file.buffer) : await parseXlsxBuffer(req.file.buffer);
      if (rows.length === 0) {
        res.status(400).json({ error: NO_TRANSACTIONS });
        return;
      }
      const suggestedMapping = guessColumnMapping(headers);
      res.json({
        format,
        needsMapping: true,
        headers,
        rows,
        suggestedMapping,
        suggestedFlipSign: suggestFlipSign(rows, suggestedMapping),
      });
      return;
    }
    const transactions = format === "ofx" ? parseOfxBuffer(req.file.buffer) : parseQifBuffer(req.file.buffer);
    if (transactions.length === 0) {
      res.status(400).json({ error: NO_TRANSACTIONS });
      return;
    }
    res.json({ format, needsMapping: false, transactions });
  } catch (err) {
    console.error("Import preview failed:", err);
    res.status(400).json({ error: "Could not parse this file. Check that it's a valid export from your bank." });
  }
});

const mappingSchema = z.object({
  date: z.string().nullable(),
  name: z.string().nullable(),
  amount: z.string().nullable(),
  debit: z.string().nullable(),
  credit: z.string().nullable(),
});

const commitSchema = z.object({
  accountId: z.string().optional(),
  newAccount: z
    .object({
      name: z.string().min(1).max(80),
      type: z.enum(["depository", "credit"]),
      isBusiness: z.boolean().optional(),
    })
    .optional(),
  // Either raw rows + mapping (CSV/XLSX path) or already-normalized transactions (OFX/QIF path).
  rows: z.array(z.record(z.string(), z.string())).optional(),
  mapping: mappingSchema.optional(),
  flipSign: z.boolean().optional(),
  transactions: z
    .array(
      z.object({
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((d) => !Number.isNaN(Date.parse(d))),
        name: z.string(),
        amount: z.number().finite(),
        externalId: z.string().optional(),
      })
    )
    .optional(),
  applyTaxCategory: z.string().nullable().optional(),
});

/** Every manually-imported account hangs off one placeholder "item" per workspace. */
async function ensureManualItem(workspaceId: string) {
  const existing = await prisma.plaidItem.findFirst({ where: { workspaceId, status: "manual" } });
  if (existing) return existing;
  return prisma.plaidItem.create({
    data: {
      workspaceId,
      plaidItemId: `manual-${workspaceId}`,
      accessToken: encrypt("manual-import-placeholder"),
      institutionName: "Manually Imported",
      // Deliberately not "active": excludes this item from every Plaid sync
      // loop (transactions, investments), which all filter on status ===
      // "active" — there's no real access token here to sync with.
      status: "manual",
    },
  });
}

// server.ts leaves this path to its own parser: a year of statement rows is far
// over the 100 KB default, and only signed-in users should get the larger limit.
export const COMMIT_PATH = "/api/imports/commit";

importsRouter.post("/commit", json({ limit: "6mb" }), async (req, res) => {
  const parsed = commitSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }
  const { accountId, newAccount, rows, mapping, flipSign, applyTaxCategory } = parsed.data;
  let { transactions } = parsed.data;

  if (!transactions && rows && mapping) {
    transactions = applyMapping(rows, mapping, flipSign);
  }
  if (!transactions || transactions.length === 0) {
    res.status(400).json({ error: "No transactions to import. Check that the date and amount columns are matched correctly." });
    return;
  }
  if (!accountId && !newAccount) {
    res.status(400).json({ error: "Provide an accountId or newAccount." });
    return;
  }

  let manualItemId: string | null = null;
  if (!accountId && newAccount) {
    manualItemId = (await ensureManualItem(req.workspaceId)).id;
    // Importing the same file into a second "new" account would sidestep duplicate detection.
    const sameName = await prisma.account.findFirst({ where: { itemId: manualItemId, name: newAccount.name } });
    if (sameName) {
      res.status(409).json({
        error: `You already have an imported account named "${newAccount.name}". Choose it under Existing Account, or use a different name.`,
      });
      return;
    }
  } else {
    const account = await prisma.account.findFirst({
      where: { id: accountId, item: { workspaceId: req.workspaceId } },
    });
    if (!account) {
      res.status(404).json({ error: "Target account not found." });
      return;
    }
  }

  const dates = transactions.map((t) => t.date).sort();
  const incoming = transactions;
  const matchRule = ruleMatcher(await prisma.categoryRule.findMany({ where: { workspaceId: req.workspaceId } }));

  // One database transaction, so a failure part-way leaves neither an empty account nor half a statement.
  const result = await prisma.$transaction(
    async (tx) => {
      const targetAccountId =
        accountId ??
        (
          await tx.account.create({
            data: {
              plaidAccountId: `manual-${randomUUID()}`,
              itemId: manualItemId!,
              name: newAccount!.name,
              type: newAccount!.type,
              isBusiness: req.isBusinessWorkspace || (newAccount!.isBusiness ?? false),
            },
          })
        ).id;

      const existing = await tx.transaction.findMany({
        where: {
          accountId: targetAccountId,
          date: { gte: new Date(dates[0]), lt: new Date(Date.parse(dates[dates.length - 1]) + 86_400_000) },
        },
        select: { plaidTransactionId: true, date: true, name: true, amount: true },
      });
      const { toCreate } = planImport(targetAccountId, incoming, existing);

      let imported = 0;
      for (let i = 0; i < toCreate.length; i += 1000) {
        const { count } = await tx.transaction.createMany({
          data: toCreate.slice(i, i + 1000).map((t) => ({
            plaidTransactionId: t.plaidTransactionId,
            accountId: targetAccountId,
            amount: t.amount,
            date: new Date(t.date),
            name: t.name,
            userCategory: matchRule(t.name),
            taxCategory: applyTaxCategory || null,
            pending: false,
          })),
          skipDuplicates: true,
        });
        imported += count;
      }
      return { accountId: targetAccountId, imported, duplicates: incoming.length - imported };
    },
    { timeout: 30_000 }
  );

  const target = await prisma.account.findUniqueOrThrow({ where: { id: result.accountId } });
  audit(res, `Imported ${result.imported} transactions into ${target.nickname ?? target.name}`, target.id);
  res.status(201).json({ ...result, skipped: (rows && !parsed.data.transactions ? rows.length : incoming.length) - incoming.length });
});
