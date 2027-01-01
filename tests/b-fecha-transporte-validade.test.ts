import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { afterEach } from "node:test";

import { signAccessToken } from "../src/modules/auth/index.js";
import { CoreSaasRegistry } from "../src/modules/core-saas/services/core-saas.service.js";
import { MemoryCoreSaasAdapter } from "../src/modules/core-saas/services/memory-core-saas.adapter.js";
import { InMemoryCoreSaasStore } from "../src/modules/core-saas/store/core-saas.store.js";
import { providerVehicleUpdateAuditAction } from "../src/modules/provider-vehicles/provider-vehicle.controller.js";
import { toProviderVehicleDto, toProviderVehicleListDto } from "../src/modules/provider-vehicles/provider-vehicle.dto.js";
import { InMemoryProviderVehicleRepository } from "../src/modules/provider-vehicles/provider-vehicle.repository.js";
import { ProviderVehicleService, resetDefaultProviderVehicleService } from "../src/modules/provider-vehicles/provider-vehicle.service.js";
import {
  ProviderVehicleError,
  authorizationStatusOf,
  type ProviderVehicle,
  type ProviderVehicleActorContext,
} from "../src/modules/provider-vehicles/provider-vehicle.types.js";
import { getMemorySupplierRepositoryForTests } from "../src/modules/suppliers/supplier.service.js";

process.env.LOG_LEVEL = "silent";
process.env.JWT_SECRET = "dev-only-change-me";
process.env.JWT_EXPIRES_IN = "15m";

const { createApp } = await import("../src/app.js");

// B-FECHA-TRANSPORTE · F3a — validade do reboque como DIA no fuso de negócio, renovação por 7 dias e retirada da
// autorização. Relógio injetado; nenhuma asserção depende da hora em que o teste roda (exceto as de rota, que
// usam datas muito distantes).

const TZ = "-03:00";
let clock = new Date(`2026-12-27T22:00:00${TZ}`);

// Cadastros 2412: o cadastro de reboque exige prestador + pátio + validade. O pátio precisa existir no
// repositório de memória (mesmo singleton que o InMemoryProviderVehicleRepository consulta); o prestador
// pode ser só um id UUID (o repositório de memória não valida a existência, e o filtro do pai é
// ORGANIZATION). Cada organização recebe um pátio sintético uma única vez.
const seededYards = new Map<string, string>();

async function ensureYard(tenantId: string): Promise<string> {
  let yardId = seededYards.get(tenantId);
  if (!yardId) {
    const { getMemoryYardRepositoryForTests } = await import("../src/modules/yard/yard.service.js");
    const yard = await getMemoryYardRepositoryForTests().createYard({
      tenantId,
      branchId: randomUUID(),
      name: `Pátio ${tenantId.slice(0, 6)}`,
      address: "Endereço sintético",
    });
    yardId = yard.id;
    seededYards.set(tenantId, yardId);
  }
  return yardId;
}

type TestActor = ProviderVehicleActorContext & { readonly yardId: string; readonly supplierId: string };

async function actor(tenantId = randomUUID()): Promise<TestActor> {
  const userId = randomUUID();
  getMemorySupplierRepositoryForTests().accessDirectory.grant(tenantId, userId, { type: "ORGANIZATION", resourceId: null });
  return {
    tenantId,
    userId,
    yardId: await ensureYard(tenantId),
    supplierId: randomUUID(),
    roles: ["manager"],
    permissions: ["provider_vehicles:read", "provider_vehicles:create", "provider_vehicles:update"],
  };
}

function world() {
  const repository = new InMemoryProviderVehicleRepository();
  const service = new ProviderVehicleService(repository, () => clock);
  return { repository, service };
}

let plateSeq = 0;
function plate(): string {
  plateSeq += 1;
  return `TFT${String(plateSeq).padStart(4, "0")}`;
}

function isErr(statusCode: number, reason: string) {
  return (error: unknown) => error instanceof ProviderVehicleError && error.statusCode === statusCode && error.reason === reason;
}

afterEach(() => {
  clock = new Date(`2026-12-27T22:00:00${TZ}`);
  resetDefaultProviderVehicleService();
});

// ===========================================================================
// T-05 — situação e filtro da validade, no fuso de negócio
// ===========================================================================

