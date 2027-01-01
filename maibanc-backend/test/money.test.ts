import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { Prisma } from "@prisma/client";
import { addMoney, multiply, percentOf, round2, shareOf, sumMoney, toCents } from "../src/services/money";

test("sums are exact", () => {
  assert.equal(sumMoney(Array(1000).fill(0.1)), 100);
  assert.equal(sumMoney([0.1, 0.2, null, undefined, -0.3]), 0);
  assert.equal(addMoney(0.1, 0.2), 0.3);
  assert.equal(sumMoney(Array(3).fill(0.335)), 1.01, "adds first, rounds once");
  assert.equal(sumMoney([123456789.01, 0.01, -123456789.02]), 0);
  assert.equal(sumMoney([]), 0);
});

test("halves round away from zero, both ways", () => {
  assert.deepEqual([round2(1.005), round2(-1.005), toCents(8.115), toCents(-2.5)], [1.01, -1.01, 812, -250]);
  assert.ok(Object.is(round2(-0.001), 0));
});

test("products, percentages and shares are exact, then rounded once", () => {
  assert.deepEqual([multiply(1.5, 85), multiply(3, 0.335), multiply(-3, 0.335), multiply(0.0001, 1)], [127.5, 1.01, -1.01, 0]);
  assert.equal(multiply(123_456.7891, 9_999.9999), 1_234_567_878.65, "1,234,567,878.654321...");
  // 8.875% of 100.60 is 8.92825; 7.25% of 20.00 is 1.45.
  assert.deepEqual([percentOf(100.6, 8.875), percentOf(20, 7.25), percentOf(-0.5, 1)], [8.93, 1.45, -0.01]);
  assert.deepEqual([shareOf(10, 1, 3), shareOf(10, 2, 3), shareOf(-10, 2, 3), shareOf(8.88, 50, 100)], [3.33, 6.67, -6.67, 4.44]);
});

test("every Decimal column is converted to a number by the database client", () => {
  const source = readFileSync(`${__dirname}/../src/db/client.ts`, "utf8");
  const sections = new Map(source.split(/^ {6}(?=\w+: \{)/m).map((part) => [part.split(":")[0], part]));
  for (const model of Prisma.dmmf.datamodel.models) {
    const section = sections.get(model.name[0].toLowerCase() + model.name.slice(1)) ?? "";
    for (const field of model.fields.filter((f) => f.type === "Decimal")) {
      assert.match(section, new RegExp(`\\b${field.name}: \\{ needs`), `${model.name}.${field.name}`);
    }
  }
  assert.ok(!Prisma.dmmf.datamodel.models.some((m) => m.fields.some((f) => f.type === "Float")));
});
