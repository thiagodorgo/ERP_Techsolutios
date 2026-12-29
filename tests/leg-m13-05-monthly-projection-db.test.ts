// B-LEG-M13-05 fatia e — teste -db da projeção batelada: leitura real de pessoas, pares, observações
// e documento fiscal com vínculo forte (processo+pátio+organização), gates por superfície, trilha de
// leitura com finalidade e isolamento entre organizações. Roda no job backend-postgres (DATABASE_URL
// do Postgres 16 descartável com migrações aplicadas).
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { Prisma, PrismaClient } from "@prisma/client";

import { withTenantRls } from "../src/database/rls.js";
import { LEGACY_ARCHIVE_SOURCE_SYSTEM } from "../src/modules/legacy-archive/legacy-archive.types.js";
import { LEGACY_HISTORICAL_RECORD_TARGET_MODEL } from "../src/modules/legacy-import/legacy-import.types.js";
import {
  MONTHLY_PROJECTION_PERSONAL_PURPOSE,
  readMonthlyAuthorityProjection,
  type MonthlyProjectionKey,
  type MonthlyProjectionReadRequest,
} from "../src/modules/reports/monthly-authority.projection.js";

const digits = (length: number) =>
  Array.from({ length }, () => String(Math.floor(Math.random() * 10))).join("");

type Org = Awaited<ReturnType<typeof seedOrg>>;

async function seedOrg(db: PrismaClient) {
  const tenant_id = randomUUID();
  const suffix = randomUUID().slice(0, 8);
  await db.tenant.create({ data: { id: tenant_id, slug: `proj-${suffix}`, name: "Organização da projeção" } });
  return withTenantRls(db, tenant_id, async (tx) => {
    const branch = await tx.branch.create({ data: { tenant_id, code: "F1", name: "Filial" } });
    const yard = await tx.yard.create({ data: { tenant_id, branch_id: branch.id, name: "A", address: "Rua A" } });
    const farYard = await tx.yard.create({ data: { tenant_id, branch_id: branch.id, name: "Z", address: "Rua Z" } });
    const profile = await tx.jurisdictionProfile.create({ data: { tenant_id, name: "Perfil", scope: "PUBLIC_AGREEMENT" } });
    const user = await tx.user.create({ data: { tenant_id, name: "Leitor", email: `proj-${suffix}@example.test`, status: "active" } });
    return { tenantId: tenant_id, branch, yard, farYard, profile, actorUserId: user.id };
  });
}

async function seedProcess(tx: Prisma.TransactionClient, org: Org) {
  const profile = org.profile;
  const row = await tx.impoundProcess.create({ data: {
    tenant_id: org.tenantId, yard_id: org.yard.id, branch_id: org.branch.id, profile_id: profile.id,
    origin_authority: "Órgão sintético", entered_at: new Date("2026-11-03T03:00:00Z"), status: "ACTIVE_CUSTODY",
    vehicle_plate: "ABC1D23",
    regime_scope: profile.scope, regime_owner_notif_days: profile.owner_notif_days,
    regime_notice_edict_day: profile.notice_edict_day, regime_auction_eligible_day: profile.auction_eligible_day,
    regime_auction_edict_business_days: profile.auction_eligible_business_days, regime_daily_model: profile.daily_model,
    regime_daily_cap: profile.daily_cap, regime_release_requirements: [],
  } });
  return row.id;
}

