import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";

import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { RlsYardBranchReader } from "../src/modules/core-saas/access-scope/branch-resource-scope.js";
import { RlsUserAccessScopeRepository } from "../src/modules/core-saas/repositories/user-access-scope.repository.js";
import { toProviderVehicleDto } from "../src/modules/provider-vehicles/provider-vehicle.dto.js";
import { RlsPrismaProviderVehicleRepository } from "../src/modules/provider-vehicles/provider-vehicle-prisma.repository.js";
import { ProviderVehicleService } from "../src/modules/provider-vehicles/provider-vehicle.service.js";
import {
  ProviderVehicleError,
  authorizationStatusOf,
  type ProviderVehicleActorContext,
} from "../src/modules/provider-vehicles/provider-vehicle.types.js";

import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import {
  assertApplicationNamePropagated,
  buildApplicationName,
  captureSettled,
  expectRejected,
  waitForOwnBlockedStatement,
  withApplicationName,
} from "./helpers/pg-barrier.js";

// -----------------------------------------------------------------------------------------------
// B-FECHA-TRANSPORTE · F3a (Postgres) — retirar a autorização apagando a data (CA-15), o filtro por situação
// da validade (CA-05) e a renovação por 7 dias sem atropelar outra pessoa (ER-CRITREB-2212).
// Serviço + repositório Prisma REAIS sob papel NOSUPERUSER NOBYPASSRLS e RLS FORCE, duas organizações.
// As corridas usam BARREIRA determinística (`waitForOwnBlockedStatement`, escopada pelo application_name):
// o vencedor é uma transação crua segurada ANTES do commit; o perdedor é o serviço real, observado bloqueado
// no UPDATE. Nenhum sleep, nenhum relógio como sincronização.
// -----------------------------------------------------------------------------------------------

const TZ = "-03:00";
const NOW = new Date(`2026-12-27T22:00:00${TZ}`);
const applicationName = buildApplicationName("b-fecha-transporte-f3a");

