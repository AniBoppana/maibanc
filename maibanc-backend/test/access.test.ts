import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { newDatabase, signUp, skip, startApp, url } from "./helpers";

/**
 * Goes through every route the app has, as an outsider, a viewer, a bookkeeper
 * and an owner. A route missing from ROUTES fails the first test.
 */
type Ids = Awaited<ReturnType<typeof seed>>;
type Case = {
  path?: (ids: Ids) => string; // the real path and query, when the pattern alone won't do
  body?: (ids: Ids) => unknown;
  ownerOnly?: true;
  status?: number; // what an owner gets; 200 unless given
  unlogged?: true; // changes nothing, so leaves no audit entry
};

const day = new Date().toISOString().slice(0, 10);
const csv = () => {
  const form = new FormData();
  form.append("file", new Blob([`Date,Description,Amount\n${day},Shop,1\n`]), "a.csv");
  return form;
};

const invoice = (contactId: string) => ({
  contactId, issueDate: day, dueDate: day, lines: [{ description: "Work", quantity: 1, unitPrice: 20 }],
});

const ROUTES: Record<string, Case> = {
  "PATCH /api/workspace": { body: () => ({ name: "New name" }), ownerOnly: true },
  "PATCH /api/workspace/business-tools": { body: () => ({ enabled: false }), ownerOnly: true, status: 204 },
  "GET /api/workspace/members": { ownerOnly: true },
  "PATCH /api/workspace/members/:id": { path: (i) => `/api/workspace/members/${i.member}`, body: () => ({ role: "viewer" }), ownerOnly: true, status: 204 },
  "DELETE /api/workspace/members/:id": { path: (i) => `/api/workspace/members/${i.member}`, ownerOnly: true, status: 204 },
  "POST /api/workspace/invitations": { body: () => ({ email: "new@example.com", role: "viewer" }), ownerOnly: true, status: 201 },
  "DELETE /api/workspace/invitations/:id": { path: (i) => `/api/workspace/invitations/${i.invitation}`, ownerOnly: true, status: 204 },
  "GET /api/workspace/audit-log": { ownerOnly: true },

  "POST /api/plaid/link-token": { ownerOnly: true, unlogged: true },
  "POST /api/plaid/link-token/update": { body: (i) => ({ itemId: i.item }), ownerOnly: true, unlogged: true },
  "POST /api/plaid/exchange-public-token": { body: () => ({ publicToken: "x" }), ownerOnly: true },
  "GET /api/plaid/items": {},
  "DELETE /api/plaid/items/:id": { path: (i) => `/api/plaid/items/${i.item}?history=delete`, ownerOnly: true, status: 204 },
  "POST /api/plaid/items/:id/reconnected": { path: (i) => `/api/plaid/items/${i.item}/reconnected`, ownerOnly: true, status: 204 },

  "GET /api/transactions": {},
  "GET /api/transactions/categories": {},
  "GET /api/transactions/monthly-summary": {},
  "POST /api/transactions/sync": { unlogged: true },
  "PATCH /api/transactions/:id/tax-category": { path: (i) => `/api/transactions/${i.transaction}/tax-category`, body: () => ({ taxCategory: "MEDICAL" }) },
  "PATCH /api/transactions/:id/category": { path: (i) => `/api/transactions/${i.transaction}/category`, body: () => ({ category: "Changed", createRule: true }) },
  "PATCH /api/transactions/:id/counts-as": { path: (i) => `/api/transactions/${i.transaction}/counts-as`, body: () => ({ countsAs: "transfer" }) },
  "PATCH /api/transactions/:id/reassign": { path: (i) => `/api/transactions/${i.transaction}/reassign`, body: (i) => ({ reassignedAccountId: i.card }) },
  "POST /api/transactions/:id/split": { path: (i) => `/api/transactions/${i.transaction}/split`, body: () => ({ splits: [{ category: "A", amount: 10 }, { category: "B", amount: 2.5 }] }) },
  "DELETE /api/transactions/:id/split": { path: (i) => `/api/transactions/${i.transaction}/split`, status: 204 },

  "POST /api/transactions": { body: (i) => ({ accountId: i.cash, date: day, name: "Lunch", amount: 9 }), status: 201 },
  "GET /api/transactions/tags": {},
  "POST /api/transactions/tags/rename": { body: () => ({ from: "secret tag", to: "renamed" }) },
  "PATCH /api/transactions/:id": { path: (i) => `/api/transactions/${i.cashTransaction}`, body: () => ({ amount: 3 }) },
  "DELETE /api/transactions/:id": { path: (i) => `/api/transactions/${i.cashTransaction}`, status: 204 },
  "PATCH /api/transactions/:id/tags": { path: (i) => `/api/transactions/${i.transaction}/tags`, body: () => ({ tags: ["trip"] }) },

  "GET /api/accounts": {},
  "POST /api/accounts": { body: () => ({ name: "Wallet", type: "depository", currentBalance: 20 }), status: 201 },
  "PATCH /api/accounts/:id": { path: (i) => `/api/accounts/${i.cash}`, body: () => ({ currentBalance: 5 }) },
  "DELETE /api/accounts/:id": { path: (i) => `/api/accounts/${i.cash}`, ownerOnly: true, status: 204 },
  "PATCH /api/accounts/:id/business": { path: (i) => `/api/accounts/${i.account}/business`, body: () => ({ isBusiness: true }) },
  "PATCH /api/accounts/:id/nickname": { path: (i) => `/api/accounts/${i.account}/nickname`, body: () => ({ nickname: "Nick" }) },

  // The owner's Personal workspace is the other place they can put it.
  "PATCH /api/accounts/:id/workspace": { path: (i) => `/api/accounts/${i.account}/workspace`, body: (i) => ({ workspaceId: i.personal }), ownerOnly: true, status: 204 },

  "GET /api/budgets": {},
  "POST /api/budgets": { body: () => ({ category: "FOOD", amount: 20 }), status: 201 },
  "DELETE /api/budgets/:id": { path: (i) => `/api/budgets/${i.budget}`, status: 204 },

  "GET /api/forecast": {},
  "GET /api/forecast/calendar": { path: () => "/api/forecast/calendar?from=2026-01-01&to=2026-01-31" },
  "GET /api/investments": {},
  "GET /api/investments/performance": {},
  "GET /api/networth/history": {},
  "GET /api/tax/summary": {},
  "GET /api/tax/export.csv": {},
  "GET /api/tax/schedule-c": {},
  "GET /api/tax/schedule-c.csv": {},
  "PUT /api/tax/lines": { body: () => ({ category: "Ads", kind: "expense", line: "ADVERTISING" }), status: 204 },
  "GET /api/business/pnl": {},
  "GET /api/alerts": {},
  "GET /api/reports/:type": { path: (i) => `/api/reports/transaction-detail?accountIds=${i.account}` },

  "GET /api/insights/prompts": {},
  "POST /api/insights/chat": { body: () => ({ messages: [{ role: "user", content: "hi" }] }), status: 503, unlogged: true }, // no AI key in tests

  "GET /api/category-rules": {},
  "POST /api/category-rules": { body: () => ({ matchValue: "shop", category: "Shopping" }), status: 201 },
  "DELETE /api/category-rules/:id": { path: (i) => `/api/category-rules/${i.rule}`, status: 204 },

  "GET /api/savings-goals": {},
  "POST /api/savings-goals": { body: (i) => ({ name: "Trip", targetAmount: 100, linkedAccountId: i.account }), status: 201 },
  "PATCH /api/savings-goals/:id": { path: (i) => `/api/savings-goals/${i.goal}`, body: () => ({ currentAmount: 5 }) },
  "DELETE /api/savings-goals/:id": { path: (i) => `/api/savings-goals/${i.goal}`, status: 204 },

  "GET /api/groups": {},
  "POST /api/groups": { body: (i) => ({ name: "Group", members: [{ type: "account", value: i.account }] }), status: 201 },
  "PATCH /api/groups/:id": { path: (i) => `/api/groups/${i.group}`, body: () => ({ name: "Renamed" }) },
  "DELETE /api/groups/:id": { path: (i) => `/api/groups/${i.group}`, status: 204 },

  "POST /api/imports/preview": { body: csv, unlogged: true },
  "POST /api/imports/commit": { body: (i) => ({ accountId: i.account, transactions: [{ date: day, name: "Imported", amount: 1 }] }), status: 201 },

  "GET /api/reconciliations": {},
  "POST /api/reconciliations": { body: (i) => ({ accountId: i.account, statementDate: day, openingBalance: 0, closingBalance: 0 }), status: 201 },
  "GET /api/reconciliations/:id": { path: (i) => `/api/reconciliations/${i.reconciliation}` },
  "PUT /api/reconciliations/:id/transactions": { path: (i) => `/api/reconciliations/${i.reconciliation}/transactions`, body: (i) => ({ transactionIds: [i.cashTransaction] }), unlogged: true },
  "POST /api/reconciliations/:id/complete": { path: (i) => `/api/reconciliations/${i.reconciliation}/complete`, status: 204 },
  "DELETE /api/reconciliations/:id": { path: (i) => `/api/reconciliations/${i.reconciliation}`, status: 204 },

  "GET /api/bills": {},
  "POST /api/bills": { body: (i) => ({ name: "Water", amount: 30, frequency: "monthly", nextDue: day, accountId: i.account }), status: 201 },
  "PATCH /api/bills/:id": { path: (i) => `/api/bills/${i.bill}`, body: () => ({ amount: 31 }) , status: 204 },
  "DELETE /api/bills/:id": { path: (i) => `/api/bills/${i.bill}`, status: 204 },
  "POST /api/bills/:id/pay": { path: (i) => `/api/bills/${i.bill}/pay`, body: () => ({ dueDate: day }) },
  "POST /api/bills/:id/skip": { path: (i) => `/api/bills/${i.bill}/skip`, body: () => ({ dueDate: day }) },
  "POST /api/bills/:id/undo": { path: (i) => `/api/bills/${i.bill}/undo` },
  "GET /api/bills/:id/matches": { path: (i) => `/api/bills/${i.bill}/matches` },
  "PATCH /api/bills/:id/payments/:paymentId": { path: (i) => `/api/bills/${i.bill}/payments/${i.part}`, body: (i) => ({ transactionId: i.cashTransaction }), status: 204 },

  "GET /api/debts": {},
  "PUT /api/debts/:id": { path: (i) => `/api/debts/${i.card}`, body: () => ({ annualRate: 20, minimumPayment: 25 }) },
  "DELETE /api/debts/:id": { path: (i) => `/api/debts/${i.card}`, status: 204 },
  "GET /api/debts/:id/schedule": { path: (i) => `/api/debts/${i.card}/schedule` },

  "GET /api/contacts": {},
  "POST /api/contacts": { body: () => ({ name: "Acme" }), status: 201 },
  "PATCH /api/contacts/:id": { path: (i) => `/api/contacts/${i.contact}`, body: () => ({ archived: true }) },
  "DELETE /api/contacts/:id": { path: (i) => `/api/contacts/${i.spare}`, status: 204 },

  "GET /api/invoices": {},
  "POST /api/invoices": { body: (i) => invoice(i.contact), status: 201 },
  "GET /api/invoices/settings": {},
  "PUT /api/invoices/settings": { body: () => ({ dueDays: 14 }) },
  "GET /api/invoices/:id": { path: (i) => `/api/invoices/${i.invoice}` },
  "PUT /api/invoices/:id": { path: (i) => `/api/invoices/${i.invoice}`, body: (i) => invoice(i.contact) },
  "DELETE /api/invoices/:id": { path: (i) => `/api/invoices/${i.estimate}`, status: 204 },
  "POST /api/invoices/:id/status": { path: (i) => `/api/invoices/${i.estimate}/status`, body: () => ({ status: "declined" }), status: 204 },
  "POST /api/invoices/:id/convert": { path: (i) => `/api/invoices/${i.estimate}/convert`, status: 201 },
  "GET /api/invoices/:id/matches": { path: (i) => `/api/invoices/${i.invoice}/matches` },
  "POST /api/invoices/:id/payments": { path: (i) => `/api/invoices/${i.invoice}/payments`, body: (i) => ({ transactionId: i.deposit }), status: 201 },
  "PATCH /api/invoices/:id/payments/:paymentId": { path: (i) => `/api/invoices/${i.invoice}/payments/${i.payment}`, body: (i) => ({ transactionId: i.deposit }), status: 204 },
  "DELETE /api/invoices/:id/payments/:paymentId": { path: (i) => `/api/invoices/${i.invoice}/payments/${i.payment}`, status: 204 },
  "PUT /api/invoices/:id/repeat": { path: (i) => `/api/invoices/${i.invoice}/repeat`, body: () => ({ frequency: "monthly", nextDate: day }), status: 204 },
  "DELETE /api/invoices/:id/repeat": { path: (i) => `/api/invoices/${i.invoice}/repeat`, status: 204 },

  "GET /api/books/owed": {},
  "GET /api/books/profit-loss": { path: () => `/api/books/profit-loss?from=${day}&to=${day}&compare=year` },
  "GET /api/books/profit-loss.csv": { path: () => `/api/books/profit-loss.csv?from=${day}&to=${day}` },
  "GET /api/books/balance-sheet": {},
  "GET /api/books/balance-sheet.csv": {},
  "GET /api/books/journal.csv": { path: () => `/api/books/journal.csv?from=${day}&to=${day}` },

  "GET /api/mileage": {},
  "GET /api/mileage/export.csv": {},
  "POST /api/mileage": { body: () => ({ date: day, miles: 12, purpose: "Client visit" }), status: 201 },
  "PATCH /api/mileage/:id": { path: (i) => `/api/mileage/${i.trip}`, body: () => ({ miles: 13 }) },
  "DELETE /api/mileage/:id": { path: (i) => `/api/mileage/${i.trip}`, status: 204 },
  "PUT /api/mileage/rates": { body: () => ({ kind: "business", from: day, rate: 0.5 }) },
  "DELETE /api/mileage/rates/:id": { path: (i) => `/api/mileage/rates/${i.rate}`, status: 204 },
};
// These work for anyone signed in, so they are tested one by one below.
const PERSONAL = ["GET /api/workspaces", "POST /api/workspaces", "POST /api/invitations/lookup", "POST /api/invitations/accept"];

