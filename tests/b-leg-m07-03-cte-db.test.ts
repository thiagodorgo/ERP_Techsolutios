import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import test from "node:test";
import express from "express";
import type { PrismaClient } from "@prisma/client";
import { RlsPrismaChargeRepository } from "../src/modules/charging/charge-prisma.repository.js";
import { createChargeRouter } from "../src/modules/charging/charge.routes.js";
import { ChargeService } from "../src/modules/charging/charge.service.js";
import { parseCteIssueBody } from "../src/modules/fiscal/fiscal-document.validators.js";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { PrismaCteReservationRepository } from "../src/modules/fiscal/cte-reservation.repository.js";
import { dispatchNextPendingCte, resolveStalledCteDispatch } from "../src/modules/fiscal/cte-dispatch.jobs.js";
import { initializeCteSequenceInTx, PrismaCteSequenceRepository, reserveCteNumberInTx } from "../src/modules/fiscal/fiscal-sequence.repository.js";
import type { ProcessPartyRole } from "../src/modules/parties/process-party.types.js";
import { openPrismaKit } from "./helpers/ass-08c3-prisma-kit.js";
import { insertFilialSql } from "./helpers/yard-branch-seed.js";

test("T-03 trajeto validado preserva cidade, UF e IBGE no JSON do PostgreSQL", async () => {
  assert.ok(process.env.DATABASE_URL, "DATABASE_URL é obrigatória");
  const client = createPrismaClient(process.env.DATABASE_URL);
  try {
    const input = { recipientRole: "OWNER", client_action_id: "action-123", origin: { city: "Campinas", uf: "SP", ibge: "3509502" }, destination: { city: "Curitiba", uf: "PR", ibge: "4106902" } };
    const parsed = parseCteIssueBody(input);
    const rows = await client.$queryRaw<Array<{ snapshot: unknown }>>`SELECT ${JSON.stringify(parsed)}::jsonb AS snapshot`;
    assert.deepEqual(rows[0]?.snapshot, parsed);
  } finally {
    await client.$disconnect();
  }
});

