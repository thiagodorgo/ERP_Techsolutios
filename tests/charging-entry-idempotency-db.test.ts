import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test, { after, before } from "node:test";

import { PrismaClient } from "@prisma/client";
import express from "express";

import { createPgAdapter } from "../src/database/pg-connection.js";
import { RlsPrismaChargeRepository } from "../src/modules/charging/charge-prisma.repository.js";
import { createChargeRouter } from "../src/modules/charging/charge.routes.js";
import { ChargeService } from "../src/modules/charging/charge.service.js";
import type { RegisterEntryCompositionInput } from "../src/modules/charging/charge.types.js";
import {
  createEphemeralRole,
  type EphemeralRole,
} from "./helpers/auth-identity-fixture.js";

const adminUrl = process.env.DATABASE_URL;

if (!adminUrl) {
  test("charging-entry-idempotency-db requires DATABASE_URL", {
    skip: "PostgreSQL fixture required",
  });
} else {
  let admin: PrismaClient;
  let role: EphemeralRole;
  let repository: RlsPrismaChargeRepository;

  before(async () => {
    admin = new PrismaClient({ adapter: createPgAdapter(adminUrl) });
    role = await createEphemeralRole(admin, adminUrl);
    repository = new RlsPrismaChargeRepository(role.client);
    // recorte-patio-03r: o caso "falha injetada no recibo reverte pela rota real" chega ao serviço pela ROTA, então
    // o portão de pátio (defaultChargeProcessReader) lê o processo pelo ImpoundService padrão. Sem ligar o leitor
    // global ao papel efêmero e CORE_SAAS_PERSISTENCE=prisma, o default cairia no impound de memória (processo não
    // encontrado → 404 no lugar do 400 injetado). Só semente de leitor; nenhuma asserção muda.
    (globalThis as { prisma?: unknown }).prisma = role.client;
    process.env.CORE_SAAS_PERSISTENCE = "prisma";
    const { env } = await import("../src/config/env.js");
    (env as unknown as { CORE_SAAS_PERSISTENCE: string }).CORE_SAAS_PERSISTENCE = "prisma";
  });
  after(async () => {
    await role.drop();
    await admin.$disconnect();
    delete (globalThis as { prisma?: unknown }).prisma;
  });

  test("charging-entry-idempotency-db — replay idêntico", async () => {
    const fixture = await seed();
    const input = draft(fixture);
    const first = await repository.registerEntryComposition(input);
    const replay = await repository.registerEntryComposition(input);
    assert.equal(first.idempotentReplay, false);
    assert.equal(replay.idempotentReplay, true);
    assert.deepEqual(replay.receipt.chargeIds, first.receipt.chargeIds);
    assert.deepEqual(await counts(fixture.processId), {
      charges: 1,
      receipts: 1,
      events: 1,
    });
  });

  test("P-M03-03C: a isenção gravada no banco exige razão", async () => {
    const fixture = await seed();
    const { tenantId, actorUserId, processId } = fixture;
    const actionId = randomUUID();
    await assert.rejects(admin.$executeRaw`
      INSERT INTO charge_entry_receipts
        (tenant_id, actor_user_id, client_action_id, process_id, request_hash, exempt, exemption_reason, result_charge_ids)
      VALUES
        (${tenantId}::uuid, ${actorUserId}::uuid, ${actionId}, ${processId}::uuid, ${"a".repeat(64)}, true, NULL, '[]'::jsonb)
    `, (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /23514/);
      assert.match(error.message, /charge_entry_receipts_exemption_shape/);
      return true;
    });
    assert.deepEqual(await counts(processId), { charges: 0, receipts: 0, events: 0 });
    const valid = await repository.registerEntryComposition({
      ...draft(fixture), charges: [], exemptionReason: "Isenção autorizada",
    });
    assert.equal(valid.receipt.exemptionReason, "Isenção autorizada");
  });

  test("charging-entry-idempotency-db — hash/processo divergente", async () => {
    const fixture = await seed();
    const input = draft(fixture);
    await repository.registerEntryComposition(input);
    await assert.rejects(
      repository.registerEntryComposition({
        ...input,
        requestHash: "b".repeat(64),
      }),
      (error: any) => error.reason === "idempotency_key_reused",
    );
    assert.deepEqual(await counts(fixture.processId), {
      charges: 1,
      receipts: 1,
      events: 1,
    });
  });

  test("charging-entry-idempotency-db — outro ator mesmo clientActionId", async () => {
    const fixture = await seed();
    const input = draft(fixture);
    await repository.registerEntryComposition(input);
    const actor = await insertUser(fixture.tenantId);
    await assert.rejects(
      repository.registerEntryComposition({ ...input, actorUserId: actor }),
      (error: any) => error.statusCode === 409 && error.reason === "removal_already_charged",
    );
    // Sem remoção no pedido, a entrada já registrada recusa pela composição.
    await assert.rejects(
      repository.registerEntryComposition({ ...input, actorUserId: actor, charges: [{ ...input.charges[0]!, kind: "ADDITIONAL" }] }),
      (error: any) => error.statusCode === 409 && error.reason === "entry_composition_already_registered",
    );
    assert.deepEqual(await counts(fixture.processId), {
      charges: 1,
      receipts: 1,
      events: 1,
    });
  });

  test("charging-entry-idempotency-db — corridas com barreira", async () => {
    const fixture = await seed();
    const input = draft(fixture);
    const results = await Promise.all([
      repository.registerEntryComposition(input),
      repository.registerEntryComposition(input),
    ]);
    assert.deepEqual(results.map((result) => result.idempotentReplay).sort(), [
      false,
      true,
    ]);
    assert.deepEqual(await counts(fixture.processId), {
      charges: 1,
      receipts: 1,
      events: 1,
    });

    // 201/409 (a): mesma chave (ator + clientActionId) em DOIS processos. A trava é por processo, então os dois
    // passam da busca do recibo; a barreira (o ator travado pelo admin) segura os dois DEPOIS da busca e só a PK
    // decide. O perdedor recebe 409 idempotency_key_reused (nunca 500) e não deixa encargo, evento nem recibo.
    const first = await seedProcess(fixture);
    const other = await seedProcess(fixture);
    const sameKey = draft({ ...fixture, processId: first });
    const onOther: RegisterEntryCompositionInput = {
      ...sameKey,
      processId: other,
      charges: sameKey.charges.map((charge) => ({ ...charge, processId: other })),
    };
    const settled = await withActorBarrier(fixture.actorUserId, 2, () => [
      repository.registerEntryComposition(sameKey),
      repository.registerEntryComposition(onOther),
    ]);
    assert.deepEqual(settled.map((result) => result.status).sort(), ["fulfilled", "rejected"]);
    const lost = settled.find((result) => result.status === "rejected") as PromiseRejectedResult;
    assert.equal(lost.reason?.reason, "idempotency_key_reused");
    assert.equal(lost.reason?.statusCode, 409);
    const [a, b] = [await counts(sameKey.processId), await counts(other)];
    assert.deepEqual(
      [a, b].map((row) => `${row.charges}/${row.receipts}/${row.events}`).sort(),
      ["0/0/0", "1/1/1"],
    );

    // 201/409 (b): dois atores no MESMO processo — a trava do processo serializa; o segundo vê o recibo.
    const third = await seedProcess(fixture);
    const secondActor = await insertUser(fixture.tenantId);
    const byFirstActor = draft({ ...fixture, processId: third });
    const bySecondActor = draft({ ...fixture, processId: third, actorUserId: secondActor });
    const pair = await Promise.allSettled([
      repository.registerEntryComposition(byFirstActor),
      repository.registerEntryComposition(bySecondActor),
    ]);
    assert.deepEqual(pair.map((result) => result.status).sort(), ["fulfilled", "rejected"]);
    const loser = pair.find((result) => result.status === "rejected") as PromiseRejectedResult;
    assert.equal(loser.reason?.statusCode, 409);
    assert.equal(loser.reason?.reason, "removal_already_charged");
    assert.deepEqual(await counts(third), { charges: 1, receipts: 1, events: 1 });
  });

  test("charging-entry-idempotency-db — a remoção que faltou entra uma vez depois do recibo", async () => {
    const fixture = await seed();
    // Entrada registrada só com adicionais: é nela que a remoção ficou faltando.
    const onlyAdditional = (processId: string): RegisterEntryCompositionInput => {
      const base = draft({ ...fixture, processId });
      return { ...base, charges: [{ ...base.charges[0]!, kind: "ADDITIONAL" }] };
    };
    await repository.registerEntryComposition(onlyAdditional(fixture.processId));
    const removal = (processId: string, clientActionId: string = randomUUID()): RegisterEntryCompositionInput => {
      const base = draft({ ...fixture, processId });
      return { ...base, clientActionId, charges: [{ ...base.charges[0]!, kind: "REMOVAL" }] };
    };
    // Reenvio simultâneo da mesma chave: uma grava, a outra devolve a mesma linha.
    const input = removal(fixture.processId);
    const same = await Promise.all([repository.registerEntryComposition(input), repository.registerEntryComposition(input)]);
    assert.deepEqual(same.map((result) => result.idempotentReplay).sort(), [false, true]);
    assert.equal(same[0]!.charges[0]!.id, same[1]!.charges[0]!.id);
    await assert.rejects(repository.registerEntryComposition(removal(fixture.processId)), (error: any) => error.reason === "removal_already_charged");
    assert.deepEqual(await counts(fixture.processId), { charges: 2, receipts: 1, events: 2 });

    // Duas chaves ao mesmo tempo no mesmo processo; e a mesma chave ao mesmo tempo em dois processos.
    const [a, b, c] = [await seedProcess(fixture), await seedProcess(fixture), await seedProcess(fixture)];
    for (const processId of [a, b, c]) await repository.registerEntryComposition(onlyAdditional(processId));
    const key = randomUUID();
    for (const [requests, reason] of [
      [[removal(a), removal(a)], "removal_already_charged"],
      [[removal(b, key), removal(c, key)], "idempotency_key_reused"],
    ] as const) {
      const settled = await Promise.allSettled(requests.map((request) => repository.registerEntryComposition(request)));
      const lost = settled.filter((result) => result.status === "rejected") as PromiseRejectedResult[];
      assert.deepEqual(lost.map((result) => [result.reason?.statusCode, result.reason?.reason]), [[409, reason]]);
    }
    assert.equal((await counts(a)).charges, 2);
    assert.equal((await counts(b)).charges + (await counts(c)).charges, 3);

    // Saiu do pátio, ou entrou com isenção: nada é lançado.
    const gone = await seedProcess(fixture);
    await repository.registerEntryComposition(onlyAdditional(gone));
    await admin.impoundProcess.update({ where: { id: gone }, data: { status: "RELEASED" } });
    await assert.rejects(repository.registerEntryComposition(removal(gone)), (error: any) => error.reason === "process_left_custody");
    const exempt = await seedProcess(fixture);
    await repository.registerEntryComposition({ ...draft({ ...fixture, processId: exempt }), charges: [], exemptionReason: "Isenção autorizada" });
    await assert.rejects(repository.registerEntryComposition(removal(exempt)), (error: any) => error.reason === "entry_exempted");
    assert.equal((await counts(gone)).charges, 1);
    assert.equal((await counts(exempt)).charges, 0);
  });

  test("charging-entry-idempotency-db — atomicidade do repositório", async () => {
    const fixture = await seed();
    const input = draft(fixture);
    const duplicateRemoval = { ...input.charges[0]!, kind: "REMOVAL" as const };
    await assert.rejects(
      repository.registerEntryComposition({
        ...input,
        charges: [input.charges[0]!, duplicateRemoval],
      }),
      (error: any) => error.reason === "removal_already_charged",
    );
    assert.deepEqual(await counts(fixture.processId), {
      charges: 0,
      receipts: 0,
      events: 0,
    });

    // Revalidação R-4 SOB a trava: a tarifa virou DISTANCE com franquia 10 depois que o serviço montou o
    // rascunho (UNIT, 1). Os termos relidos na transação recusam (1 < 10) e nada é gravado.
    await admin.tariff.update({ where: { id: fixture.tariffId }, data: { billing_mode: "DISTANCE" } });
    await admin.serviceCatalog.update({ where: { id: fixture.serviceCatalogId }, data: { free_allowance: "10" } });
    await assert.rejects(
      repository.registerEntryComposition(draft(fixture)),
      (error: any) => error.reason === "quantity_below_allowance" && error.statusCode === 422,
    );
    assert.deepEqual(await counts(fixture.processId), {
      charges: 0,
      receipts: 0,
      events: 0,
    });
  });

  test("charging-entry-idempotency-db — falha injetada no recibo reverte pela rota real", async () => {
    const fixture = await seed();
    const { mapTariffRecord } = await import("../src/modules/tariffs/tariff-prisma.repository.js");
    const tariff = mapTariffRecord(await admin.tariff.findUniqueOrThrow({ where: { id: fixture.tariffId } }));
    const faults = { chargeWrites: 0 };
    const faultRepository = new RlsPrismaChargeRepository(receiptFailingClient(role.client, faults));
    const service = new ChargeService(faultRepository, async () => tariff, async () => ({ freeAllowance: null, quantityCap: null }));
    const app = express();
    app.use(express.json());
    app.use("/api/v1", createChargeRouter(async () => service));
    app.use((error: any, _request: unknown, response: any, _next: unknown) => {
      response.status(error?.statusCode ?? 500).json({ error: { reason: error?.reason ?? "internal_error" } });
    });
    const server: Server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", resolve));
    try {
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const post = (body: object) => fetch(`${base}/api/v1/impound-processes/${fixture.processId}/entry-charges`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": fixture.tenantId,
          "x-user-id": fixture.actorUserId,
          "x-role": "tenant_admin",
          "x-permissions": "charging:create,charging:entry_items,screen:impound_charges",
        },
        body: JSON.stringify(body),
      });
      const response = await post({ clientActionId: randomUUID(), exemptionReason: "Ordem administrativa válida" });
      assert.equal(response.status, 400, await response.text());
      assert.deepEqual(await counts(fixture.processId), { charges: 0, receipts: 0, events: 0 });

      const removal = { kind: "REMOVAL", serviceCatalogId: fixture.serviceCatalogId };
      const additional = { kind: "ADDITIONAL", serviceCatalogId: fixture.serviceCatalogId };
      const invalid = await post({ clientActionId: randomUUID(), items: [removal, { ...additional, informedQuantity: "0" }] });
      assert.equal(invalid.status, 422);
      assert.equal((await invalid.json()).error.details.itemIndex, 1);
      assert.equal(faults.chargeWrites, 0);
      assert.deepEqual(await counts(fixture.processId), { charges: 0, receipts: 0, events: 0 });

      const failed = await post({ clientActionId: randomUUID(), items: [removal, additional] });
      assert.equal(failed.status, 400, await failed.text());
      assert.equal(faults.chargeWrites, 2);
      assert.deepEqual(await counts(fixture.processId), { charges: 0, receipts: 0, events: 0 });
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  test("charging-entry-idempotency-db — revalidação sob trava exige catálogo, tarifa e tabela vigentes", async () => {
    const cases: Array<{
      readonly label: string;
      readonly invalidate: (fixture: Awaited<ReturnType<typeof seed>>) => Promise<unknown>;
    }> = [
      { label: "catálogo inativo", invalidate: (fixture) => admin.serviceCatalog.update({ where: { id: fixture.serviceCatalogId }, data: { is_active: false } }) },
      { label: "tarifa inativa", invalidate: (fixture) => admin.tariff.update({ where: { id: fixture.tariffId }, data: { is_active: false } }) },
      { label: "tarifa futura", invalidate: (fixture) => admin.tariff.update({ where: { id: fixture.tariffId }, data: { valid_from: new Date("2999-01-01T00:00:00.000Z") } }) },
      { label: "tabela não publicada", invalidate: (fixture) => admin.priceTable.update({ where: { id: fixture.priceTableId }, data: { status: "draft" } }) },
    ];
    for (const scenario of cases) {
      const fixture = await seed();
      await scenario.invalidate(fixture);
      await assert.rejects(
        repository.registerEntryComposition(draft(fixture)),
        (error: any) => error.reason === "no_current_tariff" && error.statusCode === 422,
        scenario.label,
      );
      assert.deepEqual(await counts(fixture.processId), { charges: 0, receipts: 0, events: 0 }, scenario.label);
    }
  });

  test("P-M03-03C-R2-03: mudança após resolução é recusada pela rota sem gravar", async () => {
    const { mapTariffRecord } = await import("../src/modules/tariffs/tariff-prisma.repository.js");
    const cases: Array<{
      label: string;
      invalidate: (fixture: Awaited<ReturnType<typeof seed>>) => Promise<unknown>;
    }> = [
      { label: "catálogo inativo", invalidate: (f) => admin.serviceCatalog.update({ where: { id: f.serviceCatalogId }, data: { is_active: false } }) },
      { label: "tarifa inativa", invalidate: (f) => admin.tariff.update({ where: { id: f.tariffId }, data: { is_active: false } }) },
      { label: "tarifa futura", invalidate: (f) => admin.tariff.update({ where: { id: f.tariffId }, data: { valid_from: new Date("2999-01-01T00:00:00.000Z") } }) },
      { label: "tabela não publicada", invalidate: (f) => admin.priceTable.update({ where: { id: f.priceTableId }, data: { status: "draft" } }) },
    ];
    for (const scenario of cases) {
      const fixture = await seed();
      const tariff = mapTariffRecord(await admin.tariff.findUniqueOrThrow({ where: { id: fixture.tariffId } }));
      let resolved = 0;
      let enteredWrite = 0;
      class ChangedBeforeWriteRepository extends RlsPrismaChargeRepository {
        override async registerEntryComposition(input: RegisterEntryCompositionInput) {
          // Esta porta só é chamada depois de o serviço resolver e validar os itens.
          assert.equal(resolved, 1, scenario.label);
          enteredWrite += 1;
          await scenario.invalidate(fixture);
          return super.registerEntryComposition(input);
        }
      }
      const service = new ChargeService(new ChangedBeforeWriteRepository(role.client), async () => {
        resolved += 1;
        return tariff;
      }, async () => ({ freeAllowance: null, quantityCap: null }));
      const app = express();
      app.use(express.json());
      app.use("/api/v1", createChargeRouter(async () => service));
      app.use((error: any, _request: unknown, response: any, _next: unknown) => {
        response.status(error?.statusCode ?? 500).json({ error: { reason: error?.reason ?? "internal_error" } });
      });
      const server: Server = app.listen(0, "127.0.0.1");
      await new Promise<void>((resolve) => server.once("listening", resolve));
      try {
        const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
        const response = await fetch(`${base}/api/v1/impound-processes/${fixture.processId}/entry-charges`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-tenant-id": fixture.tenantId,
            "x-user-id": fixture.actorUserId,
            "x-role": "tenant_admin",
            "x-permissions": "charging:create,charging:entry_items,screen:impound_charges",
          },
          body: JSON.stringify({ clientActionId: randomUUID(), items: [{ kind: "REMOVAL", serviceCatalogId: fixture.serviceCatalogId }] }),
        });
        assert.equal(response.status, 422, scenario.label);
        assert.equal((await response.json()).error.reason, "no_current_tariff", scenario.label);
        assert.equal(enteredWrite, 1, scenario.label);
        assert.deepEqual(await counts(fixture.processId), { charges: 0, receipts: 0, events: 0 }, scenario.label);
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    }
  });

  async function seed() {
    const slug = `m0303c-${randomUUID()}`;
    const tenant = await admin.tenant.create({ data: { name: slug, slug } });
    const actor = await insertUser(tenant.id);
    const profile = await admin.jurisdictionProfile.create({
      data: {
        tenant_id: tenant.id,
        name: "Perfil",
        scope: "PUBLIC_AGREEMENT",
        release_requirements: [],
      },
    });
    const catalog = await admin.serviceCatalog.create({
      data: { tenant_id: tenant.id, name: "Entrada", status: "active" },
    });
    const priceTable = await admin.priceTable.create({
      data: { tenant_id: tenant.id, name: "Tabela", status: "published" },
    });
    const tariff = await admin.tariff.create({
      data: {
        tenant_id: tenant.id,
        price_table_id: priceTable.id,
        service_catalog_id: catalog.id,
        name: "Tarifa",
        unit_price: "10.00",
        currency: "BRL",
        origin: "test",
        status: "active",
        billing_mode: "UNIT",
      },
    });
    const process = await admin.impoundProcess.create({
      data: {
        tenant_id: tenant.id,
        profile_id: profile.id,
        vehicle_unidentified: true,
        unidentified_reason: "Aguardando vistoria",
        origin_authority: "Autoridade",
        regime_scope: "PUBLIC_AGREEMENT",
        regime_owner_notif_days: 10,
        regime_notice_edict_day: 30,
        regime_auction_eligible_day: 60,
        regime_auction_edict_business_days: 15,
        regime_daily_model: "ROLLING_24H",
        regime_daily_cap: "SIX_MONTHS",
        regime_release_requirements: [],
      },
    });
    return {
      tenantId: tenant.id,
      actorUserId: actor,
      processId: process.id,
      serviceCatalogId: catalog.id,
      priceTableId: priceTable.id,
      tariffId: tariff.id,
    };
  }

  async function seedProcess(fixture: { tenantId: string; processId: string }): Promise<string> {
    const base = await admin.impoundProcess.findUniqueOrThrow({ where: { id: fixture.processId } });
    const created = await admin.impoundProcess.create({
      data: {
        tenant_id: fixture.tenantId,
        profile_id: base.profile_id,
        vehicle_unidentified: true,
        unidentified_reason: "Aguardando vistoria",
        origin_authority: "Autoridade",
        regime_scope: "PUBLIC_AGREEMENT",
        regime_owner_notif_days: 10,
        regime_notice_edict_day: 30,
        regime_auction_eligible_day: 60,
        regime_auction_edict_business_days: 15,
        regime_daily_model: "ROLLING_24H",
        regime_daily_cap: "SIX_MONTHS",
        regime_release_requirements: [],
      },
    });
    return created.id;
  }

  // Barreira determinística: o admin trava a linha do ator (FOR UPDATE); a FK dos inserts que citam o ator
  // (evento de custódia, recibo) espera por ela. Só soltamos quando `waiters` sessões do papel efêmero estão
  // em espera de trava (pg_stat_activity), ou seja, todas já passaram da busca do recibo.
  async function withActorBarrier<T>(
    actorUserId: string,
    waiters: number,
    start: () => Promise<T>[],
  ): Promise<PromiseSettledResult<T>[]> {
    let release!: () => void;
    const released = new Promise<void>((resolve) => { release = resolve; });
    let locked!: () => void;
    const lockHeld = new Promise<void>((resolve) => { locked = resolve; });
    const holder = admin.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM users WHERE id = ${actorUserId}::uuid FOR UPDATE`;
      locked();
      await released;
    }, { timeout: 60_000, maxWait: 10_000 });
    await lockHeld;
    const racers = Promise.allSettled(start());
    try {
      const deadline = Date.now() + 4_000; // abaixo do timeout de 5 s da transação interativa
      for (;;) {
        const [row] = await admin.$queryRaw<Array<{ n: number }>>`
          SELECT count(*)::int AS n FROM pg_stat_activity
          WHERE usename = ${role.roleName} AND wait_event_type = 'Lock'
        `;
        if ((row?.n ?? 0) >= waiters) break;
        if (Date.now() > deadline) {
          const sessions = await admin.$queryRaw<Array<Record<string, unknown>>>`
            SELECT state, wait_event_type, wait_event, left(query, 80) AS query FROM pg_stat_activity
            WHERE usename = ${role.roleName}
          `;
          release();
          await holder;
          const outcome = (await racers).map((r) => r.status === "fulfilled" ? "ok" : String((r.reason as Error)?.message ?? r.reason));
          throw new Error(`barreira: ${row?.n ?? 0}/${waiters} sessões em espera ${JSON.stringify(sessions)} ${JSON.stringify(outcome)}`);
        }
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
    } finally {
      release();
      await holder;
    }
    return racers;
  }

  async function insertUser(tenantId: string): Promise<string> {
    const id = (
      await admin.user.create({
        data: {
          tenant_id: tenantId,
          name: "Operador",
          email: `${randomUUID()}@example.test`,
        },
      })
    ).id;
    // recorte-patio-03r semente: concessão ORGANIZATION ao ator (só semente; nenhuma asserção muda).
    await admin.$executeRaw`INSERT INTO user_access_scopes (tenant_id, user_id, scope_type, created_by, updated_by)
      VALUES (${tenantId}::uuid, ${id}::uuid, 'ORGANIZATION', ${id}::uuid, ${id}::uuid)`;
    return id;
  }

  function draft(fixture: {
    tenantId: string;
    actorUserId: string;
    processId: string;
    serviceCatalogId: string;
    tariffId: string;
  }): RegisterEntryCompositionInput {
    return {
      ...fixture,
      clientActionId: randomUUID(),
      requestHash: "a".repeat(64),
      charges: [
        {
          tenantId: fixture.tenantId,
          processId: fixture.processId,
          kind: "REMOVAL",
          serviceCatalogId: fixture.serviceCatalogId,
          tariffId: fixture.tariffId,
          billingMode: "UNIT",
          informedQuantity: "1.00",
          franchise: null,
          itemCap: null,
          unitAmount: "10.00",
          currency: "BRL",
          actorId: fixture.actorUserId,
          occurredAt: new Date(),
        },
      ],
    };
  }

  async function counts(processId: string) {
    const [row] = await admin.$queryRaw<
      Array<{ charges: number; receipts: number; events: number }>
    >`
      SELECT
        (SELECT count(*)::int FROM process_charges WHERE process_id = ${processId}::uuid) charges,
        (SELECT count(*)::int FROM charge_entry_receipts WHERE process_id = ${processId}::uuid) receipts,
        (SELECT count(*)::int FROM custody_events WHERE process_id = ${processId}::uuid AND type = 'CHARGE_ACCRUAL') events
    `;
    return row!;
  }

  function receiptFailingClient(client: any, faults: { chargeWrites: number }): any {
    const bind = (target: any, value: any) => typeof value === "function" ? value.bind(target) : value;
    return new Proxy(client, {
      get(target, property) {
        if (property !== "$transaction") return bind(target, Reflect.get(target, property));
        return async (work: any, options?: any) => {
          if (typeof work !== "function") return target.$transaction(work, options);
          return target.$transaction(async (tx: any) => work(new Proxy(tx, {
            get(transaction, modelName) {
              if (modelName === "processCharge") {
                return new Proxy(transaction.processCharge, {
                  get(model, operation) {
                    if (operation !== "create") return bind(model, Reflect.get(model, operation));
                    return async (args: any) => {
                      const created = await model.create(args);
                      faults.chargeWrites++;
                      if (faults.chargeWrites === 2) throw new Error("second_charge_write_injected_failure");
                      return created;
                    };
                  },
                });
              }
              if (modelName !== "chargeEntryReceipt") return bind(transaction, Reflect.get(transaction, modelName));
              return new Proxy(transaction.chargeEntryReceipt, {
                get(model, operation) {
                  if (operation !== "create") return bind(model, Reflect.get(model, operation));
                  return async (args: any) => {
                    await model.create(args);
                    throw new Error("receipt_write_injected_failure");
                  };
                },
              });
            },
          })), options);
        };
      },
    });
  }
}