let app: Awaited<ReturnType<typeof startApp>>;
let prisma: typeof import("../src/db/client").prisma;
let encrypt: (s: string) => string;
let count = 0;

/** A new customer with one of everything, a bookkeeper and a viewer. Every name contains "secret". */
async function seed() {
  const n = ++count;
  const people = { owner: `owner${n}`, bookkeeper: `bookkeeper${n}`, viewer: `viewer${n}`, outsider: `outsider${n}` };
  // A business, so that renaming it is allowed and its owner also has somewhere else to be.
  const personal = await signUp(app.call, people.owner);
  const created = await app.call("POST", "/api/workspaces", { name: `secret business ${n}` }, people.owner);
  const workspace: string = created.body.workspace.id;
  const memberIds: Record<string, string> = {};
  for (const role of ["bookkeeper", "viewer"] as const) {
    await signUp(app.call, people[role]);
    const user = await prisma.user.findUniqueOrThrow({ where: { clerkId: people[role] } });
    memberIds[role] = (await prisma.membership.create({ data: { workspaceId: workspace, userId: user.id, role } })).id;
  }
  const outsiderWorkspace = await signUp(app.call, people.outsider);

  const item = await prisma.plaidItem.create({
    data: { workspaceId: workspace, plaidItemId: `item${n}`, accessToken: encrypt("t"), institutionId: `ins${n}`, institutionName: "secret bank" },
  });
  const [account, card] = await Promise.all(
    ["depository", "credit"].map((type) =>
      prisma.account.create({
        data: { itemId: item.id, workspaceId: workspace, plaidAccountId: `${type}${n}`, name: `secret ${type}`, type, currentBalance: 50 },
      })
    )
  );
  const transaction = await prisma.transaction.create({
    data: {
      accountId: account.id, plaidTransactionId: `t${n}`, amount: 12.5, date: new Date(day), name: "secret shop", category: "SECRET_CATEGORY",
      taxCategory: "BUSINESS", splits: { create: [{ category: "secret split", amount: 12.5 }] },
    },
  });
  const security = await prisma.security.create({ data: { plaidSecurityId: `s${n}`, name: "secret fund" } });
  await prisma.holding.create({
    data: { accountId: account.id, securityId: security.id, quantity: 1, institutionValue: 5, institutionPrice: 5, costBasis: 4 },
  });
  const scoped = { workspaceId: workspace };
  const budget = await prisma.budget.create({ data: { ...scoped, category: "secret budget", amount: 10 } });
  const rule = await prisma.categoryRule.create({ data: { ...scoped, matchValue: "secret match", category: "secret" } });
  const goal = await prisma.savingsGoal.create({ data: { ...scoped, name: "secret goal", targetAmount: 10 } });
  const group = await prisma.groupedCategory.create({
    data: { ...scoped, name: "secret group", members: [{ type: "account", value: account.id }] },
  });
  const invitation = await prisma.invitation.create({
    data: { ...scoped, email: "secret@example.com", role: "viewer", tokenHash: `hash${n}`, expiresAt: new Date(Date.now() + 1e9) },
  });
  const manual = await prisma.plaidItem.create({
    data: { ...scoped, plaidItemId: `manual-${workspace}`, accessToken: encrypt("t"), institutionName: "secret manual", status: "manual" },
  });
  const cash = await prisma.account.create({
    data: { itemId: manual.id, workspaceId: workspace, plaidAccountId: `manual-${n}`, name: "secret cash", type: "depository", currentBalance: 10 },
  });
  const cashTransaction = await prisma.transaction.create({
    data: { accountId: cash.id, plaidTransactionId: `manual-entry-${n}`, amount: 2, date: new Date(day), name: "secret snack", tags: ["secret tag"] },
  });
  const reconciliation = await prisma.reconciliation.create({
    data: { accountId: cash.id, statementDate: new Date(day), openingBalance: 10, closingBalance: 10 },
  });
  const bill = await prisma.bill.create({
    data: {
      ...scoped, name: "secret bill", amount: 5, frequency: "monthly", firstDue: new Date(day), nextDue: new Date(day),
      payments: { create: { dueDate: new Date("2020-01-01"), amount: 5 } }, parts: { create: { dueDate: new Date(day), paidOn: new Date(day), amount: 1 } },
      billedDays: 0, owedFrom: new Date(day), reference: "secret reference",
    },
    include: { parts: true },
  });
  const contact = await prisma.contact.create({ data: { ...scoped, name: "secret client", notes: "secret note" } });
  const spare = await prisma.contact.create({ data: { ...scoped, name: "secret vendor", isVendor: true } });
  const deposit = await prisma.transaction.create({
    data: { accountId: account.id, plaidTransactionId: `deposit${n}`, amount: -5, date: new Date(day), name: "secret deposit" },
  });
  const document = (kind: string) => ({
    ...scoped, kind, contactId: contact.id, number: `secret ${kind} ${n}`, status: "sent", issueDate: new Date(day), dueDate: new Date(day),
    subtotal: 20, discount: 0, tax: 0, total: 20, lines: { create: { position: 0, description: "secret work", quantity: 1, unitPrice: 20, amount: 20 } },
  });
  const sent = await prisma.invoice.create({
    data: { ...document("invoice"), payments: { create: { paidOn: new Date(day), amount: 5 } }, repeat: { create: { frequency: "monthly", firstDate: new Date(day), nextDate: new Date(day) } } },
    include: { payments: true },
  });
  const estimate = await prisma.invoice.create({ data: document("estimate") });
  const trip = await prisma.mileageTrip.create({ data: { ...scoped, date: new Date(day), kind: "business", miles: 10, purpose: "secret trip" } });
  const rate = await prisma.mileageRate.create({ data: { ...scoped, kind: "business", effectiveFrom: new Date("2020-01-01"), rate: 0.5 } });
  await prisma.categoryTaxLine.create({ data: { ...scoped, kind: "expense", category: "secret mapping", line: "SUPPLIES" } });
  await prisma.debtTerms.create({ data: { accountId: card.id, annualRate: 10, minimumPayment: 20 } });
  return {
    people, personal, workspace, outsiderWorkspace, member: memberIds.bookkeeper, item: item.id, account: account.id, card: card.id,
    transaction: transaction.id, budget: budget.id, rule: rule.id, goal: goal.id, group: group.id, invitation: invitation.id,
    cash: cash.id, cashTransaction: cashTransaction.id, reconciliation: reconciliation.id, bill: bill.id, part: bill.parts[0].id,
    contact: contact.id, spare: spare.id, deposit: deposit.id, invoice: sent.id, payment: sent.payments[0].id, estimate: estimate.id, trip: trip.id, rate: rate.id,
  };
}

