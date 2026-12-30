import "dotenv/config";

// ── Startup env check ─────────────────────────────────────────────────────────
const REQUIRED_ENV = [
  "CLERK_SECRET_KEY",
  "PLAID_CLIENT_ID",
  "PLAID_SECRET",
  "DATABASE_URL",
  "ENCRYPTION_KEY",
];
const missing = REQUIRED_ENV.filter((k) => !process.env[k]);
if (missing.length > 0) {
  console.error(`\nMissing required environment variables: ${missing.join(", ")}`);
  console.error("Copy .env.example to .env and fill these in before starting the server.\n");
  process.exit(1);
}

// Development runs against a local database, never the live one.
if (process.env.NODE_ENV === "development" && process.env.ALLOW_REMOTE_DATABASE !== "true") {
  const host = new URL(process.env.DATABASE_URL!).hostname;
  if (!["localhost", "127.0.0.1", "[::1]"].includes(host)) {
    console.error("\nDATABASE_URL points to a remote database while NODE_ENV=development.");
    console.error("Use a local database (see README.md), or set ALLOW_REMOTE_DATABASE=true to override.\n");
    process.exit(1);
  }
}

// Loaded after the checks above, so a bad setup fails with a clear message first.
const { app } = require("./app") as typeof import("./app");

// ── Start ─────────────────────────────────────────────────────────────────────
const port = Number(process.env.PORT ?? 4000);
app.listen(port, () => {
  console.log(`\n  Finance backend running → http://localhost:${port}`);
  console.log(`  Plaid environment: ${process.env.PLAID_ENV}`);
  console.log(`  Health check: http://localhost:${port}/health\n`);
});
