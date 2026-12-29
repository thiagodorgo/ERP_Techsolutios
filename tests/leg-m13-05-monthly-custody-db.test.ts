import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { Prisma, PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { MonthlyAuthorityService, PrismaMonthlyAuthoritySource } from "../src/modules/reports/monthly-authority.service.js";
import { readXlsx } from "../src/modules/auction/auction-result-xlsx.js";
import { withTenantRls } from "../src/database/rls.js";
import { insertCustodyEventTx } from "../src/modules/impound/impound.custody-chain-tx.js";
import type { CustodyEventDraft } from "../src/modules/impound/impound.types.js";
import {
  PROMOTION_LINK_RELATION,
  PROMOTION_TARGET_ENTITY_TYPE,
} from "../src/modules/legacy-archive/legacy-archive-promotion.types.js";
import {
  monthlyCustodyExitSelection,
  PrismaMonthlyAuthorityRepository,
} from "../src/modules/reports/monthly-authority.repository.js";
import { monthlyAuthorityWindow } from "../src/modules/reports/monthly-authority.validators.js";
import type { ReportActor } from "../src/modules/reports/report.types.js";

const zone = "America/Sao_Paulo";
const nov = { month: "2026-11", dateMode: "both" } as const;
const dec = { ...nov, month: "2026-12" };
const date = (day: string) => new Date(`2026-${day}T12:00:00.000Z`);
const cut = monthlyAuthorityWindow(nov, zone).toExclusive;
const lastNovember = new Date("2026-12-01T02:59:59.999Z");

type Draft = Omit<CustodyEventDraft, "actorId">;
function status(from: string, to: string, reason: string, occurredAt: Date): Draft {
  return { type: "STATUS_CHANGE", payload: { from, to, reason }, occurredAt };
}
function release(occurredAt: Date): Draft {
  return { type: "RELEASE", payload: {}, occurredAt };
}
function reopen(occurredAt: Date): Draft {
  return status("RELEASED", "ACTIVE_CUSTODY", "settlement_reversal", occurredAt);
}

async function seedOrganization(db: PrismaClient, label: string) {
  const tenantId = randomUUID();
  await db.tenant.create({ data: { id: tenantId, slug: `monthly-${tenantId}`, name: `Organização sintética ${label}` } });
  const tenant_id = tenantId;
  return withTenantRls(db, tenantId, async (tx) => {
    const branch = await tx.branch.create({ data: { tenant_id, code: "F1", name: "Filial sintética" } });
    const yardA = await tx.yard.create({ data: { tenant_id, branch_id: branch.id, name: "A", address: "Rua A" } });
    const yardB = await tx.yard.create({ data: { tenant_id, branch_id: branch.id, name: "B", address: "Rua B" } });
    const profile = await tx.jurisdictionProfile.create({ data: { tenant_id, name: "Perfil sintético", scope: "PUBLIC_AGREEMENT" } });
    const type = await tx.vehicleType.create({ data: { tenant_id, name: "Passeio", category: "CAR" } });
    const root = await tx.authorityUnit.create({ data: { tenant_id, kind: "ORGAO", name: "Autoridade sintética" } });
    const unit = await tx.authorityUnit.create({ data: {
      tenant_id, kind: "DELEGACIA", name: "Unidade sintética", parent_unit_id: root.id,
    } });
    const user = await tx.user.create({ data: { tenant_id, name: "Leitor", email: `${tenantId}@example.test`, status: "active" } });
    const restricted = await tx.user.create({ data: { tenant_id, name: "Leitor A", email: `a-${tenantId}@example.test`, status: "active" } });
    await tx.userAccessScope.createMany({ data: [
      { tenant_id, user_id: user.id, scope_type: "ORGANIZATION", created_by: user.id, updated_by: user.id },
      { tenant_id, user_id: restricted.id, scope_type: "YARD", yard_id: yardA.id, created_by: restricted.id, updated_by: restricted.id },
    ] });
    function actor(account: typeof user): ReportActor {
      return { tenantId, userId: account.id, email: account.email, roles: [], authType: "jwt" };
    }
    return { tenantId, branch, yardA, yardB, profile, type, root, unit, actor: actor(user), restricted: actor(restricted) };
  });
}

type Organization = Awaited<ReturnType<typeof seedOrganization>>;
type Case = {
  readonly name: string;
  readonly november: [number, number, number];
  readonly december: [number, number, number];
  readonly lastStatus?: string;
  readonly events?: readonly Draft[];
  readonly exit?: Date;
  readonly transfer?: "RECEIVED" | "CANCELLED";
  readonly voidedAt?: Date;
  readonly marker?: "S" | "N";
  readonly origin?: string;
  readonly noUnit?: true;
  readonly reopensInYard?: true;
};

async function seedProcess(tx: Prisma.TransactionClient, org: Organization, sample: Case) {
  const tenant_id = org.tenantId;
  const enteredAt = date("11-03");
  const yard_id = sample.transfer === "RECEIVED" ? org.yardB.id : org.yardA.id;
  const order = sample.noUnit ? null : await tx.workOrder.create({ data: {
    tenant_id, code: sample.name, title: sample.name, authority_unit_id: org.unit.id, yard_id,
  } });
  const process = await tx.impoundProcess.create({ data: {
    tenant_id, profile_id: org.profile.id, yard_id, branch_id: org.branch.id, vehicle_type_id: org.type.id,
    service_order_id: order?.id, origin_authority: sample.origin ?? sample.name, status: sample.lastStatus ?? "ACTIVE_CUSTODY",
    entered_at: enteredAt, voided_at: sample.voidedAt, vehicle_unidentified: true, unidentified_reason: "Veículo sintético",
    regime_scope: org.profile.scope,
    regime_owner_notif_days: org.profile.owner_notif_days,
    regime_notice_edict_day: org.profile.notice_edict_day,
    regime_auction_eligible_day: org.profile.auction_eligible_day,
    regime_auction_edict_business_days: org.profile.auction_edict_business_days,
    regime_daily_model: org.profile.daily_model,
    regime_daily_cap: org.profile.daily_cap,
    regime_release_requirements: [],
  } });
  let seq = process.custody_seq_head;
  let hash = process.custody_hash_head;
  const events = [status("IN_REMOVAL", "ACTIVE_CUSTODY", "intake", enteredAt), ...(sample.events ?? [])];
  for (const event of events) {
    const appended = await insertCustodyEventTx(tx, tenant_id, process.id, seq, hash, { ...event, actorId: org.actor.userId });
    seq = appended.event.seq;
    hash = appended.event.hash;
    if (event.type === "RELEASE") {
      await tx.impoundRelease.create({ data: {
        tenant_id, process_id: process.id, status: "COMPLETED", released_at: event.occurredAt, settled_total: 0,
      } });
    }
  }
  if (sample.reopensInYard) {
    const area = await tx.yardArea.create({ data: { tenant_id, yard_id, kind: "BLOCK", name: "Reabertura P1" } });
    await tx.yardSpot.create({ data: {
      tenant_id, area_id: area.id, code: "A1", status: "OCCUPIED", current_process_id: process.id,
    } });
  }
  if (sample.exit !== undefined) {
    await tx.processExit.create({ data: {
      tenant_id, process_id: process.id, kind: "OTHER_DESTINATION", destination_type: "OTHER",
      destination_label: "Destino sintético", exit_at: sample.exit, recorded_at: sample.exit, created_by: org.actor.userId,
    } });
  }
  if (sample.voidedAt !== undefined) {
    await tx.impoundVoidAction.create({ data: {
      tenant_id, process_id: process.id, actor_id: org.actor.userId, client_action_id: randomUUID(),
      request_hash: "a".repeat(64), reason: "Anulação sintética", occurred_at: sample.voidedAt,
    } });
  }
  if (sample.transfer !== undefined) {
    const received = sample.transfer === "RECEIVED";
    const area = await tx.yardArea.create({ data: { tenant_id, yard_id: org.yardB.id, kind: "BLOCK", name: sample.name } });
    const spot = await tx.yardSpot.create({ data: { tenant_id, area_id: area.id, code: "B1" } });
    const document = await tx.attachment.create({ data: {
      tenant_id, entity_type: "impound_process", entity_id: process.id,
      file_url: "https://example.test/ordem.pdf", metadata: {},
    } });
    const transfer = await tx.yardTransfer.create({ data: {
      tenant_id, process_id: process.id, from_yard_id: org.yardA.id, to_yard_id: org.yardB.id, to_spot_id: spot.id,
      status: sample.transfer, authorization_document_id: document.id,
      authorization_document_kind: "RELEASE_DOCUMENT", authorization_reference: sample.name,
      created_by: org.actor.userId, created_at: date("11-29"), closed_at: date("12-02"), closed_by: org.actor.userId,
      plate_confirmed: received ? true : null, cancel_reason: received ? null : "Cancelamento sintético",
    } });
    const moves = [
      { phase: "started", at: transfer.created_at, actorId: org.actor.userId },
      { phase: sample.transfer.toLowerCase(), at: date("12-02"), actorId: org.restricted.userId },
    ];
    for (const move of moves) {
      const appended = await insertCustodyEventTx(tx, tenant_id, process.id, seq, hash, {
        type: "YARD_TRANSFER", payload: { phase: move.phase, from: org.yardA.id, to: org.yardB.id }, occurredAt: move.at, actorId: move.actorId,
      });
      seq = appended.event.seq;
      hash = appended.event.hash;
    }
  }
  if (sample.marker !== undefined) {
    const source_system = sample.transfer === "RECEIVED" ? "synthetic-transfer" : "synthetic";
    const batch = await tx.legacyImportBatch.create({ data: {
      tenant_id, source_snapshot: sample.name, extractor_version: "1", transformer_version: "1",
      dictionary_version: "1", scope: "organization", state: "done",
    } });
    await tx.legacyRecordMap.createMany({ data: ([
      ["patios", "Yard", yard_id], ["uop", "AuthorityUnit", org.unit.id],
      ["tipo_veiculo_empresa", "VehicleType", org.type.id],
    ] as const).map(([source_table, target_model, target_id]) => ({
      tenant_id, source_system, source_table, source_key: "1", source_key_normalized: "1",
      target_model, target_id, relation_type: "1:1", import_batch_id: batch.id,
    })), skipDuplicates: true });
    const record = await tx.historicalRecord.create({ data: {
      tenant_id, source_system, source_table: "veiculos", source_key: sample.name,
      record_class: "both", period_state: "open", payload_schema_version: "veiculos@1",
      payload: {
        ve_apagado: "N", ve_trans_conv_ant: sample.marker, ve_patio: "1", ve_uop: "1", ve_tipo_veiculo: "1",
        ...(sample.transfer === "RECEIVED" ? { ve_data_entrada: "2026-12-02" } : {}),
      },
    } });
    await tx.historicalLink.create({ data: {
      tenant_id, historical_record_id: record.id, target_entity_type: PROMOTION_TARGET_ENTITY_TYPE,
      target_entity_id: process.id, relation: PROMOTION_LINK_RELATION, match_confidence: "exact",
    } });
  }
  return process.id;
}

const cases: readonly Case[] = [
  { name: "P1", november: [1, 0, 1], december: [0, 0, 1], reopensInYard: true,
    events: [release(date("11-10")), reopen(date("11-11"))] },
  { name: "P2", november: [1, 1, 0], december: [0, 0, 1], events: [release(date("11-28")), reopen(date("12-02"))] },
  { name: "P3", november: [1, 1, 0], december: [0, 1, 0], lastStatus: "RELEASED",
    events: [release(date("11-28")), reopen(date("12-02")), release(date("12-20"))] },
  { name: "P4", november: [1, 1, 0], december: [0, 0, 0], lastStatus: "RELEASED",
    events: [release(date("11-05")), reopen(date("11-10")), release(date("11-20"))] },
  { name: "P5", november: [1, 1, 0], december: [0, 0, 0], lastStatus: "RELEASED", events: [release(date("11-28"))] },
  { name: "P6", november: [1, 0, 1], december: [0, 0, 1], transfer: "RECEIVED" },
  { name: "P7", november: [1, 0, 1], december: [0, 0, 1], transfer: "CANCELLED" },
  { name: "P8", november: [1, 0, 0], december: [0, 0, 1],
    events: [status("ACTIVE_CUSTODY", "RELEASED_FOR_REPAIR", "released_for_repair", date("11-25")),
      status("RELEASED_FOR_REPAIR", "ACTIVE_CUSTODY", "returned_from_repair", date("12-03"))] },
  { name: "P8-definitiva", november: [1, 1, 0], december: [0, 0, 0], lastStatus: "RELEASED",
    events: [release(date("11-25")), { type: "PRESENTATION", payload: { status: "PRESENTED" }, occurredAt: date("12-03") }] },
  { name: "P9", november: [1, 0, 1], december: [0, 1, 0], lastStatus: "RELEASED", exit: cut },
  { name: "P10", november: [1, 1, 0], december: [0, 0, 0], lastStatus: "RELEASED", exit: lastNovember },
  { name: "P11", november: [1, 0, 1], december: [0, 0, 0], lastStatus: "VOIDED", voidedAt: date("12-02") },
  { name: "P12-reciclagem-antiga", november: [1, 0, 0], december: [0, 0, 0], lastStatus: "DIRECT_RECYCLING",
    events: [status("ACTIVE_CUSTODY", "DIRECT_RECYCLING", "legacy_import", date("11-15"))] },
  { name: "P13-reciclagem-datada", november: [1, 1, 0], december: [0, 0, 0], lastStatus: "DIRECT_RECYCLING",
    events: [status("ACTIVE_CUSTODY", "DIRECT_RECYCLING", "unrecoverable_direct", date("11-15"))] },
  { name: "P14-saida-fisica-e-reabertura", november: [1, 1, 0], december: [0, 0, 0], lastStatus: "RELEASED",
    events: [release(date("11-10")), reopen(date("11-11"))], exit: date("11-10") },
];

function assertCounts(
  result: Awaited<ReturnType<PrismaMonthlyAuthorityRepository["readConsole"]>>,
  [recolhidos, liberados, emPatio]: Case["november"],
  name: string,
) {
  assert.deepEqual(result.totals, { recolhidos, liberados, emPatio }, name);
}

test("T-MO-16, T-MO-04/05/06/09 e M-MO-06: leitor mensal com fatos persistidos", async (t) => {
  const url = process.env.DATABASE_URL;
  assert.ok(url, "DATABASE_URL do Postgres descartável migrado é obrigatória");
  const db = createPrismaClient(url);
  t.after(() => db.$disconnect());
  const repository = new PrismaMonthlyAuthorityRepository(db, async () => zone);
  const a = await seedOrganization(db, "A");
  const b = await seedOrganization(db, "B");
  const c = await seedOrganization(db, "C");
  const ids = await withTenantRls(db, a.tenantId, async (tx) => {
    const values = new Map<string, string>();
    for (const sample of cases) values.set(sample.name, await seedProcess(tx, a, sample));
    for (const [name, marker] of [["conv-true", "S"], ["conv-false", "N"], ["conv-null", undefined]] as const) {
      values.set(name, await seedProcess(tx, a, {
        name, origin: "convênio", marker, november: [1, 1, 0], december: [0, 0, 1],
        events: [release(date("11-28")), reopen(date("12-02"))],
      }));
    }
    await seedProcess(tx, a, { name: "sem-unidade", noUnit: true, november: [1, 0, 1], december: [0, 0, 1] });
    return values;
  });
  const comparisonIds = new Map<string, string | undefined>([[a.tenantId, ids.get("P1")]]);
  for (const org of [b, c]) {
    comparisonIds.set(org.tenantId, await withTenantRls(db, org.tenantId, (tx) => seedProcess(tx, org, cases[0]!)));
  }

  await t.test("P1–P14: cronologia persistida nos dois cortes", async () => {
    for (const sample of cases) {
      for (const [filters, expected] of [[nov, sample.november], [dec, sample.december]] as const) {
        const result = await repository.readConsole(a.actor, { ...filters, origin: sample.name });
        assertCounts(result, expected, `${sample.name}/${filters.month}`);
        assert.equal(result.total, Number(expected[0] > 0 || expected[1] > 0), sample.name);
        assert.ok(result.custodies.every(({ processId }) => processId === ids.get(sample.name)), sample.name);
      }
    }
    const p1 = await repository.readConsole(a.actor, { ...nov, origin: "P1" });
    assert.equal(p1.rows[0]?.position.exit, null);
    assert.equal((await repository.readConsole(a.actor, { ...nov, origin: "P1", dateMode: "exit" })).total, 0);
    const p4 = await repository.readConsole(a.actor, { ...nov, origin: "P4", dateMode: "exit" });
    assert.equal(p4.rows[0]?.position.exit?.at.toISOString(), date("11-20").toISOString());
    const recycled = await repository.readConsole(a.actor, { ...nov, origin: "P12-reciclagem-antiga" });
    assert.deepEqual(recycled.rows[0]?.position.coverage, ["legacy_recycling_exit_unverified"]);
  });

  await t.test("M-MO-06: seleção do leitor exclui o instante exclusivo antes da cronologia", async () => {
    const selected = await withTenantRls(db, a.tenantId, (tx) => tx.processExit.findMany({
      where: monthlyCustodyExitSelection(a.tenantId, monthlyAuthorityWindow(nov, zone)),
      select: { process_id: true, exit_at: true },
    }));
    assert.ok(selected.some(({ process_id, exit_at }) => process_id === ids.get("P10")
      && exit_at.toISOString() === lastNovember.toISOString()));
    assert.ok(!selected.some(({ process_id }) => process_id === ids.get("P9")),
      `ProcessExit de P9 entrou na seleção de novembro: ${cut.toISOString()}`);
    const december = await repository.readConsole(a.actor, { ...dec, origin: "P9", dateMode: "exit" });
    assert.equal(december.rows[0]?.position.exit?.at.toISOString(), cut.toISOString());
  });

  await t.test("T-MO-09: P6 cruza os cortes e cada pátio só conta seus próprios fatos", async () => {
    const origin = "P6";
    assertCounts(await repository.readConsole(a.restricted, { ...nov, origin }), [1, 0, 1], "novembro A");
    const limited = await repository.readConsole(a.restricted, { ...dec, origin });
    assertCounts(limited, [0, 0, 0], "dezembro A");
    assert.equal(limited.custodies[0]?.position.entry?.yardId, a.yardA.id);
    assert.equal(limited.custodies[0]?.position.inYardId, null);
    assert.equal(limited.custodies[0]?.position.exit, null);
    assert.deepEqual(limited.custodies[0]?.position.coverage, ["yard_fact_out_of_scope"]);
    assertCounts(await repository.readConsole(a.actor, { ...nov, origin, yardId: a.yardB.id }), [0, 0, 0], "novembro B");
    assertCounts(await repository.readConsole(a.actor, { ...dec, origin, yardId: a.yardB.id }), [0, 0, 1], "dezembro B");
  });

  await t.test("T-MO-06: dimensões e convênio recortam as mesmas linhas e contagens antes de paginar", async () => {
    const filters = {
      ...nov, yardId: a.yardA.id, branchId: a.branch.id, authorityUnitId: a.root.id,
      vehicleTypeId: a.type.id, origin: "convênio",
    };
    const all = await repository.readConsole(a.actor, filters, { offset: 1, limit: 1 });
    const ordered = [ids.get("conv-true"), ids.get("conv-false"), ids.get("conv-null")].sort();
    assertCounts(all, [3, 3, 0], "sem filtro de convênio em novembro");
    assertCounts(await repository.readConsole(a.actor, { ...filters, ...dec }), [0, 0, 3], "estoque em dezembro");
    for (const filter of [{ yardId: a.yardB.id }, { authorityUnitId: b.unit.id }, { branchId: b.branch.id },
      { vehicleTypeId: b.type.id }, { origin: "origem inexistente" }]) {
      const other = await repository.readConsole(a.actor, { ...filters, ...filter });
      assertCounts(other, [0, 0, 0], JSON.stringify(filter));
      assert.equal(other.total, 0);
    }
    assert.equal(all.total, 3);
    assert.deepEqual(all.rows.map(({ processId }) => processId), [ordered[1]]);
    for (const marker of [true, false]) {
      const result = await repository.readConsole(a.actor, { ...filters, transferredFromPreviousAgreement: marker });
      assertCounts(result, [1, 1, 0], `convênio ${marker} em novembro`);
      const december = await repository.readConsole(a.actor, { ...filters, ...dec, transferredFromPreviousAgreement: marker });
      assertCounts(december, [0, 0, 1], `convênio ${marker} em dezembro`);
      assert.deepEqual(result.rows.map(({ processId, transferredFromPreviousAgreement }) =>
        [processId, transferredFromPreviousAgreement]), [[ids.get(`conv-${marker}`), marker]]);
    }
  });

  await t.test("T-MO-08/09: a fonte da prestação mantém filtro de pátio e vínculo de unidade na composição", async () => {
    const source = new PrismaMonthlyAuthoritySource(db);
    const aContext = { credentialId: "credencial-sintética", ip: "hash", credKey: "hash", unitIds: [a.unit.id] };
    const access = { kind: "portal", tenantId: a.tenantId, context: aContext } as const;
    const portal = await source.read(access, { ...nov, authorityUnitId: a.root.id }, { offset: 0, limit: 1 });
    assert.equal(portal.total, cases.length + 3);
    assert.equal(portal.rows.length, 1);
    assert.deepEqual(portal.rows.map((row) => [row.ownerName, row.ownerDocument, row.driverName, row.driverDocument]), [[null, null, null, null]]);
    const empty = await source.read(access, { ...nov, authorityUnitId: b.unit.id }, undefined);
    assert.equal(empty.total, 0);
    const consoleAccess = { kind: "console", actor: { ...a.restricted, permissions: [], explicitPermissions: true } } as const;
    const byYard = await source.read(consoleAccess, { ...nov, yardId: a.yardA.id, origin: "P6" }, undefined);
    assert.equal(byYard.totals.collected, 1);
    assert.equal(byYard.rows[0]?.yard, "A");
    const otherYard = await source.read(consoleAccess, { ...nov, yardId: a.yardB.id, origin: "P6" }, undefined);
    assert.equal(otherYard.total, 0);
  });

  await t.test("T-MO-09: vínculo de unidade do portal e organizações distintas", async () => {
    const context = { credentialId: "synthetic", ip: "hash", credKey: "hash", unitIds: [a.unit.id] };
    const portal = await repository.readPortal(a.tenantId, context, { ...nov, authorityUnitId: a.root.id });
    assert.ok(portal.rows.some(({ processId }) => processId === ids.get("P1")));
    assert.equal(portal.total, cases.length + 3);
    assertCounts(await repository.readPortal(a.tenantId, { ...context, unitIds: [] }, nov), [0, 0, 0], "sem unidade");
    for (const org of [a, b, c]) {
      const result = await repository.readConsole(org.actor, { ...nov, origin: "P1" });
      assertCounts(result, [1, 0, 1], org.tenantId);
      assert.deepEqual(result.rows.map(({ processId }) => processId), [comparisonIds.get(org.tenantId)]);
    }
  });
});


test("J1-01 / T-MO-16: prestação lê o marcador do vínculo persistido sem publicar a ficha no destino", async (t) => {
  const url = process.env.DATABASE_URL;
  assert.ok(url, "DATABASE_URL do Postgres descartável migrado é obrigatória");
  const db = createPrismaClient(url);
  t.after(() => db.$disconnect());
  const org = await seedOrganization(db, "J1-01");
  await withTenantRls(db, org.tenantId, (tx) => seedProcess(tx, org, {
    name: "J1-01-reciclagem", transfer: "RECEIVED", marker: "S",
    lastStatus: "DIRECT_RECYCLING", november: [1, 0, 1], december: [0, 0, 0],
    events: [status("AUCTION_ELIGIBLE", "DIRECT_RECYCLING", "legacy", date("12-03"))],
  }));
  const access = {
    kind: "portal", tenantId: org.tenantId,
    context: { credentialId: "credential", ip: "hash", credKey: "hash", unitIds: [org.unit.id] },
  } as const;
  const service = new MonthlyAuthorityService(new PrismaMonthlyAuthoritySource(db), async () => null);
  for (const [marker, expected] of [[undefined, true], [true, true], [false, false]] as const) {
    const filters = { ...dec, yardId: org.yardB.id, transferredFromPreviousAgreement: marker };
    const list = await service.list(access, filters, { limit: 1, offset: 0 });
    assert.equal(list.coverage.custodyPartial, expected, `convênio ${marker}`);
    assert.equal(list.total, 0);
    assert.deepEqual(list.items, []);
    assert.deepEqual(list.totals, { collected: 0, released: 0, inYard: 0, receivedAmount: "0,00" });

    const result = await service.requestExport(access, filters, async () => access);
    assert.equal(result.status, 200);
    assert.ok(result.file);
    assert.equal(result.file.rowCount, 0);
    const rows = readXlsx(result.file.body).rows;
    assert.equal(rows.some(({ cells }) =>
      cells.some(({ text }) => text.includes("Cobertura parcial de custódia por pátio."))), expected);
  }
});
