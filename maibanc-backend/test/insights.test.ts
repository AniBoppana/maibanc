import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { AnthropicBedrock } from "@anthropic-ai/bedrock-sdk";
import type Anthropic from "@anthropic-ai/sdk";
import type { AskModel, ModelRequest } from "../src/services/insights/claude";
import { newDatabase, signUp, skip, startApp, url } from "./helpers";

// Insights with a scripted stand-in for the model: what it may look up, what it gets back, and the limits around it.

let app: Awaited<ReturnType<typeof startApp>>;
let prisma: typeof import("../src/db/client").prisma;
let answer: typeof import("../src/services/insights/agent").answer;
let mine: string;
const today = new Date("2026-03-20T00:00:00Z");

before(async () => {
  if (!url) return;
  process.env.DATABASE_URL = await newDatabase("maibanc_insights");
  app = await startApp();
  ({ prisma } = await import("../src/db/client"));
  ({ answer } = await import("../src/services/insights/agent"));
  mine = await signUp(app.call, "ann");
  const theirs = await signUp(app.call, "bob");
  for (const [workspaceId, user, label] of [[mine, "ann", "Mine"], [theirs, "bob", "Hidden"]]) {
    const { body } = await app.call("POST", "/api/accounts", { name: `${label} checking`, type: "depository", currentBalance: 500 }, user);
    const accountId = (body.account ?? body).id;
    const add = (date: string, name: string, amount: number, category: string) =>
      prisma.transaction.create({ data: { plaidTransactionId: `${workspaceId}-${date}-${name}`, accountId, date: new Date(date), name: `${label} ${name}`, amount, category } });
    await add("2026-02-10", "Cafe", 12.5, "FOOD_AND_DRINK");
    await add("2026-02-20", "Grocer", 87.25, "FOOD_AND_DRINK");
    await add("2026-02-21", "Grocer refund", -7.25, "FOOD_AND_DRINK");
    await add("2026-02-25", "Salary", -3000, "INCOME");
    const contact = await prisma.contact.create({ data: { workspaceId, name: `${label} client` } });
    const day = new Date("2026-03-01");
    await prisma.invoice.create({
      data: { workspaceId, contactId: contact.id, kind: "invoice", number: "1", status: "sent", issueDate: day, dueDate: day, subtotal: 250, discount: 0, tax: 0, total: 250 },
    });
    await add("2026-03-05", "Grocer", 40, "FOOD_AND_DRINK");
  }
});
after(async () => {
  if (!url) return;
  app.close();
  await prisma.$disconnect();
});

const message = (stop_reason: string, content: unknown[]) => ({ stop_reason, content }) as unknown as Anthropic.Message;
const say = (text: string) => message("end_turn", [{ type: "thinking", thinking: "", signature: "s" }, { type: "text", text }]);
const use = (...calls: [string, object][]) =>
  message("tool_use", [{ type: "thinking", thinking: "", signature: "s" }, ...calls.map(([name, input], i) => ({ type: "tool_use", id: `t${i}`, name, input }))]);

/** Plays the scripted replies in order and keeps a copy of each request. */
function script(...replies: Anthropic.Message[]) {
  const requests: ModelRequest[] = [];
  const ask: AskModel = async (request) => {
    requests.push(structuredClone(request));
    return replies[Math.min(requests.length, replies.length) - 1];
  };
  return { ask, requests };
}
const question = [{ role: "user" as const, content: "How much on food last month?" }];
const run = (ask: AskModel) => answer({ id: mine, name: "Personal" }, question, today, ask);
const resultsOf = (request: ModelRequest) => request.messages.at(-1)!.content as Anthropic.ToolResultBlockParam[];

test("a question is answered from exact lookups", { skip }, async () => {
  const { ask, requests } = script(
    use(
      ["get_totals", { groupBy: "category", from: "2026-02-01", to: "2026-02-28" }],
      ["find_transactions", { search: "grocer", sort: "largest" }]
    ),
    say("You spent $92.50 on food.")
  );
  assert.equal(await run(ask), "You spent $92.50 on food.");

  const [totals, found] = resultsOf(requests[1]).map((r) => JSON.parse(r.content as string));
  assert.deepEqual(totals.overall, { spending: 92.5, income: 3000, count: 4 });
  assert.deepEqual(totals.groups[1], { category: "Food and drink", spending: 92.5, income: 0, count: 3 });
  assert.equal(found.matches, 3);
  assert.deepEqual([found.transactions[0].amount, found.transactions[0].direction, found.transactions[2].direction], [87.25, "out", "in"]);

  // The model's own turn goes back unchanged, thinking included, and all results in one message.
  assert.equal(requests[1].messages.length, 3);
  assert.equal((requests[1].messages[1].content as any[])[0].type, "thinking");
  assert.match(requests[0].system as string, /Today is 2026-03-20/);
});

