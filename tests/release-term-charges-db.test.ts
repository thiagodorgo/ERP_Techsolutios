// B-LEG-IMPRESSOS-F2c-srv — os itens cobrados do termo no Postgres, sob o papel sem bypass (plano F2, Emenda 3, E3.6;
// E5.1/E5.2: família de ids 00000613-0003-…). Só dado fictício.
import "dotenv/config";

import assert from "node:assert/strict";
import test, { after, before } from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { buildChargeTermItems, buildPrismaChargeTermItemsReader, type ChargeTermItemsReader } from "../src/modules/charging/charge.term-items.js";
import type { ProcessCharge } from "../src/modules/charging/charge.types.js";
import { RlsPrismaImpoundRepository } from "../src/modules/impound/impound-prisma.repository.js";
import { RlsPrismaReleaseRepository } from "../src/modules/release/release-prisma.repository.js";
import { buildPrismaReleaseTermReaders, ReleaseService } from "../src/modules/release/release.service.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

const url = process.env.DATABASE_URL;
const A = "00000613-0003-4000-8000-000000000001";
const B = "00000613-0003-4000-8000-000000000002";
const IDS = [A, B] as const;
const SENTINELS_B = ["ITEM_B_DB_ONLY", "888.88", "OBS_B_DB_ONLY", "DESC_B_DB_ONLY"];

function at(day: number, minute: number): Date {
  return new Date(Date.UTC(2026, 0, day, 12, minute, 0));
}