/** Every row in the database, except other people's workspaces coming into being and daily balance records. */
async function everything() {
  const tables = await prisma.$queryRaw<{ name: string }[]>`
    SELECT tablename::text AS name FROM pg_tables WHERE schemaname = 'public' AND tablename NOT IN ('_prisma_migrations', 'BalanceSnapshot')`;
  const rows: Record<string, string> = {};
  for (const { name } of tables) {
    const [r] = await prisma.$queryRawUnsafe<{ data: string }[]>(`SELECT coalesce(json_agg(t ORDER BY t::text), '[]')::text AS data FROM "${name}" t`);
    rows[name] = r.data;
  }
  return rows;
}

const request = (route: string, ids: Ids) => {
  const [method, pattern] = route.split(" ");
  const spec = ROUTES[route];
  return [method, spec.path?.(ids) ?? pattern, spec.body?.(ids)] as const;
};
const isRead = (route: string) => route.startsWith("GET ");

before(async () => {
  if (!url) return;
  process.env.DATABASE_URL = await newDatabase("access");
  ({ prisma } = await import("../src/db/client"));
  ({ encrypt } = await import("../src/services/encryption"));
  const plaid: any = (await import("../src/services/plaidClient")).plaidClient;
  plaid.linkTokenCreate = async () => ({ data: { link_token: "link" } });
  plaid.itemPublicTokenExchange = async () => ({ data: { access_token: "t", item_id: `linked${count}` } });
  plaid.itemGet = async () => ({ data: { item: { institution_id: null } } });
  plaid.itemRemove = async () => ({});
  plaid.accountsGet = async () => ({ data: { accounts: [] } });
  plaid.transactionsSync = async () => ({ data: { added: [], modified: [], removed: [], has_more: false, next_cursor: "c" } });
  plaid.investmentsHoldingsGet = async () => ({ data: { securities: [], holdings: [] } });
  app = await startApp();
});
after(async () => {
  app?.close();
  await prisma?.$disconnect();
});