if (!process.env.DATABASE_URL) {
  test("B-FECHA-TRANSPORTE F3a · testes -db exigem DATABASE_URL", { skip: "Executado no job backend-postgres do CI." });
} else {
  const connectionString = withApplicationName(process.env.DATABASE_URL, applicationName);
  process.env.DATABASE_URL = connectionString;
  const admin = createPrismaClient(connectionString);
  let role: EphemeralRole | undefined;
  const tenantIds: string[] = [];

  after(async () => {
    try {
      if (role) await role.drop();
      if (tenantIds.length > 0) await cleanup(admin, tenantIds);
    } finally {
      await admin.$disconnect();
    }
  });

  function isErr(statusCode: number, reason: string) {
    return (error: unknown) => error instanceof ProviderVehicleError && error.statusCode === statusCode && error.reason === reason;
  }

  async function world() {
    if (!role) {
      role = await createEphemeralRole(admin, connectionString);
      await assertApplicationNamePropagated(role.client, applicationName);
    }
    const suffix = randomUUID().replaceAll("-", "").slice(0, 12).toUpperCase();
    const tenant = await admin.tenant.create({ data: { name: `Reboques F3a ${suffix}`, slug: `f3a-${suffix.toLowerCase()}` } });
    const foreignTenant = await admin.tenant.create({ data: { name: `Reboques F3a externo ${suffix}`, slug: `f3a-ext-${suffix.toLowerCase()}` } });
    tenantIds.push(tenant.id, foreignTenant.id);
    // CA-F12-4/linha 14 (cadastros 2412): prestador, pátio e validade explícita são obrigatórios na CRIAÇÃO
    // de reboque. Estas corridas de validade não testam essa regra, então semeiam um prestador e um pátio.
    const seedCadastros = async (tenantId: string, tag: string) => {
      const branchId = (await admin.branch.create({ data: { tenant_id: tenantId, name: "Filial", code: `F3A-${tag}` } })).id;
      const yardId = (await admin.yard.create({ data: { tenant_id: tenantId, branch_id: branchId, name: `Pátio ${tag}`, address: "Endereço sintético" } })).id;
      const supplierId = (await admin.supplier.create({ data: { tenant_id: tenantId, name: `Prestador ${tag}`, status: "active" } })).id;
      return { yardId, supplierId };
    };
    const cadastros = await seedCadastros(tenant.id, suffix);
    const foreignCadastros = await seedCadastros(foreignTenant.id, `ext-${suffix.toLowerCase()}`);
    const makeUser = async (tenantId: string) => {
      const user = await admin.user.create({ data: { tenant_id: tenantId, name: "Usuário sintético", email: `f3a-${randomUUID()}@example.invalid`, status: "active" } });
      await admin.userAccessScope.create({ data: { tenant_id: tenantId, user_id: user.id, scope_type: "ORGANIZATION", created_by: user.id, updated_by: user.id } });
      return user;
    };
    const user = await makeUser(tenant.id);
    const foreignUser = await makeUser(foreignTenant.id);
    const permissions = ["provider_vehicles:read", "provider_vehicles:create", "provider_vehicles:update"] as const;
    const ctx: ProviderVehicleActorContext = { tenantId: tenant.id, userId: user.id, roles: ["manager"], permissions };
    const foreign: ProviderVehicleActorContext = { tenantId: foreignTenant.id, userId: foreignUser.id, roles: ["manager"], permissions };
    let clock = NOW;
    const service = new ProviderVehicleService(new RlsPrismaProviderVehicleRepository(role.client), () => clock, new RlsUserAccessScopeRepository(role.client), new RlsYardBranchReader(role.client));
    let seq = 0;
    const plate = () => {
      seq += 1;
      return `F${suffix.slice(0, 3)}${String(seq).padStart(3, "0")}`;
    };
    const storedUntil = async (id: string) => (await admin.providerVehicle.findFirstOrThrow({ where: { id } })).authorized_until;
    return {
      ctx,
      foreign,
      service,
      plate,
      tenantId: tenant.id,
      yardId: cadastros.yardId,
      supplierId: cadastros.supplierId,
      foreignYardId: foreignCadastros.yardId,
      foreignSupplierId: foreignCadastros.supplierId,
      storedUntil,
      setClock: (value: Date) => {
        clock = value;
      },
      now: () => clock,
    };
  }

  // ------------------------------------------------------------------------------------------------
  // T-17 (Postgres) — apagar a data tira a autorização
  // ------------------------------------------------------------------------------------------------
  test("T-17 · CA-15: apagar a data tira a autorização e campo ausente não mexe", async () => {
    const w = await world();
    const vehicle = await w.service.create(w.ctx, { plate: w.plate(), kind: "RAMPA", supplier_id: w.supplierId, yard_id: w.yardId, authorizedUntil: "2027-03-01" });
    assert.equal((await w.storedUntil(vehicle.id))?.toISOString(), "2027-03-02T02:59:59.999Z");

    // Ausente: o banco fica como estava.
    await w.service.update(w.ctx, vehicle.id, { isActive: true });
    assert.equal((await w.storedUntil(vehicle.id))?.toISOString(), "2027-03-02T02:59:59.999Z");

    // Outro tipo: 400 e o banco fica.
    for (const bad of [0, 12345, false, {}, []]) {
      await assert.rejects(() => w.service.update(w.ctx, vehicle.id, { authorizedUntil: bad }), isErr(400, "invalid_date"));
    }
    assert.equal((await w.storedUntil(vehicle.id))?.toISOString(), "2027-03-02T02:59:59.999Z");

    // Outra organização → 404, e a data dele fica.
    await assert.rejects(() => w.service.update(w.foreign, vehicle.id, { authorizedUntil: null }), isErr(404, "not_found"));
    assert.equal((await w.storedUntil(vehicle.id))?.toISOString(), "2027-03-02T02:59:59.999Z");

    // null, vazio e só espaços: o banco guarda nulo; a resposta, o detalhe e a lista dizem NONE.
    for (const blank of [null, "", "   "]) {
      const fresh = await w.service.create(w.ctx, { plate: w.plate(), kind: "RAMPA", supplier_id: w.supplierId, yard_id: w.yardId, authorizedUntil: "2027-03-01" });
      const cleared = await w.service.update(w.ctx, fresh.id, { authorizedUntil: blank });
      assert.equal(authorizationStatusOf(cleared.authorizedUntil, w.now()), "NONE", `valor ${JSON.stringify(blank)}`);
      assert.equal(await w.storedUntil(fresh.id), null, `valor ${JSON.stringify(blank)}: o banco guarda nulo`);
      const detail = toProviderVehicleDto(await w.service.get(w.ctx, fresh.id), w.now());
      assert.equal(detail.authorizationStatus, "NONE");
      assert.equal(detail.authorizedUntil, null);
      const listed = await w.service.list(w.ctx, { authorization: "none", limit: "100" });
      assert.ok(listed.items.some((row) => row.id === fresh.id));
    }

    // Sem exposição: a data volta quando informada de novo.
    const again = await w.service.update(w.ctx, vehicle.id, { authorizedUntil: null });
    assert.equal(again.authorizedUntil, undefined);
    const back = await w.service.update(w.ctx, vehicle.id, { authorizedUntil: "2027-04-01" });
    assert.equal(back.authorizedUntil?.toISOString(), "2027-04-02T02:59:59.999Z");
  });

  // ------------------------------------------------------------------------------------------------
  // T-05 (Postgres) — o filtro do banco concorda com a função, inclusive na data em meia-noite UTC
  // ------------------------------------------------------------------------------------------------
  test("T-05 · CA-05: o filtro por situação no Postgres concorda com a função, também na meia-noite UTC", async () => {
    const w = await world();
    const days = ["2026-12-25", "2026-12-26", "2026-12-27", "2026-12-28", "2026-12-29", "2026-12-30", "2027-01-05"];
    for (const day of days) {
      // a forma antiga (meia-noite UTC), como a tela de antes e a carga do velho gravaram
      await admin.providerVehicle.create({ data: { tenant_id: w.tenantId, plate: w.plate(), kind: "RAMPA", authorized_until: new Date(`${day}T00:00:00.000Z`) } });
      // a forma nova (fim do dia de São Paulo)
      await admin.providerVehicle.create({ data: { tenant_id: w.tenantId, plate: w.plate(), kind: "RAMPA", authorized_until: new Date(`${day}T23:59:59.999${TZ}`) } });
      // um instante qualquer do dia
      await admin.providerVehicle.create({ data: { tenant_id: w.tenantId, plate: w.plate(), kind: "RAMPA", authorized_until: new Date(`${day}T10:15:00${TZ}`) } });
    }
    await admin.providerVehicle.create({ data: { tenant_id: w.tenantId, plate: w.plate(), kind: "RAMPA" } });

    const instants = [
      `2026-12-27T00:00:00${TZ}`,
      `2026-12-27T21:00:00${TZ}`,
      `2026-12-27T23:59:59${TZ}`,
      `2026-12-28T00:00:00${TZ}`,
      `2026-12-29T12:00:00${TZ}`,
    ];
    for (const instant of instants) {
      w.setClock(new Date(instant));
      const all = await w.service.list(w.ctx, { limit: "100" });
      assert.equal(all.total, days.length * 3 + 1);
      const seen = new Set<string>();
      for (const filter of ["valid", "expiring", "expired", "none"] as const) {
        const listed = await w.service.list(w.ctx, { authorization: filter, limit: "100" });
        const expected = all.items.filter((row) => authorizationStatusOf(row.authorizedUntil, w.now()) === filter.toUpperCase());
        assert.deepEqual(listed.items.map((row) => row.id).sort(), expected.map((row) => row.id).sort(), `filtro ${filter} às ${instant}`);
        assert.equal(listed.total, expected.length, `total do filtro ${filter} às ${instant}`);
        for (const row of listed.items) seen.add(row.id);
      }
      assert.equal(seen.size, all.total, `as 4 situações particionam a lista às ${instant}`);
    }

    // Paginado no servidor: a página não perde nem repete.
    w.setClock(NOW);
    const page1 = await w.service.list(w.ctx, { authorization: "valid", limit: "2", offset: "0" });
    const page2 = await w.service.list(w.ctx, { authorization: "valid", limit: "2", offset: "2" });
    assert.equal(page1.items.length, 2);
    assert.notEqual(page1.items[0]!.id, page2.items[0]!.id);
    assert.ok(page1.total >= 4);
  });

  // ------------------------------------------------------------------------------------------------
  // ER-CRITREB-2212 — Renovar sem atropelar
  // ------------------------------------------------------------------------------------------------

  // Segura uma transação do ADMIN que já escreveu a linha do reboque (lock de linha) e só confirma quando o teste
  // manda. O serviço de renovação, que leu o valor ANTES da escrita, tem de ficar bloqueado no UPDATE; ao confirmar,
  // o Postgres reavalia o WHERE na versão nova da linha (READ COMMITTED) — é isso que a comparação do UPDATE usa.
  async function renewWhileHolding(
    w: Awaited<ReturnType<typeof world>>,
    vehicleId: string,
    hold: (tx: Pick<PrismaClient, "$executeRaw">) => Promise<unknown>,
  ) {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let held!: () => void;
    const heldReady = new Promise<void>((resolve) => {
      held = resolve;
    });
    const holder = admin.$transaction(
      async (tx) => {
        await hold(tx);
        held();
        await gate;
      },
      { timeout: 60_000, maxWait: 30_000 },
    );
    const holderOutcome = captureSettled(holder);
    await heldReady;
    const renewal = captureSettled(w.service.update(w.ctx, vehicleId, { renewAuthorization: true }));
    await waitForOwnBlockedStatement(role!.client, {
      applicationName,
      fragment: "provider_vehicles",
      label: "a renovação tem de ficar esperando o UPDATE do outro, não passar por cima",
    });
    release();
    const holderDone = await holderOutcome;
    assert.equal(holderDone.status, "fulfilled", "a transação que segurava a linha confirmou");
    return renewal;
  }

  test("ER-CRITREB-2212 · F3a: Renovar concorrente com a retirada da data → 409 e a data fica retirada", async () => {
    const w = await world();
    const vehicle = await w.service.create(w.ctx, { plate: w.plate(), kind: "RAMPA", supplier_id: w.supplierId, yard_id: w.yardId, authorizedUntil: "2026-12-28" });
    const outcome = await renewWhileHolding(w, vehicle.id, (tx) =>
      tx.$executeRaw`UPDATE provider_vehicles SET authorized_until = NULL WHERE id = ${vehicle.id}::uuid`,
    );
    const reason = expectRejected(outcome, "renovar contra a retirada") as ProviderVehicleError;
    assert.ok(reason instanceof ProviderVehicleError, String(reason));
    assert.equal(reason.statusCode, 409);
    assert.equal(reason.code, "PROVIDER_VEHICLE_CONFLICT");
    assert.equal(reason.reason, "renewal_stale");
    assert.match(reason.message, /enquanto você renovava/, "a mensagem está em português");
    assert.equal(await w.storedUntil(vehicle.id), null, "a renovação NÃO ressuscitou a autorização retirada");
  });

  test("ER-CRITREB-2212 · F3a: Renovar concorrente com uma data maior recém-posta → 409 e a data maior fica", async () => {
    const w = await world();
    const vehicle = await w.service.create(w.ctx, { plate: w.plate(), kind: "RAMPA", supplier_id: w.supplierId, yard_id: w.yardId, authorizedUntil: "2026-12-28" });
    const bigger = new Date("2027-06-01T23:59:59.999-03:00");
    const outcome = await renewWhileHolding(w, vehicle.id, (tx) =>
      tx.$executeRaw`UPDATE provider_vehicles SET authorized_until = ${bigger} WHERE id = ${vehicle.id}::uuid`,
    );
    const reason = expectRejected(outcome, "renovar contra a data maior") as ProviderVehicleError;
    assert.ok(reason instanceof ProviderVehicleError, String(reason));
    assert.equal(reason.statusCode, 409);
    assert.equal(reason.reason, "renewal_stale");
    assert.equal((await w.storedUntil(vehicle.id))?.toISOString(), bigger.toISOString(), "Renovar nunca encurta uma data maior");
  });

  test("ER-CRITREB-2212 · F3a: o UPDATE concorrente em OUTRO campo não derruba a renovação (a comparação é da validade)", async () => {
    const w = await world();
    const vehicle = await w.service.create(w.ctx, { plate: w.plate(), kind: "RAMPA", supplier_id: w.supplierId, yard_id: w.yardId, authorizedUntil: "2026-12-28" });
    const outcome = await renewWhileHolding(w, vehicle.id, (tx) =>
      tx.$executeRaw`UPDATE provider_vehicles SET updated_by = NULL WHERE id = ${vehicle.id}::uuid`,
    );
    assert.equal(outcome.status, "fulfilled", outcome.status === "rejected" ? String(outcome.reason) : "");
    assert.equal((await w.storedUntil(vehicle.id))?.toISOString(), "2027-01-04T02:59:59.999Z");
  });

  test("ER-CRITREB-2212 · F3a: no outro sentido (a mudança já confirmada antes da renovação), a renovação lê o valor novo e recusa", async () => {
    const w = await world();

    // retirada confirmada → a renovação lê NONE → 422 sem autorização
    const cleared = await w.service.create(w.ctx, { plate: w.plate(), kind: "RAMPA", supplier_id: w.supplierId, yard_id: w.yardId, authorizedUntil: "2026-12-28" });
    await w.service.update(w.ctx, cleared.id, { authorizedUntil: null });
    await assert.rejects(() => w.service.update(w.ctx, cleared.id, { renewAuthorization: true }), isErr(422, "renewal_without_authorization"));
    assert.equal(await w.storedUntil(cleared.id), null);

    // data maior confirmada → a renovação lê a data maior → 422 not_due, e a data fica
    const longer = await w.service.create(w.ctx, { plate: w.plate(), kind: "RAMPA", supplier_id: w.supplierId, yard_id: w.yardId, authorizedUntil: "2026-12-28" });
    await w.service.update(w.ctx, longer.id, { authorizedUntil: "2027-06-01" });
    await assert.rejects(() => w.service.update(w.ctx, longer.id, { renewAuthorization: true }), isErr(422, "renewal_not_due"));
    assert.equal((await w.storedUntil(longer.id))?.toISOString(), "2027-06-02T02:59:59.999Z");

    // a renovação confirmada primeiro e a retirada depois: vence a última escrita, sem erro
    const renewedFirst = await w.service.create(w.ctx, { plate: w.plate(), kind: "RAMPA", supplier_id: w.supplierId, yard_id: w.yardId, authorizedUntil: "2026-12-28" });
    await w.service.update(w.ctx, renewedFirst.id, { renewAuthorization: true });
    assert.equal((await w.storedUntil(renewedFirst.id))?.toISOString(), "2027-01-04T02:59:59.999Z");
    await w.service.update(w.ctx, renewedFirst.id, { authorizedUntil: null });
    assert.equal(await w.storedUntil(renewedFirst.id), null);
  });

  test("ER-CRITREB-2212 · F3a: renovação normal grava hoje + 7 no fim do dia no Postgres e não mexe em outra organização", async () => {
    const w = await world();
    const vehicle = await w.service.create(w.ctx, { plate: w.plate(), kind: "RAMPA", supplier_id: w.supplierId, yard_id: w.yardId, authorizedUntil: "2026-12-28" });
    const foreignVehicle = await w.service.create(w.foreign, { plate: w.plate(), kind: "RAMPA", supplier_id: w.foreignSupplierId, yard_id: w.foreignYardId, authorizedUntil: "2026-12-28" });
    const renewed = await w.service.update(w.ctx, vehicle.id, { renewAuthorization: true });
    assert.equal(renewed.authorizedUntil?.toISOString(), "2027-01-04T02:59:59.999Z");
    assert.equal((await w.storedUntil(vehicle.id))?.toISOString(), "2027-01-04T02:59:59.999Z");
    assert.equal((await w.storedUntil(foreignVehicle.id))?.toISOString(), "2026-12-29T02:59:59.999Z");
    await assert.rejects(() => w.service.update(w.foreign, vehicle.id, { renewAuthorization: true }), isErr(404, "not_found"));
  });
}

async function cleanup(admin: PrismaClient, tenantIds: string[]) {
  for (const tenantId of tenantIds) {
    try {
      await admin.providerVehicle.deleteMany({ where: { tenant_id: tenantId } });
      await admin.userAccessScope.deleteMany({ where: { tenant_id: tenantId } });
      await admin.user.deleteMany({ where: { tenant_id: tenantId } });
      await admin.tenant.delete({ where: { id: tenantId } });
    } catch {
      // best-effort cleanup
    }
  }
}
