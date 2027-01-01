import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { Prisma } from "@prisma/client";
import { addMoney, round2, sumMoney, toCents } from "../src/services/money";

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