test("every route in the app is covered here", { skip }, () => {
  const list = (routers: [string, any][]) =>
    routers.flatMap(([path, router]) =>
      router.stack
        .filter((layer: any) => layer.route)
        .flatMap((layer: any) =>
          Object.keys(layer.route.methods).map((m) => `${m.toUpperCase()} ${path}${layer.route.path === "/" ? "" : layer.route.path}`)
        )
    );
  assert.deepEqual(list(app.workspaceRoutes).sort(), Object.keys(ROUTES).sort());
  assert.deepEqual(list(app.personalRoutes).sort(), [...PERSONAL].sort());
});

test("nothing works without signing in", { skip }, async () => {
  const ids = await seed();
  const before = await everything();
  for (const route of Object.keys(ROUTES)) {
    const [method, path, body] = request(route, ids);
    assert.equal((await app.call(method, path, body, undefined, ids.workspace)).status, 401, route);
  }
  for (const route of PERSONAL) {
    const [method, path] = route.split(" ");
    assert.equal((await app.call(method, path, method === "POST" ? {} : undefined)).status, 401, route);
  }
  assert.equal((await app.call("POST", "/api/plaid/webhook", {})).status, 401, "an unsigned webhook");
  assert.deepEqual(await everything(), before);
});

test("a customer cannot read or change another customer's data on any route", { skip }, async () => {
  const ids = await seed();
  const secrets = [/secret/i, ...Object.values(ids).filter((v) => typeof v === "string" && v !== ids.outsiderWorkspace).map((v) => new RegExp(v as string))];
  for (const route of Object.keys(ROUTES)) {
    const [method, path, body] = request(route, ids);

    // Naming the other customer's workspace.
    const before = await everything();
    const named = await app.call(method, path, body, ids.people.outsider, ids.workspace);
    assert.equal(named.status, 404, `${route} in their workspace`);
    assert.deepEqual(await everything(), before, `${route} in their workspace changed something`);

    // Staying in their own workspace, but using the other customer's IDs.
    const own = await app.call(method, path, body, ids.people.outsider);
    for (const secret of secrets) assert.doesNotMatch(own.text, secret, `${route} revealed something`);
    const usesIds = JSON.stringify([path, body]) !== JSON.stringify([route.split(" ")[1], ROUTES[route].body?.({} as Ids)]);
    if (usesIds && !isRead(route)) assert.equal(own.status, 404, `${route} with their IDs: ${own.text}`);
  }

  // Whatever the outsider did above happened in their own workspace only.
  const fresh = await seed();
  const mine = async () => {
    const where = { workspaceId: fresh.workspace };
    return JSON.stringify(
      await Promise.all([
        prisma.workspace.findUnique({ where: { id: fresh.workspace } }),
        prisma.membership.findMany({ where }), prisma.invitation.findMany({ where }), prisma.auditEntry.findMany({ where }),
        prisma.plaidItem.findMany({ where, include: { accounts: { include: { transactions: { include: { splits: true } }, holdings: true, reconciliations: true, debtTerms: true } } } }),
        prisma.budget.findMany({ where }), prisma.categoryRule.findMany({ where }), prisma.savingsGoal.findMany({ where }), prisma.groupedCategory.findMany({ where }),
        prisma.bill.findMany({ where, include: { payments: true, parts: true } }),
        prisma.contact.findMany({ where }), prisma.businessSettings.findMany({ where }),
        prisma.mileageTrip.findMany({ where }), prisma.mileageRate.findMany({ where }), prisma.categoryTaxLine.findMany({ where }),
        prisma.invoice.findMany({ where, include: { lines: true, payments: true, repeat: true } }),
      ])
    );
  };
  const before = await mine();
  for (const route of Object.keys(ROUTES)) {
    const [method, path, body] = request(route, fresh);
    await app.call(method, path, body, fresh.people.outsider);
    assert.equal(await mine(), before, `${route} changed another customer's data`);
  }
});