test("T-05 · CA-05: situação e filtro da validade no fuso de negócio", async () => {
  const { repository, service } = world();
  const ctx = await actor();

  // 28/12 digitado na tela
  const typed = await service.create(ctx, { plate: plate(), kind: "RAMPA", supplier_id: ctx.supplierId, yard_id: ctx.yardId, authorizedUntil: "2026-12-28" });
  // O servidor grava o FIM do dia de negócio: 28/12 23:59:59.999 em São Paulo.
  assert.equal(typed.authorizedUntil?.toISOString(), "2026-12-29T02:59:59.999Z");

  // 28/12 como já está no banco, vindo da tela antiga ou da carga do velho: meia-noite UTC.
  const legacyMidnight = await repository.create({
    tenantId: ctx.tenantId,
    actorUserId: ctx.userId,
    plate: plate(),
    kind: "RAMPA",
    supplierId: ctx.supplierId,
    yardId: ctx.yardId,
    authorizedUntil: new Date("2026-12-28T00:00:00.000Z"),
  });
  // 28/12 já no fim do dia
  const endOfDay = await repository.create({
    tenantId: ctx.tenantId,
    actorUserId: ctx.userId,
    plate: plate(),
    kind: "RAMPA",
    supplierId: ctx.supplierId,
    yardId: ctx.yardId,
    authorizedUntil: new Date("2026-12-29T02:59:59.999Z"),
  });

  const rows: ProviderVehicle[] = [typed, legacyMidnight, endOfDay];
  const statusAt = (instant: string) => rows.map((row) => authorizationStatusOf(row.authorizedUntil, new Date(instant)));

  // 22:00 de 27/12 em São Paulo: o dia 28/12 está a 1 dia de hoje.
  assert.deepEqual(statusAt(`2026-12-27T22:00:00${TZ}`), ["EXPIRING", "EXPIRING", "EXPIRING"]);
  // 23:59 de 28/12: ainda é o dia da validade, e o reboque segue autorizado. A meia-noite UTC não vence às 21:00 da véspera.
  assert.deepEqual(statusAt(`2026-12-28T20:59:00${TZ}`), ["EXPIRING", "EXPIRING", "EXPIRING"], "21:00 de 28/12 (a hora em que a data em meia-noite UTC já 'passou')");
  assert.deepEqual(statusAt(`2026-12-28T23:59:00${TZ}`), ["EXPIRING", "EXPIRING", "EXPIRING"]);
  // 00:00 de 29/12: vencido.
  assert.deepEqual(statusAt(`2026-12-29T00:00:00${TZ}`), ["EXPIRED", "EXPIRED", "EXPIRED"]);

  // Texto público: fim do dia com o fuso, e os 10 primeiros caracteres são o dia — também para a data em meia-noite UTC.
  for (const row of rows) {
    assert.equal(toProviderVehicleDto(row, clock).authorizedUntil, "2026-12-28T23:59:59.999-03:00");
  }

  // Devolver ao PATCH os 10 primeiros caracteres não muda o dia (nem empurra a validade).
  const dto = toProviderVehicleDto(typed, clock);
  const again = await service.update(ctx, typed.id, { authorizedUntil: String(dto.authorizedUntil).slice(0, 10) });
  assert.equal(again.authorizedUntil?.toISOString(), "2026-12-29T02:59:59.999Z");
  const legacyAgain = await service.update(ctx, legacyMidnight.id, { authorizedUntil: String(toProviderVehicleDto(legacyMidnight, clock).authorizedUntil).slice(0, 10) });
  assert.equal(legacyAgain.authorizedUntil?.toISOString(), "2026-12-29T02:59:59.999Z");
  // E devolver o texto inteiro também.
  const full = await service.update(ctx, endOfDay.id, { authorizedUntil: dto.authorizedUntil });
  assert.equal(full.authorizedUntil?.toISOString(), "2026-12-29T02:59:59.999Z");

  // Data com hora é recusada sem criar reboque.
  const before = (await service.list(ctx, { limit: "100" })).items.length;
  await assert.rejects(() => service.create(ctx, { plate: plate(), kind: "RAMPA", supplier_id: ctx.supplierId, yard_id: ctx.yardId, authorizedUntil: "2026-12-30T05:00:00-03:00" }), isErr(400, "invalid_date"));
  assert.equal((await service.list(ctx, { limit: "100" })).items.length, before);
  const dayOnly = await service.create(ctx, { plate: plate(), kind: "RAMPA", supplier_id: ctx.supplierId, yard_id: ctx.yardId, authorizedUntil: "2026-12-30" });
  assert.equal(dayOnly.authorizedUntil?.toISOString(), "2026-12-31T02:59:59.999Z");

  // Data impossível: 400 invalid_date, no cadastro e na edição.
  await assert.rejects(() => service.create(ctx, { plate: plate(), kind: "RAMPA", supplier_id: ctx.supplierId, yard_id: ctx.yardId, authorizedUntil: "2026-02-30" }), isErr(400, "invalid_date"));
  await assert.rejects(() => service.update(ctx, typed.id, { authorizedUntil: "2026-02-30" }), isErr(400, "invalid_date"));
  await assert.rejects(() => service.update(ctx, typed.id, { authorizedUntil: "não é data" }), isErr(400, "invalid_date"));
});