async function partyRole(
  tx: Prisma.TransactionClient, org: Org, processId: string,
  kind: "OWNER" | "DRIVER", name: string, documentType: "CPF" | "CNPJ", documentKey: string,
) {
  const [party] = await tx.$queryRaw<Array<{ id: string }>>`
    INSERT INTO parties (tenant_id, kind, display_name, document_type, document_key, identity_confidence, is_active)
    VALUES (${org.tenantId}::uuid, 'PERSON', ${name}, ${documentType}, ${documentKey}, 'CONFIRMED', true)
    RETURNING id`;
  const snapshot = JSON.stringify({
    displayName: name, documentType, documentKey, documents: [], contacts: [], recordedAt: "2026-11-01T00:00:00.000Z",
  });
  await tx.$executeRaw`
    INSERT INTO process_party_roles (tenant_id, process_id, party_id, role, snapshot, source)
    VALUES (${org.tenantId}::uuid, ${processId}::uuid, ${party!.id}::uuid, ${kind}, ${snapshot}::jsonb, 'MANUAL')`;
  return party!.id;
}

async function charge(
  tx: Prisma.TransactionClient, org: Org, processId: string,
  data: { quantity: string; unitAmount: string; totalAmount: string } & (
    | { kind: "REMOVAL" }
    | { kind: "DAILY"; periodSeq: number; refDate: Date }
  ),
) {
  const row = await tx.processCharge.create({ data: {
    tenant_id: org.tenantId, process_id: processId, kind: data.kind,
    quantity: data.quantity, unit_amount: data.unitAmount, total_amount: data.totalAmount,
    ...(data.kind === "DAILY" ? { period_seq: data.periodSeq, ref_date: data.refDate } : {}),
  } });
  return row.id;
}

async function fiscalConfig(tx: Prisma.TransactionClient, org: Org) {
  const [classification] = await tx.$queryRaw<Array<{ id: string }>>`
    INSERT INTO fiscal_service_classifications (tenant_id, service_code, description, is_withheld, is_cte, status, approved_by, approved_at, created_by, updated_by)
    VALUES (${org.tenantId}::uuid, '06.04', 'Estadia', false, false, 'ACTIVE', ${org.actorUserId}::uuid, now(), ${org.actorUserId}::uuid, ${org.actorUserId}::uuid) RETURNING id`;
  const [rule] = await tx.$queryRaw<Array<{ id: string }>>`
    INSERT INTO fiscal_tax_rules (tenant_id, yard_id, scope_type, tax_level, tax_code, rate_percent, regime, status, approved_by, approved_at, created_by)
    VALUES (${org.tenantId}::uuid, ${org.yard.id}::uuid, 'YARD', 'MUNICIPAL', 'ISS', 5, '1', 'ACTIVE', ${org.actorUserId}::uuid, now(), ${org.actorUserId}::uuid) RETURNING id`;
  const [issuer] = await tx.$queryRaw<Array<{ id: string }>>`
    INSERT INTO tenant_fiscal_settings (tenant_id, scope_type, issuer_document, issuer_municipality_code, credential_secret_ref, status, approved_by, approved_at, created_by)
    VALUES (${org.tenantId}::uuid, 'TENANT', '12345678000190', '3550308', 'secret://fiscal/teste', 'ACTIVE', ${org.actorUserId}::uuid, now(), ${org.actorUserId}::uuid) RETURNING id`;
  return { classificationId: classification!.id, ruleId: rule!.id, issuerId: issuer!.id };
}

type Cfg = Awaited<ReturnType<typeof fiscalConfig>>;

async function fd(
  tx: Prisma.TransactionClient, org: Org, cfg: Cfg,
  data: { processId: string; chargeId: string; number: string; accessKey?: string | null; issuedAt?: Date | null },
) {
  const recipient = JSON.stringify({ role: "OWNER", displayName: "Tomador" });
  await tx.$executeRaw`
    INSERT INTO fiscal_documents (tenant_id, process_id, charge_id, yard_id, document_type, status, number, access_key,
      issued_at, total_amount, currency, recipient_role, recipient_snapshot, classification_id, tax_rule_id,
      issuer_setting_id, service_snapshot, actor_id, client_action_id, payload_digest, dispatch_state, created_by, updated_by)
    VALUES (${org.tenantId}::uuid, ${data.processId}::uuid, ${data.chargeId}::uuid, ${org.yard.id}::uuid,
      'NFSE', 'CONFIRMED', ${data.number}, ${data.accessKey ?? null},
      ${data.issuedAt ?? null}, 50.00, 'BRL', 'OWNER', ${recipient}::jsonb, ${cfg.classificationId}::uuid,
      ${cfg.ruleId}::uuid, ${cfg.issuerId}::uuid, '{"serviceCode":"06.04"}'::jsonb, ${org.actorUserId}::uuid,
      ${randomUUID()}, repeat('d', 64), 'PENDING', ${org.actorUserId}::uuid, ${org.actorUserId}::uuid)`;
}

