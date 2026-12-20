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

// A0-TESTE (fix983c-claude-0405, reconferência conf983b-cx8-0350): o portão `charging:read` é o que impede o
// ator sem a permissão de ver `authorName`. Este teste chama a ROTA REAL (createApp, modo memória) com e sem
// `charging:read` — as outras permissões da rota presentes — nas duas leituras que devolvem `authorName`
// (GET …/charges e GET …/charges/statement). Retirar o `requirePermission(CHARGING_PERMISSIONS.read)` de uma
// delas deixa este teste VERMELHO (sem a permissão: 200 com o nome, em vez de 403 sem o nome).
test("A0-F6 rota real: sem charging:read → 403 sem authorName; com charging:read → 200 com authorName", async () => {
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  process.env.LOG_LEVEL = "silent";
  const [{ createApp }, chargeService, { CoreSaasRegistry }, { MemoryCoreSaasAdapter }, { InMemoryCoreSaasStore }, impoundService] =
    await Promise.all([
      import("../src/app.js"),
      import("../src/modules/charging/charge.service.js"),
      import("../src/modules/core-saas/services/core-saas.service.js"),
      import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
      import("../src/modules/core-saas/store/core-saas.store.js"),
      import("../src/modules/impound/impound.service.js"),
    ]);
  impoundService.resetImpoundRuntimeForTests();
  chargeService.resetChargeRuntimeForTests();
  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenantId = core.createTenant({ name: "Organização A0", modules: ["dashboard"] })!.id;
  const author = core.createUser({ tenantId, name: "Operador do pátio A0", email: `a0-${randomUUID().slice(0, 8)}@example.com`, roles: ["manager"] });
  const processRow = await impoundService.getMemoryImpoundRepositoryForTests().openFromRemovalAtomic({
    tenantId, serviceOrderId: randomUUID(), profileId: randomUUID(), originAuthority: "Autoridade",
    unidentifiedReason: "Aguardando vistoria", completedAt: new Date(), actorId: undefined,
  });
  await chargeService.createChargeServiceWithResolver(async () => undefined).createManual(
    { tenantId, userId: author.id, roles: ["manager"], permissions: ["charging:create"] },
    processRow.id,
    { kind: "ADDITIONAL", unitAmount: "12.00" },
  );
  const server = createApp(new MemoryCoreSaasAdapter(core)).listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${(server.address() as import("node:net").AddressInfo).port}`;
  const get = async (suffix: string, permissions: readonly string[]) => {
    const response = await fetch(`${base}/api/v1/impound-processes/${processRow.id}/charges${suffix}`, {
      headers: { "x-tenant-id": tenantId, "x-user-id": randomUUID(), "x-role": "tenant_admin", "x-permissions": permissions.join(",") },
    });
    const text = await response.text();
    return { status: response.status, text, body: text ? (JSON.parse(text) as any) : {} };
  };
  try {
    for (const suffix of ["", "/statement"]) {
      const denied = await get(suffix, ["charging:create", "charging:settle", "screen:impound_charges"]);
      assert.equal(denied.status, 403, `GET …/charges${suffix} sem charging:read: ${denied.text}`);
      assert.equal(denied.body.error?.reason, "permission_required");
      assert.equal(denied.text.includes("authorName"), false, `GET …/charges${suffix} sem charging:read não traz authorName`);
      assert.equal(denied.text.includes("Operador do pátio A0"), false);
      assert.equal(denied.text.includes(author.id), false);

      const allowed = await get(suffix, ["charging:read", "screen:impound_charges"]);
      assert.equal(allowed.status, 200, `GET …/charges${suffix} com charging:read: ${allowed.text}`);
      const rows: Array<Record<string, unknown>> = suffix === "" ? allowed.body.items : allowed.body.lines;
      assert.ok(Array.isArray(rows) && rows.length === 1, allowed.text);
      assert.equal(rows[0]?.authorName, "Operador do pátio A0");
      assert.equal(allowed.text.includes(author.id), false, "o UUID do autor nunca sai");
    }
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    chargeService.resetChargeRuntimeForTests();
    impoundService.resetImpoundRuntimeForTests();
  }
});
