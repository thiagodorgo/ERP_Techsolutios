// B-LEG-M07-04 · A4 — "índice parcial barra duas vivas (prova por inserção direta no banco)".
// O INSERT concorrente que cai em 23505 devolve o documento já existente, sem segunda nota.
//
// A corrida é DETERMÍNICA: um escritor concorrente (inserção direta em transação administrativa
// ABERTA, sem commit) ocupa a chave viva (tenant_id, charge_id, document_type) do índice parcial
// fiscal_documents_live_charge_type_key. A reserva do produto passa pelo pré-cheque (a linha não
// commitada é invisível em READ COMMITTED) e PARA no INSERT, esperando o desfecho da transação
// concorrente; a barreira escopada (pg-barrier P4) só libera o commit depois de medir o INSERT
// preso. O concorrente commita, o produto cai em 23505 de verdade, e a regra de recuperação
// (reserve → catch isUniqueViolation → reconcileUniqueViolation,
// src/modules/fiscal/fiscal-document-prisma.repository.ts) tem de devolver o documento do
// vencedor (replayed) — nunca um erro cru, nunca uma segunda nota viva.
// Em seguida a segunda frase de A4: cancelada libera o item e nova emissão (reissue explícito)
// cria a segunda linha.
//
// VERMELHO-CONTROLE (qual regra, removida, derruba este teste):
// - RC1: remover o catch `if (!isUniqueViolation(error)) throw error; return this.reconcileUniqueViolation(...)`
//   de reserve() (fiscal-document-prisma.repository.ts) — o P2002 sobe cru e a asserção
//   "reconcilia o 23505 devolvendo o documento" fica vermelha.
// - RC2: derrubar o índice parcial fiscal_documents_live_charge_type_key (ou tirar 'DRAFT' do
//   predicado) — o INSERT do produto não conflita: ou a barreira "reserva presa no INSERT" dá
//   timeout, ou nascem duas notas vivas e a contagem "uma nota só" fica vermelha.
//
// Prova sob papel de aplicação NOSUPERUSER NOBYPASSRLS (padrão migration-drill-db:148), com
// RLS FORCE valendo para o INSERT e para a reconciliação do produto.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { Prisma } from "@prisma/client";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { PrismaFiscalDocumentRepository } from "../src/modules/fiscal/fiscal-document-prisma.repository.js";
import { computePayloadDigest, type ReserveFiscalDocumentInput } from "../src/modules/fiscal/fiscal-document.repository.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import {
  assertApplicationNamePropagated,
  buildApplicationName,
  waitForOwnBlockedStatement,
  withApplicationName,
} from "./helpers/pg-barrier.js";
import { sweepTenant } from "./helpers/sweep-tenant.js";
import { insertFilialSql } from "./helpers/yard-branch-seed.js";

const connectionString = process.env.DATABASE_URL;
const now = new Date("2026-12-28T12:00:00Z");

// Barreira escopada (pg-barrier P4): as conexões do produto carregam este application_name e a
// espera só se satisfaz com statement bloqueado DA PRÓPRIA suíte.
const APPLICATION = buildApplicationName("m0704a4");

type Seed = { readonly input: ReserveFiscalDocumentInput; readonly yardId: string };

