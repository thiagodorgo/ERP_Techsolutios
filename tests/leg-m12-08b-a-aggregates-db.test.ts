import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import type { Prisma, PrismaClient } from "@prisma/client";
import { withTenantRls } from "../src/database/rls.js";
import { RlsPrismaFinancialTitleRepository } from "../src/modules/financial-titles/financial-title-prisma.repository.js";
import { buildFinancialTitleListInput } from "../src/modules/financial-titles/financial-title.service.js";
import type { FinancialTitleActorContext } from "../src/modules/financial-titles/financial-title.types.js";
import {
  PrismaFinancialCategoryRepository,
  RlsCostCenterRepository,
  RlsFinancialCategoryRepository,
} from "../src/modules/registry/financial-classifications/financial-classifications-prisma.repository.js";
import { toClassificationUsageReportDto } from "../src/modules/registry/financial-classifications/financial-classifications.dto.js";
import { FinancialClassificationService } from "../src/modules/registry/financial-classifications/financial-classifications.service.js";
import type { FinancialClassificationActorContext } from "../src/modules/registry/financial-classifications/financial-classifications.types.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

// -----------------------------------------------------------------------------------------------
// B-LEG-M12-08b-a (F1) — a leitura agregada das classificações contra o Postgres de verdade:
// T-A1 (três organizações e categoria global batem com SQL de controle), T-A2 (saldo aberto em
// centavos sem pago/cancelado), T-A4 (série de três meses e média, no fuso do negócio), T-A5 (filtro
// "sem centro" = IS NULL, sem vazar ID de outra organização) e T-A7 (RLS FORCE sob papel sem
// superusuário e sem bypass). A categoria GLOBAL só existe dentro de uma transação desfeita no fim:
// o catálogo global é comum a todas as suítes do mesmo banco e não pode ganhar linha nova.
// -----------------------------------------------------------------------------------------------

const connectionString = process.env.DATABASE_URL;
const OPEN_STATUSES = ["open", "scheduled", "partially_paid", "in_dispute"];

let prismaPromise: Promise<PrismaClient> | undefined;

function getPrisma(): Promise<PrismaClient> {
  return (prismaPromise ??= import("../src/database/prisma.js").then((module) => module.prisma as PrismaClient));
}

type Executor = PrismaClient | Prisma.TransactionClient;

type TitleSeed = {
  readonly tenantId: string;
  readonly amount: string;
  readonly paid?: string;
  readonly status?: string;
  readonly competencia?: string;
  readonly direction?: string;
  readonly costCenterId?: string;
  readonly originCategoryId?: string;
  readonly deleted?: boolean;
  readonly createdAt?: string;
  readonly partyId?: string;
};

async function seedTenant(db: Executor, label: string): Promise<string> {
  const slug = `m1208b-${label}-${randomUUID().replaceAll("-", "").slice(0, 10)}`;
  const rows = await db.$queryRawUnsafe<Array<{ id: string }>>(`INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id`, slug);
  return rows[0]!.id;
}

async function seedCostCenter(db: Executor, tenantId: string, name: string): Promise<string> {
  const rows = await db.$queryRawUnsafe<Array<{ id: string }>>(
    `INSERT INTO cost_centers (tenant_id, name) VALUES ($1::uuid, $2) RETURNING id`,
    tenantId,
    name,
  );
  return rows[0]!.id;
}

async function seedCategory(db: Executor, tenantId: string | null, kind: string, name: string): Promise<string> {
  const rows = await db.$queryRawUnsafe<Array<{ id: string }>>(
    `INSERT INTO financial_categories (tenant_id, kind, name) VALUES ($1::uuid, $2, $3) RETURNING id`,
    tenantId,
    kind,
    name,
  );
  return rows[0]!.id;
}

async function seedTitle(db: Executor, seed: TitleSeed): Promise<string> {
  const rows = await db.$queryRawUnsafe<Array<{ id: string }>>(
    `INSERT INTO financial_titles
       (tenant_id, direction, party_type, party_name, amount, paid_amount, status, competencia, due_date,
        cost_center_id, origin_category_id, deleted_at, created_at, party_id)
     VALUES ($1::uuid, $2, 'supplier', 'Fornecedor de teste', $3::numeric, $4::numeric, $5, $6, '2026-06-20T12:00:00Z',
             $7::uuid, $8::uuid, CASE WHEN $9 THEN now() ELSE NULL END, COALESCE($10::timestamptz, now()), $11::uuid)
     RETURNING id`,
    seed.tenantId,
    seed.direction ?? "payable",
    seed.amount,
    seed.paid ?? "0",
    seed.status ?? "open",
    seed.competencia ?? "2026-06",
    seed.costCenterId ?? null,
    seed.originCategoryId ?? null,
    seed.deleted === true,
    seed.createdAt ?? null,
    seed.partyId ?? null,
  );
  return rows[0]!.id;
}