test("T-05 · CA-05: função e filtro concordam em toda combinação de data e relógio", async () => {
  const { repository, service } = world();
  const ctx = await actor();
  const days = ["2026-12-25", "2026-12-26", "2026-12-27", "2026-12-28", "2026-12-29", "2026-12-30", "2027-01-05"];
  for (const day of days) {
    await repository.create({ tenantId: ctx.tenantId, actorUserId: ctx.userId, plate: plate(), kind: "RAMPA", supplierId: ctx.supplierId, yardId: ctx.yardId, authorizedUntil: new Date(`${day}T00:00:00.000Z`) });
    await repository.create({ tenantId: ctx.tenantId, actorUserId: ctx.userId, plate: plate(), kind: "RAMPA", supplierId: ctx.supplierId, yardId: ctx.yardId, authorizedUntil: new Date(`${day}T23:59:59.999${TZ}`) });
  }
  await repository.create({ tenantId: ctx.tenantId, actorUserId: ctx.userId, plate: plate(), kind: "RAMPA", supplierId: ctx.supplierId, yardId: ctx.yardId });

  const instants = [
    `2026-12-27T00:00:00${TZ}`,
    `2026-12-27T21:00:00${TZ}`,
    `2026-12-27T23:59:59${TZ}`,
    `2026-12-28T00:00:00${TZ}`,
    `2026-12-29T12:00:00${TZ}`,
  ];
  for (const instant of instants) {
    clock = new Date(instant);
    for (const filter of ["valid", "expiring", "expired", "none"] as const) {
      const listed = await service.list(ctx, { authorization: filter, limit: "100" });
      const all = await service.list(ctx, { limit: "100" });
      const expected = all.items.filter((row) => authorizationStatusOf(row.authorizedUntil, clock) === filter.toUpperCase());
      assert.deepEqual(
        listed.items.map((row) => row.id).sort(),
        expected.map((row) => row.id).sort(),
        `filtro ${filter} às ${instant}`,
      );
      assert.equal(listed.total, expected.length);
    }
  }

  // Valores fixos (27/12 22:00): vencido = antes de 27/12; vencendo = 27/12 a 29/12; vigente = 30/12 em diante.
  clock = new Date(`2026-12-27T22:00:00${TZ}`);
  const dayOf = (row: ProviderVehicle) => (row.authorizedUntil ? toProviderVehicleDto(row, clock).authorizedUntil?.slice(0, 10) : null);
  const expired = (await service.list(ctx, { authorization: "expired", limit: "100" })).items.map(dayOf);
  const expiring = (await service.list(ctx, { authorization: "expiring", limit: "100" })).items.map(dayOf);
  const valid = (await service.list(ctx, { authorization: "valid", limit: "100" })).items.map(dayOf);
  assert.deepEqual([...new Set(expired)].sort(), ["2026-12-25", "2026-12-26"]);
  assert.deepEqual([...new Set(expiring)].sort(), ["2026-12-27", "2026-12-28", "2026-12-29"]);
  assert.deepEqual([...new Set(valid)].sort(), ["2026-12-30", "2027-01-05"]);

  // Valor de filtro inválido.
  await assert.rejects(() => service.list(ctx, { authorization: "quase" }), isErr(400, "invalid_authorization_filter"));
  await assert.rejects(() => service.list(ctx, { authorization: ["valid", "none"] }), isErr(400, "invalid_authorization_filter"));
});

test("T-05 · CA-05: a lista e o detalhe trazem authorizedUntil e authorizationStatus", async () => {
  const { repository, service } = world();
  const ctx = await actor();
  const created = await service.create(ctx, { plate: plate(), kind: "RAMPA", supplier_id: ctx.supplierId, yard_id: ctx.yardId, authorizedUntil: "2026-12-28" });
  const none = await repository.create({ tenantId: ctx.tenantId, actorUserId: ctx.userId, plate: plate(), kind: "RAMPA", supplierId: ctx.supplierId, yardId: ctx.yardId });
  const list = toProviderVehicleListDto(await service.list(ctx, { limit: "100" }), clock);
  const byId = new Map(list.items.map((item) => [item.id, item]));
  assert.equal(byId.get(created.id)?.authorizedUntil, "2026-12-28T23:59:59.999-03:00");
  assert.equal(byId.get(created.id)?.authorizationStatus, "EXPIRING");
  assert.equal(byId.get(none.id)?.authorizedUntil, null);
  assert.equal(byId.get(none.id)?.authorizationStatus, "NONE");
  const detail = toProviderVehicleDto(await service.get(ctx, created.id), clock);
  assert.equal(detail.authorizationStatus, "EXPIRING");
});

// ===========================================================================
// T-06 — renovar por 7 dias
// ===========================================================================

test("T-06 · CA-06: renovar grava hoje + 7 no fim do dia e audita", async () => {
  const { service } = world();
  const ctx = await actor();
  const vehicle = await service.create(ctx, { plate: plate(), kind: "RAMPA", supplier_id: ctx.supplierId, yard_id: ctx.yardId, authorizedUntil: "2026-12-28" });

  // 22:00 de 27/12 em São Paulo: hoje é 27/12, então a validade vai a 03/01 (fim do dia de São Paulo).
  const renewed = await service.update(ctx, vehicle.id, { renewAuthorization: true });
  assert.equal(renewed.authorizedUntil?.toISOString(), "2027-01-04T02:59:59.999Z");
  assert.equal(toProviderVehicleDto(renewed, clock).authorizedUntil, "2027-01-03T23:59:59.999-03:00");
  assert.equal(authorizationStatusOf(renewed.authorizedUntil, clock), "VALID");

  // Depois da meia-noite de São Paulo (00:30 de 28/12 = 03:30Z), hoje é 28/12: nova renovação → 04/01.
  clock = new Date("2026-12-28T03:30:00.000Z");
  const second = await service.update(ctx, vehicle.id, { renewAuthorization: true });
  assert.equal(toProviderVehicleDto(second, clock).authorizedUntil, "2027-01-04T23:59:59.999-03:00");

  // Virada de mês e de ano; ano bissexto.
  clock = new Date(`2028-02-25T12:00:00${TZ}`);
  const leap = await service.create(ctx, { plate: plate(), kind: "RAMPA", supplier_id: ctx.supplierId, yard_id: ctx.yardId, authorizedUntil: "2028-02-26" });
  const leapRenewed = await service.update(ctx, leap.id, { renewAuthorization: true });
  assert.equal(toProviderVehicleDto(leapRenewed, clock).authorizedUntil, "2028-03-03T23:59:59.999-03:00");

  // Renovar um vencido também vale: sai de hoje + 7.
  clock = new Date(`2026-12-27T10:00:00${TZ}`);
  const expired = await service.create(ctx, { plate: plate(), kind: "RAMPA", supplier_id: ctx.supplierId, yard_id: ctx.yardId, authorizedUntil: "2026-12-01" });
  assert.equal(authorizationStatusOf(expired.authorizedUntil, clock), "EXPIRED");
  const revived = await service.update(ctx, expired.id, { renewAuthorization: true });
  assert.equal(toProviderVehicleDto(revived, clock).authorizedUntil, "2027-01-03T23:59:59.999-03:00");

  // A renovação não mexe em outros campos.
  assert.equal(revived.plate, expired.plate);
  assert.equal(revived.isActive, true);
});

