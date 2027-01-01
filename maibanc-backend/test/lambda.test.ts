import assert from "node:assert/strict";
import { after, before, test } from "node:test";

// The Lambda entry point and the backup, against a disposable Postgres (`npm run test:db`).
const url = process.env.TEST_DATABASE_URL;
const skip = !url && "TEST_DATABASE_URL is not set";
if (url) {
  assert.ok(["localhost", "127.0.0.1"].includes(new URL(url).hostname), "tests only run against a local database");
  Object.assign(process.env, {
    NODE_ENV: "development",
    ALLOWED_ORIGINS: "https://web.example",
    CLERK_SECRET_KEY: "sk_test_dummy",
    CLERK_PUBLISHABLE_KEY: `pk_test_${Buffer.from("example.clerk.accounts.dev$").toString("base64")}`,
    PLAID_CLIENT_ID: "x",
    PLAID_SECRET: "x",
    PLAID_ENV: "sandbox",
    ENCRYPTION_KEY: Buffer.alloc(32).toString("base64"),
  });
}
const NAMES = ["lambda_source", "lambda_target"];
const dbUrl = (name: string) => Object.assign(new URL(url!), { pathname: `/${name}` }).toString();

let api: (event: any) => Promise<any>;
let PrismaClient: typeof import("@prisma/client").PrismaClient;
let source: InstanceType<typeof PrismaClient>;
let target: InstanceType<typeof PrismaClient>;

/** What AWS sends for a function URL request. */
const event = (method: string, path: string, { query = "", headers = {}, body, binary = false }: any = {}) => ({
  rawPath: path,
  rawQueryString: query,
  headers: { host: "api.example", "x-dev-user-id": "user_l", ...headers },
  requestContext: { http: { method } },
  body: body && (binary ? Buffer.from(body).toString("base64") : body),
  isBase64Encoded: binary,
});

before(async () => {
  if (!url) return;
  const { execFileSync } = await import("node:child_process");
  ({ PrismaClient } = await import("@prisma/client"));
  const admin = new PrismaClient({ datasourceUrl: url });
  for (const name of NAMES) {
    await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS ${name}`);
    await admin.$executeRawUnsafe(`CREATE DATABASE ${name}`);
    execFileSync("npx", ["prisma", "migrate", "deploy"], { env: { ...process.env, DATABASE_URL: dbUrl(name) }, stdio: "ignore" });
  }
  await admin.$disconnect();
  process.env.DATABASE_URL = dbUrl(NAMES[0]);
  source = new PrismaClient({ datasourceUrl: dbUrl(NAMES[0]) });
  target = new PrismaClient({ datasourceUrl: dbUrl(NAMES[1]) });
  await source.user.create({ data: { id: "user_l" } });
  ({ api } = await import("../src/lambda"));
});
after(async () => {
  if (!url) return;
  await source.$disconnect();
  await target.$disconnect();
  setImmediate(() => process.exit()); // the handler's server stays up by design
});

test("lambda: requests pass through to the app", { skip }, async () => {
  const health = await api(event("GET", "/health"));
  assert.equal(health.statusCode, 200);
  assert.equal(JSON.parse(health.body).ok, true);
  const signedOut = await api(event("GET", "/api/accounts", { headers: { "x-dev-user-id": "" } }));
  assert.equal(signedOut.statusCode, 401);
  const cors = await api(
    event("OPTIONS", "/api/imports/preview", { headers: { origin: "https://web.example", "access-control-request-method": "POST" } })
  );
  assert.equal(cors.headers["access-control-allow-origin"], "https://web.example");
  assert.equal((await api(event("GET", "/api/transactions", { query: "limit=9999" }))).statusCode, 400, "query string arrives");
});

test("lambda: an uploaded file and a large import arrive intact", { skip }, async () => {
  const csv = "Date,Description,Amount\n" + Array.from({ length: 3000 }, (_, i) => `2025-01-${String((i % 28) + 1).padStart(2, "0")},Café ${i},${i}.25`).join("\n");
  const body = `--b\r\nContent-Disposition: form-data; name="file"; filename="a.csv"\r\nContent-Type: text/csv\r\n\r\n${csv}\r\n--b--\r\n`;
  const preview = await api(event("POST", "/api/imports/preview", { headers: { "content-type": "multipart/form-data; boundary=b" }, body, binary: true }));
  assert.equal(preview.statusCode, 200, preview.body);
  const { rows, suggestedMapping } = JSON.parse(preview.body);
  assert.equal(rows.length, 3000);
  const commit = await api(
    event("POST", "/api/imports/commit", {
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ rows, mapping: suggestedMapping, newAccount: { name: "Lambda", type: "depository" } }),
    })
  );
  assert.equal(commit.statusCode, 201, commit.body);
  assert.equal(JSON.parse(commit.body).imported, 3000);
  assert.equal(await source.transaction.count({ where: { name: { startsWith: "Café" } } }), 3000);
});

test("lambda: a response over AWS's limit becomes a clear error", { skip }, async () => {
  const csv = "Date,Description,Amount\n" + `2025-01-01,Shop,1\n`.repeat(100_000);
  const body = `--b\r\nContent-Disposition: form-data; name="file"; filename="a.csv"\r\n\r\n${csv}\r\n--b--\r\n`;
  assert.ok(body.length < 4 * 1024 * 1024);
  const res = await api(event("POST", "/api/imports/preview", { headers: { "content-type": "multipart/form-data; boundary=b", origin: "https://web.example" }, body, binary: true }));
  assert.equal(res.statusCode, 413);
  assert.match(JSON.parse(res.body).error, /shorter date range/);
  assert.equal(res.headers["access-control-allow-origin"], "https://web.example", "the browser can read the message");
});

test("backup restores every row exactly, and never over existing data", { skip }, async () => {
  const { createBackup, restoreBackup } = await import("../src/services/backupService");
  const item = await source.plaidItem.findFirstOrThrow();
  await source.plaidItem.update({ where: { id: item.id }, data: { cursor: "quote ' \" \\ ünï" } });
  const account = await source.account.findFirstOrThrow();
  await source.balanceSnapshot.create({ data: { accountId: account.id, date: new Date("2025-02-03"), balance: 0.1 + 0.2 } });
  const { file, rows } = await createBackup(source);
  assert.ok(rows > 3000);
  assert.equal(await restoreBackup(target, file), rows);
  for (const table of ["user", "plaidItem", "account", "transaction", "balanceSnapshot"] as const) {
    const all = (db: any) => db[table].findMany({ orderBy: { id: "asc" } });
    assert.deepEqual(await all(target), await all(source), table);
  }
  await assert.rejects(restoreBackup(target, file), /not empty/);
});