// SQL de CONTROLE: escrito à parte do repositório, direto sobre a tabela, com o predicado do §3.
async function controlOpen(db: Executor, tenantId: string, column: "cost_center_id" | "origin_category_id", id: string) {
  const rows = await db.$queryRawUnsafe<Array<{ n: number; cents: string }>>(
    `SELECT count(*)::int AS n, COALESCE(sum(round((amount - paid_amount) * 100)), 0)::bigint::text AS cents
       FROM financial_titles
      WHERE tenant_id = $1::uuid AND ${column} = $2::uuid AND deleted_at IS NULL AND status = ANY($3::text[])`,
    tenantId,
    id,
    OPEN_STATUSES,
  );
  return { count: rows[0]!.n, cents: rows[0]!.cents };
}

function classificationActor(tenantId: string): FinancialClassificationActorContext {
  return {
    tenantId,
    userId: randomUUID(),
    roles: ["finance"],
    permissions: ["cost_centers:read", "financial_categories:read", "financial_titles:read"],
  };
}

function titleActor(tenantId: string): FinancialTitleActorContext {
  return { tenantId, userId: randomUUID(), roles: ["finance"], permissions: ["financial_titles:read"] };
}

function serviceOn(client: PrismaClient, now: string): FinancialClassificationService {
  return new FinancialClassificationService(new RlsCostCenterRepository(client), new RlsFinancialCategoryRepository(client), {
    now: () => Date.parse(now),
  });
}

class RolledBack extends Error {}

// A transação sob o contexto da organização é DESFEITA no fim, aconteça o que acontecer.
async function inRolledBackTenantTx(db: PrismaClient, tenantId: string, run: (tx: Prisma.TransactionClient) => Promise<void>): Promise<void> {
  await assert.rejects(
    withTenantRls(db, tenantId, async (tx) => {
      await run(tx);
      throw new RolledBack("desfaz a transação de teste");
    }),
    (error: unknown) => {
      if (error instanceof RolledBack) return true;
      throw error;
    },
  );
}

