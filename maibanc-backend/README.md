# Finance Backend

Personal finance app backend — Clerk auth, Plaid bank connections, Postgres via Prisma, and a simple forecasting engine. $0/month to run for personal use.

## Quick start

Use a local PostgreSQL (for example Postgres.app or Homebrew). In development the server refuses to start against a remote database.

```bash
npm install
createdb maibanc_dev
cp .env.example .env        # DATABASE_URL=postgresql://localhost:5432/maibanc_dev, plus Clerk development and Plaid sandbox keys
npx prisma migrate dev
npm run dev                 # → http://localhost:4000
```

Tests: `npm test` runs the quick ones; `npm run test:db` also runs the API tests on a temporary database. Deployment: see `infra/README.md`.

## Environment variables

| Variable | Where to get it |
|---|---|
| `CLERK_SECRET_KEY` | dashboard.clerk.com → API Keys |
| `CLERK_PUBLISHABLE_KEY` | dashboard.clerk.com → API Keys |
| `PLAID_CLIENT_ID` | dashboard.plaid.com → Team Settings → Keys |
| `PLAID_SECRET` | dashboard.plaid.com → use Sandbox secret to start |
| `PLAID_ENV` | `sandbox` to start, `production` when ready for real data |
| `DATABASE_URL` | Your local PostgreSQL |
| `ENCRYPTION_KEY` | Generate: `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"` |

## Workspaces and roles

All financial data belongs to a workspace. Everyone has a Personal one and can add businesses. A request is about the workspace named in its `X-Workspace-Id` header, or the Personal one without it.

| Role | Can |
|---|---|
| `owner` | Do everything, including people, bank connections and the audit log |
| `bookkeeper` | Read and change records |
| `viewer` | Read |

`src/middleware/auth.ts` checks membership and role in front of every `/api` route, and `src/middleware/audit.ts` records every change. A new route must be added to `test/access.test.ts`, which tries each one as an outsider, a viewer, a bookkeeper and an owner.

## Money

Amounts are exact decimals in the database and numbers in the app. Use `src/services/money.ts` to add and round them.

## Books

Financial statements come from double entries in `src/services/books.ts`. They are worked out from transactions, invoices, bills and balances on each request and never stored, so they cannot fall out of step with them. A payment matched to a bank transaction is the same money, and counts once. Other reports read transactions only (`src/services/ledger.ts`).

## Dates

Days are stored as midnight UTC. Requests that depend on the current day take `?today=YYYY-MM-DD`, the day where the user is. Use `src/services/dates.ts`.

## API endpoints