async function seedCteSeries(owner: PrismaClient) {
  const suffix = randomUUID();
  const { id: tenantId } = await owner.tenant.create({
    data: { name: "Matriz sintética", slug: `cte-serie-${suffix}`, status: "active", modules: ["patios"] },
  });
  const branchId = await insertFilialSql(owner, tenantId);
  const { id: userId } = await owner.user.create({
    data: { tenant_id: tenantId, name: "Operador", email: `${suffix}@example.invalid`, status: "active" },
  });
  const key = { tenantId, issuerDocument: "0".repeat(14), series: "007", environment: "HOMOLOGATION" };
  const sequenceIdentity = { tenant_id: tenantId, issuer_document: key.issuerDocument, series: key.series, environment: key.environment };
  const yard = await owner.yard.create({ data: {
    tenant_id: tenantId, branch_id: branchId, name: "Pátio de ensaio", address: "Rua X, 1", city_ibge_code: "3550308",
  } });
  const regime = await owner.jurisdictionProfile.create({ data: {
    tenant_id: tenantId, name: "Perfil sintético", scope: "PUBLIC_AGREEMENT", daily_model: "ROLLING_24H", daily_cap: "SIX_MONTHS",
  } });
  const issuer = await owner.tenantFiscalSetting.create({ data: {
    tenant_id: tenantId, scope_type: "TENANT", issuer_document: key.issuerDocument, issuer_municipality_code: "3550308",
    credential_secret_ref: "synthetic-reference", status: "DRAFT", created_by: userId,
  } });
  await owner.fiscalCteProfile.create({ data: {
    tenant_id: tenantId, issuer_setting_id: issuer.id, version: 1, model: 57, uf: "SP", cfop: "9999",
    series: key.series, environment: key.environment,
    nature: "Operação sintética", source_ref: "fixtures/cte-synthetic.txt:12", created_by: userId,
  } });
  const classification = await owner.fiscalServiceClassification.create({ data: {
    tenant_id: tenantId, service_code: "06.04", description: "Transporte sintético", is_cte: true,
    created_by: userId, updated_by: userId,
  } });
  const makeRequest = async (plate: string, chargeAmount = "100.00") => {
    const [process] = await owner.$queryRaw<Array<{ id: string }>>`
      INSERT INTO impound_processes
        (tenant_id, profile_id, yard_id, branch_id, origin_authority, status, entered_at, vehicle_plate, vehicle_brand, vehicle_model, vehicle_color)
      VALUES
        (${tenantId}::uuid, ${regime.id}::uuid, ${yard.id}::uuid, ${branchId}::uuid, 'Autoridade sintética', 'RELEASED', now(),
          ${plate}, 'Fabricante sintético', 'Modelo sintético', 'Prata')
      RETURNING id
    `;
    assert.ok(process);
    const now = new Date();
    await owner.fiscalCteTransportConfirmation.create({ data: {
      tenant_id: tenantId, process_id: process.id, version: 1, confirmed_by_user_id: userId, confirmed_at: now,
      origin_city: "São Paulo", origin_uf: "SP", origin_ibge: "3550308",
      destination_city: "Santos", destination_uf: "SP", destination_ibge: "3548500",
    } });
    const charge = await owner.processCharge.create({ data: {
      tenant_id: tenantId, process_id: process.id, kind: "REMOVAL", unit_amount: chargeAmount, total_amount: chargeAmount, settled_at: now,
    } });
    const recipient: ProcessPartyRole = {
      id: randomUUID(), tenantId, processId: process.id, partyId: randomUUID(), role: "OWNER",
      source: "test", effectiveAt: now, createdAt: now,
      snapshot: {
        displayName: "Tomador sintético", documentType: "CPF", documentKey: "39053344705", recordedAt: now.toISOString(),
        documents: [], contacts: [
          { kind: "ADDRESS", source: "test", street: "Rua Exemplo", city: "Campinas",
            state: "SP", neighborhood: "Centro", postalCode: "13010000", ibgeCode: "3509502" },
          { kind: "PHONE", source: "test", phone: "1900000000" },
        ],
      },
    };
    return {
      identity: { tenantId, processId: process.id, actorId: userId, clientActionId: randomUUID(), payloadDigest: "a".repeat(64) },
      steps: {
        authorize: async (_tx: unknown, yardId: string | null) => assert.equal(yardId, yard.id),
        prepare: async () => ({
          sequence: key, yardId: yard.id, profileVersion: 1, confirmationVersion: 1, serviceSnapshot: {}, recipient,
          items: [{ chargeId: charge.id, classificationId: classification.id }],
        }),
      },
    };
  };
  return { key, sequenceIdentity, makeRequest, userId };
}

test("P-03-9 DB: a rota recusa desconto acima do líquido sem alterar o encargo pago nem gravar evento", async () => {
  const url = process.env.DATABASE_URL;
  assert.ok(url, "DATABASE_URL é obrigatória");
  const kit = await openPrismaKit(url, "cte_discount_net");
  try {
    const { makeRequest, userId } = await seedCteSeries(kit.owner);
    const { identity: { tenantId, processId } } = await makeRequest("TSQ3A09", "120.00");
    const where = { tenant_id: tenantId, process_id: processId };
    const transport = await kit.owner.processCharge.findFirstOrThrow({ where: { ...where, kind: "REMOVAL" } });
    await kit.owner.userAccessScope.create({ data: {
      tenant_id: tenantId, user_id: userId, scope_type: "ORGANIZATION", created_by: userId, updated_by: userId,
    } });
    const charges = new RlsPrismaChargeRepository(kit.role.client);
    const service = new ChargeService(charges, async () => undefined, undefined, undefined, undefined,
      undefined, undefined, (actor, id) => withTenantRls(kit.role.client, actor.tenantId, (tx) =>
        tx.impoundProcess.findFirstOrThrow({ where: { tenant_id: actor.tenantId, id } })));
    const app = express();
    app.use(express.json());
    app.use("/api/v1", createChargeRouter(async () => service));
    const server = app.listen(0, "127.0.0.1");
    try {
      await once(server, "listening");
      const port = (server.address() as AddressInfo).port;
      const before = await kit.owner.custodyEvent.count({ where });
      const response = await fetch(`http://127.0.0.1:${port}/api/v1/impound-processes/${processId}/charges`, {
        method: "POST",
        headers: {
          "content-type": "application/json", "x-tenant-id": tenantId, "x-user-id": userId,
          "x-role": "tenant_admin", "x-permissions": "charging:create,screen:impound_charges",
        },
        body: JSON.stringify({
          kind: "ADJUSTMENT", unit_amount: "150.00", total_amount: "-150.00",
          adjustment_of_charge_id: transport.id, description: "Desconto solicitado",
        }),
      });
      assert.equal(response.status, 422);
      assert.deepEqual(await response.json(), {
        error: { code: "CHARGE_INVALID", reason: "transport_discount_exceeds_net", message: "O desconto excede o valor líquido do transporte." },
      });
      assert.deepEqual(await kit.owner.processCharge.findMany({ where }), [transport]);
      assert.equal(await kit.owner.custodyEvent.count({ where }), before);
    } finally {
      await new Promise<void>((done, reject) => server.close((error) => error ? reject(error) : done()));
    }
  } finally {
    await kit.close();
  }
});