test("T-06 · CA-06: a ação de auditoria da renovação é provider_vehicle.authorization_renewed", () => {
  assert.equal(providerVehicleUpdateAuditAction({ renewAuthorization: true }), "provider_vehicle.authorization_renewed");
  assert.equal(providerVehicleUpdateAuditAction({ renew_authorization: true }), "provider_vehicle.authorization_renewed");
  assert.equal(providerVehicleUpdateAuditAction({ renewAuthorization: false, plate: "ABC1D23" }), "provider_vehicle.updated");
  assert.equal(providerVehicleUpdateAuditAction({ isActive: false }), "provider_vehicle.deactivated");
  assert.equal(providerVehicleUpdateAuditAction({ is_active: false }), "provider_vehicle.deactivated");
  assert.equal(providerVehicleUpdateAuditAction({ plate: "ABC1D23" }), "provider_vehicle.updated");
});

// ===========================================================================
// T-07 — recusas da renovação e isolamento entre organizações
// ===========================================================================

test("T-07 · CA-07: recusas 422, 400, 403 e 404 de outra organização", async () => {
  const { repository, service } = world();
  const ctx = await actor();

  // Inativo → 422
  const inactive = await service.create(ctx, { plate: plate(), kind: "RAMPA", supplier_id: ctx.supplierId, yard_id: ctx.yardId, authorizedUntil: "2026-12-28", isActive: false });
  await assert.rejects(() => service.update(ctx, inactive.id, { renewAuthorization: true }), isErr(422, "renewal_vehicle_inactive"));

  // Sem validade → 422
  const none = await repository.create({ tenantId: ctx.tenantId, actorUserId: ctx.userId, plate: plate(), kind: "RAMPA", supplierId: ctx.supplierId, yardId: ctx.yardId });
  await assert.rejects(() => service.update(ctx, none.id, { renewAuthorization: true }), isErr(422, "renewal_without_authorization"));
  assert.equal((await service.get(ctx, none.id)).authorizedUntil, undefined);

  // Renovação que encurtaria → 422, e a data fica como estava. Hoje é 27/12; hoje + 7 = 03/01.
  const longer = await service.create(ctx, { plate: plate(), kind: "RAMPA", supplier_id: ctx.supplierId, yard_id: ctx.yardId, authorizedUntil: "2027-01-20" });
  await assert.rejects(() => service.update(ctx, longer.id, { renewAuthorization: true }), isErr(422, "renewal_not_due"));
  assert.equal((await service.get(ctx, longer.id)).authorizedUntil?.toISOString(), "2027-01-21T02:59:59.999Z");

  // Validade antiga em meia-noite UTC de hoje + 8 (04/01): por instante é MENOR que o fim do dia de 03/01 em São Paulo
  // (04/01 00:00Z < 04/01 02:59Z), e a renovação a encurtaria. Por dia: 04/01 > 03/01 → recusa.
  const midnightPlus8 = await repository.create({
    tenantId: ctx.tenantId,
    actorUserId: ctx.userId,
    plate: plate(),
    kind: "RAMPA",
    supplierId: ctx.supplierId,
    yardId: ctx.yardId,
    authorizedUntil: new Date("2027-01-04T00:00:00.000Z"),
  });
  await assert.rejects(() => service.update(ctx, midnightPlus8.id, { renewAuthorization: true }), isErr(422, "renewal_not_due"));
  assert.equal((await service.get(ctx, midnightPlus8.id)).authorizedUntil?.toISOString(), "2027-01-04T00:00:00.000Z");

  // No dia exato de hoje + 7 a renovação não encurta (e não é recusada): fica no mesmo dia.
  const exact = await service.create(ctx, { plate: plate(), kind: "RAMPA", supplier_id: ctx.supplierId, yard_id: ctx.yardId, authorizedUntil: "2027-01-03" });
  const exactRenewed = await service.update(ctx, exact.id, { renewAuthorization: true });
  assert.equal(toProviderVehicleDto(exactRenewed, clock).authorizedUntil, "2027-01-03T23:59:59.999-03:00");

  // Renovação junto com authorizedUntil → 400 (as duas grafias, e também com o valor nulo ou vazio)
  const target = await service.create(ctx, { plate: plate(), kind: "RAMPA", supplier_id: ctx.supplierId, yard_id: ctx.yardId, authorizedUntil: "2026-12-28" });
  for (const extra of [
    { authorizedUntil: "2026-12-30" },
    { authorized_until: "2026-12-30" },
    { authorizedUntil: null },
    { authorizedUntil: "" },
  ]) {
    await assert.rejects(() => service.update(ctx, target.id, { renewAuthorization: true, ...extra }), isErr(400, "renewal_conflicting_fields"));
  }
  assert.equal((await service.get(ctx, target.id)).authorizedUntil?.toISOString(), "2026-12-29T02:59:59.999Z");

  // renewAuthorization que não é booleano → 400
  await assert.rejects(() => service.update(ctx, target.id, { renewAuthorization: "talvez" }), isErr(400, "invalid_boolean"));

  // Reboque de outra organização → 404, e a data dele fica
  const other = await actor();
  await assert.rejects(() => service.update(other, target.id, { renewAuthorization: true }), isErr(404, "not_found"));
  assert.equal((await service.get(ctx, target.id)).authorizedUntil?.toISOString(), "2026-12-29T02:59:59.999Z");
});

