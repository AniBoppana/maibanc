import type Anthropic from "@anthropic-ai/sdk";
import { z } from "zod/v4";
import { prisma } from "../../db/client";
import { categoryName } from "../../middleware/audit";
import { netWorthOf } from "../accounts";
import { billStatus } from "../bills";
import { dayString, toDay } from "../dates";
import { detectRecurring, getBalanceProjection, getBudgetPacing } from "../forecastService";
import { loadLedger, sumAmounts, type LedgerEntry } from "../ledger";
import { round2, sumMoney } from "../money";
import { getNetWorthHistory } from "../netWorthService";
import { moneyOwed } from "../owed";
import { businessPnlReport, taxSummaryReport } from "../reportsService";

/**
 * What Insights can look up. Every lookup only reads, and only from the
 * workspace it is given: the model never names a workspace, so it cannot ask
 * for another. Results are kept short, because the model is paid by length.
 */
type Context = { workspaceId: string; today: Date };
type Lookup = { name: string; description: string; input: z.ZodType; run: (input: any, context: Context) => Promise<unknown> };

const MAX_ROWS = 50;

const day = z.iso.date().describe("YYYY-MM-DD");
const filters = {
  from: day.optional().describe("First day, YYYY-MM-DD. Leave out for the earliest on record."),
  to: day.optional().describe("Last day, YYYY-MM-DD. Leave out for today."),
  kind: z.enum(["spend", "income", "transfer"]).optional().describe("Transfers include card payments and moves between own accounts; they are neither spending nor income."),
  category: z.string().optional().describe("Part of a category name, such as 'food'"),
  search: z.string().optional().describe("Part of the merchant or description"),
  account: z.string().optional().describe("Part of an account name"),
  businessOnly: z.boolean().optional().describe("Only business accounts"),
};
const filterInput = z.object(filters);

const plain = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const contains = (text: string, part: string | undefined) => !part || plain(text).includes(plain(part));

async function accountNames(workspaceId: string) {
  const accounts = await prisma.account.findMany({ where: { workspaceId }, select: { id: true, name: true, nickname: true } });
  return new Map(accounts.map((a) => [a.id, a.nickname ?? a.name]));
}

async function findEntries(f: z.infer<typeof filterInput>, { workspaceId, today }: Context) {
  const [entries, names] = await Promise.all([
    loadLedger(workspaceId, { from: f.from ? toDay(f.from) : undefined, to: f.to ? toDay(f.to) : today, businessOnly: f.businessOnly }),
    accountNames(workspaceId),
  ]);
  const accountOf = (e: LedgerEntry) => names.get(e.accountId) ?? "Unknown account";
  return {
    accountOf,
    entries: entries.filter(
      (e) => (!f.kind || e.kind === f.kind) && contains(e.category, f.category) && contains(e.name, f.search) && contains(accountOf(e), f.account)
    ),
  };
}

const lookup = <T extends z.ZodType>(l: Omit<Lookup, "input" | "run"> & { input: T; run: (input: z.infer<T>, context: Context) => Promise<unknown> }): Lookup => l;