if (!connectionString) {
  test("B-LEG-M12-08b-a · agregados exigem DATABASE_URL", {
    skip: "Defina DATABASE_URL para executar as leituras agregadas das classificações contra o Postgres.",
  });
} else {
  test("T-A1 agregado em três organizações e categoria global batem com SQL de controle, sob RLS FORCE", async () => {
    const db = await getPrisma();
    const [tenantA, tenantB, tenantC] = [await seedTenant(db, "a1a"), await seedTenant(db, "a1b"), await seedTenant(db, "a1c")];
    const centerA1 = await seedCostCenter(db, tenantA, "Oficina A");
    const centerA2 = await seedCostCenter(db, tenantA, "Pátio A");
    const centerB = await seedCostCenter(db, tenantB, "Oficina B");
    await seedTitle(db, { tenantId: tenantA, amount: "120.00", costCenterId: centerA1 });
    await seedTitle(db, { tenantId: tenantA, amount: "80.40", paid: "0.40", status: "partially_paid", costCenterId: centerA1 });
    await seedTitle(db, { tenantId: tenantA, amount: "33.33", costCenterId: centerA2 });
    await seedTitle(db, { tenantId: tenantB, amount: "9999.99", costCenterId: centerB });

    const report = await serviceOn(db, "2026-06-15T15:00:00Z").aggregateCostCenterUsage(classificationActor(tenantA), {});
    assert.deepEqual(report.items.map((item) => item.id).sort(), [centerA1, centerA2].sort(), "só os centros de A aparecem");
    for (const item of report.items) {
      const control = await controlOpen(db, tenantA, "cost_center_id", item.id);
      assert.equal(item.openTitleCount, control.count, `contagem do centro ${item.name}`);
      assert.equal(item.openAmountCents, control.cents, `centavos do centro ${item.name}`);
    }
    assert.equal(report.items.find((item) => item.id === centerA1)?.openAmountCents, "20000");

    const dto = JSON.stringify(toClassificationUsageReportDto(report));
    assert.equal(dto.includes(tenantA), false, "o DTO não carrega a organização");
    assert.equal(/tenant/i.test(dto), false);

    await inRolledBackTenantTx(db, tenantA, async (tx) => {
      const global = await seedCategory(tx, null, "ORIGEM", `Origem comum ${randomUUID().slice(0, 8)}`);
      const ownA = await seedCategory(tx, tenantA, "ORIGEM", "Origem só do A");
      const ownB = await seedCategory(tx, tenantB, "ORIGEM", "Origem só do B");
      await seedTitle(tx, { tenantId: tenantA, amount: "10.00", originCategoryId: global });
      await seedTitle(tx, { tenantId: tenantA, amount: "5.55", originCategoryId: ownA });
      await seedTitle(tx, { tenantId: tenantB, amount: "700.00", originCategoryId: global });
      await seedTitle(tx, { tenantId: tenantC, amount: "800.00", originCategoryId: global });
      await seedTitle(tx, { tenantId: tenantB, amount: "60.00", originCategoryId: ownB });

      const months = ["2026-04", "2026-05", "2026-06"] as const;
      const rows = await new PrismaFinancialCategoryRepository(tx).aggregateOriginUsage({ tenantId: tenantA, months, directions: ["receivable", "payable"] });
      const byId = new Map(rows.map((row) => [row.id, row]));
      assert.equal(byId.has(ownB), false, "a origem de outra organização não aparece");
      assert.equal(byId.get(global)?.isGlobal, true);
      const globalControlA = await controlOpen(tx, tenantA, "origin_category_id", global);
      const globalControlB = await controlOpen(tx, tenantB, "origin_category_id", global);
      assert.equal(globalControlB.cents, "70000", "o controle prova que B usa a mesma origem comum");
      assert.equal(byId.get(global)?.openAmountCents, globalControlA.cents, "a origem comum soma só os títulos de A");
      assert.equal(byId.get(global)?.openAmountCents, "1000");
      assert.equal(byId.get(global)?.openTitleCount, 1);
      assert.equal(byId.get(ownA)?.openAmountCents, "555");
    });
  });

  test("T-A2 saldo aberto em centavos exclui paid e cancelled", async () => {
    const db = await getPrisma();
    const tenantId = await seedTenant(db, "a2");
    const center = await seedCostCenter(db, tenantId, "Saldo");
    await seedTitle(db, { tenantId, amount: "100.00", costCenterId: center });
    await seedTitle(db, { tenantId, amount: "300.00", paid: "125.50", status: "partially_paid", costCenterId: center });
    await seedTitle(db, { tenantId, amount: "10.25", paid: "0.25", status: "in_dispute", costCenterId: center });
    await seedTitle(db, { tenantId, amount: "200.00", paid: "200.00", status: "paid", costCenterId: center });
    await seedTitle(db, { tenantId, amount: "50.00", status: "cancelled", costCenterId: center });
    await seedTitle(db, { tenantId, amount: "70.00", costCenterId: center, deleted: true });

    const report = await serviceOn(db, "2026-06-15T15:00:00Z").aggregateCostCenterUsage(classificationActor(tenantId), {});
    const item = report.items.find((row) => row.id === center);
    assert.equal(item?.openTitleCount, 3, "pago, cancelado e excluído ficam fora da base");
    assert.equal(item?.openAmountCents, "28450", "saldo = amount − paid_amount, em centavos exatos");
    assert.match(item?.openAmountCents ?? "", /^[0-9]+$/, "centavos como string canônica de inteiro decimal");
  });

  test("T-A4 série mensal de três meses e média exata", async () => {
    const db = await getPrisma();
    const tenantId = await seedTenant(db, "a4");
    const center = await seedCostCenter(db, tenantId, "Série");
    const otherCenter = await seedCostCenter(db, tenantId, "Recebimentos");
    await seedTitle(db, { tenantId, amount: "75.00", competencia: "2026-04", costCenterId: center });
    await seedTitle(db, { tenantId, amount: "150.00", competencia: "2026-05", costCenterId: center });
    await seedTitle(db, { tenantId, amount: "300.00", competencia: "2026-06", costCenterId: center });
    await seedTitle(db, { tenantId, amount: "40.00", competencia: "2026-03", costCenterId: center });
    await seedTitle(db, { tenantId, amount: "999.00", competencia: "2026-06", status: "cancelled", costCenterId: center });
    await seedTitle(db, { tenantId, amount: "500.00", competencia: "2026-06", direction: "receivable", costCenterId: otherCenter });

    // 2026-07-01T02:00Z ainda é 30/06 no fuso do negócio: os três meses são abril, maio e junho.
    const report = await serviceOn(db, "2026-07-01T02:00:00Z").aggregateCostCenterUsage(classificationActor(tenantId), { direction: "payable" });
    assert.deepEqual(report.months, ["2026-04", "2026-05", "2026-06"]);
    const item = report.items.find((row) => row.id === center);
    assert.deepEqual(item?.monthlySeries, [
      { month: "2026-04", openAmountCents: "7500" },
      { month: "2026-05", openAmountCents: "15000" },
      { month: "2026-06", openAmountCents: "30000" },
    ]);
    assert.equal(item?.averageOpenAmountCents, "17500");
    assert.equal(item?.openAmountCents, "56500", "o total em aberto inclui competências fora da série");
    const receivableOnly = report.items.find((row) => row.id === otherCenter);
    assert.equal(receivableOnly?.openAmountCents, "0", "o recorte payable deixa o recebível fora");
  });

  test("T-A5 filtro sem centro (IS NULL) e IDs de outra organização", async () => {
    const db = await getPrisma();
    const tenantA = await seedTenant(db, "a5a");
    const tenantB = await seedTenant(db, "a5b");
    const centerA = await seedCostCenter(db, tenantA, "Com centro");
    const centerB = await seedCostCenter(db, tenantB, "Centro do B");
    const withoutA1 = await seedTitle(db, { tenantId: tenantA, amount: "11.00" });
    const withoutA2 = await seedTitle(db, { tenantId: tenantA, amount: "22.00", status: "scheduled" });
    await seedTitle(db, { tenantId: tenantA, amount: "33.00", costCenterId: centerA });
    await seedTitle(db, { tenantId: tenantB, amount: "44.00" });
    await seedTitle(db, { tenantId: tenantB, amount: "55.00", costCenterId: centerB });

    const repository = new RlsPrismaFinancialTitleRepository(db);
    const plain = buildFinancialTitleListInput(titleActor(tenantA), { without_cost_center: "true" });
    const plainPage = await repository.list(plain);
    assert.deepEqual(plainPage.items.map((item) => item.id).sort(), [withoutA1, withoutA2].sort());

    const view = buildFinancialTitleListInput(titleActor(tenantA), { view: "payable_open", withoutCostCenter: "true" });
    const viewPage = await repository.list(view);
    assert.deepEqual(viewPage.items.map((item) => item.id).sort(), [withoutA1, withoutA2].sort());
    const viewAggregate = await repository.aggregate(view);
    assert.equal(viewAggregate.count, 2, "o total segue o MESMO predicado das linhas");
    assert.equal(viewAggregate.balanceCents, 3300);

    const disabled = buildFinancialTitleListInput(titleActor(tenantA), { without_cost_center: "false" });
    assert.equal((await repository.list(disabled)).total, 3, "false não filtra");

    const foreignId = await repository.list(buildFinancialTitleListInput(titleActor(tenantA), { cost_center_id: centerB }));
    assert.equal(foreignId.total, 0, "ID de centro de outra organização não devolve linha alheia");
    const contradictory = buildFinancialTitleListInput(titleActor(tenantA), { view: "payable_open", without_cost_center: "true", cost_center_id: centerA });
    assert.equal((await repository.list(contradictory)).total, 0, "sem centro + centro explícito = recorte vazio");
    assert.equal((await repository.aggregate(contradictory)).count, 0);
  });

  test("T-A7 RLS FORCE com papel NOSUPERUSER NOBYPASSRLS nas leituras de agregação", async () => {
    const db = await getPrisma();
    const forced = await db.$queryRawUnsafe<Array<{ relname: string; forced: boolean }>>(
      `SELECT c.relname, (c.relrowsecurity AND c.relforcerowsecurity) AS forced
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relname IN ('cost_centers', 'financial_categories', 'financial_titles')
        ORDER BY c.relname`,
    );
    assert.deepEqual(forced, [
      { relname: "cost_centers", forced: true },
      { relname: "financial_categories", forced: true },
      { relname: "financial_titles", forced: true },
    ]);

    const tenantA = await seedTenant(db, "a7a");
    const tenantB = await seedTenant(db, "a7b");
    const centerA = await seedCostCenter(db, tenantA, "RLS A");
    const centerB = await seedCostCenter(db, tenantB, "RLS B");
    const originA = await seedCategory(db, tenantA, "ORIGEM", `Origem RLS A ${randomUUID().slice(0, 8)}`);
    await seedTitle(db, { tenantId: tenantA, amount: "12.34", costCenterId: centerA, originCategoryId: originA });
    await seedTitle(db, { tenantId: tenantB, amount: "56.78", costCenterId: centerB });

    const role = await createEphemeralRole(db, connectionString!);
    try {
      const posture = await role.client.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>(
        `SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`,
      );
      assert.deepEqual(posture, [{ rolsuper: false, rolbypassrls: false }]);

      const service = serviceOn(role.client, "2026-06-15T15:00:00Z");
      const centers = await service.aggregateCostCenterUsage(classificationActor(tenantA), {});
      assert.deepEqual(centers.items.map((item) => item.id), [centerA]);
      assert.equal(centers.items[0]?.openAmountCents, "1234");
      const origins = await service.aggregateOriginUsage(classificationActor(tenantA), {});
      assert.equal(origins.items.find((item) => item.id === originA)?.openAmountCents, "1234");

      const seenFromB = await service.aggregateCostCenterUsage(classificationActor(tenantB), {});
      assert.deepEqual(seenFromB.items.map((item) => item.id), [centerB]);
      assert.equal(seenFromB.items[0]?.openAmountCents, "5678");

      // Sem o contexto da organização, o papel de runtime não enxerga linha nenhuma das duas tabelas.
      const invisible = await role.client.$queryRawUnsafe<Array<{ centers: number; titles: number }>>(
        `SELECT (SELECT count(*)::int FROM cost_centers WHERE id = ANY($1::uuid[])) AS centers,
                (SELECT count(*)::int FROM financial_titles WHERE tenant_id = ANY($2::uuid[])) AS titles`,
        [centerA, centerB],
        [tenantA, tenantB],
      );
      assert.deepEqual(invisible, [{ centers: 0, titles: 0 }]);
    } finally {
      await role.drop();
    }
  });

  test("T-V823-C0 classificação sem uso tem contagem zero", async () => {
    const db = await getPrisma();
    const tenantId = await seedTenant(db, "c0");
    const center = await seedCostCenter(db, tenantId, "Sem uso");
    const originName = `Origem sem uso ${randomUUID().slice(0, 8)}`;
    const origin = await seedCategory(db, tenantId, "ORIGEM", originName);
    const service = serviceOn(db, "2026-06-15T15:00:00Z");

    const centers = await service.aggregateCostCenterUsage(classificationActor(tenantId), {});
    const centerItem = centers.items.find((row) => row.id === center);
    assert.equal(centerItem?.openTitleCount, 0, "centro sem título tem contagem zero, não um");
    assert.equal(centerItem?.openAmountCents, "0");
    assert.deepEqual(centerItem?.monthlySeries.map((point) => point.openAmountCents), ["0", "0", "0"]);
    assert.equal(centerItem?.averageOpenAmountCents, "0");

    const origins = await service.aggregateOriginUsage(classificationActor(tenantId), {});
    const originItem = origins.items.find((row) => row.id === origin);
    assert.equal(originItem?.openTitleCount, 0, "origem sem título tem contagem zero, não um");
    assert.equal(originItem?.openAmountCents, "0");
  });

  test("T-V823-S1 sugestões Prisma isolam a mesma parte em duas organizações", async () => {
    const db = await getPrisma();
    const tenantA = await seedTenant(db, "s1a");
    const tenantB = await seedTenant(db, "s1b");
    const centerA = await seedCostCenter(db, tenantA, "Sugestão A");
    const centerB = await seedCostCenter(db, tenantB, "Sugestão B");
    const originAName = `Origem sugestão A ${randomUUID().slice(0, 8)}`;
    const originBName = `Origem sugestão B ${randomUUID().slice(0, 8)}`;
    const originA = await seedCategory(db, tenantA, "ORIGEM", originAName);
    const originB = await seedCategory(db, tenantB, "ORIGEM", originBName);
    const partyId = randomUUID();
    await seedTitle(db, { tenantId: tenantA, amount: "10.00", costCenterId: centerA, originCategoryId: originA, partyId });
    for (let index = 0; index < 3; index += 1) {
      await seedTitle(db, { tenantId: tenantB, amount: "20.00", costCenterId: centerB, originCategoryId: originB, partyId });
    }

    const assertIsolated = async (service: FinancialClassificationService) => {
      const suggestion = await service.suggestClassification(classificationActor(tenantA), { party_type: "supplier", party_id: partyId });
      assert.deepEqual(suggestion.costCenter, { id: centerA, name: "Sugestão A" }, "A nunca recebe o centro de B, mesmo B tendo mais usos");
      assert.deepEqual(suggestion.originCategory, { id: originA, name: originAName }, "A nunca recebe a origem de B, mesmo B tendo mais usos");
    };

    await assertIsolated(serviceOn(db, "2026-06-15T15:00:00Z"));

    const role = await createEphemeralRole(db, connectionString!);
    try {
      const posture = await role.client.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>(
        `SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`,
      );
      assert.deepEqual(posture, [{ rolsuper: false, rolbypassrls: false }]);
      await assertIsolated(serviceOn(role.client, "2026-06-15T15:00:00Z"));
    } finally {
      await role.drop();
    }
  });
}