test("every lookup runs, and none returns another customer's records", { skip }, async () => {
  const { TOOLS } = await import("../src/services/insights/lookups");
  const { ask, requests } = script(
    use(...TOOLS.map((t): [string, object] => [t.name, t.name === "get_totals" ? { groupBy: "merchant", workspaceId: "other" } : { search: "", workspaceId: "other" }])),
    say("Done.")
  );
  await run(ask);
  const results = resultsOf(requests[1]);
  assert.equal(results.length, TOOLS.length);
  for (const r of results) {
    assert.ok(!r.is_error, r.content as string);
    assert.doesNotMatch(r.content as string, /Hidden/);
  }
  const owed = JSON.parse(results[TOOLS.findIndex((t) => t.name === "get_money_owed")].content as string);
  assert.deepEqual(owed.owedByClients, { total: 250, count: 1, items: [{ who: "Mine client", label: "1", dueDate: "2026-03-01", balance: 250, daysLate: 19 }] });
});

test("mistakes are returned to the model, not thrown", { skip }, async () => {
  const { ask, requests } = script(use(["get_totals", { groupBy: "planet" }], ["delete_everything", {}], ["find_transactions", { from: "2026-02-31" }]), say("Sorry."));
  assert.equal(await run(ask), "Sorry.");
  assert.deepEqual(resultsOf(requests[1]).map((r) => r.is_error), [true, true, true]);
});

test("looking things up stops after six turns, and the last must answer", { skip }, async () => {
  const { ask, requests } = script(use(["get_accounts", {}]));
  await assert.rejects(run(ask), /did not finish/);
  assert.deepEqual(requests.map((r) => r.tool_choice!.type), ["auto", "auto", "auto", "auto", "auto", "none"]);
});

test("refusals and empty answers are handled", { skip }, async () => {
  assert.match(await run(script(message("refusal", [])).ask), /can't help/);
  await assert.rejects(run(script(message("max_tokens", [])).ask), /no answer/);
});

test("the fifty-first question of the day is turned away, for that person only", { skip }, async () => {
  const { id } = await prisma.user.findUniqueOrThrow({ where: { clerkId: "ann" } });
  const day = new Date(new Date().toISOString().slice(0, 10));
  await prisma.insightsUsage.create({ data: { userId: id, day, questions: 49 } });
  process.env.BEDROCK_REGION = "us-west-2";
  process.env.AWS_ACCESS_KEY_ID = process.env.AWS_SECRET_ACCESS_KEY = "test";
  process.env.AI_RELAY_FUNCTION = "missing-relay";
  const relay = await import("@aws-sdk/client-lambda");
  const send = relay.LambdaClient.prototype.send;
  relay.LambdaClient.prototype.send = async () => { throw new Error("offline"); };
  try {
    const ask = (user: string) => app.call("POST", "/api/insights/chat", { messages: question }, user);
    assert.equal((await ask("ann")).status, 502, "the fiftieth is tried");
    const refused = await ask("ann");
    assert.deepEqual([refused.status, /daily limit/.test(refused.body.error)], [429, true]);
    assert.equal((await ask("bob")).status, 502);
  } finally {
    relay.LambdaClient.prototype.send = send;
    delete process.env.BEDROCK_REGION;
  }
});

test("calls to Claude keep their signature through the relay", async () => {
  const { relayFetch } = await import("../src/services/insights/claude");
  const sent: any[] = [];
  const client = new AnthropicBedrock({
    awsRegion: "us-west-2",
    apiKey: null,
    awsAccessKey: "id",
    awsSecretKey: "secret",
    fetch: relayFetch("relay", async (name, payload) => {
      sent.push({ name, ...payload });
      return { status: 200, headers: { "content-type": "application/json" }, body: Buffer.from(JSON.stringify(say("Café"))).toString("base64") };
    }),
  });
  const reply = await client.messages.create({ model: "us.anthropic.claude-haiku-5-5", max_tokens: 10, messages: question });
  assert.equal((reply.content[1] as Anthropic.TextBlock).text, "Café");
  const [{ name, path, headers, body }] = sent;
  assert.deepEqual([name, path], ["relay", "/model/us.anthropic.claude-haiku-5-5/invoke"]);
  assert.match(headers.authorization, /^AWS4-HMAC-SHA256 Credential=id\/\d+\/us-west-2\/bedrock\//);
  assert.equal(JSON.parse(body).messages[0].content, question[0].content);
});