test("T-07 · CA-07: sem provider_vehicles:update → 403, e a renovação pela rota grava", async (t) => {
  const registry = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenant = registry.createTenant({ name: "Organização de teste", modules: ["patios"] } as never);
  const manager = registry.createUser({ tenantId: tenant.id, name: "Supervisor", email: "sup-f3a@example.test", roles: ["legacy_yard_supervisor"] } as never);
  const reader = registry.createUser({ tenantId: tenant.id, name: "Consulta", email: "cons-f3a@example.test", roles: ["legacy_consultation"] } as never);
  const sign = (user: { id: string; email: string }, role: string) =>
    signAccessToken({ user_id: user.id, tenant_id: tenant.id, email: user.email, roles: [role] } as never);
  const managerToken = await sign(manager, "legacy_yard_supervisor");
  const readerToken = await sign(reader, "legacy_consultation");
  for (const user of [manager, reader]) {
    getMemorySupplierRepositoryForTests().accessDirectory.grant(tenant.id, user.id, { type: "ORGANIZATION", resourceId: null });
  }
  const yardId = await ensureYard(tenant.id);
  const supplierId = randomUUID();
  const server = createApp(new MemoryCoreSaasAdapter(registry)).listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  t.after(() => server.close());
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const base = `http://127.0.0.1:${address.port}/api/v1/provider-vehicles`;
  const headers = (token: string) => ({ authorization: `Bearer ${token}`, "content-type": "application/json", "x-screen-path": "/cadastros/reboques" });

  const created = await fetch(base, { method: "POST", headers: headers(managerToken), body: JSON.stringify({ plate: "RTE1A23", kind: "RAMPA", supplierId, yardId, authorizedUntil: "2099-01-01" }) });
  const createdBody = (await created.json()) as { data?: { id?: string; authorizationStatus?: string; authorizedUntil?: string } };
  assert.equal(created.status, 201, JSON.stringify(createdBody));
  assert.equal(createdBody.data?.authorizedUntil, "2099-01-01T23:59:59.999-03:00");
  assert.equal(createdBody.data?.authorizationStatus, "VALID");
  const id = createdBody.data?.id;

  const denied = await fetch(`${base}/${id}`, { method: "PATCH", headers: headers(readerToken), body: JSON.stringify({ renewAuthorization: true }) });
  assert.equal(denied.status, 403);

  const refused = await fetch(`${base}/${id}`, { method: "PATCH", headers: headers(managerToken), body: JSON.stringify({ renewAuthorization: true }) });
  const refusedBody = (await refused.json()) as { reason?: string; error?: { reason?: string } };
  assert.equal(refused.status, 422, JSON.stringify(refusedBody));
  assert.match(JSON.stringify(refusedBody), /renewal_not_due/);

  const filtered = await fetch(`${base}?authorization=valid`, { headers: headers(readerToken) });
  const filteredBody = (await filtered.json()) as { items?: Array<{ id: string; authorizationStatus: string }> };
  assert.equal(filtered.status, 200, JSON.stringify(filteredBody));
  assert.deepEqual(filteredBody.items?.map((item) => item.id), [id]);
  const bad = await fetch(`${base}?authorization=quase`, { headers: headers(readerToken) });
  assert.equal(bad.status, 400);
});

// ===========================================================================
// T-13 — sem data é "Sem autorização" (NONE)
// ===========================================================================

test("T-13 · CA-12: reboque sem data responde NONE e o filtro none traz só ele", async () => {
  const { repository, service } = world();
  const ctx = await actor();
  const valid = await service.create(ctx, { plate: plate(), kind: "RAMPA", supplier_id: ctx.supplierId, yard_id: ctx.yardId, authorizedUntil: "2027-03-01" });
  const expired = await service.create(ctx, { plate: plate(), kind: "RAMPA", supplier_id: ctx.supplierId, yard_id: ctx.yardId, authorizedUntil: "2026-12-01" });
  const none = await repository.create({ tenantId: ctx.tenantId, actorUserId: ctx.userId, plate: plate(), kind: "RAMPA", supplierId: ctx.supplierId, yardId: ctx.yardId });

  assert.equal(authorizationStatusOf(none.authorizedUntil, clock), "NONE");
  const dto = toProviderVehicleDto(none, clock);
  assert.equal(dto.authorizationStatus, "NONE");
  assert.equal(dto.authorizedUntil, null);

  const onlyNone = await service.list(ctx, { authorization: "none" });
  assert.deepEqual(onlyNone.items.map((row) => row.id), [none.id]);
  assert.equal(onlyNone.total, 1);
  assert.ok(!(await service.list(ctx, { authorization: "valid" })).items.some((row) => row.id === none.id), "sem data não é vigente");
  assert.ok(!(await service.list(ctx, { authorization: "expiring" })).items.some((row) => row.id === none.id));
  assert.ok(!(await service.list(ctx, { authorization: "expired" })).items.some((row) => row.id === none.id));
  assert.deepEqual((await service.list(ctx, { authorization: "valid" })).items.map((row) => row.id), [valid.id]);
  assert.deepEqual((await service.list(ctx, { authorization: "expired" })).items.map((row) => row.id), [expired.id]);

  // Renovar o NONE: a primeira autorização exige informar a data.
  await assert.rejects(() => service.update(ctx, none.id, { renewAuthorization: true }), isErr(422, "renewal_without_authorization"));
});

