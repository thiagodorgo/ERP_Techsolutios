import "dotenv/config";
import { RBAC_WRITE_LOCK_SQL } from "./helpers/rbac-table-locks.js";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";

import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { LegacyImportBatchRunner } from "../src/modules/legacy-import/import-batch.runner.js";
import { compileLegacyColumnPlan, type LegacyColumnInventoryRow } from "../src/modules/legacy-import/legacy-column-plan.js";
import { PrismaLegacyImportRepository } from "../src/modules/legacy-import/legacy-import-prisma.repository.js";
import { PrismaCoreSaasStore } from "../src/modules/core-saas/store/prisma-core-saas.store.js";
import { normalizeModuleKeys } from "../src/modules/platform/platform-modules.service.js";
import { PrismaPlatformOrganizationsRepository } from "../src/modules/platform/platform-organizations-prisma.repository.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { sweepTenant } from "./helpers/sweep-tenant.js";

// B-GRV-TESTES-921 · T-02 do plano B-FROTA-SEG — `[CA-02] importado nasce com dois módulos off` (teste importação DB).
//
// CA-02: a organização importada nasce sem `vehicles`/`telemetry`; os botões separados ativam um sem ativar o outro; a
// auditoria registra a mudança. Medido no repositório (sem suposição): o importador legado
// (`LegacyImportBatchRunner`) NÃO cria organização — ele carrega numa organização que já existe, criada pela plataforma
// (`PrismaPlatformOrganizationsRepository.create`, a rota `POST /platform/tenants`) ou pelo cadastro do núcleo
// (`PrismaCoreSaasStore.createTenant`). Por isso o teste percorre o caminho inteiro: cria a organização pela plataforma,
// roda a importação de verdade (papel NOSUPERUSER NOBYPASSRLS, Postgres) e confere os módulos persistidos DEPOIS da
// carga. Vermelho-controle do plano (M-02): incluir um módulo na criação.

const connectionString = process.env.DATABASE_URL;
const FLEET_MODULES = ["vehicles", "telemetry"] as const;

