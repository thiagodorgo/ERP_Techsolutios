import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { PrismaClient } from "@prisma/client";
import { parseCteIssueBody } from "../src/modules/fiscal/fiscal-document.validators.js";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { PrismaCteReservationRepository } from "../src/modules/fiscal/cte-reservation.repository.js";
import { reserveCteNumberInTx } from "../src/modules/fiscal/fiscal-sequence.repository.js";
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
  const makeRequest = async (plate: string) => {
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
      tenant_id: tenantId, process_id: process.id, kind: "REMOVAL", unit_amount: "100.00", total_amount: "100.00", settled_at: now,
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
    await owner.fiscalSequence.create({ data: {
      ...sequenceIdentity, confirmed_last_number: 6, next_number: 7, confirmed_by: userId,
    } });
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
