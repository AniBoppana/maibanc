import assert from "node:assert/strict";
import { test } from "node:test";
import { classify, type ClassifiableTransaction } from "../src/services/ledger";

const t = (o: Partial<ClassifiableTransaction> & { amount: number }): ClassifiableTransaction => ({
  date: new Date("2026-03-10"), name: "X", merchantName: null, category: null, categoryDetailed: null,
  userCategory: null, accountType: "depository", isSplit: false, ...o,
});
const kind = (o: Partial<ClassifiableTransaction> & { amount: number }) => classify([t(o)])[0];

test("income, spending and refunds", () => {
  assert.equal(kind({ amount: 20, category: "FOOD_AND_DRINK" }), "spend");
  assert.equal(kind({ amount: -20, category: "FOOD_AND_DRINK" }), "spend"); // refund
  assert.equal(kind({ amount: -2000, category: "INCOME" }), "income");
  assert.equal(kind({ amount: -2000 }), "income"); // imported paycheck, no category
  assert.equal(kind({ amount: -20, accountType: "credit", name: "STORE" }), "spend"); // imported card refund
  assert.equal(kind({ amount: -20, accountType: "credit", userCategory: "Interest" }), "income");
});

test("transfers", () => {
  assert.equal(kind({ amount: 500, category: "TRANSFER_OUT" }), "transfer");
  assert.equal(kind({ amount: -500, category: "TRANSFER_IN", categoryDetailed: "TRANSFER_IN_SAVINGS" }), "transfer");
  assert.equal(kind({ amount: -500, category: "TRANSFER_IN", categoryDetailed: "TRANSFER_IN_DEPOSIT" }), "income");
  assert.equal(kind({ amount: 60, category: "TRANSFER_OUT", categoryDetailed: "TRANSFER_OUT_WITHDRAWAL" }), "spend");
  assert.equal(kind({ amount: 300, category: "LOAN_PAYMENTS", categoryDetailed: "LOAN_PAYMENTS_CREDIT_CARD_PAYMENT" }), "transfer");
  assert.equal(kind({ amount: 1500, category: "LOAN_PAYMENTS", categoryDetailed: "LOAN_PAYMENTS_MORTGAGE_PAYMENT" }), "spend");
  assert.equal(kind({ amount: -1500, accountType: "loan" }), "transfer");
  assert.equal(kind({ amount: -100, accountType: "credit", name: "Payment Thank You-Mobile" }), "transfer");
});

test("the user's category wins", () => {
  assert.equal(kind({ amount: -900, category: "TRANSFER_IN", userCategory: "Client income" }), "income");
  assert.equal(kind({ amount: 900, category: "TRANSFER_OUT", userCategory: "RENT_AND_UTILITIES" }), "spend");
  assert.equal(kind({ amount: 40, category: "GENERAL_SERVICES", userCategory: "TRANSFER" }), "transfer");
});

test("a refund lowers the spending category the user puts it in", () => {
  assert.equal(kind({ amount: -45, userCategory: "GROCERIES" }), "spend");
  assert.equal(kind({ amount: -45, category: "TRANSFER_IN", userCategory: "FOOD_AND_DRINK" }), "spend");
  assert.equal(kind({ amount: -900, userCategory: "Design work" }), "income"); // a client paying, under the user's own name for it
});

test("what the user decides beats every rule", () => {
  assert.equal(kind({ amount: -900, category: "TRANSFER_IN", countsAs: "income" }), "income");
  assert.equal(kind({ amount: 100, category: "FOOD_AND_DRINK", countsAs: "transfer" }), "transfer");
  assert.equal(kind({ amount: 250, countsAs: "income" }), "income"); // money returned to a client
  const received = t({ amount: -250, accountType: "credit", name: "AUTOPAY PAYMENT" });
  assert.deepEqual(classify([t({ amount: 250, countsAs: "spend" }), received]), ["spend", "transfer"]);
});

test("a card payment's bank side is matched by amount and date, once", () => {
  const received = t({ amount: -250, accountType: "credit", name: "AUTOPAY PAYMENT", date: new Date("2026-03-12") });
  const near = t({ amount: 250, name: "CHASE EPAY" });
  const far = t({ amount: 250, name: "RENT SHARE", date: new Date("2026-03-01") });
  const other = t({ amount: 250, name: "SHOP", category: "GENERAL_MERCHANDISE" });
  assert.deepEqual(classify([far, near, other, received]), ["spend", "transfer", "spend", "transfer"]);
  assert.deepEqual(classify([near, { ...near }, received]).filter((k) => k === "transfer").length, 2);
});