async function fm(
  tx: Prisma.TransactionClient, org: Org,
  data: { processId: string; yardId: string; documentType: "NFSE" | "CTE"; documentNumber: string; accessKey?: string | null; documentUrl?: string | null; voided?: boolean },
) {
  await tx.$executeRaw`
    INSERT INTO fiscal_manual_documents (tenant_id, process_id, yard_id, document_type, document_number, issue_date,
      access_key, document_url, notes, justification, origin, status, void_reason, voided_at, voided_by, void_client_action_id, actor_id,
      client_action_id, payload_digest, created_by, updated_by)
    VALUES (${org.tenantId}::uuid, ${data.processId}::uuid, ${data.yardId}::uuid, ${data.documentType},
      ${data.documentNumber}, DATE '2026-11-05', ${data.accessKey ?? null}, ${data.documentUrl ?? null}, NULL,
      'Nota recebida do prestador', 'MANUAL', ${data.voided ? "VOIDED" : "REGISTERED"},
      ${data.voided ? "registro anulado" : null}, ${data.voided ? new Date("2026-11-06T00:00:00Z") : null},
      ${data.voided ? org.actorUserId : null}::uuid, ${data.voided ? randomUUID() : null},
      ${org.actorUserId}::uuid, ${randomUUID()}, repeat('e', 64), ${org.actorUserId}::uuid, ${org.actorUserId}::uuid)`;
}

async function archiveRecord(
  tx: Prisma.TransactionClient, org: Org,
  data: { table: string; version: string; sourceKey: string; payload: Prisma.InputJsonObject; batchId?: string; sourceSystem?: string },
) {
  const record = await tx.historicalRecord.create({ data: {
    tenant_id: org.tenantId, branch_id: org.branch.id, source_system: data.sourceSystem ?? LEGACY_ARCHIVE_SOURCE_SYSTEM,
    source_table: data.table, source_key: data.sourceKey, business_date: null,
    record_class: "historical", period_state: "historical", payload_schema_version: data.version,
    payload: data.payload, import_batch_id: data.batchId,
  } });
  return record.id;
}

function request(org: Org, overrides: Partial<MonthlyProjectionReadRequest> = {}): MonthlyProjectionReadRequest {
  return {
    tenantId: org.tenantId, surface: "console", actorUserId: org.actorUserId,
    gates: { personal: true, fiscal: true }, allowedYardIds: [org.yard.id],
    classification: {
      organizationId: org.tenantId,
      archiveItems: [{ itemKey: "1|22", group: "L4" }, { itemKey: "1|23", group: "L5" }, { itemKey: "1|24", group: "L6" }],
    },
    ...overrides,
  };
}

async function trailCount(db: PrismaClient, org: Org) {
  return withTenantRls(db, org.tenantId, (tx) => tx.partyDataAccessLog.count({
    where: { tenant_id: org.tenantId, purpose: MONTHLY_PROJECTION_PERSONAL_PURPOSE },
  }));
}