test("P-CTE-VALOR-LIQUIDO DB grava líquido no documento e item; zero não consome número nem grava", async () => {
  assert.ok(process.env.DATABASE_URL, "DATABASE_URL é obrigatória");
  const kit = await openPrismaKit(process.env.DATABASE_URL, "cte_invoice_net");
  try {
    const { owner } = kit;
    const { key, makeRequest, userId } = await seedCteSeries(owner);
    const positive = await makeRequest("TSQ7A01", "100.01");
    const zero = await makeRequest("TSQ7A02", "100.00");
    for (const [request, discount] of [[positive, "-20.00"], [zero, "-100.00"]] as const) {
      const where = { tenant_id: key.tenantId, process_id: request.identity.processId };
      const charge = await owner.processCharge.findFirstOrThrow({ where: { ...where, kind: "REMOVAL" } });
      const paidAt = new Date(charge.created_at.getTime() + 1000);
      await owner.processCharge.update({ where: { id: charge.id }, data: { settled_at: paidAt, updated_at: paidAt } });
      await owner.processCharge.create({ data: {
        ...where, kind: "ADJUSTMENT", adjustment_of_charge_id: charge.id,
        unit_amount: discount.slice(1), total_amount: discount, currency: charge.currency,
        created_at: new Date(paidAt.getTime() - 1000), updated_at: paidAt,
      } });
    }
    const profile = await owner.fiscalCteProfile.findFirstOrThrow({ where: { tenant_id: key.tenantId } });
    await withTenantRls(kit.role.client, key.tenantId, (tx) => initializeCteSequenceInTx(tx, {
      key, profileId: profile.id, actorId: userId, confirmedLastNumber: 6, now: new Date(),
    }));
    const repository = new PrismaCteReservationRepository(kit.role.client);
    const where = { tenant_id: key.tenantId };
    const state = async () => ({
      sequences: await owner.fiscalSequence.findMany({ where, orderBy: { series: "asc" } }),
      documents: await owner.fiscalCteDocument.findMany({ where, orderBy: { id: "asc" } }),
      items: await owner.fiscalCteItem.findMany({ where, orderBy: { id: "asc" } }),
      uses: await owner.fiscalChargeUse.findMany({ where, orderBy: { charge_id: "asc" } }),
      charges: await owner.processCharge.findMany({ where, orderBy: { id: "asc" } }),
    });
    const beforeZero = await state();
    await assert.rejects(repository.reserve(zero.identity, zero.steps),
      { statusCode: 422, reason: "cte_without_billable_transport" });
    assert.deepEqual(await state(), beforeZero);

    const reserved = await repository.reserve(positive.identity, positive.steps);
    assert.equal(reserved.document.total_amount.toFixed(2), "80.01");
    assert.equal(reserved.document.number, 7);
    const items = await owner.fiscalCteItem.findMany({ where: { ...where, document_id: reserved.document.id } });
    assert.equal(items.length, 1);
    assert.equal(items[0]!.amount_snapshot.toFixed(2), "80.01");
    const afterReserve = await state();
    assert.deepEqual(afterReserve.charges, beforeZero.charges);
    assert.equal((await repository.reserve(positive.identity, positive.steps)).replayed, true);
    assert.deepEqual(await state(), afterReserve);
  } finally {
    await kit.close();
  }
});