// ===========================================================================
// T-17 (memória) — apagar a data tira a autorização; campo ausente não mexe
// ===========================================================================

test("T-17 · CA-15: apagar a data tira a autorização e campo ausente não mexe", async () => {
  const { service } = world();
  const ctx = await actor();
  const vehicle = await service.create(ctx, { plate: plate(), kind: "RAMPA", supplier_id: ctx.supplierId, yard_id: ctx.yardId, authorizedUntil: "2027-03-01" });
  const before = vehicle.authorizedUntil?.toISOString();
  assert.ok(before);

  // Ausente: não mexe na validade.
  const other = await service.update(ctx, vehicle.id, { isActive: true });
  assert.equal(other.authorizedUntil?.toISOString(), before);

  // Outro tipo: 400 e a data fica.
  for (const bad of [0, 12345, false, true, {}, [], ["2027-03-01"]]) {
    await assert.rejects(() => service.update(ctx, vehicle.id, { authorizedUntil: bad }), isErr(400, "invalid_date"), `valor ${JSON.stringify(bad)}`);
    await assert.rejects(() => service.update(ctx, vehicle.id, { authorized_until: bad }), isErr(400, "invalid_date"), `valor ${JSON.stringify(bad)} (snake)`);
  }
  assert.equal((await service.get(ctx, vehicle.id)).authorizedUntil?.toISOString(), before);

  // null, vazio e só espaços tiram a autorização (as duas grafias).
  for (const blank of [null, "", "   "]) {
    const fresh = await service.create(ctx, { plate: plate(), kind: "RAMPA", supplier_id: ctx.supplierId, yard_id: ctx.yardId, authorizedUntil: "2027-03-01" });
    const cleared = await service.update(ctx, fresh.id, { authorizedUntil: blank });
    assert.equal(cleared.authorizedUntil, undefined, `valor ${JSON.stringify(blank)}`);
    assert.equal(authorizationStatusOf((await service.get(ctx, fresh.id)).authorizedUntil, clock), "NONE");
    assert.equal(toProviderVehicleDto(await service.get(ctx, fresh.id), clock).authorizedUntil, null);
    assert.ok((await service.list(ctx, { authorization: "none", limit: "100" })).items.some((row) => row.id === fresh.id));
    const fresh2 = await service.create(ctx, { plate: plate(), kind: "RAMPA", supplier_id: ctx.supplierId, yard_id: ctx.yardId, authorizedUntil: "2027-03-01" });
    const cleared2 = await service.update(ctx, fresh2.id, { authorized_until: blank });
    assert.equal(cleared2.authorizedUntil, undefined, `valor ${JSON.stringify(blank)} (snake)`);
  }

  // As duas grafias juntas: vale a de snake_case (a que o servidor já lia primeiro).
  const both = await service.create(ctx, { plate: plate(), kind: "RAMPA", supplier_id: ctx.supplierId, yard_id: ctx.yardId, authorizedUntil: "2027-03-01" });
  const bothCleared = await service.update(ctx, both.id, { authorized_until: null, authorizedUntil: "2027-04-01" });
  assert.equal(bothCleared.authorizedUntil, undefined);

  // A data volta quando informada de novo.
  const back = await service.update(ctx, both.id, { authorizedUntil: "2027-04-01" });
  assert.equal(toProviderVehicleDto(back, clock).authorizedUntil, "2027-04-01T23:59:59.999-03:00");

  // Renovar com o campo presente, mesmo nulo → 400 renewal_conflicting_fields (e a data fica).
  await assert.rejects(() => service.update(ctx, both.id, { renewAuthorization: true, authorizedUntil: null }), isErr(400, "renewal_conflicting_fields"));
  assert.equal(toProviderVehicleDto(await service.get(ctx, both.id), clock).authorizedUntil, "2027-04-01T23:59:59.999-03:00");

  // Reboque de outra organização → 404, e a data dele fica.
  const foreign = await actor();
  await assert.rejects(() => service.update(foreign, vehicle.id, { authorizedUntil: null }), isErr(404, "not_found"));
  assert.equal((await service.get(ctx, vehicle.id)).authorizedUntil?.toISOString(), before);
});