const LOOKUPS: Lookup[] = [
  lookup({
    name: "get_accounts",
    description: "Current balances of every account, net worth, loan and card terms, investments held, and savings goals.",
    input: z.object({}),
    run: async (_input, { workspaceId }) => {
      const [accounts, goals] = await Promise.all([
        prisma.account.findMany({
          where: { workspaceId },
          include: { debtTerms: true, holdings: { include: { security: true }, orderBy: { institutionValue: "desc" } } },
          orderBy: { name: "asc" },
        }),
        prisma.savingsGoal.findMany({ where: { workspaceId }, include: { linkedAccount: { select: { currentBalance: true } } } }),
      ]);
      const holdings = accounts.flatMap((a) => a.holdings.map((h) => ({ ...h, account: a.nickname ?? a.name })));
      return {
        ...netWorthOf(accounts),
        accounts: accounts.map((a) => ({
          name: a.nickname ?? a.name,
          type: a.subtype ?? a.type,
          isDebt: ["credit", "loan"].includes(a.type),
          isBusiness: a.isBusiness,
          balance: a.currentBalance,
          ...(a.debtTerms && { annualRatePercent: a.debtTerms.annualRate, minimumPayment: a.debtTerms.minimumPayment }),
        })),
        investments: {
          total: sumMoney(holdings.map((h) => h.institutionValue)),
          count: holdings.length,
          largest: holdings
            .sort((a, b) => b.institutionValue - a.institutionValue)
            .slice(0, MAX_ROWS)
            .map((h) => ({ account: h.account, name: h.security.name, symbol: h.security.tickerSymbol, type: h.security.type, value: round2(h.institutionValue), cost: h.costBasis })),
        },
        savingsGoals: goals.map((g) => ({
          name: g.name,
          target: g.targetAmount,
          saved: g.linkedAccount ? g.linkedAccount.currentBalance : g.currentAmount,
          targetDate: g.targetDate && dayString(g.targetDate),
        })),
      };
    },
  }),

  lookup({
    name: "get_totals",
    description:
      "Adds up spending and income over any dates, grouped by month, category, merchant or account. Use this for every total, comparison or trend. Refunds are already taken off spending, and pending transactions are left out.",
    input: z.object({ ...filters, groupBy: z.enum(["month", "category", "merchant", "account"]) }),
    run: async ({ groupBy, ...f }, context) => {
      const { entries, accountOf } = await findEntries(f, context);
      const counted = f.kind === "transfer" ? entries : entries.filter((e) => e.kind !== "transfer");
      const keyOf = {
        month: (e: LedgerEntry) => dayString(e.date).slice(0, 7),
        category: (e: LedgerEntry) => categoryName(e.category),
        merchant: (e: LedgerEntry) => e.name,
        account: accountOf,
      }[groupBy];
      const groups = new Map<string, LedgerEntry[]>();
      for (const e of counted) {
        const list = groups.get(keyOf(e));
        if (list) list.push(e);
        else groups.set(keyOf(e), [e]);
      }
      const summarize = (list: LedgerEntry[]) =>
        f.kind === "transfer"
          ? { movedOut: sumAmounts(list.filter((e) => e.amount > 0)), movedIn: -sumAmounts(list.filter((e) => e.amount < 0)) || 0, count: list.length }
          : {
              spending: sumAmounts(list.filter((e) => e.kind === "spend")),
              income: -sumAmounts(list.filter((e) => e.kind === "income")) || 0,
              count: list.length,
            };
      const size = (list: LedgerEntry[]) => Math.abs(sumAmounts(list));
      const sorted = [...groups].sort((a, b) => (groupBy === "month" ? b[0].localeCompare(a[0]) : size(b[1]) - size(a[1])));
      return {
        overall: summarize(counted),
        groups: sorted.slice(0, MAX_ROWS).map(([name, list]) => ({ [groupBy]: name, ...summarize(list) })),
        ...(sorted.length > MAX_ROWS && { note: `Showing ${MAX_ROWS} of ${sorted.length} groups. 'overall' includes them all.` }),
      };
    },
  }),

  lookup({
    name: "find_transactions",
    description: `Lists individual transactions, up to ${MAX_ROWS}. Use get_totals to add things up. Pending transactions are left out.`,
    input: z.object({
      ...filters,
      minAmount: z.number().nonnegative().optional().describe("Smallest size in dollars, in or out"),
      maxAmount: z.number().nonnegative().optional().describe("Largest size in dollars, in or out"),
      sort: z.enum(["newest", "oldest", "largest"]).default("newest"),
      limit: z.number().int().min(1).max(MAX_ROWS).default(20),
    }),
    run: async ({ minAmount = 0, maxAmount = Infinity, sort, limit, ...f }, context) => {
      const { entries, accountOf } = await findEntries(f, context);
      const matches = entries.filter((e) => Math.abs(e.amount) >= minAmount && Math.abs(e.amount) <= maxAmount);
      matches.sort((a, b) =>
        sort === "largest" ? Math.abs(b.amount) - Math.abs(a.amount) : (sort === "newest" ? -1 : 1) * (a.date.getTime() - b.date.getTime())
      );
      return {
        matches: matches.length,
        transactions: matches.slice(0, limit).map((e) => ({
          date: dayString(e.date),
          name: e.name.slice(0, 80),
          amount: round2(Math.abs(e.amount)),
          direction: e.amount > 0 ? "out" : "in",
          kind: e.kind,
          category: categoryName(e.category),
          account: accountOf(e),
        })),
      };
    },
  }),

  lookup({
    name: "get_plans",
    description: "This month's budgets and how they are going, bills with their due dates, regular charges found in transactions, and the bank balance expected at the end of the month.",
    input: z.object({}),
    run: async (_input, { workspaceId, today }) => {
      const [budgets, bills, recurring, monthEnd] = await Promise.all([
        getBudgetPacing(workspaceId, today),
        prisma.bill.findMany({ where: { workspaceId, nextDue: { not: null } }, orderBy: { nextDue: "asc" }, take: MAX_ROWS }),
        detectRecurring(workspaceId, today),
        getBalanceProjection(workspaceId, today),
      ]);
      return {
        budgets: budgets.map((b) => ({ ...b, category: categoryName(b.category) })),
        bills: bills.map((b) => ({ name: b.name, amount: b.amount, frequency: b.frequency, nextDue: dayString(b.nextDue!), status: billStatus(b, today) })),
        regularCharges: recurring.slice(0, MAX_ROWS).map((r) => ({ ...r, nextExpected: dayString(r.nextExpected) })),
        monthEnd,
      };
    },
  }),

  lookup({
    name: "get_money_owed",
    description: "Unpaid invoices that clients owe, and unpaid bills owed to vendors, with due dates and how late each is.",
    input: z.object({}),
    run: async (_input, { workspaceId, today }) => {
      const { receivable, payable } = await moneyOwed(workspaceId, today, today);
      const side = ({ items, total }: typeof receivable) => ({
        total,
        count: items.length,
        items: items.slice(0, MAX_ROWS).map(({ who, label, dueDate, balance, daysLate }) => ({ who, label, dueDate, balance, daysLate })),
      });
      return { owedByClients: side(receivable), owedToVendors: side(payable) };
    },
  }),

  lookup({
    name: "get_net_worth_history",
    description: "Net worth over time: the last figure of each month.",
    input: z.object({ months: z.number().int().min(1).max(36).default(12) }),
    run: async ({ months }, { workspaceId, today }) => {
      const { series } = await getNetWorthHistory(workspaceId, months * 31);
      const byMonth = new Map(series.map((s) => [s.date.slice(0, 7), s]));
      return {
        asOf: dayString(today),
        months: [...byMonth.values()].map(({ date, totalAssets, totalLiabilities, netWorth }) => ({ date, totalAssets, totalLiabilities, netWorth })),
      };
    },
  }),

  lookup({
    name: "get_business_and_tax",
    description: "Business income, expenses and profit by month, totals by tax category, and a rough estimate of yearly tax. Leave the dates out for this year so far.",
    input: z.object({ from: day.optional(), to: day.optional() }),
    run: async ({ from, to }, { workspaceId, today }) => {
      const range = { from: from ? toDay(from) : toDay(`${today.getUTCFullYear()}-01-01`), to: to ? toDay(to) : today };
      const [business, tax] = await Promise.all([businessPnlReport(workspaceId, range), taxSummaryReport(workspaceId, range)]);
      return { from: dayString(range.from), to: dayString(range.to), business, taxCategories: tax.summary, estimatedTax: tax.estimatedTax, basis: "The tax estimate is a simple one, not advice." };
    },
  }),
];

export const TOOLS: Anthropic.Tool[] = LOOKUPS.map((l) => ({
  name: l.name,
  description: l.description,
  input_schema: z.toJSONSchema(l.input, { io: "input" }) as Anthropic.Tool.InputSchema,
}));

/** Runs one lookup. Problems go back to the model in words it can act on. */
export async function runLookup(call: Anthropic.ToolUseBlock, context: Context): Promise<Anthropic.ToolResultBlockParam> {
  const reply = (content: string, is_error = false) => ({ type: "tool_result" as const, tool_use_id: call.id, content, is_error });
  const found = LOOKUPS.find((l) => l.name === call.name);
  if (!found) return reply(`There is no lookup called ${call.name}.`, true);
  const input = found.input.safeParse(call.input);
  if (!input.success) return reply(z.prettifyError(input.error), true);
  try {
    return reply(JSON.stringify(await found.run(input.data, context)));
  } catch (err) {
    console.error(`Insights lookup ${call.name} failed:`, err);
    return reply("This lookup failed.", true);
  }
}
