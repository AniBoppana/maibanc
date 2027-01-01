import express, { type Router } from "express";
import cors from "cors";
import helmet from "helmet";
import { clerkMiddleware } from "@clerk/express";

import { plaidRouter, plaidWebhookRouter } from "./routes/plaid";
import { workspacesRouter } from "./routes/workspaces";
import { invitationsRouter } from "./routes/invitations";
import { ownerRouter } from "./routes/owner";
import { transactionsRouter } from "./routes/transactions";
import { accountsRouter } from "./routes/accounts";
import { budgetsRouter } from "./routes/budgets";
import { forecastRouter } from "./routes/forecast";
import { investmentsRouter } from "./routes/investments";
import { networthRouter } from "./routes/networth";
import { taxRouter } from "./routes/tax";
import { businessRouter } from "./routes/business";
import { insightsRouter } from "./routes/insights";
import { categoryRulesRouter } from "./routes/categoryRules";
import { savingsGoalsRouter } from "./routes/savingsGoals";
import { alertsRouter } from "./routes/alerts";
import { groupsRouter } from "./routes/groups";
import { reportsRouter } from "./routes/reports";
import { billsRouter } from "./routes/bills";
import { contactsRouter } from "./routes/contacts";
import { booksRouter } from "./routes/books";
import { mileageRouter } from "./routes/mileage";
import { invoicesRouter } from "./routes/invoices";
import { debtsRouter } from "./routes/debts";
import { reconciliationsRouter } from "./routes/reconciliations";
import { COMMIT_PATH, importsRouter } from "./routes/imports";
import { auditChanges } from "./middleware/audit";
import { requireAuth, requireWorkspace } from "./middleware/auth";
import { errorHandler } from "./middleware/errorHandler";
import { devTokenRouter } from "./routes/devToken";

// ── App setup ─────────────────────────────────────────────────────────────────
export const app = express();

app.use(helmet({ contentSecurityPolicy: false }));
app.use(
  cors({
    origin: (process.env.ALLOWED_ORIGINS ?? "").split(",").filter(Boolean),
    credentials: true,
  })
);
// Captures the exact raw bytes of each request body alongside the parsed
// JSON — Plaid's webhook signature covers a hash of those exact bytes, and
// re-serializing the parsed object isn't guaranteed to reproduce them.
const parseJson = express.json({
  verify: (req, _res, buf) => {
    req.rawBody = buf;
  },
});
app.use((req, res, next) => (req.path === COMMIT_PATH ? next() : parseJson(req, res, next)));

// Populates req.auth via getAuth() — does not block unauthenticated requests.
// requireAuth, below, is what actually enforces login.
app.use(clerkMiddleware());

// ── Routes ────────────────────────────────────────────────────────────────────
app.get("/health", (_req, res) => res.json({ ok: true, env: process.env.PLAID_ENV }));
// Testing helper only: verifies a password and mints a session token outside
// Clerk's own hosted flow (no rate limiting, and its errors reveal whether an
// email exists). Was mounted unconditionally — restricted to dev the same way
// the X-Dev-User-Id bypass already is, so it doesn't exist as an attack
// surface once NODE_ENV=production.
if (process.env.NODE_ENV === "development") {
  app.use("/dev-token", devTokenRouter);
}

app.use("/api/plaid/webhook", plaidWebhookRouter);

// Everything below needs a signed-in user.
app.use("/api", requireAuth);
export const personalRoutes: [string, Router][] = [
  ["/api/workspaces", workspacesRouter],
  ["/api/invitations", invitationsRouter],
];
for (const [path, router] of personalRoutes) app.use(path, router);

// Everything below also needs membership of a workspace, and a role that allows
// the request; changes are recorded in the audit log.
app.use("/api", requireWorkspace, auditChanges);
export const workspaceRoutes: [string, Router][] = [
  ["/api/workspace", ownerRouter],
  ["/api/plaid", plaidRouter],
  ["/api/transactions", transactionsRouter],
  ["/api/accounts", accountsRouter],
  ["/api/budgets", budgetsRouter],
  ["/api/forecast", forecastRouter],
  ["/api/investments", investmentsRouter],
  ["/api/networth", networthRouter],
  ["/api/tax", taxRouter],
  ["/api/business", businessRouter],
  ["/api/insights", insightsRouter],
  ["/api/category-rules", categoryRulesRouter],
  ["/api/savings-goals", savingsGoalsRouter],
  ["/api/alerts", alertsRouter],
  ["/api/groups", groupsRouter],
  ["/api/reports", reportsRouter],
  ["/api/imports", importsRouter],
  ["/api/reconciliations", reconciliationsRouter],
  ["/api/bills", billsRouter],
  ["/api/debts", debtsRouter],
  ["/api/contacts", contactsRouter],
  ["/api/invoices", invoicesRouter],
  ["/api/books", booksRouter],
  ["/api/mileage", mileageRouter],
];
for (const [path, router] of workspaceRoutes) app.use(path, router);

// ── 404 handler ───────────────────────────────────────────────────────────────
app.use((_req, res) => res.status(404).json({ error: "Not found." }));

app.use(errorHandler);