test("a view-only member can read everything except owners' pages, and write nothing", { skip }, async () => {
  const ids = await seed();
  for (const [route, { ownerOnly }] of Object.entries(ROUTES)) {
    const [method, path, body] = request(route, ids);
    const before = await everything();
    const { status } = await app.call(method, path, body, ids.people.viewer, ids.workspace);
    assert.equal(status, isRead(route) && !ownerOnly ? 200 : 403, route);
    assert.deepEqual(await everything(), before, `${route} changed something`);
  }
});

test("a bookkeeper can do everything except what is for owners", { skip }, async () => {
  for (const [route, { ownerOnly, status = 200 }] of Object.entries(ROUTES)) {
    const ids = await seed();
    const [method, path, body] = request(route, ids);
    const res = await app.call(method, path, body, ids.people.bookkeeper, ids.workspace);
    assert.equal(res.status, ownerOnly ? 403 : status, `${route}: ${res.text}`);
  }
});

test("an owner can use every route, and each change is logged with who made it", { skip }, async () => {
  for (const [route, { status = 200, unlogged }] of Object.entries(ROUTES)) {
    const ids = await seed();
    const [method, path, body] = request(route, ids);
    const logged = () => prisma.auditEntry.findMany({ where: { workspaceId: ids.workspace }, include: { user: true }, orderBy: { createdAt: "asc" } });
    const before = (await logged()).length;
    const res = await app.call(method, path, body, ids.people.owner, ids.workspace);
    assert.equal(res.status, status, `${route}: ${res.text}`);
    const entries = (await logged()).slice(before);
    assert.equal(entries.length, isRead(route) || unlogged ? 0 : 1, `${route} audit entries`);
    for (const entry of entries) {
      assert.equal(entry.user?.clerkId, ids.people.owner, route);
      assert.equal(entry.action, route);
      assert.notEqual(entry.summary, "Made a change", `${route} should say what it did`);
    }
  }
});