test("T-06/T-07/T-08 DB: série exige confirmação, reverte reserva e preserva o número após rejeição do penúltimo", async () => {
  const url = process.env.DATABASE_URL;
  assert.ok(url, "DATABASE_URL é obrigatória");
  const kit = await openPrismaKit(url, "cte_sequence");
  try {
    const owner: PrismaClient = kit.owner;
    const runtime = kit.role.client;
    const { key, sequenceIdentity, makeRequest, userId } = await seedCteSeries(owner);
    const repository = new PrismaCteReservationRepository(runtime);
    const first = await makeRequest("TSQ1A00");
    const second = await makeRequest("TSQ1A01");
    const sequenceFilter = { ...sequenceIdentity, document_type: "CTE", model: 57 };
    const readSeries = () => owner.fiscalSequence.findFirstOrThrow({ where: sequenceFilter });

    await assert.rejects(repository.reserve(first.identity, first.steps), { statusCode: 422, reason: "sequence_not_initialized" });
    assert.equal(await owner.fiscalSequence.count({ where: sequenceFilter }), 0);
    assert.equal(await owner.fiscalCteDocument.count({ where: { tenant_id: key.tenantId } }), 0);
    const profile = await owner.fiscalCteProfile.findFirstOrThrow({ where: { tenant_id: key.tenantId } });
    const actor = { tenantId: key.tenantId, userId, permissions: ["fiscal_config:manage"], roles: [] };
    const sequenceInitializer = new PrismaCteSequenceRepository(runtime);
    await assert.rejects(sequenceInitializer.initialize(actor, {
      profile_id: profile.id, confirmed_last_number: 6,
    }, async () => undefined), { statusCode: 422, reason: "cte_sequence_profile_required" });
    assert.equal(await owner.fiscalSequence.count({ where: sequenceFilter }), 0);

    const now = new Date();
    const confirm = (number: number) => withTenantRls(runtime, key.tenantId, (tx) =>
      initializeCteSequenceInTx(tx, {
        key, profileId: profile.id, actorId: userId, confirmedLastNumber: number, now,
      }));
    assert.deepEqual(await confirm(6), { confirmedLastNumber: 6, nextNumber: 7, initializedAt: now, replayed: false });
    assert.equal((await confirm(6)).replayed, true);
    await assert.rejects(confirm(700), { statusCode: 409, reason: "cte_sequence_confirmation_conflict" });
    const audit = await owner.auditLog.findMany({
      where: { tenant_id: key.tenantId, entity_id: profile.id, action: "fiscal.cte_sequence.initialized" },
      select: { actor_user_id: true, metadata: true },
    });
    assert.deepEqual(audit, [{ actor_user_id: userId, metadata: { confirmedLastNumber: 6 } }]);
    const abort = new Error("Falha simulada após reservar o número");
    let rolledBackNumber: number | undefined;
    await assert.rejects(withTenantRls(runtime, key.tenantId, async (tx) => {
      rolledBackNumber = await reserveCteNumberInTx(tx, key);
      throw abort;
    }), (error) => error === abort);
    assert.equal(rolledBackNumber, 7);
    assert.equal((await readSeries()).next_number, 7);

    const reservations = await Promise.all([
      repository.reserve(first.identity, first.steps),
      repository.reserve(second.identity, second.steps),
    ]);
    const [earlier, later] = reservations.map(({ document }) => document).sort((a, b) => a.number - b.number);
    assert.ok(earlier && later);
    assert.deepEqual([earlier.number, later.number], [7, 8]);
    assert.equal((await readSeries()).next_number, 9);

    await owner.fiscalCteDocument.update({ where: { id: earlier.id }, data: {
      status: "PROCESSING", dispatch_state: "SENT", dispatch_generation: 1,
    } });
    const authorized = await owner.fiscalCteDocument.update({ where: { id: later.id }, data: {
      status: "CONFIRMED", dispatch_state: "DONE", confirmed_at: new Date(),
    } });
    assert.deepEqual(await repository.recordDefinitiveRejection({
      tenantId: key.tenantId, processId: earlier.process_id, documentId: earlier.id, generation: 1, failureCode: "501",
    }), { rejected: true, numberReturned: false });
    assert.equal((await readSeries()).next_number, 9);
    const rejected = await owner.fiscalCteDocument.findUniqueOrThrow({ where: { id: earlier.id } });
    assert.deepEqual([rejected.status, rejected.number, rejected.failure_code], ["REJECTED", 7, "501"]);
    assert.deepEqual(await owner.fiscalCteDocument.findUniqueOrThrow({ where: { id: later.id } }), authorized);
    const occupancy = await owner.fiscalChargeUse.findMany({
      where: { tenant_id: key.tenantId, document_type: "CTE", released_at: null }, select: { document_id: true },
    });
    assert.deepEqual(occupancy, [{ document_id: later.id }]);
  } finally {
    await kit.close();
  }
});