if (!url) {
  test("F2c termo itens DB requer DATABASE_URL", { skip: "backend-postgres fornece banco migrado" });
} else {
  const admin = createPrismaClient(url);
  let role: EphemeralRole | undefined;
  let reader: ChargeTermItemsReader;
  let service: ReleaseService;
  const rows = new Map<string, { userId: string; processId: string }>();
  const seededA: ProcessCharge[] = [];
  const catalogA = new Map<string, { name: string; quantityCap: number | null }>();
  const commentsA: Array<{ id: string; chargeId: string | null; body: string; createdAt: Date }> = [];

  async function clearOwn(): Promise<void> {
    // Comentário de cobrança é append-only (gatilho bloqueia DELETE): só ele sai com a réplica de sessão, como em
    // tests/charging-comments-db.test.ts; o resto sai com as chaves estrangeiras valendo.
    await admin.$transaction(async (tx) => {
      await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
      await tx.$executeRawUnsafe("DELETE FROM process_charge_comments WHERE tenant_id = ANY($1::uuid[])", [...IDS]);
    });
    await admin.processCharge.deleteMany({ where: { tenant_id: { in: [...IDS] } } });
    await admin.impoundRelease.deleteMany({ where: { tenant_id: { in: [...IDS] } } });
    await admin.userAccessScope.deleteMany({ where: { tenant_id: { in: [...IDS] } } });
    await admin.impoundProcess.deleteMany({ where: { tenant_id: { in: [...IDS] } } });
    await admin.serviceCatalog.deleteMany({ where: { tenant_id: { in: [...IDS] } } });
    await admin.yard.deleteMany({ where: { tenant_id: { in: [...IDS] } } });
    await admin.branch.deleteMany({ where: { tenant_id: { in: [...IDS] } } });
    await admin.jurisdictionProfile.deleteMany({ where: { tenant_id: { in: [...IDS] } } });
    await admin.user.deleteMany({ where: { tenant_id: { in: [...IDS] } } });
    await admin.tenant.deleteMany({ where: { id: { in: [...IDS] } } });
  }

  before(async () => {
    await clearOwn();
    for (const [index, tenantId] of IDS.entries()) {
      const letter = "ab"[index]!;
      await admin.tenant.create({ data: { id: tenantId, name: `Organização fictícia ${letter}`, slug: `leg-imp-f2-0003-${letter}` } });
      const user = await admin.user.create({ data: { tenant_id: tenantId, name: `Usuário fictício ${letter}`, email: `f2c-term-${letter}@example.invalid` } });
      const profile = await admin.jurisdictionProfile.create({ data: {
        tenant_id: tenantId, name: `Perfil fictício ${letter}`, scope: "PUBLIC_AGREEMENT", owner_notif_days: 5,
        notice_edict_day: 10, auction_eligible_day: 60, auction_edict_business_days: 15,
        daily_model: "ROLLING_24H", daily_cap: "SIX_MONTHS", release_requirements: [],
      } });
      const branchId = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(admin, tenantId);
      const yard = await admin.yard.create({ data: { tenant_id: tenantId, branch_id: branchId, name: `Pátio ${letter}`, address: `Rua ${letter}`, address_city: "Cidade", address_state: "SP" } });
      const process = await admin.impoundProcess.create({ data: {
        tenant_id: tenantId, profile_id: profile.id, yard_id: yard.id,
        origin_authority: `Autoridade ${letter}`, vehicle_plate: `${letter.toUpperCase()}-F2C`,
        status: "RELEASE_IN_PROGRESS", entered_at: new Date("2026-01-01T01:00:00.000Z"),
        regime_scope: "PUBLIC_AGREEMENT", regime_owner_notif_days: 5, regime_notice_edict_day: 10,
        regime_auction_eligible_day: 60, regime_auction_edict_business_days: 15,
        regime_daily_model: "ROLLING_24H", regime_daily_cap: "SIX_MONTHS", regime_release_requirements: [],
      } });
      await admin.impoundRelease.create({ data: { tenant_id: tenantId, process_id: process.id, kind: "STANDARD", status: "IN_PROGRESS", recipient_name: `Recebedor ${letter}`, recipient_document: "98765432100" } });
      await admin.userAccessScope.create({ data: { tenant_id: tenantId, user_id: user.id, scope_type: "ORGANIZATION", created_by: user.id, updated_by: user.id } });
      rows.set(tenantId, { userId: user.id, processId: process.id });
    }

    // Livro de A em ordem de lançamento remoção → diária → diária → adicional → ajuste; o Prisma lista por `kind`
    // alfabético (ADDITIONAL, ADJUSTMENT, DAILY, REMOVAL), então a ordem da tabela tem de vir do createdAt.
    const a = rows.get(A)!;
    const items = {
      removal: await admin.serviceCatalog.create({ data: { tenant_id: A, name: "Remoção leve DB" } }),
      daily: await admin.serviceCatalog.create({ data: { tenant_id: A, name: "Diária de pátio DB" } }),
      fee: await admin.serviceCatalog.create({ data: { tenant_id: A, name: "Taxa avulsa DB", quantity_cap: "4" } }),
    };
    catalogA.set(items.removal.id, { name: "Remoção leve DB", quantityCap: null });
    catalogA.set(items.daily.id, { name: "Diária de pátio DB", quantityCap: null });
    catalogA.set(items.fee.id, { name: "Taxa avulsa DB", quantityCap: 4 });
    const plan: Array<Partial<ProcessCharge> & Pick<ProcessCharge, "kind" | "createdAt">> = [
      { kind: "REMOVAL", serviceCatalogId: items.removal.id, billingMode: "UNIT", unitAmount: "150.00", totalAmount: "150.00", createdAt: at(2, 1) },
      { kind: "DAILY", serviceCatalogId: items.daily.id, billingMode: "DAILY", periodSeq: 1, refDate: "2026-01-02", unitAmount: "40.00", totalAmount: "40.00", createdAt: at(2, 2) },
      { kind: "DAILY", serviceCatalogId: items.daily.id, billingMode: "DAILY", periodSeq: 2, refDate: "2026-01-03", unitAmount: "40.00", totalAmount: "40.00", createdAt: at(3, 2) },
      { kind: "ADDITIONAL", serviceCatalogId: items.fee.id, billingMode: "UNIT", quantity: "2.00", unitAmount: "12.50", totalAmount: "25.00", createdAt: at(2, 3) },
    ];
    for (const entry of plan) {
      const created = await admin.processCharge.create({ data: {
        tenant_id: A, process_id: a.processId, kind: entry.kind, period_seq: entry.periodSeq ?? null,
        ref_date: entry.refDate ? new Date(`${entry.refDate}T00:00:00.000Z`) : null, quantity: entry.quantity ?? "1.00",
        unit_amount: entry.unitAmount!, total_amount: entry.totalAmount!, service_catalog_id: entry.serviceCatalogId ?? null,
        billing_mode: entry.billingMode ?? null, created_at: entry.createdAt,
      } });
      seededA.push({ id: created.id, tenantId: A, processId: a.processId, currency: "BRL", quantity: entry.quantity ?? "1.00", ...entry, unitAmount: entry.unitAmount!, totalAmount: entry.totalAmount!, updatedAt: entry.createdAt });
    }
    const fee = seededA[3]!;
    const adjust = await admin.processCharge.create({ data: { tenant_id: A, process_id: a.processId, kind: "ADJUSTMENT", adjustment_of_charge_id: fee.id, quantity: "1.00", unit_amount: "5.00", total_amount: "-5.00", created_at: at(4, 0) } });
    seededA.push({ id: adjust.id, tenantId: A, processId: a.processId, kind: "ADJUSTMENT", adjustmentOfChargeId: fee.id, currency: "BRL", quantity: "1.00", unitAmount: "5.00", totalAmount: "-5.00", createdAt: at(4, 0), updatedAt: at(4, 0) });
    for (const [chargeId, body, minute] of [[seededA[0]!.id, "Remoção com guincho leve", 10], [adjust.id, "Desconto combinado", 11], [null, "Observação geral do processo", 12]] as const) {
      const comment = await admin.processChargeComment.create({ data: { tenant_id: A, process_id: a.processId, charge_id: chargeId, author_user_id: a.userId, body, created_at: at(5, minute) } });
      commentsA.push({ id: comment.id, chargeId, body, createdAt: comment.created_at });
    }

    const b = rows.get(B)!;
    const itemB = await admin.serviceCatalog.create({ data: { tenant_id: B, name: "ITEM_B_DB_ONLY" } });
    const lineB = await admin.processCharge.create({ data: { tenant_id: B, process_id: b.processId, kind: "ADDITIONAL", service_catalog_id: itemB.id, billing_mode: "UNIT", description: "DESC_B_DB_ONLY", quantity: "1.00", unit_amount: "888.88", total_amount: "888.88", created_at: at(2, 6) } });
    await admin.processChargeComment.create({ data: { tenant_id: B, process_id: b.processId, charge_id: lineB.id, author_user_id: b.userId, body: "OBS_B_DB_ONLY" } });

    role = await createEphemeralRole(admin, url);
    reader = buildPrismaChargeTermItemsReader(role.client);
    service = new ReleaseService(new RlsPrismaReleaseRepository(role.client), new RlsPrismaImpoundRepository(role.client), (async () => undefined) as never, (async () => undefined) as never, undefined, buildPrismaReleaseTermReaders(role.client));
  });

  after(async () => {
    try { if (role) await role.drop(); await clearOwn(); }
    finally { await admin.$disconnect(); }
  });

  const actor = (tenantId: string) => ({ tenantId, userId: rows.get(tenantId)!.userId, roles: ["manager"], permissions: ["impound:read", "release:process"] });
  const now = at(20, 0);

  test("T-F2c-db-00: o papel que executa não é superusuário nem contorna a RLS", async () => {
    const flags = await role!.client.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>("SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user");
    assert.deepEqual(flags, [{ rolsuper: false, rolbypassrls: false }]);
  });

  test("T-F2c-db-01: itens e soma com linhas reais, na ordem de lançamento", async () => {
    const got = await reader(A, rows.get(A)!.processId, now);
    assert.ok(got);
    // A mesma projeção que a função pura dá para o mesmo livro (a composição de memória usa a mesma função).
    const expected = buildChargeTermItems({ lines: seededA, comments: commentsA, catalog: catalogA, dailyItemCap: 0 });
    assert.deepEqual(got, expected);
    assert.deepEqual(got.items.map((item) => [item.name, item.billingModeLabel, item.quantity, item.maxQuantity, item.unitAmount, item.total, item.periodText]), [
      ["Remoção leve DB", "Unitária", "1.00", null, "150.00", "150.00", ""],
      ["Diária de pátio DB", "Diária", "2.00", null, "40.00", "80.00", "02/01/2026 a 03/01/2026"],
      ["Taxa avulsa DB", "Unitária", "2.00", "4.00", "12.50", "20.00", ""],
    ]);
    assert.equal(got.total, "250.00");
    assert.equal(got.observation, "Remoção com guincho leve / Desconto combinado");
    const term = await service.getTerm(actor(A), rows.get(A)!.processId);
    assert.deepEqual(term.charges, got);
  });

  test("T-F2c-db-02: isolamento sob RLS", async () => {
    const processB = rows.get(B)!.processId;
    const cross = await reader(A, processB, now);
    for (const sentinel of SENTINELS_B) assert.equal(JSON.stringify(cross ?? null).includes(sentinel), false, sentinel);
    assert.equal(cross, undefined);
    const crossTerm = await service.getTerm({ ...actor(A), userId: rows.get(B)!.userId }, processB)
      .then((data) => ({ status: 200, data }), (error: { statusCode: number }) => ({ status: error.statusCode, data: null }));
    for (const sentinel of SENTINELS_B) assert.equal(JSON.stringify(crossTerm.data).includes(sentinel), false, sentinel);
    assert.equal(crossTerm.status, 404);
    // Controle positivo: B lê os próprios itens, pelo leitor e pelo termo.
    const own = await reader(B, processB, now);
    assert.equal(own?.items[0]?.name, "ITEM_B_DB_ONLY");
    assert.equal(own?.observation, "OBS_B_DB_ONLY");
    assert.equal((await service.getTerm(actor(B), processB)).charges.total, "888.88");
  });

  test("G3-db: comentário antigo com número de cartão sai mascarado no termo e segue como foi gravado", async () => {
    const a = rows.get(A)!;
    const old = await admin.processChargeComment.create({ data: { tenant_id: A, process_id: a.processId, charge_id: seededA[0]!.id, author_user_id: a.userId, body: "antigo 4111 1111 1111 1111", created_at: at(6, 0) } });
    const observation = "Remoção com guincho leve / antigo **** **** **** 1111 / Desconto combinado";
    assert.equal((await service.getTerm(actor(A), a.processId)).charges.observation, observation);
    assert.equal((await admin.processChargeComment.findFirstOrThrow({ where: { id: old.id } })).body, "antigo 4111 1111 1111 1111");
  });
}
