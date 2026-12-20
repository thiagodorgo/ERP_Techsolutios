import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

import { toProcessChargeListDto } from "../src/modules/charging/charge.dto.js";
import { applyItemTerms, capBaseFor } from "../src/modules/charging/charge.item-terms.js";
import type { ProcessCharge } from "../src/modules/charging/charge.types.js";

const createdBy = randomUUID();
const now = new Date("2026-12-19T20:00:00.000Z");

function charge(overrides: Partial<ProcessCharge> = {}): ProcessCharge {
  return {
    id: randomUUID(),
    tenantId: randomUUID(),
    processId: randomUUID(),
    kind: "ADDITIONAL",
    quantity: "8.00",
    unitAmount: "10.00",
    totalAmount: "80.00",
    currency: "BRL",
    createdBy,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

test("T-F6-01 DTO resolve o autor nominal e nunca expõe o UUID técnico", () => {
  const dto = (toProcessChargeListDto as unknown as (
    charges: readonly ProcessCharge[],
    names: ReadonlyMap<string, string>,
  ) => { items: Array<Record<string, unknown>> })([charge()], new Map([[createdBy, "Operador do pátio"]])).items[0];

  assert.equal(dto?.authorName, "Operador do pátio");
  assert.equal("createdBy" in (dto ?? {}), false);
  assert.equal(JSON.stringify(dto).includes(createdBy), false);
});

test("T-F6-02 autor legado nulo ou não resolvido usa o literal neutro", () => {
  const unresolved = (toProcessChargeListDto as unknown as (
    charges: readonly ProcessCharge[],
    names?: ReadonlyMap<string, string>,
  ) => { items: Array<Record<string, unknown>> })([charge(), charge({ createdBy: undefined })], new Map()).items;

  assert.deepEqual(unresolved.map((item) => item.authorName), ["não registrado", "não registrado"]);
});

test("T-F6-03 base do teto devolvida pelo motor é a quantidade cobrada, não a informada", () => {
  const capBase = capBaseFor([
    {
      id: randomUUID(),
      kind: "ADDITIONAL",
      quantity: "8.00",
      informedQuantity: "10.00",
      totalAmount: "80.00",
      serviceCatalogId: "catalogo-a",
    } as Parameters<typeof capBaseFor>[0][number] & { informedQuantity: string },
  ], "catalogo-a");
  const terms = applyItemTerms({
    billingMode: "DISTANCE",
    informedQuantity: "10.00",
    franchise: "2.00",
    itemCap: "20.00",
    unitAmount: "10.00",
    capBase,
  }) as ReturnType<typeof applyItemTerms> & { capBaseQuantity?: string };

  assert.equal(terms.chargedQuantity, "8.00");
  assert.equal(terms.capBaseQuantity, "8.00");
});

test("T-F6-06 DTO diferencia snapshot zero de legado sem snapshot", () => {
  const result = (toProcessChargeListDto as unknown as (
    charges: readonly ProcessCharge[],
  ) => { items: Array<Record<string, unknown>> })([
    charge({ capBaseQuantity: "0.00" } as Partial<ProcessCharge>),
    charge(),
  ]).items;

  assert.equal(result[0]?.capBaseQuantity, "0.00");
  assert.equal(result[1]?.capBaseQuantity, null);
});

test("T-F6-04 trava precede a leitura da base e a inserção no repositório Prisma", () => {
  const source = readFileSync(new URL("../src/modules/charging/charge-prisma.repository.ts", import.meta.url), "utf8");
  const method = source.slice(source.indexOf("async createChargeWithItem"), source.indexOf("private async insertEntryChargeItemLocked"));
  assert.ok(method.indexOf("this.lockProcess") >= 0);
  assert.ok(method.indexOf("this.lockProcess") < method.indexOf("this.insertChargeWithItemUnderLock"));
  assert.equal(method.includes("this.listCharges"), false, "a porta pública não lê a base antes da trava");
  const underLock = source.slice(source.indexOf("private async insertChargeWithItemUnderLock"), source.indexOf("async settleProcess"));
  assert.ok(underLock.indexOf("this.listCharges") < underLock.indexOf("applyItemTerms"));
});

test("T-F6-06 porta Prisma grava o snapshot devolvido pelo motor, sem null fabricado", () => {
  const source = readFileSync(new URL("../src/modules/charging/charge-prisma.repository.ts", import.meta.url), "utf8");
  assert.match(source, /cap_base_quantity:\s*terms\.capBaseQuantity/);
});