async function seed(db: ReturnType<typeof createPrismaClient>, tenants: string[]): Promise<Seed> {
  const tenant = await db.tenant.create({ data: { name: "Emissao concorrente A4", slug: "a4-" + randomUUID() } });
  tenants.push(tenant.id);
  const tenantId = tenant.id;
  return withTenantRls(db, tenantId, async (tx) => {
    const { id: actorId } = await tx.user.create({
      data: { tenant_id: tenantId, name: "Operador sintetico", email: randomUUID() + "@example.invalid", status: "active" },
    });
    const { id: yardId } = await tx.yard.create({
      data: { tenant_id: tenantId, branch_id: await insertFilialSql(tx, tenantId), name: "Patio sintetico", address: "Rua Teste 1", city_ibge_code: "3550308" },
    });
    const profile = await tx.jurisdictionProfile.create({
      data: { tenant_id: tenantId, name: "Perfil A4", scope: "PUBLIC_AGREEMENT" },
    });
    const issuerSetting = await tx.tenantFiscalSetting.create({
      data: {
        tenant_id: tenantId, status: "ACTIVE", scope_type: "TENANT", issuer_document: "12345678000190",
        issuer_municipality_code: "3550308", credential_secret_ref: "secret://fiscal/teste",
        dps_series: "00023", created_by: actorId, approved_by: actorId, approved_at: now,
      },
    });
    const classification = await tx.fiscalServiceClassification.create({
      data: {
        tenant_id: tenantId, description: "Remocao", service_code: "06.04", status: "ACTIVE",
        is_withheld: false, is_cte: false, approved_by: actorId, approved_at: now, created_by: actorId, updated_by: actorId,
      },
    });
    const rule = await tx.fiscalTaxRule.create({
      data: {
        tenant_id: tenantId, yard_id: yardId, scope_type: "YARD", tax_level: "MUNICIPAL", tax_code: "ISS",
        rate_percent: new Prisma.Decimal(5), regime: "1", status: "ACTIVE",
        approved_by: actorId, approved_at: now, created_by: actorId,
      },
    });
    const [process] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO impound_processes (tenant_id, profile_id, origin_authority, vehicle_unidentified, unidentified_reason,
        status, entered_at, yard_id, removal_document_number, custody_seq_head)
      VALUES (${tenantId}::uuid, ${profile.id}::uuid, 'Autoridade sintetica', true, 'Identificacao pendente',
        'RELEASED', ${now}, ${yardId}::uuid, ${"A4-" + randomUUID()}, 0)
      RETURNING id
    `;
    assert.ok(process);
    const { id: chargeId } = await tx.processCharge.create({
      data: {
        tenant_id: tenantId, process_id: process.id, kind: "REMOVAL", description: "Remocao",
        quantity: 1, unit_amount: "10.01", total_amount: "10.01", currency: "BRL", settled_at: now,
      },
    });
    return {
      yardId,
      input: {
        tenantId, actorId, processId: process.id, chargeId, now, clientActionId: randomUUID(),
        recipient: {
          role: "OWNER", partyId: randomUUID(), displayName: "Tomador sintetico", documentType: "CPF", documentKey: "39053344705",
          street: "Rua Teste", number: "1", neighborhood: "Centro", city: "Sao Paulo", state: "SP", postalCode: "01001000", ibgeCode: "3550308",
        },
        classification: {
          id: classification.id, tenantId, serviceCode: "06.04", description: "Remocao",
          isWithheld: false, isCte: false, status: "ACTIVE", createdBy: actorId, createdAt: now,
        },
        taxRule: {
          id: rule.id, tenantId, yardId, scopeType: "YARD", taxLevel: "MUNICIPAL", taxCode: "ISS",
          ratePercent: "5", regime: "1", status: "ACTIVE", approvedBy: actorId, approvedAt: now, createdBy: actorId, createdAt: now,
        },
        issuerSetting: {
          id: issuerSetting.id, tenantId, scopeType: "TENANT", issuerDocument: issuerSetting.issuer_document,
          issuerMunicipalityCode: issuerSetting.issuer_municipality_code, credentialSecretRef: "secret://fiscal/teste",
          dpsSeries: "00023", status: "ACTIVE", createdBy: actorId, createdAt: now,
        },
      },
    };
  });
}

async function countDocuments(db: ReturnType<typeof createPrismaClient>, tenantId: string, chargeId: string, liveOnly: boolean): Promise<number> {
  const rows = await withTenantRls(db, tenantId, (tx) =>
    tx.$queryRaw<Array<{ n: number }>>`
      SELECT count(*)::int AS n FROM fiscal_documents
      WHERE charge_id = ${chargeId}::uuid
        ${liveOnly ? Prisma.sql`AND status IN ('DRAFT','PROCESSING','UNKNOWN','CONFIRMED','CANCELLING')` : Prisma.empty}`,
  );
  return rows[0]!.n;
}

test("A4 PostgreSQL | INSERT concorrente que cai em 23505 devolve o documento ja existente, sem segunda nota; cancelada libera o item", {
  skip: !connectionString && "Roda no job backend-postgres.",
}, async () => {
  assert.ok(connectionString);
  const db = createPrismaClient(connectionString);
  const tenants: string[] = [];
  let role: EphemeralRole | undefined;
  try {
    const { input, yardId } = await seed(db, tenants);
    const tenantId = input.tenantId;
    role = await createEphemeralRole(db, connectionString, (url) => createPrismaClient(withApplicationName(url, APPLICATION)));

    // A prova roda sob papel de aplicacao sem bypass (padrao migration-drill-db:148).
    const flags = await role.client.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>(
      "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user",
    );
    assert.deepEqual(flags, [{ rolsuper: false, rolbypassrls: false }], "papel NOSUPERUSER NOBYPASSRLS");
    await assertApplicationNamePropagated(role.client, APPLICATION);
    const repository = new PrismaFiscalDocumentRepository(role.client);

    // Escritor concorrente: insercao DIRETA (admin, sem GUC/RLS) ocupando a chave viva do indice
    // parcial, em transacao ABERTA. O pre-cheque do produto nao a ve; o indice ve.
    const digest = computePayloadDigest(input);
    let releaseBlocker!: () => void;
    const blockerReleased = new Promise<void>((resolve) => { releaseBlocker = resolve; });
    let signalBlockerRow!: () => void;
    const blockerRowInserted = new Promise<void>((resolve) => { signalBlockerRow = resolve; });
    let blockerId = "";
    const blocker = db.$transaction(async (tx) => {
      // O produto trava o processo (D7_PROCESS_LOCK) antes do INSERT. Com as chaves estrangeiras ligadas, a linha do
      // concorrente seguraria o processo e o produto pararia na trava, sem chegar ao indice unico que A4 prova.
      // Em modo replica ficam desligados as FKs e o gatilho de uso da cobranca; o uso e gravado a mao logo abaixo.
      await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
      const [row] = await tx.$queryRawUnsafe<Array<{ id: string }>>(
        `INSERT INTO fiscal_documents (tenant_id, process_id, charge_id, yard_id, document_type, status,
           total_amount, currency, recipient_role, recipient_snapshot, classification_id, tax_rule_id,
           issuer_setting_id, service_snapshot, actor_id, client_action_id, payload_digest, dispatch_state,
           created_by, updated_by)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4::uuid,'NFSE','DRAFT',10.01,'BRL','OWNER',$5::jsonb,$6::uuid,$7::uuid,
           $8::uuid,$9::jsonb,$10::uuid,$11,$12,'PENDING',$10::uuid,$10::uuid)
         RETURNING id`,
        tenantId, input.processId, input.chargeId, yardId,
        JSON.stringify(input.recipient), input.classification.id, input.taxRule.id,
        input.issuerSetting.id, JSON.stringify({ serviceCode: "06.04" }), input.actorId,
        input.clientActionId, digest,
      );
      blockerId = row!.id;
      await tx.$executeRawUnsafe(
        `INSERT INTO fiscal_charge_uses (tenant_id, charge_id, document_type, document_id)
         VALUES ($1::uuid, $2::uuid, 'NFSE', $3::uuid)`,
        tenantId, input.chargeId, blockerId,
      );
      signalBlockerRow();
      await blockerReleased;
    }, { maxWait: 60_000, timeout: 120_000 });
    await blockerRowInserted;

    // O produto congela ENTRE o pre-cheque e o INSERT: a barreira so libera o commit do
    // concorrente depois de medir o INSERT do produto preso no indice unico.
    const racer = repository.reserve(input).then(
      (value) => ({ ok: true as const, value }),
      (error: unknown) => ({ ok: false as const, error }),
    );
    try {
      await waitForOwnBlockedStatement(db, {
        applicationName: APPLICATION,
        fragment: 'INTO "public"."fiscal_documents"',
        label: "reserva presa no INSERT da nota viva (corrida 23505)",
        timeoutMs: 30_000,
      });
    } finally {
      releaseBlocker();
      await blocker;
    }

    const outcome = await racer;
    assert.equal(
      outcome.ok, true,
      `a reserva reconcilia o 23505 em vez de propagar erro cru: ${String((outcome as { error?: unknown }).error)}`,
    );
    const { document, replayed } = (outcome as { ok: true; value: { document: { id: string }; replayed: boolean } }).value;
    assert.equal(replayed, true, "o 23505 reconcilia como replay da chave (tenant, ator, client_action_id)");
    assert.equal(document.id, blockerId, "devolve o documento ja existente — a linha do concorrente vencedor");
    assert.equal(await countDocuments(db, tenantId, input.chargeId, true), 1, "uma nota viva so: o 23505 nao criou segunda linha");

    // Segunda frase de A4: cancelada libera o item; nova emissao (reissue explicito) cria a segunda linha.
    await db.$executeRawUnsafe(
      `UPDATE fiscal_documents SET status = 'CANCELLED', cancelled_at = now() WHERE id = $1::uuid`,
      blockerId,
    );
    const reissued = await repository.reserve({ ...input, clientActionId: randomUUID(), reissue: true });
    assert.equal(reissued.replayed, false, "reemissao apos cancelamento nao e replay");
    assert.notEqual(reissued.document.id, blockerId, "a reemissao cria nova linha");
    assert.equal(await countDocuments(db, tenantId, input.chargeId, true), 1, "a cancelada saiu do recorte vivo");
    assert.equal(await countDocuments(db, tenantId, input.chargeId, false), 2, "nova emissao cria segunda linha no historico");
  } finally {
    try {
      await role?.drop();
    } finally {
      try {
        for (const tenant of tenants) await sweepTenant(db, tenant, []);
      } finally {
        await db.$disconnect();
      }
    }
  }
});