test("invitations work once, only for the address they were sent to", { skip }, async () => {
  const ids = await seed();
  const { owner, outsider } = ids.people;
  const invite = (email: string, role = "viewer") =>
    app.call("POST", "/api/workspace/invitations", { email, role }, owner, ids.workspace);
  const guest = `guest${count}`;
  await signUp(app.call, guest);

  const { token } = (await invite(`${guest}@Example.com`, "bookkeeper")).body;
  assert.ok(!(await everything()).Invitation.includes(token), "the token itself is never stored");
  for (const step of ["lookup", "accept"]) {
    const wrong = await app.call("POST", `/api/invitations/${step}`, { token }, outsider);
    assert.equal(wrong.status, 403);
    assert.doesNotMatch(wrong.text, /secret|guest/);
    assert.equal((await app.call("POST", `/api/invitations/${step}`, { token: "made up" }, outsider)).status, 404);
  }
  const look = await app.call("POST", "/api/invitations/lookup", { token }, guest);
  assert.deepEqual(look.body.invitation, { workspaceName: `secret business ${count}`, role: "bookkeeper" });

  // Accepted twice at once: one works.
  const both = await Promise.all([1, 2].map(() => app.call("POST", "/api/invitations/accept", { token }, guest)));
  assert.equal(both.filter((r) => r.status === 200).length, 1);
  assert.equal(await prisma.membership.count({ where: { workspaceId: ids.workspace } }), 4);
  assert.equal((await app.call("GET", "/api/accounts", undefined, guest, ids.workspace)).body.accounts.length, 3);
  assert.equal((await app.call("POST", "/api/invitations/accept", { token }, guest)).status, 404);

  // Withdrawn, replaced and expired ones don't.
  const first = (await invite(`${outsider}@example.com`)).body;
  const second = (await invite(`${outsider}@example.com`)).body;
  const accept = (t: string) => app.call("POST", "/api/invitations/accept", { token: t }, outsider);
  assert.equal((await accept(first.token)).status, 404);
  await prisma.invitation.update({ where: { id: second.invitation.id }, data: { expiresAt: new Date(0) } });
  assert.equal((await accept(second.token)).status, 404);
  const third = (await invite(`${outsider}@example.com`)).body;
  await app.call("DELETE", `/api/workspace/invitations/${third.invitation.id}`, undefined, owner, ids.workspace);
  assert.equal((await accept(third.token)).status, 404);

  // An invitation never changes the role of someone who is already in.
  const again = (await invite(`${guest}@example.com`, "owner")).body;
  assert.equal((await app.call("POST", "/api/invitations/accept", { token: again.token }, guest)).status, 409);
});