test("T-09-db mantém número e intenção quando a resposta se perde depois de SENT", async () => {
  const url = process.env.DATABASE_URL;
  assert.ok(url, "DATABASE_URL é obrigatória");
  const kit = await openPrismaKit(url, "cte_dispatch");
  // O despacho passa pela trava da virada (runCutoverWork), que importa src/database/prisma.js e fixa o cliente do
  // processo. Ele tem de nascer no banco deste kit; senão a rota provada no fim lê o banco principal.
  const registry = globalThis as typeof globalThis & { prisma?: PrismaClient };
  const previousClient = registry.prisma;
  registry.prisma = kit.role.client;
  try {
    const { owner } = kit;
    const { key, sequenceIdentity, makeRequest, userId } = await seedCteSeries(owner);
    await owner.fiscalSequence.create({ data: {
      ...sequenceIdentity, confirmed_last_number: 6, next_number: 7, confirmed_by: userId,
    } });
    const repository = new PrismaCteReservationRepository(kit.role.client);
    const request = await makeRequest("TSQ1A02");
    const { document } = await repository.reserve(request.identity, request.steps);
    const readDocument = () => owner.fiscalCteDocument.findUniqueOrThrow({ where: { id: document.id } });
    const now = new Date();
    const issuedKeys: string[] = [];
    const statesBeforeIssue: string[] = [];
    const lookedUpKeys: string[] = [];
    const dependencies = {
      repository,
      channelOpen: () => true,
      issuer: {
        async issue({ stableKey }: { stableKey: string }): Promise<never> {
          issuedKeys.push(stableKey);
          statesBeforeIssue.push((await readDocument()).dispatch_state);
          throw new Error("Conexão perdida após o envio");
        },
        async lookup(stableKey: string) {
          lookedUpKeys.push(stableKey);
          return { kind: "accepted", externalId: "referencia-sintetica" } as const;
        },
      },
    };

    assert.equal(await dispatchNextPendingCte(key.tenantId, { ...dependencies, channelOpen: () => false }, now), "closed");
    assert.equal((await readDocument()).dispatch_state, "PENDING");
    assert.equal(await dispatchNextPendingCte(key.tenantId, dependencies, now), "unknown");
    const unknown = await readDocument();
    assert.deepEqual([unknown.number, unknown.status, unknown.dispatch_state], [7, "UNKNOWN", "UNKNOWN"]);
    assert.equal(await resolveStalledCteDispatch(key.tenantId, dependencies, now), "idle");
    assert.equal(await resolveStalledCteDispatch(key.tenantId, dependencies, new Date(now.getTime() + 60_000)), "accepted");
    assert.deepEqual(issuedKeys, lookedUpKeys);
    assert.equal(issuedKeys.length, 1);
    assert.deepEqual(statesBeforeIssue, ["SENT"]);
    const recovered = await readDocument();
    assert.deepEqual([recovered.number, recovered.status, recovered.dispatch_state], [7, "PROCESSING", "DONE"]);
    assert.equal(recovered.external_id, "referencia-sintetica");
    assert.equal(await owner.fiscalCteDocument.count({ where: { tenant_id: key.tenantId } }), 1);
    assert.equal((await owner.fiscalSequence.findFirstOrThrow({ where: sequenceIdentity })).next_number, 8);
    await proveCteReadRoute(owner, kit.role.client, recovered);
  } finally {
    registry.prisma = previousClient;
    await kit.close();
  }
});