if (!connectionString) {
  test("[CA-02][T-02] importado nasce com dois módulos off exige DATABASE_URL", { skip: "Use a instância PostgreSQL própria ou o job backend-postgres." });
} else {
  type Harness = { admin: PrismaClient; role: EphemeralRole; tenantIds: string[]; groupIds: string[]; actorUserId: string };
  let harnessPromise: Promise<Harness> | undefined;
  const harness = (): Promise<Harness> => (harnessPromise ??= bootstrap());

  after(async () => {
    if (!harnessPromise) return;
    const h = await harnessPromise;
    for (const tenantId of [...h.tenantIds].reverse()) {
      await h.admin.$transaction(
        async (tx) => {
          await tx.$executeRawUnsafe(RBAC_WRITE_LOCK_SQL);
          await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
          await sweepTenant(tx as never, tenantId, []);
        },
        { timeout: 60_000 },
      );
    }
    if (h.groupIds.length > 0) {
      await h.admin.$transaction(async (tx) => {
        // A trilha da plataforma é append-only e a linha `economic_group.created` não tem organização: sai por id do grupo.
        await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
        await tx.$executeRawUnsafe(
          "DELETE FROM platform_audit_logs WHERE entity = 'economic_group' AND entity_id = ANY($1::text[])",
          h.groupIds,
        );
        await tx.$executeRawUnsafe("DELETE FROM economic_groups WHERE id = ANY($1::uuid[])", h.groupIds);
      });
    }
    await h.role.drop();
    await h.admin.$disconnect();
  });

  test("[CA-02][T-02] importado nasce com dois módulos off", async () => {
    const h = await harness();
    const suffix = randomUUID().replaceAll("-", "").slice(0, 10);
    const organizations = new PrismaPlatformOrganizationsRepository(h.admin);
    const group = await h.admin.economicGroup.create({ data: { name: `Grupo importado ${suffix}` } });
    h.groupIds.push(group.id);
    const created = await organizations.create({
      name: `Organização importada ${suffix}`,
      group: { id: group.id },
      actorUserId: h.actorUserId,
    });
    const tenantId = created.organization.id;
    h.tenantIds.push(tenantId);
    assertFleetOff(created.organization.modules, "criação pela plataforma (retorno)");
    assertFleetOff(await persistedModules(h.admin, tenantId), "criação pela plataforma (banco)");

    // A importação de verdade, sob o papel sem bypass, na organização recém-criada.
    const runner = new LegacyImportBatchRunner(new PrismaLegacyImportRepository(h.role.client as PrismaClient));
    const columns = compileLegacyColumnPlan(readInventory());
    const tables = syntheticTables(columns);
    const batch = await runner.run({
      tenantId,
      sourceSystem: "legacy-synthetic",
      sourceSnapshot: `frota-seg-${suffix}`,
      extractorVersion: "extractor-v1",
      transformerVersion: "transformer-v1",
      dictionaryVersion: "dictionary-v1",
      scope: "archive" as const,
      columns,
      tables,
      manifest: Object.fromEntries(tables.map((table) => [table.name, table.rows.length])),
      sourceOrganizationMapVersion: "synthetic-approved-map-v1",
      sourceOrganizationMap: {},
    });
    assert.equal(batch.state, "done", "a importação terminou");
    assert.ok((await h.admin.historicalRecord.count({ where: { tenant_id: tenantId } })) > 0, "a importação gravou acervo");
    assertFleetOff(await persistedModules(h.admin, tenantId), "depois da importação");

    // O outro caminho de criação de organização (cadastro do núcleo) também nasce sem os dois.
    const core = await new PrismaCoreSaasStore(h.admin).createTenant({ name: `Organização importada núcleo ${suffix}` });
    h.tenantIds.push(core.id);
    assertFleetOff(core.modules, "criação pelo núcleo (retorno)");
    assertFleetOff(await persistedModules(h.admin, core.id), "criação pelo núcleo (banco)");
  });

  test("[CA-02][T-02] botões separados: ligar Frota não liga Telemetria (e vice-versa), com trilha de auditoria", async () => {
    const h = await harness();
    const suffix = randomUUID().replaceAll("-", "").slice(0, 10);
    const organizations = new PrismaPlatformOrganizationsRepository(h.admin);
    const group = await h.admin.economicGroup.create({ data: { name: `Grupo botões ${suffix}` } });
    h.groupIds.push(group.id);
    const created = await organizations.create({
      name: `Organização botões ${suffix}`,
      group: { id: group.id },
      actorUserId: h.actorUserId,
    });
    const tenantId = created.organization.id;
    h.tenantIds.push(tenantId);
    const now = new Date();

    const onlyFleet = await organizations.replaceModules(tenantId, normalizeModuleKeys(["vehicles"]), randomUUID(), now);
    assert.equal(onlyFleet.kind, "changed");
    assert.deepEqual(await persistedModules(h.admin, tenantId), ["vehicles"], "ligar Frota não liga Telemetria");

    const both = await organizations.replaceModules(tenantId, normalizeModuleKeys(["vehicles", "telemetry"]), randomUUID(), now);
    assert.equal(both.kind, "changed");
    assert.deepEqual([...(await persistedModules(h.admin, tenantId))].sort(), ["telemetry", "vehicles"]);

    const onlyTelemetry = await organizations.replaceModules(tenantId, normalizeModuleKeys(["telemetry"]), randomUUID(), now);
    assert.equal(onlyTelemetry.kind, "changed");
    assert.deepEqual(await persistedModules(h.admin, tenantId), ["telemetry"], "desligar Frota não desliga Telemetria");

    const trail = await h.admin.auditLog.findMany({
      where: { tenant_id: tenantId, action: "tenant.modules_changed" },
      orderBy: { created_at: "asc" },
      select: { metadata: true },
    });
    assert.deepEqual(
      trail.map((row) => {
        const metadata = row.metadata as { modules_added?: unknown; modules_removed?: unknown };
        return { modules_added: metadata.modules_added, modules_removed: metadata.modules_removed };
      }),
      [
        { modules_added: ["vehicles"], modules_removed: [] },
        { modules_added: ["telemetry"], modules_removed: [] },
        { modules_added: [], modules_removed: ["vehicles"] },
      ],
      "cada botão gera a sua linha de auditoria, com só a chave que mudou",
    );
    assert.equal(
      await h.admin.platformAuditLog.count({ where: { tenant_id: tenantId, action: "organization.modules_changed" } }),
      3,
      "trilha da plataforma: uma linha por mudança",
    );
  });

  async function bootstrap(): Promise<Harness> {
    const admin = createPrismaClient(connectionString!);
    const role = await createEphemeralRole(admin, connectionString!);
    // O ator da plataforma é um usuário real (a trilha de auditoria tem FK para `users`), numa organização própria do teste.
    const suffix = randomUUID().replaceAll("-", "").slice(0, 10);
    const actorTenant = await admin.tenant.create({ data: { name: `Plataforma frota-seg ${suffix}`, slug: `frota-seg-plat-${suffix}` } });
    const actor = await admin.user.create({ data: { tenant_id: actorTenant.id, name: "Admin da plataforma", email: `frota-seg-plat-${suffix}@example.invalid` } });
    return { admin, role, tenantIds: [actorTenant.id], groupIds: [], actorUserId: actor.id };
  }
}

function assertFleetOff(modules: readonly string[], where: string): void {
  for (const key of FLEET_MODULES) assert.equal(normalizeModuleKeys(modules).includes(key), false, `${where}: ${key} nasceu ligado`);
  assert.deepEqual([...modules], [], `${where}: organização nasce sem módulo nenhum`);
}

async function persistedModules(admin: PrismaClient, tenantId: string): Promise<string[]> {
  return (await admin.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { modules: true } })).modules;
}

// Mesmo acervo sintético de `tests/legacy-import-resume-db.test.ts`: uma linha por tabela do inventário M14.
function syntheticTables(columns: ReturnType<typeof compileLegacyColumnPlan>) {
  const byTable = new Map<string, ReturnType<typeof compileLegacyColumnPlan>[number][]>();
  for (const column of columns) byTable.set(column.table, [...(byTable.get(column.table) ?? []), column]);
  return [...byTable.keys()].sort().map((name) => {
    const selected = byTable.get(name)!;
    const usableColumn = (column: (typeof selected)[number]) => column.destination !== "structure_only" && column.destination !== "money_transport";
    const key = selected.find(usableColumn)?.column ?? selected[0]!.column;
    const rows = selected.some(usableColumn)
      ? [Object.fromEntries(selected.map((column) => [
          column.column,
          column.column === key ? "1" : !usableColumn(column) || /(?:^|_)empresa$|(?:^|_)matriz$/.test(column.column) ? "" : `synthetic-${column.column}`,
        ]))]
      : [];
    return { name, keyColumns: [key], rows };
  });
}

function readInventory(): readonly LegacyColumnInventoryRow[] {
  return readFileSync(new URL("../docs/migracao-legado/inventario-esquema-m14.csv", import.meta.url), "utf8")
    .replaceAll("\r\n", "\n").trimEnd().split("\n").slice(1).map((line) => {
      const fields = line.split(";");
      return { itemId: fields[0]!, description: fields[3]!, usage: fields[5]! };
    });
}