test("a workspace always keeps an owner, and losing access is immediate", { skip }, async () => {
  const ids = await seed();
  const { owner, bookkeeper } = ids.people;
  const members = async (workspace: string, who: string) => (await app.call("GET", "/api/workspace/members", undefined, who, workspace)).body.members;
  const own = (await members(ids.workspace, owner)).find((m: any) => m.isYou);
  const change = (id: string, role: string, who = owner) => app.call("PATCH", `/api/workspace/members/${id}`, { role }, who, ids.workspace);
  assert.equal((await change(own.id, "viewer")).status, 400);
  assert.equal((await app.call("DELETE", `/api/workspace/members/${own.id}`, undefined, owner, ids.workspace)).status, 400);

  // Two owners stepping down at once: one of them has to stay.
  await change(ids.member, "owner");
  const both = await Promise.all([change(own.id, "viewer"), change(ids.member, "viewer", bookkeeper)]);
  assert.equal(both.filter((r) => r.status === 204).length, 1);
  assert.equal(await prisma.membership.count({ where: { workspaceId: ids.workspace, role: "owner" } }), 1);

  // Your Personal workspace stays yours even if you share it with another owner.
  const personal = await signUp(app.call, owner);
  const other = await prisma.user.findUniqueOrThrow({ where: { clerkId: bookkeeper } });
  await prisma.membership.create({ data: { workspaceId: personal, userId: other.id, role: "owner" } });
  const [mine] = (await members(personal, bookkeeper)).filter((m: any) => m.isPermanent);
  assert.equal((await app.call("DELETE", `/api/workspace/members/${mine.id}`, undefined, bookkeeper, personal)).status, 400);
  const shared = (await app.call("GET", "/api/workspaces", undefined, bookkeeper)).body.workspaces.find((w: any) => w.id === personal);
  assert.equal(shared.name, `Personal (${owner}@example.com)`);

  await prisma.membership.deleteMany({ where: { workspaceId: personal, userId: other.id } });
  assert.equal((await app.call("GET", "/api/accounts", undefined, bookkeeper, personal)).status, 404);
});

