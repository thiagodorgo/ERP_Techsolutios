import assert from "node:assert/strict";
import { test } from "node:test";
import { parseAssignYards, parseEndAssignments } from "../src/modules/provider-connections/provider-connections.validators.js";

const id = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
const assign = (yardIds: unknown) => ({ kind: "payment", connectionId: id(900), yardIds, reason: "motivo válido" });
const end = (yardIds: unknown) => ({ kind: "invoice", environment: "sandbox", yardIds, reason: "motivo válido" });
const fails = (fn: () => unknown, code: string) => assert.throws(fn, (error: any) => error.message === code && error.status === 422);

for (const [name, parse, input] of [["atribuir", parseAssignYards, assign], ["encerrar", parseEndAssignments, end]] as const) {
  test(`${name}: um e 200 pátios`, () => {
    assert.deepEqual(parse(input([id(1)])).yardIds, [id(1)]);
    assert.equal(parse(input(Array.from({ length: 200 }, (_, i) => id(i)))).yardIds.length, 200);
  });
  test(`${name}: 201 pátios distintos`, () => {
    fails(() => parse(input(Array.from({ length: 201 }, (_, i) => id(i)))), "too_many_yards");
  });
  test(`${name}: lote vazio e repetidos`, () => {
    fails(() => parse(input([])), "empty_yards");
    assert.deepEqual(parse(input([id(175), id(175).toUpperCase(), id(2)])).yardIds, [id(175), id(2)]);
    assert.equal(parse(input(Array(201).fill(id(1)))).yardIds.length, 1);
  });
  test(`${name}: entrada inválida`, () => {
    fails(() => parse(input(["não-uuid"])), "invalid_yard_id");
    fails(() => parse(input("inválido")), "invalid_yard_ids");
    fails(() => parse({ ...input([id(1)]), kind: "outro" }), "invalid_kind");
  });
}
test("atribuir exige conexão e não recebe ambiente", () => {
  fails(() => parseAssignYards({ ...assign([id(1)]), connectionId: "ruim" }), "invalid_connection_id");
  fails(() => parseAssignYards({ ...assign([id(1)]), environment: "production" }), "invalid_input");
});
test("encerrar exige ambiente", () => {
  fails(() => parseEndAssignments({ ...end([id(1)]), environment: undefined }), "invalid_environment");
  assert.equal(parseEndAssignments(end([id(1)])).environment, "sandbox");
});
