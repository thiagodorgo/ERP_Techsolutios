import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import { createMemoryImpoundService, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import { ImpoundError, type ImpoundActorContext } from "../src/modules/impound/impound.types.js";
import {
  getMemoryVehicleTypeRepositoryForTests,
  resetVehicleTypeRuntimeForTests,
} from "../src/modules/vehicle-types/vehicle-types.service.js";
import { memoryVehicleTypeId } from "./helpers/tipo-de-veiculo.js";

function actor(tenantId = randomUUID()): ImpoundActorContext {
  return {
    tenantId,
    userId: randomUUID(),
    roles: ["manager"],
    permissions: ["impound:read", "impound:create", "impound:update", "impound:transition", "impound:correct_entry_date"],
  };
}

function setup() {
  resetImpoundRuntimeForTests();
  resetVehicleTypeRuntimeForTests();
  return createMemoryImpoundService();
}

// B-LEG-M12-12C (A18/T-U33) — o servidor passou a exigir que o tipo informado exista NA organização (404 senão).
// O teste semeia os tipos que usa; as asserções do M01-03 não mudam.
async function seedVehicleType(tenantId: string): Promise<string> {
  const created = await getMemoryVehicleTypeRepositoryForTests().create({ tenantId, name: `Tipo ${randomUUID().slice(0, 6)}`, category: "CAR" });
  return created.id;
}

// B-LEG-M12-12 — mínimo da entrada manual (RN-PP-016) exigido pelo servidor; as regras do M01-03 abaixo
// são exercitadas com a entrada completa.
const MINIMUM_ENTRY = {
  vehicle_brand: "Fiat",
  owner_name: "Proprietario de teste",
  vehicle_model: "Uno",
  vehicle_color: "Prata",
  removal_document_number: "REM-2026-0001",
  yard_id: randomUUID(),
};

test("B-LEG-M01-03: placa, chassi e RENAVAM usam uma chave canônica na entrada e busca", async () => {
  const service = setup();
  const a = actor();
  const created = await service.create(a, {
    vehicle_type_id: memoryVehicleTypeId(a.tenantId), ...MINIMUM_ENTRY,
    profile_id: randomUUID(),
    origin_authority: "Autoridade Municipal",
    vehicle_plate: "ABC-1D23",
    vehicle_chassis: "9bw zz z37 4vt 004251",
    vehicle_renavam: "001.234.567-89",
  });

  assert.equal(created.vehiclePlate, "ABC1D23");
  assert.equal(created.vehicleChassis, "9BWZZZ374VT004251");
  assert.equal(created.vehicleRenavam, "00123456789");
  assert.equal((await service.list(a, { plate: "abc-1d23" })).items[0]?.id, created.id);
  assert.equal((await service.list(a, { search: "ABC-1D23" })).items[0]?.id, created.id);
});

test("B-LEG-M01-03: entrada grava proprietário, endereço editável e motorista", async () => {
  const service = setup();
  const a = actor();
  const created = await service.create(a, {
    vehicle_type_id: memoryVehicleTypeId(a.tenantId), ...MINIMUM_ENTRY,
    profile_id: randomUUID(), origin_authority: "Órgão A", vehicle_plate: "ABC1D23",
    driver_name: "Motorista de teste", owner_name: "Proprietário de teste", owner_postal_code: "01001-000",
    owner_street: "Praça da Sé", owner_number: "100", owner_complement: "Sala 1", owner_neighborhood: "Sé",
    owner_city: "São Paulo", owner_state: "sp", owner_ibge: "3550308",
  });
  assert.equal(created.driverName, "Motorista de teste");
  assert.equal(created.ownerName, "Proprietário de teste");
  assert.equal(created.ownerPostalCode, "01001000");
  assert.equal(created.ownerStreet, "Praça da Sé");
  assert.equal(created.ownerState, "SP");
  assert.equal(created.ownerIbge, "3550308");
});

test("B-LEG-M01-03: data fora do prazo exige concessão diária por aprovador distinto", async () => {
  const service = setup();
  const requester = actor();
  const approver: ImpoundActorContext = { ...actor(requester.tenantId), permissions: ["late_entry:grant"] };
  const created = await service.create(requester, { vehicle_type_id: memoryVehicleTypeId(requester.tenantId), ...MINIMUM_ENTRY, profile_id: randomUUID(), origin_authority: "Órgão A", vehicle_plate: "ABC1D23" });
  await service.transition(requester, created.id, { to: "RECEPTION" });
  await assert.rejects(
    () => service.update({ ...requester, permissions: ["impound:update"] }, created.id, { entered_at: "2020-01-02", entry_date_reason: "Correção documental" }),
    (error: unknown) => error instanceof ImpoundError && error.reason === "correct_entry_date_forbidden",
  );
  await assert.rejects(
    () => service.grantLateEntry({ ...approver, permissions: [] }, { requester_user_id: requester.userId, reason: "Documento recebido após conferência" }),
    (error: unknown) => error instanceof ImpoundError && error.reason === "late_entry_grant_forbidden",
  );
  await assert.rejects(
    () => service.update(requester, created.id, { entered_at: "2020-01-02", entry_date_reason: "Correção documental" }),
    (error: unknown) => error instanceof ImpoundError && error.reason === "late_entry_grant_required",
  );
  await service.grantLateEntry(approver, { requester_user_id: requester.userId, reason: "Documento recebido após conferência" });
  const otherTenantRequester: ImpoundActorContext = { ...actor(), userId: requester.userId };
  const otherProcess = await service.create(otherTenantRequester, { vehicle_type_id: memoryVehicleTypeId(otherTenantRequester.tenantId), ...MINIMUM_ENTRY, profile_id: randomUUID(), origin_authority: "Órgão B", vehicle_plate: "DEF2E34" });
  await service.transition(otherTenantRequester, otherProcess.id, { to: "RECEPTION" });
  await assert.rejects(
    () => service.update(otherTenantRequester, otherProcess.id, { entered_at: "2020-01-02", entry_date_reason: "Correção alheia" }),
    (error: unknown) => error instanceof ImpoundError && error.reason === "late_entry_grant_required",
  );
  const updated = await service.update(requester, created.id, { entered_at: "2020-01-02", entry_date_reason: "Correção documental" });
  assert.equal(updated.enteredAt?.getUTCFullYear(), 2020);
  const adjustment = (await service.listEvents(requester, created.id)).at(-1)!;
  assert.equal((adjustment.payload as Record<string, unknown>).reason, "entry_date_corrected");
  assert.equal((adjustment.payload as Record<string, unknown>).correctionReason, "Correção documental");
  assert.equal(typeof (adjustment.payload as Record<string, unknown>).lateEntryGrantId, "string");
  await assert.rejects(
    () => service.grantLateEntry({ ...requester, permissions: ["late_entry:grant"] }, { requester_user_id: requester.userId, reason: "Autoaprovação" }),
    (error: unknown) => error instanceof ImpoundError && error.reason === "late_entry_self_approval",
  );
});

test("B-LEG-M01-03: conclusão do app leva chassi, RENAVAM, documento e motorista e é idempotente por OS", async () => {
  const service = setup();
  const tenantId = randomUUID();
  const serviceOrderId = randomUUID();
  const input = {
    tenantId, serviceOrderId, profileId: randomUUID(), originAuthority: "Solicitação de remoção",
    completedAt: new Date("2026-01-02T12:00:00.000Z"), vehiclePlate: "ABC-1D23", vehicleChassis: "9bw zz",
    vehicleRenavam: "001.234", removalDocumentNumber: "REM-42", driverName: "Motorista de teste",
  };
  const first = await service.openFromRemoval(input);
  const second = await service.openFromRemoval(input);
  assert.equal(first.opened, true);
  assert.equal(second.opened, false);
  const process = await service.get(actor(tenantId), first.processId!);
  assert.equal(process.vehiclePlate, "ABC1D23", "a placa vem normalizada e persistida na abertura pela OS");
  assert.equal(process.vehicleChassis, "9BWZZ");
  assert.equal(process.vehicleRenavam, "001234");
  assert.equal(process.removalDocumentNumber, "REM-42");
  assert.equal(process.driverName, "Motorista de teste");
  assert.equal(process.status, "IN_REMOVAL", "a conclusão da remoção abre o processo Em remoção (015)");
  assert.equal(process.enteredAt, undefined, "a data de entrada só nasce na confirmação de chegada (015)");
});

test("B-LEG-M01-03: tipo filtra por organização e documento de remoção participa da busca", async () => {
  const service = setup();
  const a = actor();
  const wantedType = await seedVehicleType(a.tenantId);
  const otherType = await seedVehicleType(a.tenantId);
  const wanted = await service.create(a, {
    vehicle_type_id: memoryVehicleTypeId(a.tenantId), ...MINIMUM_ENTRY,
    profile_id: randomUUID(), origin_authority: "Órgão A", vehicle_plate: "AAA1A11",
    vehicle_type_id: wantedType, removal_document_number: "REM-2026-0042",
  });
  await service.create(a, {
    vehicle_type_id: memoryVehicleTypeId(a.tenantId), ...MINIMUM_ENTRY,
    profile_id: randomUUID(), origin_authority: "Órgão A", vehicle_plate: "BBB2B22",
    vehicle_type_id: otherType, removal_document_number: "REM-2026-0099",
  });

  assert.deepEqual((await service.list(a, { vehicle_type_id: wantedType })).items.map((item) => item.id), [wanted.id]);
  assert.deepEqual((await service.list(a, { search: "2026-0042" })).items.map((item) => item.id), [wanted.id]);
  assert.equal((await service.list(actor(), { vehicle_type_id: wantedType })).total, 0);
});

test("B-LEG-M01-03: somente processo confirmado aceita correção e grava autor/data na cadeia", async () => {
  const service = setup();
  const a = actor();
  const created = await service.create(a, {
    vehicle_type_id: memoryVehicleTypeId(a.tenantId), ...MINIMUM_ENTRY,
    profile_id: randomUUID(), origin_authority: "Órgão A", vehicle_plate: "ABC1D23", vehicle_color: "Azul",
  });
  await assert.rejects(
    () => service.update(a, created.id, { vehicle_color: "Prata" }),
    (error: unknown) => error instanceof ImpoundError && error.statusCode === 409 && error.reason === "process_not_confirmed",
  );

  await service.transition(a, created.id, { to: "RECEPTION" });
  const corrected = await service.update(a, created.id, { vehicle_color: "Prata" });
  assert.equal(corrected.vehicleColor, "Prata");
  assert.equal(corrected.status, "RECEPTION", "a correção não altera o estado");
  assert.equal(corrected.updatedBy, a.userId);

  const events = await service.listEvents(a, created.id);
  const adjustment = events.at(-1)!;
  assert.equal(adjustment.type, "ADJUSTMENT");
  assert.equal(adjustment.actorId, a.userId);
  assert.deepEqual(adjustment.payload, { fields: ["vehicleColor"], reason: "metadata_corrected" });
  assert.ok(adjustment.occurredAt instanceof Date);
  assert.equal((await service.verify(a, created.id)).valid, true);
});

test("B-LEG-M01-03: PATCH permanece sob impound:update (papel somente leitura recebe 403)", async () => {
  const { app } = await import("../src/app.js");
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  try {
    const port = (server.address() as AddressInfo).port;
    const response = await fetch(`http://127.0.0.1:${port}/api/v1/impound-processes/${randomUUID()}`, {
      method: "PATCH",
      headers: {
        "content-type": "application/json",
        "x-user-id": randomUUID(),
        "x-tenant-id": randomUUID(),
        "x-role": "viewer",
      },
      body: JSON.stringify({ vehicle_color: "Prata" }),
    });
    assert.equal(response.status, 403);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test("B-LEG-M01-03 (A5): busca por chassi e RENAVAM formatados acha pela chave canônica", async () => {
  const service = setup();
  const a = actor();
  await service.create(a, { vehicle_type_id: memoryVehicleTypeId(a.tenantId), ...MINIMUM_ENTRY, profile_id: randomUUID(), origin_authority: "Órgão A", vehicle_plate: "ABC1D23", vehicle_chassis: "9bw zz z37 4vt 004251", vehicle_renavam: "001.234.567-89" });
  assert.equal((await service.list(a, { search: "9bw zz z37 4vt 004251" })).total, 1);
  assert.equal((await service.list(a, { search: "001.234.567-89" })).total, 1);
  assert.equal((await service.list(a, { search: "9BWZZZ374VT004251" })).total, 1);
});

test("B-LEG-M01-03 (A6): escopo de concessão inválido é recusado com 400", async () => {
  const service = setup();
  const approver: ImpoundActorContext = { ...actor(), permissions: ["late_entry:grant"] };
  await assert.rejects(
    () => service.grantLateEntry(approver, { requester_user_id: randomUUID(), scope: "financial_title", reason: "Teste escopo" }),
    (error: unknown) => error instanceof ImpoundError && error.statusCode === 400 && error.reason === "late_entry_scope_invalid",
  );
});

test("B-LEG-M01-03 (SEG-1): reemissão no mesmo dia preserva aprovador e motivo originais no Prisma", async () => {
  const { PrismaImpoundRepository } = await import("../src/modules/impound/impound-prisma.repository.js");
  let stored: Record<string, unknown> | undefined;
  const fake = {
    impoundLateEntryGrant: {
      upsert: async ({ create, update }: { create: Record<string, unknown>; update: Record<string, unknown> }) => {
        if (stored) {
          stored = { ...stored, ...update }; // espelha o upsert do Prisma: update sobrescreve a linha existente
          return stored;
        }
        stored = { ...create, id: "grant-1", created_at: new Date() };
        return stored;
      },
    },
  };
  const repo = new PrismaImpoundRepository(fake as never);
  const first = await repo.createLateEntryGrant({ tenantId: "T", requesterUserId: "R", approverUserId: "approver-a", scope: "impound_entry", reason: "Motivo A", validOn: "2026-12-01" });
  const second = await repo.createLateEntryGrant({ tenantId: "T", requesterUserId: "R", approverUserId: "approver-b", scope: "impound_entry", reason: "Motivo B", validOn: "2026-12-01" });
  assert.equal(first.id, second.id);
  assert.equal(second.approverUserId, "approver-a");
  assert.equal(second.reason, "Motivo A");
});