test("T-17 · CA-15: apagar a data pela rota tira a autorização; sem permissão → 403; outra organização → 404", async (t) => {
  const registry = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenant = registry.createTenant({ name: "Organização A", modules: ["patios"] } as never);
  const foreignTenant = registry.createTenant({ name: "Organização B", modules: ["patios"] } as never);
  const manager = registry.createUser({ tenantId: tenant.id, name: "Supervisor", email: "sup2-f3a@example.test", roles: ["legacy_yard_supervisor"] } as never);
  const reader = registry.createUser({ tenantId: tenant.id, name: "Consulta", email: "cons2-f3a@example.test", roles: ["legacy_consultation"] } as never);
  const foreignManager = registry.createUser({ tenantId: foreignTenant.id, name: "Supervisor B", email: "supb-f3a@example.test", roles: ["legacy_yard_supervisor"] } as never);
  const tokenOf = (user: { id: string; email: string }, tenantId: string, role: string) =>
    signAccessToken({ user_id: user.id, tenant_id: tenantId, email: user.email, roles: [role] } as never);
  const managerToken = await tokenOf(manager, tenant.id, "legacy_yard_supervisor");
  const readerToken = await tokenOf(reader, tenant.id, "legacy_consultation");
  const foreignToken = await tokenOf(foreignManager, foreignTenant.id, "legacy_yard_supervisor");
  for (const [user, tenantId] of [[manager, tenant.id], [reader, tenant.id], [foreignManager, foreignTenant.id]] as const) {
    getMemorySupplierRepositoryForTests().accessDirectory.grant(tenantId, user.id, { type: "ORGANIZATION", resourceId: null });
  }
  const yardId = await ensureYard(tenant.id);
  const supplierId = randomUUID();
  const server = createApp(new MemoryCoreSaasAdapter(registry)).listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  t.after(() => server.close());
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const base = `http://127.0.0.1:${address.port}/api/v1/provider-vehicles`;
  const headers = (token: string) => ({ authorization: `Bearer ${token}`, "content-type": "application/json", "x-screen-path": "/cadastros/reboques" });
  const patch = (token: string, id: string, body: unknown) => fetch(`${base}/${id}`, { method: "PATCH", headers: headers(token), body: JSON.stringify(body) });
  const read = async (token: string, id: string) => ((await (await fetch(`${base}/${id}`, { headers: headers(token) })).json()) as { data: { authorizedUntil: string | null; authorizationStatus: string } }).data;

  const created = await fetch(base, { method: "POST", headers: headers(managerToken), body: JSON.stringify({ plate: "CLR1A23", kind: "RAMPA", supplierId, yardId, authorizedUntil: "2099-01-01" }) });
  const id = ((await created.json()) as { data: { id: string } }).data.id;
  assert.equal((await read(managerToken, id)).authorizationStatus, "VALID");

  // Ausente não mexe; outro tipo → 400; a data fica.
  assert.equal((await patch(managerToken, id, { isActive: true })).status, 200);
  assert.equal((await read(managerToken, id)).authorizationStatus, "VALID");
  const lixo = await patch(managerToken, id, { authorizedUntil: 0 });
  assert.equal(lixo.status, 400);
  assert.equal((await read(managerToken, id)).authorizedUntil, "2099-01-01T23:59:59.999-03:00");

  // Sem permissão de alterar → 403; outra organização → 404. A data fica.
  assert.equal((await patch(readerToken, id, { authorizedUntil: null })).status, 403);
  assert.equal((await patch(foreignToken, id, { authorizedUntil: null })).status, 404);
  assert.equal((await read(managerToken, id)).authorizedUntil, "2099-01-01T23:59:59.999-03:00");

  // null tira a autorização: a resposta, o detalhe e a lista dizem NONE.
  const cleared = await patch(managerToken, id, { authorizedUntil: null });
  const clearedBody = (await cleared.json()) as { data: { authorizedUntil: string | null; authorizationStatus: string } };
  assert.equal(cleared.status, 200, JSON.stringify(clearedBody));
  assert.equal(clearedBody.data.authorizedUntil, null);
  assert.equal(clearedBody.data.authorizationStatus, "NONE");
  assert.equal((await read(managerToken, id)).authorizationStatus, "NONE");
  const listed = (await (await fetch(`${base}?authorization=none`, { headers: headers(readerToken) })).json()) as { items: Array<{ id: string; authorizationStatus: string }> };
  assert.deepEqual(listed.items.map((item) => [item.id, item.authorizationStatus]), [[id, "NONE"]]);
});

// ===========================================================================
// ER-CRITREB-2212 (memória) — Renovar só grava se a validade ainda for a que foi lida
// ===========================================================================

test("ER-CRITREB-2212 · F3a: em memória, a renovação que leu a validade antes de outra mudança responde 409 e não grava", async () => {
  const ctx = await actor();
  for (const scenario of ["retirada", "data maior"] as const) {
    const repository = new InMemoryProviderVehicleRepository();
    const service = new ProviderVehicleService(repository, () => clock);
    const vehicle = await service.create(ctx, { plate: plate(), kind: "RAMPA", supplier_id: ctx.supplierId, yard_id: ctx.yardId, authorizedUntil: "2026-12-28" });

    // Entre a leitura da renovação e o UPDATE dela, outra pessoa muda a validade (confirmada antes do UPDATE).
    const realRead = repository.findVisibleById.bind(repository);
    let interfered = false;
    repository.findVisibleById = async (who, id, reach, readable) => {
      const row = await realRead(who, id, reach, readable);
      if (!interfered) {
        interfered = true;
        await repository.update({
          tenantId: ctx.tenantId,
          actorUserId: ctx.userId,
          vehicleId: id,
          authorizedUntil: scenario === "retirada" ? null : new Date("2027-06-02T02:59:59.999Z"),
        });
      }
      return row;
    };

    await assert.rejects(
      () => service.update(ctx, vehicle.id, { renewAuthorization: true }),
      (error: unknown) => error instanceof ProviderVehicleError && error.statusCode === 409 && error.reason === "renewal_stale" && /você/.test(error.message),
      scenario,
    );
    const stored = await repository.findById(ctx.tenantId, vehicle.id);
    assert.equal(stored?.authorizedUntil?.toISOString(), scenario === "retirada" ? undefined : "2027-06-02T02:59:59.999Z", scenario);
  }
});

// ===========================================================================
// Faixa da data (voto do revisor do #1066): a data é livre, mas o fim do dia tem de caber em ano de 4 dígitos
// ===========================================================================

