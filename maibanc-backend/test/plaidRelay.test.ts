import assert from "node:assert/strict";
import { test } from "node:test";
import { Configuration, PlaidApi } from "plaid";
import { plaidRelay } from "../src/services/plaidRelay";
import type { RelayReply } from "../src/services/relay";

const calls: { name: string; payload: any }[] = [];
const client = (reply: { status: number; json: unknown }) =>
  new PlaidApi(
    new Configuration({
      basePath: "https://production.plaid.com",
      baseOptions: {
        headers: { "PLAID-CLIENT-ID": "id", "PLAID-SECRET": "secret" },
        adapter: plaidRelay("relay", async (name, payload): Promise<RelayReply> => {
          calls.push({ name, payload });
          return { status: reply.status, headers: { "content-type": "application/json" }, body: Buffer.from(JSON.stringify(reply.json)).toString("base64") };
        }),
      },
    })
  );

test("Plaid calls go through the relay with path, credentials and body", async () => {
  const res = await client({ status: 200, json: { accounts: [{ name: "Café" }] } }).accountsGet({ access_token: "t" });
  assert.equal(res.data.accounts[0].name, "Café");
  const { name, payload } = calls.at(-1)!;
  assert.equal(name, "relay");
  assert.equal(payload.path, "/accounts/get");
  assert.equal(payload.headers["PLAID-CLIENT-ID"], "id");
  assert.deepEqual(JSON.parse(payload.body), { access_token: "t" });
});

test("Plaid errors look the same as on a direct connection", async () => {
  await assert.rejects(client({ status: 400, json: { error_code: "ITEM_LOGIN_REQUIRED" } }).accountsGet({ access_token: "t" }), (err: any) => {
    assert.equal(err.response.status, 400);
    assert.equal(err.response.data.error_code, "ITEM_LOGIN_REQUIRED");
    return true;
  });
});

test("only tokens from another Plaid environment are skipped", async () => {
  process.env.PLAID_ENV = "sandbox";
  const { isOtherEnvironment } = await import("../src/services/plaidClient");
  assert.equal(isOtherEnvironment("access-production-1"), true);
  assert.equal(isOtherEnvironment("access-sandbox-1"), false);
  assert.equal(isOtherEnvironment("token"), false);
});