test("T-MO-11 · leitura real: pessoas, pares, obs, fiscal por vínculo forte, trilha e isolamento", async (t) => {
  assert.ok(process.env.DATABASE_URL, "DATABASE_URL do Postgres 16 migrado é obrigatória");
  const { createPrismaClient } = await import("../src/database/pg-connection.js");
  const db = createPrismaClient(process.env.DATABASE_URL);
  t.after(() => db.$disconnect());

  const a = await seedOrg(db);
  const b = await seedOrg(db);
  const keyA = digits(44);
  const keyB = digits(44);
  const keyC = digits(44);

  const live = await withTenantRls(db, a.tenantId, async (tx) => {
    const p1 = await seedProcess(tx, a);
    const p2 = await seedProcess(tx, a); // placa igual, sem documento fiscal
    const ownerParty = await partyRole(tx, a, p1, "OWNER", "Maria Silva", "CPF", "12345678901");
    const driverParty = await partyRole(tx, a, p1, "DRIVER", "João Souza", "CNPJ", "99888777000166");
    const removal = await charge(tx, a, p1, { kind: "REMOVAL", quantity: "1", unitAmount: "250.00", totalAmount: "250.00" });
    await charge(tx, a, p1, {
      kind: "DAILY", quantity: "1", unitAmount: "30.00", totalAmount: "30.00",
      periodSeq: 1, refDate: new Date("2026-11-03T00:00:00Z"),
    });
    await tx.processChargeComment.create({ data: {
      tenant_id: a.tenantId, process_id: p1, charge_id: removal, author_user_id: a.actorUserId, body: "guincho noturno",
    } });
    const cfg = await fiscalConfig(tx, a);
    await fd(tx, a, cfg, { processId: p1, chargeId: removal, number: "1001", accessKey: keyA, issuedAt: new Date("2026-11-05T13:00:00Z") });
    await fm(tx, a, { processId: p1, yardId: a.yard.id, documentType: "CTE", documentNumber: "9001", accessKey: digits(44) });
    // Manual em pátio fora do alcance: se o filtro de pátio falhar, vira 2º candidato e ambiguidade.
    await fm(tx, a, { processId: p1, yardId: a.farYard.id, documentType: "NFSE", documentNumber: "7777", accessKey: keyB });
    // Manual CTE anulado: não promove número de CT-e.
    await fm(tx, a, { processId: p1, yardId: a.yard.id, documentType: "CTE", documentNumber: "6001", accessKey: digits(44), voided: true });

    const recordId = await archiveRecord(tx, a, {
      table: "veiculos", version: "veiculos@2", sourceKey: "ve-100",
      payload: {
        ve_id: "ve-100", ve_empresa: "1", ve_patio: "001", ve_apagado: "N", ve_confirmado: "S",
        ve_prop_nome: "Ana Neri", ve_prop_cpfcnpj: "11122233344", ve_condutor_nome: "Beto Dias",
        ve_chave_dfe: keyC, ve_num_dfe: "0123", ve_data_dfe: "2020-05-01", ve_obs_dfe: "obs antiga",
        ve_link_dfe: "arquivos/dfe/nota.pdf", ve_link4_dfe: "https://dfe.gov.br/x",
      },
    });
    await archiveRecord(tx, a, {
      table: "veiculos_itens", version: "veiculos_itens@1", sourceKey: "it-1",
      payload: {
        vei_id: "it-1", vei_id_veic: "ve-100", vei_empresa: "1", vei_item: "22",
        vei_quant_cobrada: "2", vei_valtotal: "15.00", vei_obs: "obs arquivada", vei_apagado: "N",
      },
    });
    const batch = await tx.legacyImportBatch.create({ data: {
      tenant_id: a.tenantId, source_snapshot: "synthetic-m03", extractor_version: "1",
      transformer_version: "1", dictionary_version: "1", scope: "archive",
      checkpoint: { m03: {
        identity: "synthetic-m03", complete: true, table: "veiculos_itens", lastKey: "item%2023",
        totals: { read: 1, written: 1, held: 0, structureOnly: 0, work: 0 },
        byTable: { veiculos_itens: { read: 1, written: 1, held: 0, structureOnly: 0, work: 0 } },
      } },
    } });
    const m03Item = await archiveRecord(tx, a, {
      table: "veiculos_itens", version: "veiculos_itens@1", sourceKey: "item%2023", batchId: batch.id,
      payload: { vei_id: "item 23", vei_id_veic: "ve-100", vei_empresa: "1", vei_item: "23", vei_quant_cobrada: "1", vei_valtotal: "2500", vei_apagado: "N" },
    });
    await tx.legacyRecordMap.create({ data: {
      tenant_id: a.tenantId, source_system: LEGACY_ARCHIVE_SOURCE_SYSTEM, source_table: "veiculos_itens",
      source_key: "item 23", source_key_normalized: "item 23", target_model: LEGACY_HISTORICAL_RECORD_TARGET_MODEL,
      target_id: m03Item, relation_type: "1:1", import_batch_id: batch.id,
    } });
    await archiveRecord(tx, a, {
      table: "veiculos_itens", version: "veiculos_itens@1", sourceKey: "24", batchId: batch.id,
      payload: { vei_id: "24", vei_id_veic: "ve-100", vei_empresa: "1", vei_item: "24", vei_quant_cobrada: "1", vei_valtotal: "2500", vei_apagado: "N" },
    });
    await archiveRecord(tx, a, {
      table: "documentos_fiscais", version: "documentos_fiscais@1", sourceKey: "df-1",
      payload: {
        df_id: "df-1", df_id_veic: "ve-100", df_empresa: "1", df_patio: "001", df_numero: "8001",
        df_status: "Confirmada", df_apagado: "N", df_tipo: "CT-e",
      },
    });
    const otherSystem = "monthly-synthetic-source";
    const otherRecordId = await archiveRecord(tx, a, {
      table: "veiculos", version: "veiculos@2", sourceKey: "ve-100", sourceSystem: otherSystem,
      payload: { ve_id: "ve-100", ve_empresa: "1", ve_patio: "001", ve_confirmado: "S", ve_apagado: "N" },
    });
    await archiveRecord(tx, a, {
      table: "veiculos_itens", version: "veiculos_itens@1", sourceKey: "it-1", sourceSystem: otherSystem,
      payload: {
        vei_id: "it-1", vei_id_veic: "ve-100", vei_empresa: "1", vei_item: "22",
        vei_quant_cobrada: "7", vei_valtotal: "70.00", vei_obs: "outra fonte", vei_apagado: "N",
      },
    });
    await archiveRecord(tx, a, {
      table: "documentos_fiscais", version: "documentos_fiscais@1", sourceKey: "df-1", sourceSystem: otherSystem,
      payload: {
        df_id: "df-1", df_id_veic: "ve-100", df_empresa: "1", df_patio: "001", df_numero: "8002",
        df_status: "Confirmada", df_apagado: "N", df_tipo: "CT-e",
      },
    });
    return { p1, p2, ownerParty, driverParty, recordId, otherRecordId, otherSystem };
  });

  const foreign = await withTenantRls(db, b.tenantId, async (tx) => {
    const p = await seedProcess(tx, b);
    const ownerParty = await partyRole(tx, b, p, "OWNER", "Outra Pessoa", "CPF", "22233344455");
    const removal = await charge(tx, b, p, { kind: "REMOVAL", quantity: "1", unitAmount: "900.00", totalAmount: "900.00" });
    const cfg = await fiscalConfig(tx, b);
    await fd(tx, b, cfg, { processId: p, chargeId: removal, number: "5555", accessKey: digits(44) });
    return { p, ownerParty };
  });

  const keys: MonthlyProjectionKey[] = [
    { rowId: live.p1, processId: live.p1 },
    { rowId: live.p2, processId: live.p2 },
    { rowId: live.recordId, archive: { recordId: live.recordId, sourceKey: "ve-100", sourceSystem: LEGACY_ARCHIVE_SOURCE_SYSTEM } },
    { rowId: live.otherRecordId, archive: { recordId: live.otherRecordId, sourceKey: "ve-100", sourceSystem: live.otherSystem } },
    { rowId: foreign.p, processId: foreign.p },
  ];

  // ── console, gates abertos ─────────────────────────────────────────────────
  const open = await withTenantRls(db, a.tenantId, (tx) => readMonthlyAuthorityProjection(tx, request(a), keys));
  const p1 = open.get(live.p1);
  assert.ok(p1);
  assert.equal(p1.cells.ownerName, "Maria Silva");
  assert.equal(p1.cells.ownerDocument, "12345678901");
  assert.equal(p1.cells.driverName, "João Souza");
  assert.equal(p1.cells.driverDocument, "99888777000166");
  assert.equal(p1.cells.l1Quantity, "1");
  assert.equal(p1.cells.l1Amount, 25000n);
  assert.equal(p1.cells.l2Quantity, "1");
  assert.equal(p1.cells.l2Amount, 3000n);
  assert.equal(p1.cells.l3Amount, null, "sem mapa publicado, L3–L7 vazios");
  assert.equal(p1.cells.notes, "guincho noturno");
  assert.equal(p1.cells.fiscalKey, keyA);
  assert.equal(p1.cells.fiscalNumber, "1001", "manual fora do pátio autorizado não vira candidato");
  assert.deepEqual(p1.cells.fiscalIssueDate, new Date("2026-11-05T13:00:00Z"));
  assert.equal(p1.cells.transportDocumentNumber, "9001", "CT-e manual registrado; anulado 6001 fora");
  assert.deepEqual(p1.personalAccessPartyIds, [live.ownerParty, live.driverParty]);

  const p2 = open.get(live.p2);
  assert.ok(p2);
  assert.equal(p2.cells.transportDocumentNumber, null, "CT-e não vaza para o processo vizinho de mesma placa");
  assert.equal(p2.cells.fiscalNumber, null);
  assert.equal(p2.cells.ownerName, null);
  assert.equal(p2.cells.l1Amount, null);

  const archived = open.get(live.recordId);
  assert.ok(archived);
  assert.equal(archived.cells.ownerName, "Ana Neri");
  assert.equal(archived.cells.ownerDocument, null, "documento arquivado sem papel pertinente e sem trilha → vazio");
  assert.equal(archived.cells.driverName, "Beto Dias");
  assert.equal(archived.cells.fiscalKey, keyC);
  assert.equal(archived.cells.fiscalNumber, "0123", "zeros preservados em texto");
  assert.equal(archived.cells.fiscalIssueDate, "2020-05-01");
  assert.equal(archived.cells.fiscalNotes, "obs antiga");
  assert.equal(archived.cells.transportDocumentNumber, "8001", "df_id_veic direto com empresa/escopo coincidentes");
  assert.equal(open.get(live.otherRecordId)?.cells.transportDocumentNumber, "8002", "mesma chave e pátio no outro sistema");
  assert.equal(archived.cells.l4Quantity, "2");
  assert.equal(archived.cells.l4Amount, 1500n);
  assert.equal(archived.cells.l5Quantity, "1");
  assert.equal(archived.cells.l5Amount, 2500n);
  assert.equal(archived.cells.l6Quantity, null);
  assert.equal(archived.cells.l6Amount, null);
  assert.deepEqual(archived.partialPairGroups, ["L6"]);
  assert.equal(archived.cells.notes, "obs arquivada");
  assert.equal(archived.cells.fiscalLink1, null, "caminho de anexo não prova URL exportável");
  assert.equal(archived.cells.fiscalLink4, "https://dfe.gov.br/x");
  assert.deepEqual(archived.personalAccessPartyIds, []);

  const alien = open.get(foreign.p);
  assert.ok(alien);
  assert.equal(alien.cells.ownerName, null, "organização vizinha: predicado tenant + RLS");
  assert.equal(alien.cells.fiscalNumber, null);
  assert.equal(alien.cells.l1Amount, null);

  // ── trilha: finalidade, sem conteúdo pessoal, uma linha por party ──────────
  const trail = await withTenantRls(db, a.tenantId, (tx) => tx.partyDataAccessLog.findMany({
    where: { tenant_id: a.tenantId, purpose: MONTHLY_PROJECTION_PERSONAL_PURPOSE },
  }));
  assert.equal(trail.length, 2);
  assert.deepEqual(new Set(trail.map((row) => row.party_id)), new Set([live.ownerParty, live.driverParty]));
  assert.ok(trail.every((row) => row.field_class === "PERSONAL_DATA" && row.actor_id === a.actorUserId));

  // ── console sem parties:read_personal: máscara, documento vazio, sem trilha nova ─
  const closed = await withTenantRls(db, a.tenantId, (tx) => readMonthlyAuthorityProjection(
    tx, request(a, { gates: { personal: false, fiscal: true }, actorUserId: null }), keys));
  const p1Closed = closed.get(live.p1);
  assert.ok(p1Closed);
  assert.equal(p1Closed.cells.ownerName, "M. S.");
  assert.equal(p1Closed.cells.ownerDocument, null);
  assert.equal(p1Closed.cells.fiscalNumber, "1001", "gate fiscal aberto mantém metadados");
  assert.equal(await trailCount(db, a), 2, "sem gate não há trilha nova");

  // ── console sem fiscal_documents:read: células fiscais vazias, pessoas mantidas ─
  const noFiscal = await withTenantRls(db, a.tenantId, (tx) => readMonthlyAuthorityProjection(
    tx, request(a, { gates: { personal: true, fiscal: false } }), keys));
  const p1NoFiscal = noFiscal.get(live.p1);
  assert.ok(p1NoFiscal);
  assert.equal(p1NoFiscal.cells.fiscalNumber, null);
  assert.equal(p1NoFiscal.cells.fiscalKey, null);
  assert.equal(p1NoFiscal.cells.transportDocumentNumber, null);
  assert.equal(p1NoFiscal.cells.fiscalLink4, null);
  assert.equal(p1NoFiscal.cells.ownerName, "Maria Silva");
  const trailBeforePortal = await trailCount(db, a);
  assert.equal(trailBeforePortal, 4, "a segunda leitura autorizada registra os dois acessos");

  // ── portal: pessoas e notas livres vazias; metadados fiscais e pares autorizados ─
  const portal = await withTenantRls(db, a.tenantId, (tx) => readMonthlyAuthorityProjection(
    tx, request(a, { surface: "portal", gates: { personal: false, fiscal: false }, actorUserId: null }), keys));
  const p1Portal = portal.get(live.p1);
  assert.ok(p1Portal);
  assert.equal(p1Portal.cells.ownerName, null);
  assert.equal(p1Portal.cells.driverDocument, null);
  assert.equal(p1Portal.cells.notes, null);
  assert.equal(p1Portal.cells.fiscalKey, keyA);
  assert.equal(p1Portal.cells.fiscalNumber, "1001");
  assert.equal(p1Portal.cells.transportDocumentNumber, "9001");
  assert.equal(p1Portal.cells.fiscalLink1, null);
  assert.equal(p1Portal.cells.l1Amount, 25000n);
  const archivedPortal = portal.get(live.recordId);
  assert.ok(archivedPortal);
  assert.equal(archivedPortal.cells.ownerName, null, "PARADA: portal conserva os títulos de pessoas vazios");
  assert.equal(archivedPortal.cells.fiscalNotes, null, "nota livre não sai no portal");
  assert.equal(archivedPortal.cells.l4Amount, 1500n);
  assert.equal(await trailCount(db, a), trailBeforePortal, "portal não gera trilha pessoal");
});