test("faixa · gravar: 9999-12-31 → 400 em português e nada gravado; 9999-12-30 ainda cabe", async () => {
  const { service } = world();
  const ctx = await actor();
  await assert.rejects(
    () => service.create(ctx, { plate: plate(), kind: "RAMPA", supplier_id: ctx.supplierId, yard_id: ctx.yardId, authorizedUntil: "9999-12-31" }),
    (error: unknown) => error instanceof ProviderVehicleError && error.statusCode === 400 && error.reason === "invalid_date" && /30\/12\/9999/.test(error.message),
  );
  assert.equal((await service.list(ctx, { limit: "100" })).total, 0, "nada foi gravado");

  const vehicle = await service.create(ctx, { plate: plate(), kind: "RAMPA", supplier_id: ctx.supplierId, yard_id: ctx.yardId, authorizedUntil: "2027-03-01" });
  await assert.rejects(() => service.update(ctx, vehicle.id, { authorizedUntil: "9999-12-31" }), isErr(400, "invalid_date"));
  await assert.rejects(() => service.update(ctx, vehicle.id, { authorizedUntil: "12000-01-01" }), isErr(400, "invalid_date"));
  assert.equal((await service.get(ctx, vehicle.id)).authorizedUntil?.toISOString(), "2027-03-02T02:59:59.999Z", "a data anterior ficou");

  const last = await service.update(ctx, vehicle.id, { authorizedUntil: "9999-12-30" });
  assert.equal(last.authorizedUntil?.toISOString(), "9999-12-31T02:59:59.999Z");
  assert.equal(toProviderVehicleDto(last, clock).authorizedUntil, "9999-12-30T23:59:59.999-03:00");
});

test("faixa · renovar: hoje + 7 que passa do ano 9999 → 400 em português e nada gravado", async () => {
  const { service } = world();
  const ctx = await actor();
  clock = new Date("9999-12-20T12:00:00-03:00");
  const vehicle = await service.create(ctx, { plate: plate(), kind: "RAMPA", supplier_id: ctx.supplierId, yard_id: ctx.yardId, authorizedUntil: "9999-12-25" });
  clock = new Date("9999-12-28T12:00:00-03:00");
  await assert.rejects(
    () => service.update(ctx, vehicle.id, { renewAuthorization: true }),
    (error: unknown) => error instanceof ProviderVehicleError && error.statusCode === 400 && error.reason === "invalid_date" && /30\/12\/9999/.test(error.message),
  );
  assert.equal((await service.get(ctx, vehicle.id)).authorizedUntil?.toISOString(), "9999-12-26T02:59:59.999Z", "a validade ficou como estava");
});

test("faixa · listar: uma linha com data fora da faixa não derruba a lista nem o detalhe", async () => {
  const { repository, service } = world();
  const ctx = await actor();
  const good = await service.create(ctx, { plate: plate(), kind: "RAMPA", supplier_id: ctx.supplierId, yard_id: ctx.yardId, authorizedUntil: "2027-03-01" });
  const tooFar = await repository.create({ tenantId: ctx.tenantId, actorUserId: ctx.userId, plate: plate(), kind: "RAMPA", supplierId: ctx.supplierId, yardId: ctx.yardId, authorizedUntil: new Date("9999-12-31T23:59:59.999-03:00") });
  const broken = await repository.create({ tenantId: ctx.tenantId, actorUserId: ctx.userId, plate: plate(), kind: "RAMPA", supplierId: ctx.supplierId, yardId: ctx.yardId, authorizedUntil: new Date(Number.NaN) });

  const dto = toProviderVehicleListDto(await service.list(ctx, { limit: "100" }), clock);
  const byId = new Map(dto.items.map((item) => [item.id, item]));
  assert.equal(dto.items.length, 3, "a lista voltou inteira");
  assert.equal(byId.get(good.id)?.authorizationStatus, "VALID");
  for (const bad of [tooFar, broken]) {
    assert.equal(byId.get(bad.id)?.authorizedUntil, null, "a linha ruim sai sem data");
    assert.equal(byId.get(bad.id)?.authorizationStatus, "NONE", "e sem autorização (fail-closed)");
    assert.equal(toProviderVehicleDto(await service.get(ctx, bad.id), clock).authorizationStatus, "NONE");
  }
});

// ===========================================================================
// R4 — a auditoria diz o que de fato aconteceu
// ===========================================================================

test("R4 · o corpo com as duas grafias de renovar audita o que o serviço fez (a snake_case manda)", async () => {
  const { service } = world();
  const ctx = await actor();
  const vehicle = await service.create(ctx, { plate: plate(), kind: "RAMPA", supplier_id: ctx.supplierId, yard_id: ctx.yardId, authorizedUntil: "2026-12-28" });
  for (const body of [
    { renew_authorization: null, renewAuthorization: true },
    { renew_authorization: false, renewAuthorization: true },
  ]) {
    const before = (await service.get(ctx, vehicle.id)).authorizedUntil?.toISOString();
    await service.update(ctx, vehicle.id, body);
    assert.equal((await service.get(ctx, vehicle.id)).authorizedUntil?.toISOString(), before, "não renovou");
    assert.equal(providerVehicleUpdateAuditAction(body), "provider_vehicle.updated", `não renovou, então não audita como renovação: ${JSON.stringify(body)}`);
  }
  const renewing = { renew_authorization: true, renewAuthorization: false };
  await service.update(ctx, vehicle.id, renewing);
  assert.equal(providerVehicleUpdateAuditAction(renewing), "provider_vehicle.authorization_renewed");
  assert.equal(toProviderVehicleDto(await service.get(ctx, vehicle.id), clock).authorizedUntil, "2027-01-03T23:59:59.999-03:00");
});