test("a business has its own books, all of them business", { skip }, async () => {
  const personal = await signUp(app.call, "founder");
  const business = (await app.call("POST", "/api/workspaces", { name: "Shop" }, "founder")).body.workspace.id;
  const transactions = [{ date: `${day}`, name: "Sale", amount: -100 }];
  const commit = await app.call("POST", "/api/imports/commit", { newAccount: { name: "Till", type: "depository" }, transactions }, "founder", business);
  assert.equal(commit.status, 201, commit.text);
  const pnl = (workspace: string) => app.call("GET", "/api/business/pnl", undefined, "founder", workspace);
  assert.deepEqual([(await pnl(business)).body.totalIncome, (await pnl(personal)).body.totalIncome], [100, 0]);
  assert.equal((await app.call("PATCH", `/api/accounts/${commit.body.accountId}/business`, { isBusiness: false }, "founder", business)).status, 400);

  const log = (await app.call("GET", "/api/workspace/audit-log", undefined, "founder", business)).body;
  assert.deepEqual(log.entries.map((e: any) => [e.who, e.summary]), [
    ["founder@example.com", "Imported 1 transactions into Till"],
    ["founder@example.com", 'Created the business "Shop"'],
  ]);
});

test("new users get an ID of their own, once, however many requests arrive together", { skip }, async () => {
  const replies = await Promise.all(Array.from({ length: 8 }, () => app.call("GET", "/api/accounts", undefined, "newcomer")));
  assert.deepEqual(replies.map((r) => r.status), Array(8).fill(200));
  const user = await prisma.user.findUniqueOrThrow({ where: { clerkId: "newcomer" }, include: { memberships: true } });
  assert.notEqual(user.id, "newcomer");
  assert.equal(user.memberships.length, 1);
});
