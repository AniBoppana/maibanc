import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { newDatabase, skip } from "./helpers";

// Upgrades a database that already holds data, the way a release does (`npm run test:db`).
const PRISMA_DIR = join(__dirname, "../prisma");
const LAST_BEFORE = "20261230000000_add_detailed_category";

function migrate(databaseUrl: string, upTo?: string) {
  const dir = mkdtempSync(join(tmpdir(), "maibanc-migrate-"));
  try {
    cpSync(PRISMA_DIR, dir, { recursive: true });
    for (const name of readdirSync(join(dir, "migrations"))) {
      if (upTo && /^\d/.test(name) && name > upTo) rmSync(join(dir, "migrations", name), { recursive: true });
    }
    execFileSync("npx", ["prisma", "migrate", "deploy", "--schema", join(dir, "schema.prisma")], {
      cwd: join(__dirname, ".."), env: { ...process.env, DATABASE_URL: databaseUrl }, stdio: "pipe",
    });
  } finally {
    rmSync(dir, { recursive: true });
  }
}

test("upgrading keeps every stored total, to the cent", { skip }, async () => {
  const { PrismaClient } = await import("@prisma/client");
  const target = await newDatabase("upgrade", { migrate: false });
  migrate(target, LAST_BEFORE);

  const db = new PrismaClient({ datasourceUrl: target });
  const run = (sql: string) => db.$executeRawUnsafe(sql);
  await run(`INSERT INTO "User" (id, email) VALUES ('user_1', 'one@example.com'), ('user_2', NULL), ('user_3', 'empty@example.com')`);
  await run(`INSERT INTO "PlaidItem" (id, "userId", "plaidItemId", "accessToken", status, "updatedAt") VALUES
    ('i1', 'user_1', 'p1', 'x', 'active', now()), ('i2', 'user_2', 'p2', 'x', 'active', now()),
    ('i3', 'user_1', 'manual-user_1', 'x', 'manual', now())`);
  await run(`INSERT INTO "Account" (id, "plaidAccountId", "itemId", name, type, "currentBalance", "availableBalance", "isBusiness")
    SELECT 'a' || n, 'pa' || n, 'i' || (n % 3 + 1), 'Account ' || n, 'depository', (random() * 1e7)::int / 100.0, NULL, n % 4 = 0
    FROM generate_series(1, 12) n`);
  // Everyday cents, plus values that binary floating point cannot hold exactly.
  await run(`INSERT INTO "Transaction" (id, "plaidTransactionId", "accountId", amount, date, name, category)
    SELECT 't' || n, 'pt' || n, 'a' || (n % 12 + 1),
      CASE n % 50 WHEN 0 THEN 0.1::float8 + 0.2::float8 WHEN 1 THEN 1.005 WHEN 2 THEN -0.07 * 3 ELSE ((random() - 0.4) * 1e6)::int / 100.0 END,
      '2026-01-01'::timestamp + n * interval '1 hour', 'Row ' || n, 'CATEGORY_' || n % 7
    FROM generate_series(1, 20000) n`);
  await run(`INSERT INTO "TransactionSplit" (id, "transactionId", category, amount)
    SELECT 's' || n || side, 't' || n, side, t.amount / 2 FROM generate_series(1, 200) n, (VALUES ('a'), ('b')) v(side), "Transaction" t WHERE t.id = 't' || n`);
  await run(`INSERT INTO "BalanceSnapshot" (id, "accountId", date, balance)
    SELECT 'b' || n, 'a' || (n % 12 + 1), '2025-01-01'::date + n, (random() * 1e7)::int / 100.0 FROM generate_series(1, 2000) n`);
  await run(`INSERT INTO "Security" (id, "plaidSecurityId", "closePrice", "updatedAt") VALUES ('sec', 'sec', 0.00001234, now())`);
  await run(`INSERT INTO "Holding" (id, "accountId", "securityId", quantity, "costBasis", "institutionValue", "institutionPrice", "updatedAt")
    VALUES ('h1', 'a1', 'sec', 12.3456789, 100.55, 4321.09, 350.00001234, now())`);
  await run(`INSERT INTO "Budget" (id, "userId", category, amount, "updatedAt") VALUES ('b1', 'user_1', 'FOOD', 412.35, now()), ('b2', 'user_2', 'FOOD', 99.99, now())`);
  await run(`INSERT INTO "SavingsGoal" (id, "userId", name, "targetAmount", "currentAmount", "updatedAt") VALUES ('g1', 'user_1', 'Trip', 5000.01, 0.29, now())`);
  await run(`INSERT INTO "CategoryRule" (id, "userId", "matchValue", category) VALUES ('r1', 'user_2', 'zoom', 'Software')`);
  await run(`INSERT INTO "GroupedCategory" (id, "userId", name, members, "updatedAt") VALUES ('gc', 'user_1', 'Fun', '[]', now())`);

  const totals = () =>
    db.$queryRawUnsafe<{ label: string; cents: string }[]>(`
      SELECT label, round(sum(v::numeric) * 100)::text AS cents FROM (
        SELECT 'transactions ' || "accountId" AS label, amount AS v FROM "Transaction"
        UNION ALL SELECT 'category ' || category, amount FROM "Transaction"
        UNION ALL SELECT 'business ' || a."isBusiness", t.amount FROM "Transaction" t JOIN "Account" a ON a.id = t."accountId"
        UNION ALL SELECT 'split ' || "transactionId", amount FROM "TransactionSplit"
        UNION ALL SELECT 'balance ' || id, "currentBalance" FROM "Account"
        UNION ALL SELECT 'snapshots ' || "accountId", balance FROM "BalanceSnapshot"
        UNION ALL SELECT 'budget ' || id, amount FROM "Budget"
        UNION ALL SELECT 'goal ' || id, "targetAmount" + "currentAmount" FROM "SavingsGoal"
        UNION ALL SELECT 'holding ' || id, "costBasis" + "institutionValue" FROM "Holding"
      ) x GROUP BY label ORDER BY label`);
  const counts = () =>
    db.$queryRawUnsafe(`SELECT (SELECT count(*)::int FROM "Transaction") t, (SELECT count(*)::int FROM "Account" WHERE "isBusiness") b,
      (SELECT count(*)::int FROM "TransactionSplit") s, (SELECT count(*)::int FROM "User") u`);
  const before = { totals: await totals(), counts: await counts() };
  assert.ok(before.totals.length > 200);
  await db.$disconnect(); // cached statements refer to the old column types

  migrate(target);

  assert.deepEqual({ totals: await totals(), counts: await counts() }, before);
  const [holding] = await db.$queryRawUnsafe<any[]>(
    `SELECT quantity::float8 q, "institutionPrice"::float8 p, (SELECT "closePrice"::float8 FROM "Security") c FROM "Holding"`
  );
  assert.deepEqual(holding, { q: 12.3456789, p: 350.00001234, c: 0.00001234 });

  // Everyone owns a Personal workspace holding exactly what they had.
  const owners = await db.$queryRawUnsafe(`
    SELECT u.id, u."clerkId", w.name, m.role FROM "User" u
    JOIN "Workspace" w ON w."personalForUserId" = u.id JOIN "Membership" m ON m."workspaceId" = w.id AND m."userId" = u.id ORDER BY 1`);
  assert.deepEqual(owners, ["user_1", "user_2", "user_3"].map((id) => ({ id, clerkId: id, name: "Personal", role: "owner" })));
  for (const table of ["PlaidItem", "Budget", "SavingsGoal", "CategoryRule", "GroupedCategory"]) {
    const [{ wrong, rows }] = await db.$queryRawUnsafe<any[]>(
      `SELECT count(*) FILTER (WHERE t."userId" IS DISTINCT FROM w."personalForUserId")::int wrong, count(*)::int AS rows
       FROM "${table}" t JOIN "Workspace" w ON w.id = t."workspaceId"`
    );
    assert.equal(wrong, 0, table);
    assert.ok(rows > 0, table);
  }

  // Business accounts still make up the business report.
  process.env.DATABASE_URL = target;
  const { businessPnlReport } = await import("../src/services/reportsService");
  const [{ id: workspaceId }] = await db.$queryRawUnsafe<any[]>(`SELECT id FROM "Workspace" WHERE "personalForUserId" = 'user_1'`);
  const pnl = await businessPnlReport(workspaceId, {});
  const [expected] = await db.$queryRawUnsafe<any[]>(`
    SELECT round(-sum(amount), 2)::float8 AS net FROM "Transaction" WHERE "accountId" IN ('a8', 'a12')`);
  assert.equal(pnl.netIncome, expected.net);
  await db.$disconnect();
  await (await import("../src/db/client")).prisma.$disconnect();
});