| Method | Path | Description |
|---|---|---|
| GET | /health | Server status check |
| POST | /api/plaid/link-token | Get token to open Plaid Link |
| POST | /api/plaid/exchange-public-token | Exchange after Plaid Link completes |
| GET | /api/plaid/items | List connected bank items |
| DELETE | /api/plaid/items/:id | Disconnect a bank, keeping its history (`?history=delete` removes it) |
| POST | /api/plaid/webhook | Plaid webhook receiver |
| GET, POST | /api/workspaces | List your workspaces, add a business |
| PATCH | /api/workspace | Rename a business (owners) |
| PATCH | /api/workspace/business-tools | Show or hide the business pages (owners) |
| GET | /api/workspace/members | People and open invitations (owners) |
| PATCH, DELETE | /api/workspace/members/:id | Change a role, remove someone (owners) |
| POST | /api/workspace/invitations | Create an invitation link for one email address (owners) |
| DELETE | /api/workspace/invitations/:id | Withdraw an invitation (owners) |
| GET | /api/workspace/audit-log | Who changed what, and when (owners) |
| POST | /api/invitations/lookup, /api/invitations/accept | For the person invited |
| GET | /api/accounts | All accounts + net worth |
| POST | /api/accounts | Add an account kept by hand: cash, a card, a loan, an asset |
| PATCH, DELETE | /api/accounts/:id | Correct the balance of one kept by hand, or delete it (owners) |
| GET | /api/transactions | List transactions (filter: category, tag, from, to, search, limit, cursor) |
| POST | /api/transactions | Add a transaction by hand |
| PATCH, DELETE | /api/transactions/:id | Change or delete one typed in or imported from a file |
| PATCH | /api/transactions/:id/tags | Set a transaction's tags |
| GET | /api/transactions/tags | All tags |
| POST | /api/transactions/tags/rename | Rename, merge or remove a tag everywhere |
| GET | /api/transactions/categories | All distinct categories |
| GET | /api/transactions/monthly-summary | Month-over-month spending by category |
| POST | /api/transactions/sync | Manually re-sync all connected items |
| GET | /api/budgets | List budgets, with what was spent and carried over |
| POST | /api/budgets | Create/update a budget, rolling over or not |
| DELETE | /api/budgets/:id | Delete a budget |
| GET, POST | /api/bills | List bills and suggestions, add a bill |
| PATCH, DELETE | /api/bills/:id | Change or delete a bill |
| POST | /api/bills/:id/pay, /skip, /undo | Record a due date as paid, partly paid or skipped, or take that back |
| GET | /api/bills/:id/matches | Bank transactions that could be its payment |
| PATCH | /api/bills/:id/payments/:paymentId | Match a payment to a bank transaction |
| GET, POST | /api/reconciliations | List statements, start one |
| GET, DELETE | /api/reconciliations/:id | One statement and its candidates, cancel or undo it |
| PUT | /api/reconciliations/:id/transactions | Set which transactions are ticked |
| POST | /api/reconciliations/:id/complete | Finish, once the difference is $0.00 |
| GET | /api/debts | Cards and loans, with snowball and avalanche plans (`?extra=`) |
| PUT, DELETE | /api/debts/:id | Set or forget a debt's rate and payment |
| GET | /api/debts/:id/schedule | Loan schedule and what is left (`?extra=`) |
| GET, POST | /api/contacts | List or add clients and vendors |
| PATCH, DELETE | /api/contacts/:id | Change, archive or delete one |
| GET, POST | /api/invoices | List invoices or estimates (`?kind=estimate`), draft one |
| GET, PUT | /api/invoices/settings | What every invoice carries, the numbering and the usual terms |
| GET, PUT, DELETE | /api/invoices/:id | One invoice, with its lines and payments |
| POST | /api/invoices/:id/status | Mark as sent, void, accepted and so on |
| POST | /api/invoices/:id/convert | Make an estimate into an invoice |
| GET | /api/invoices/:id/matches | Bank transactions that could be its payment |
| POST | /api/invoices/:id/payments | Record a payment, matched to a transaction or not |
| PATCH, DELETE | /api/invoices/:id/payments/:paymentId | Match or remove a payment |
| PUT, DELETE | /api/invoices/:id/repeat | Draft a copy on a schedule (made by the daily job) |
| GET | /api/books/owed | Money owed to and by the workspace, by how late it is (`?asOf=`) |
| GET | /api/books/profit-loss, /profit-loss.csv | Profit and loss (`?from=&to=&basis=cash\|accrual&compare=previous\|year`) |
| GET | /api/books/balance-sheet, /balance-sheet.csv | Balance sheet on any day (`?asOf=&basis=&compareTo=`) |
| GET | /api/books/journal.csv | The double entries behind them |
| GET | /api/tax/schedule-c, /schedule-c.csv | A year's business income and costs by Schedule C line (`?year=&basis=&car=`) |
| PUT | /api/tax/lines | Choose the Schedule C line for a category |
| GET, POST | /api/mileage | A year's trips, rates and totals (`?year=`), log a trip |
| PATCH, DELETE | /api/mileage/:id | Change or delete a trip |
| PUT | /api/mileage/rates | Use your own rate per mile from a day to the end of that year |
| DELETE | /api/mileage/rates/:id | Go back to the IRS rate |
| GET | /api/mileage/export.csv | The log as a spreadsheet |
| GET | /api/forecast | All forecast data in one response |

## Testing with Plaid sandbox

Use these credentials when Plaid Link asks you to log in to a bank:

- **Username:** user_good
- **Password:** pass_good
- **MFA (if prompted):** 1234

## Before going to production

1. Implement Plaid webhook signature verification (see https://plaid.com/docs/api/webhooks/webhook-verification/)
2. Apply for Plaid's free Trial plan at dashboard.plaid.com/trial-plan
3. Set `PLAID_ENV=production` and update `PLAID_SECRET` to your Production secret
4. Store `ENCRYPTION_KEY` in a password manager — losing it means losing all stored bank connections

## Project structure

```
src/
  server.ts                 Express app, middleware, route mounting
  db/
    client.ts               Prisma client singleton
  middleware/
    auth.ts                 Sign-in, user provisioning, workspace and role checks
    audit.ts                Audit log of every change
  routes/
    plaid.ts                Link token, public token exchange, webhook, item management
    transactions.ts         List, filter, monthly summary, manual sync
    accounts.ts             Account list + net worth
    budgets.ts              CRUD budgets
    bills.ts                Bills, payments and reminders
    reconciliations.ts      Checking accounts against statements
    debts.ts                Loan terms, schedules and payoff plans
    forecast.ts             Combined forecast endpoint
  services/
    plaidClient.ts          Configured Plaid SDK instance
    encryption.ts           AES-256-GCM encrypt/decrypt for access tokens
    transactionSync.ts      Cursor-based incremental transaction sync
    budgets.ts              Rollover and spending this month
    debts.ts                Amortization, snowball and avalanche
    invoices.ts             Invoice totals, numbering, status and repeats
    matching.ts             Matching payments to bank transactions
    owed.ts                 Money owed, by how late it is
    mileage.ts              Mileage rates and totals
    books.ts                Double entries, profit and loss, balance sheet
    scheduleC.ts            Categories on the lines of Schedule C
    manualTransactions.ts   Changing transactions and balances kept by hand
    forecastService.ts      Category trends, recurring detection, budget pacing, projections
prisma/
  schema.prisma             All models
```