async function proveCteReadRoute(owner: PrismaClient, runtime: PrismaClient, document: {
  tenant_id: string; process_id: string; yard_id: string; id: string; number: number;
}) {
  const { env } = await import("../src/config/env.js");
  const registry = globalThis as typeof globalThis & { prisma?: PrismaClient };
  const previousClient = registry.prisma;
  const previousPersistence = env.CORE_SAAS_PERSISTENCE;
  registry.prisma = runtime;
  env.CORE_SAAS_PERSISTENCE = "prisma";

  try {
    const { createApp } = await import("../src/app.js");
    const { signAccessToken } = await import("../src/modules/auth/index.js");
    const { PrismaCoreSaasService } = await import("../src/modules/core-saas/services/prisma-core-saas.service.js");
    const { PrismaCoreSaasStore } = await import("../src/modules/core-saas/store/prisma-core-saas.store.js");

    const tenantId = document.tenant_id;
    const role = await owner.role.create({ data: { tenant_id: tenantId, key: "auditor", name: "Leitor fiscal", scope: "tenant" } });
    const readPermission = await owner.permission.upsert({
      where: { key: "fiscal_documents:read" },
      create: { key: "fiscal_documents:read", description: "Consultar documentos fiscais" },
      update: {},
    });
    await owner.rolePermission.create({ data: { role_id: role.id, permission_id: readPermission.id } });
    const otherYard = await owner.yard.create({
      data: { tenant_id: tenantId, branch_id: await insertFilialSql(owner, tenantId), name: "Pátio fiscal Dois",
        address: "Rua Dois, 2", city_ibge_code: "3550308" },
    });

    async function session(yardId: string) {
      const email = `consulta-cte-${randomUUID()}@example.invalid`;
      const user = await owner.user.create({ data: { tenant_id: tenantId, name: "Leitor fiscal", email, status: "active" } });
      await owner.userRoleAssignment.create({ data: { tenant_id: tenantId, user_id: user.id, role_id: role.id } });
      await owner.userAccessScope.create({
        data: { tenant_id: tenantId, user_id: user.id, scope_type: "YARD", yard_id: yardId, created_by: user.id, updated_by: user.id },
      });
      return signAccessToken({ user_id: user.id, tenant_id: tenantId, email, roles: [role.key] });
    }

    const localToken = await session(document.yard_id);
    const otherYardToken = await session(otherYard.id);
    const server = createApp(new PrismaCoreSaasService(new PrismaCoreSaasStore(runtime), runtime)).listen(0, "127.0.0.1");
    await once(server, "listening");
    try {
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/impound-processes`;
      async function read(id: string, token: string) {
        const response = await fetch(`${base}/${id}/cte`, {
          headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15_000),
        });
        return { status: response.status, body: await response.json() };
      }
      assert.deepEqual(await read(document.process_id, localToken), {
        status: 200,
        body: { data: [{
          id: document.id, documentType: "CTE", number: document.number, status: "PROCESSING", issuedAt: null, canCancel: false,
          // O trem AE acrescentou o bloco aditivo details à vista de leitura do CTE; os valores vêm do
          // seed fixo do arquivo: pátio "Pátio de ensaio" (linha 47), tomador "Tomador sintético" (linha 88)
          // e cobrança padrão "100.00" (linha 65) — conferidos contra a resposta medida no log da rodada.
          details: {
            accessKey: null, currency: "BRL", destination: "Santos/SP", origin: "São Paulo/SP",
            recipientName: "Tomador sintético", totalAmount: "100.00", yardName: "Pátio de ensaio",
          },
        }] },
      });
      const missing = await read(randomUUID(), localToken);
      assert.equal(missing.status, 404);
      assert.deepEqual(await read(document.process_id, otherYardToken), missing);
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  } finally {
    registry.prisma = previousClient;
    env.CORE_SAAS_PERSISTENCE = previousPersistence;
  }
}
