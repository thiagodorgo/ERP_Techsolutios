// B-PROV-MODELOS-PATIO — testes com banco (D1–D11).
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";

import type { PrismaClient } from "@prisma/client";

import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { withTenantRls } from "../src/database/rls.js";
import {
  provisionYardChecklistTemplates,
  type YardProvisioner,
} from "../src/modules/checklists/yard-checklist.provisioning.js";
import type { YardVehicleInspectionType } from "../src/modules/checklists/yard-checklist.types.js";
import { YARD_VEHICLE_INSPECTION_TYPES } from "../src/modules/checklists/yard-checklist.types.js";
import { PrismaCoreSaasStore } from "../src/modules/core-saas/store/prisma-core-saas.store.js";
import { PrismaPlatformOrganizationsRepository } from "../src/modules/platform/platform-organizations-prisma.repository.js";
import { PrismaTenantModulesWriter } from "../src/modules/subscription-billing/plans/tenant-modules.prisma.js";
import {
  provisionarModelosDePatio,
} from "../scripts/b-prov-modelos-patio.js";

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("B-PROV-MODELOS-PATIO · exige DATABASE_URL e um PostgreSQL migrado", {
    skip: "Defina DATABASE_URL para executar os testes de B-PROV-MODELOS-PATIO.",
  });
} else {
  type Harness = Awaited<ReturnType<typeof bootstrap>>;
  let harnessPromise: Promise<Harness> | undefined;
  const harness = (): Promise<Harness> => (harnessPromise ??= bootstrap());

  async function bootstrap() {
    // Cliente administrador só para montar, LER o estado real (ignora RLS) e limpar; pela fábrica do repositório (#554).
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    const admin = createPrismaClient(connectionString!);
    const role: EphemeralRole = await createEphemeralRole(admin, connectionString!);
    return { admin, role, tenantIds: [] as string[] };
  }

  after(async () => {
    if (!harnessPromise) return;
    const h = await harnessPromise;
    try {
      for (const tid of h.tenantIds) {
        await h.admin.$executeRawUnsafe(`DELETE FROM audit_logs WHERE tenant_id = $1::uuid`, tid);
        await h.admin.$executeRawUnsafe(`DELETE FROM checklist_applicability_rules WHERE tenant_id = $1::uuid`, tid);
        await h.admin.$executeRawUnsafe(`DELETE FROM checklist_template_components WHERE tenant_id = $1::uuid`, tid);
        await h.admin.$executeRawUnsafe(`DELETE FROM checklist_templates WHERE tenant_id = $1::uuid`, tid);
        await h.admin.$executeRawUnsafe(`DELETE FROM tenants WHERE id = $1::uuid`, tid);
      }
    } finally {
      await h.role.drop();
      await h.admin.$disconnect();
    }
  });

  async function criarOrganizacao(h: Harness, tag: string, modules: readonly string[]): Promise<string> {
    const slug = `provpat-${tag}-${randomUUID().slice(0, 8)}`;
    const rows = await h.admin.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO tenants (name, slug, modules) VALUES ($1, $1, $2::text[]) RETURNING id::text AS id`,
      slug,
      [...modules],
    );
    h.tenantIds.push(rows[0]!.id);
    return rows[0]!.id;
  }

  async function provisionar(h: Harness, tenantId: string) {
    return withTenantRls(h.role.client, tenantId, async (tx) => {
      return provisionYardChecklistTemplates(tx, { tenantId, actorUserId: null, trigger: "module_enabled" });
    });
  }

  // Helper: query RLS-protected tables under tenant context
  async function comContexto<T>(h: Harness, tenantId: string, fn: (tx: PrismaClient) => Promise<T>): Promise<T> {
    return withTenantRls(h.role.client, tenantId, async (tx) => fn(tx));
  }

  async function contarMarcadores(client: PrismaClient, tenantId: string): Promise<Array<{ type: string; status: string; deleted: boolean }>> {
    return client.$queryRawUnsafe<Array<{ type: string; status: string; deleted: boolean }>>(
      `SELECT schema->>'vehicleInspectionType' AS type, status, deleted_at IS NOT NULL AS deleted FROM checklist_templates WHERE tenant_id = $1::uuid AND schema->>'kind' = 'yard_inspection' ORDER BY type`,
      tenantId,
    );
  }

  // Estado real de uma organização nas 3 tabelas e na trilha, lido pelo ADMINISTRADOR (que ignora RLS): é a leitura que
  // enxerga um vazamento — uma linha gravada com o tenant_id de B aparece aqui mesmo que o contexto de B nunca a peça.
  async function estadoPeloAdmin(h: Harness, tenantId: string) {
    const rows = await h.admin.$queryRawUnsafe<Array<{ modelos: number; componentes: number; regras: number; trilhas: number }>>(
      `SELECT (SELECT count(*)::int FROM checklist_templates WHERE tenant_id = $1::uuid) AS modelos,
              (SELECT count(*)::int FROM checklist_template_components WHERE tenant_id = $1::uuid) AS componentes,
              (SELECT count(*)::int FROM checklist_applicability_rules WHERE tenant_id = $1::uuid) AS regras,
              (SELECT count(*)::int FROM audit_logs WHERE tenant_id = $1::uuid AND action = 'checklist_template.yard_defaults_provisioned') AS trilhas`,
      tenantId,
    );
    return rows[0]!;
  }

  const COMPONENTES_POR_TIPO: Readonly<Record<string, number>> = { CAR: 205, MOTORCYCLE: 32, TRUCK: 55, TRAILER: 19 };

  // D1 — criação de organização com pátio
  test("D1 · createTenant com patios provisiona os 4 modelos", async () => {
    const h = await harness();
    const store = new PrismaCoreSaasStore(h.role.client);
    const tenant = await store.createTenant({ name: `D1-${randomUUID().slice(0, 8)}`, modules: ["patios"] });
    h.tenantIds.push(tenant.id);

    await comContexto(h, tenant.id, async (tx) => {
      const marcadores = await contarMarcadores(tx, tenant.id);
      assert.equal(marcadores.length, 4);
      for (const tipo of YARD_VEHICLE_INSPECTION_TYPES) {
        const m = marcadores.find((r) => r.type === tipo);
        assert.ok(m, `tipo ${tipo} sem marcador`);
        assert.equal(m.status, "published");
        assert.equal(m.deleted, false);
      }

      const regras = await tx.$queryRawUnsafe<Array<{ role: string; type: string }>>(
        `SELECT r.role, r.vehicle_inspection_type AS type, t.schema->>'vehicleInspectionType' AS template_type
           FROM checklist_applicability_rules r
           JOIN checklist_templates t ON t.id = r.template_id AND t.tenant_id = r.tenant_id
          WHERE r.tenant_id = $1::uuid AND r.is_active = true AND r.deleted_at IS NULL
          ORDER BY r.vehicle_inspection_type, r.role`,
        tenant.id,
      );
      assert.equal(regras.length, 8);
      for (const regra of regras as Array<{ role: string; type: string; template_type: string }>) {
        assert.equal(regra.template_type, regra.type, `regra ${regra.type}/${regra.role} aponta para o modelo do seu tipo`);
      }

      const modelos = await tx.$queryRawUnsafe<Array<{ type: string; version: number; created_by: string | null; componentes: number }>>(
        `SELECT t.schema->>'vehicleInspectionType' AS type, t.version, t.created_by::text AS created_by,
                (SELECT count(*)::int FROM checklist_template_components c WHERE c.template_id = t.id AND c.tenant_id = t.tenant_id) AS componentes
           FROM checklist_templates t
          WHERE t.tenant_id = $1::uuid AND t.schema->>'kind' = 'yard_inspection'`,
        tenant.id,
      );
      for (const modelo of modelos) {
        assert.equal(modelo.version, 1);
        assert.equal(modelo.created_by, null);
        assert.equal(modelo.componentes, COMPONENTES_POR_TIPO[modelo.type], `componentes de ${modelo.type}`);
      }

      const logs = await tx.$queryRawUnsafe<Array<{ action: string; metadata: unknown }>>(
        `SELECT action, metadata FROM audit_logs WHERE tenant_id = $1::uuid AND action = 'checklist_template.yard_defaults_provisioned'`,
        tenant.id,
      );
      assert.equal(logs.length, 1);
      const metadata = logs[0]!.metadata as Record<string, unknown>;
      assert.equal(metadata.trigger, "organization_created");
      assert.deepEqual(metadata.created_types, ["CAR", "MOTORCYCLE", "TRUCK", "TRAILER"]);
      assert.equal(metadata.rules_created, 8);
    });
  });

  // D2 — criação sem pátio
  test("D2 · createTenant sem patios não provisiona", async () => {
    const h = await harness();
    const store = new PrismaCoreSaasStore(h.role.client);

    const t1 = await store.createTenant({ name: `D2a-${randomUUID().slice(0, 8)}`, modules: ["dashboard"] });
    h.tenantIds.push(t1.id);
    await comContexto(h, t1.id, async (tx) => {
      const m1 = await contarMarcadores(tx, t1.id);
      assert.equal(m1.length, 0);
    });
    assert.deepEqual(await estadoPeloAdmin(h, t1.id), { modelos: 0, componentes: 0, regras: 0, trilhas: 0 });

    const t2 = await store.createTenant({ name: `D2b-${randomUUID().slice(0, 8)}` });
    h.tenantIds.push(t2.id);
    await comContexto(h, t2.id, async (tx) => {
      const m2 = await contarMarcadores(tx, t2.id);
      assert.equal(m2.length, 0);
    });
    assert.deepEqual(await estadoPeloAdmin(h, t2.id), { modelos: 0, componentes: 0, regras: 0, trilhas: 0 });
  });

  // D3 — idempotência
  test("D3 · duas chamadas não duplicam", async () => {
    const h = await harness();
    const tid = await criarOrganizacao(h, "d3", ["patios"]);

    const r1 = await provisionar(h, tid);
    assert.deepEqual(r1.created, ["CAR", "MOTORCYCLE", "TRUCK", "TRAILER"]);
    assert.equal(r1.rulesCreated, 8);

    const r2 = await provisionar(h, tid);
    assert.deepEqual(r2.created, []);
    assert.deepEqual(r2.kept, ["CAR", "MOTORCYCLE", "TRUCK", "TRAILER"]);
    assert.equal(r2.rulesCreated, 0);

    await comContexto(h, tid, async (tx) => {
      const marcadores = await contarMarcadores(tx, tid);
      assert.equal(marcadores.length, 4);

      const logs = await tx.$queryRawUnsafe<Array<{ id: string }>>(
        `SELECT id FROM audit_logs WHERE tenant_id = $1::uuid AND action = 'checklist_template.yard_defaults_provisioned'`,
        tid,
      );
      assert.equal(logs.length, 1);
    });
  });

  // D4 — não sobrescreve o editado
  test("D4 · não sobrescreve modelo editado pela organização", async () => {
    const h = await harness();
    const tid = await criarOrganizacao(h, "d4", ["patios"]);
    await provisionar(h, tid);

    await comContexto(h, tid, async (tx) => {
      const carros = await tx.$queryRawUnsafe<Array<{ id: string; updated_at: Date }>>(
        `SELECT id, updated_at FROM checklist_templates WHERE tenant_id = $1::uuid AND schema->>'vehicleInspectionType' = 'CAR' AND schema->>'kind' = 'yard_inspection'`,
        tid,
      );
      const carId = carros[0]!.id;
      const updatedAntes = carros[0]!.updated_at;

      await tx.$executeRawUnsafe(
        `UPDATE checklist_templates SET name = 'Vistoria Editada', status = 'draft', updated_at = NOW() WHERE id = $1::uuid`,
        carId,
      );
      await tx.$executeRawUnsafe(
        `UPDATE checklist_template_components SET label = 'Rótulo Editado' WHERE tenant_id = $1::uuid AND template_id = $2::uuid AND order_index = 0`,
        tid,
        carId,
      );
      await tx.$executeRawUnsafe(
        `DELETE FROM checklist_template_components WHERE tenant_id = $1::uuid AND template_id = $2::uuid AND order_index = 1`,
        tid,
        carId,
      );
      await tx.$executeRawUnsafe(
        `UPDATE checklist_applicability_rules SET is_active = false WHERE tenant_id = $1::uuid AND vehicle_inspection_type = 'CAR' AND role = 'custody_exit'`,
        tid,
      );
    });

    await provisionar(h, tid);

    await comContexto(h, tid, async (tx) => {
      const carAfter = await tx.$queryRawUnsafe<Array<{ name: string; status: string; updated_at: Date }>>(
        `SELECT id, name, status, updated_at FROM checklist_templates WHERE tenant_id = $1::uuid AND schema->>'vehicleInspectionType' = 'CAR' AND schema->>'kind' = 'yard_inspection'`,
        tid,
      );
      assert.equal(carAfter[0]!.name, "Vistoria Editada");
      assert.equal(carAfter[0]!.status, "draft");
      assert.ok(carAfter[0]!.updated_at > new Date(0));

      const marcadores = await contarMarcadores(tx, tid);
      const carMarcadores = marcadores.filter((m) => m.type === "CAR");
      assert.equal(carMarcadores.length, 1);

      const logs = await tx.$queryRawUnsafe<Array<{ id: string }>>(
        `SELECT id FROM audit_logs WHERE tenant_id = $1::uuid AND action = 'checklist_template.yard_defaults_provisioned'`,
        tid,
      );
      assert.equal(logs.length, 1);
    });
  });

  // D5 — não ressuscita o arquivado
  test("D5 · não ressuscita modelo arquivado", async () => {
    const h = await harness();
    const tid = await criarOrganizacao(h, "d5", ["patios"]);
    await provisionar(h, tid);

    await comContexto(h, tid, async (tx) => {
      await tx.$executeRawUnsafe(
        `UPDATE checklist_templates SET status = 'archived', deleted_at = NOW() WHERE tenant_id = $1::uuid AND schema->>'vehicleInspectionType' = 'MOTORCYCLE' AND schema->>'kind' = 'yard_inspection'`,
        tid,
      );
    });

    const result = await provisionar(h, tid);
    assert.ok(result.kept.includes("MOTORCYCLE"));

    await comContexto(h, tid, async (tx) => {
      const marcadores = await contarMarcadores(tx, tid);
      const moto = marcadores.filter((m) => m.type === "MOTORCYCLE");
      assert.equal(moto.length, 1);
      assert.equal(moto[0]!.status, "archived");
      assert.equal(moto[0]!.deleted, true);
    });
  });

  // D6 — a regra da organização vence
  test("D6 · regra própria da organização não é sobrescrita", async () => {
    const h = await harness();
    const tid = await criarOrganizacao(h, "d6", ["patios"]);
    let modeloId = '';

    await comContexto(h, tid, async (tx) => {
      const modelos = await tx.$queryRawUnsafe<Array<{ id: string }>>(
        `INSERT INTO checklist_templates (tenant_id, name, description, type, status, version, schema, created_by, updated_by, published_at)
         VALUES ($1::uuid, 'Modelo Próprio', 'desc', 'custom', 'published', 1,
                 '{"fields":[]}'::jsonb,
                 NULL, NULL, NOW()) RETURNING id`,
        tid,
      );
      modeloId = modelos[0]!.id;

      await tx.$executeRawUnsafe(
        `INSERT INTO checklist_applicability_rules (tenant_id, template_id, vehicle_inspection_type, role, is_active, notes, created_by, updated_by)
         VALUES ($1::uuid, $2::uuid, 'TRUCK', 'custody_yard', true, '', NULL, NULL)`,
        tid,
        modeloId,
      );
    });

    const result = await provisionar(h, tid);

    await comContexto(h, tid, async (tx) => {
      const marcadores = await contarMarcadores(tx, tid);
      const truckMarcadores = marcadores.filter((m) => m.type === "TRUCK");
      assert.equal(truckMarcadores.length, 1, "deve ter 1 marcador TRUCK");

      const regras = await tx.$queryRawUnsafe<Array<{ role: string; template_id: string }>>(
        `SELECT role, template_id::text FROM checklist_applicability_rules WHERE tenant_id = $1::uuid AND vehicle_inspection_type = 'TRUCK' AND is_active = true AND deleted_at IS NULL`,
        tid,
      );
      const yardRegras = regras.filter((r) => r.role === "custody_yard");
      assert.equal(yardRegras.length, 1);
      assert.equal(yardRegras[0]!.template_id, modeloId);
      const exitRegras = regras.filter((r) => r.role === "custody_exit");
      assert.equal(exitRegras.length, 1);
      const marcadorTruck = await tx.$queryRawUnsafe<Array<{ id: string }>>(
        `SELECT id::text AS id FROM checklist_templates WHERE tenant_id = $1::uuid AND schema->>'kind' = 'yard_inspection' AND schema->>'vehicleInspectionType' = 'TRUCK'`,
        tid,
      );
      assert.equal(exitRegras[0]!.template_id, marcadorTruck[0]!.id, "custody_exit aponta para o modelo novo");
      assert.notEqual(marcadorTruck[0]!.id, modeloId);

      assert.equal(result.rulesKept, 1);
      assert.equal(result.rulesCreated, 7);
    });
  });

  // D7 — isolamento
  test("D7 · isolamento entre organizações", async () => {
    const h = await harness();
    const tA = await criarOrganizacao(h, "d7a", ["patios"]);
    const tB = await criarOrganizacao(h, "d7b", ["patios"]);

    await provisionar(h, tA);

    await comContexto(h, tB, async (tx) => {
      const mBantes = await contarMarcadores(tx, tB);
      assert.equal(mBantes.length, 0);
    });
    // (i) lido pelo administrador: B tem 0 linha nas 3 tabelas e 0 registro da Ação.
    const estadoA = await estadoPeloAdmin(h, tA);
    const estadoB = await estadoPeloAdmin(h, tB);
    assert.deepEqual(estadoB, { modelos: 0, componentes: 0, regras: 0, trilhas: 0 });
    assert.deepEqual(estadoA, { modelos: 4, componentes: 311, regras: 8, trilhas: 1 });

    await assert.rejects(
      async () => withTenantRls(h.role.client, tB, async (tx) => {
        await provisionYardChecklistTemplates(tx, { tenantId: tA, actorUserId: null, trigger: "module_enabled" });
      }),
      (err: unknown) => {
        const e = err as { code?: string };
        return e.code === "yard_provisioning_context_mismatch";
      },
    );
    // (ii) contagens de A e de B iguais às de antes.
    assert.deepEqual(await estadoPeloAdmin(h, tA), estadoA);
    assert.deepEqual(await estadoPeloAdmin(h, tB), estadoB);
  });

  // D8 — replaceModules (plataforma)
  test("D8 · replaceModules com pátio provisiona", async () => {
    const h = await harness();
    const tid = await criarOrganizacao(h, "d8", ["dashboard"]);

    const repo = new PrismaPlatformOrganizationsRepository(h.role.client, provisionYardChecklistTemplates);

    // (i) sem pátio: 0 marcador
    await repo.replaceModules(tid, ["dashboard"], "00000000-0000-0000-0000-000000000001", new Date());
    await comContexto(h, tid, async (tx) => {
      const m1 = await contarMarcadores(tx, tid);
      assert.equal(m1.length, 0);
    });

    // (ii) liga pátio: provisiona
    await repo.replaceModules(tid, ["dashboard", "patios"], "00000000-0000-0000-0000-000000000001", new Date());
    await comContexto(h, tid, async (tx) => {
      const m2 = await contarMarcadores(tx, tid);
      assert.equal(m2.length, 4);

      const logs = await tx.$queryRawUnsafe<Array<{ action: string; metadata: unknown }>>(
        `SELECT action, metadata FROM audit_logs WHERE tenant_id = $1::uuid AND action = 'checklist_template.yard_defaults_provisioned'`,
        tid,
      );
      assert.equal(logs.length, 1);
      const metadata = logs[0]!.metadata as Record<string, unknown>;
      assert.equal(metadata.trigger, "module_enabled");
    });

    // (iv) falha no provisionamento desfaz a troca de módulos
    const tid2 = await criarOrganizacao(h, "d8b", ["dashboard"]);
    const failingProvisioner: YardProvisioner = async () => { throw new Error("falha forçada"); };
    const repoFailing = new PrismaPlatformOrganizationsRepository(h.role.client, failingProvisioner);
    try {
      await repoFailing.replaceModules(tid2, ["dashboard", "patios"], "00000000-0000-0000-0000-000000000001", new Date());
      assert.fail("deveria ter lançado");
    } catch {
      // esperado
    }
    // Módulos não foram alterados (query global table, no RLS needed)
    const orgAfter = await h.role.client.$queryRawUnsafe<Array<{ modules: string[] }>>(
      `SELECT modules FROM tenants WHERE id = $1::uuid`,
      tid2,
    );
    assert.deepEqual(orgAfter[0]!.modules, ["dashboard"]);
  });

  // D9 — writeModules (assinatura)
  test("D9 · writeModules com pátio provisiona", async () => {
    const h = await harness();
    const tid = await criarOrganizacao(h, "d9", ["dashboard"]);

    const writer = new PrismaTenantModulesWriter(h.role.client, provisionYardChecklistTemplates);

    // (i) liga pátio via assinatura
    await writer.writeModules(tid, ["dashboard", "patios"]);
    await comContexto(h, tid, async (tx) => {
      const m = await contarMarcadores(tx, tid);
      assert.equal(m.length, 4);
    });

    // (ii) sem pátio
    const tid2 = await criarOrganizacao(h, "d9b", ["dashboard"]);
    await writer.writeModules(tid2, ["dashboard"]);
    await comContexto(h, tid2, async (tx) => {
      const m2 = await contarMarcadores(tx, tid2);
      assert.equal(m2.length, 0);
    });

    // (iii) falha desfaz
    const tid3 = await criarOrganizacao(h, "d9c", ["dashboard"]);
    const failingWriter = new PrismaTenantModulesWriter(h.role.client, async () => { throw new Error("falha"); });
    try {
      await failingWriter.writeModules(tid3, ["dashboard", "patios"]);
      assert.fail("deveria ter lançado");
    } catch {
      // esperado
    }
    const orgAfter = await h.role.client.$queryRawUnsafe<Array<{ modules: string[] }>>(
      `SELECT modules FROM tenants WHERE id = $1::uuid`,
      tid3,
    );
    assert.deepEqual(orgAfter[0]!.modules, ["dashboard"]);
  });

  // D10 — corrida
  test("D10 · dois provisionamentos concorrentes não duplicam", async () => {
    const h = await harness();
    const tid = await criarOrganizacao(h, "d10", ["patios"]);

    const [r1, r2] = await Promise.all([
      provisionar(h, tid),
      provisionar(h, tid),
    ]);

    const totalCreated = r1.created.length + r2.created.length;
    assert.equal(totalCreated, 4, "total de created deve ser 4");

    await comContexto(h, tid, async (tx) => {
      const marcadores = await contarMarcadores(tx, tid);
      assert.equal(marcadores.length, 4);
    });
  });

  // D11 — script
  test("D11 · script de backfill", async () => {
    const h = await harness();

    const tX = await criarOrganizacao(h, "d11x", ["patios"]);
    const tY = await criarOrganizacao(h, "d11y", ["patios"]);
    const tZ = await criarOrganizacao(h, "d11z", ["dashboard"]);

    // Provisionar Y e editar
    await provisionar(h, tY);
    await comContexto(h, tY, async (tx) => {
      await tx.$executeRawUnsafe(
        `UPDATE checklist_templates SET name = 'Y Editado' WHERE tenant_id = $1::uuid AND schema->>'vehicleInspectionType' = 'CAR' AND schema->>'kind' = 'yard_inspection'`,
        tY,
      );
    });

    // (i) simulação não grava
    const relSim = await provisionarModelosDePatio(h.role.client, {
      aplicar: false,
      somenteOrganizacoes: [tX, tY, tZ],
      provisionar: provisionYardChecklistTemplates,
    });
    assert.equal(relSim.codigoDeSaida, 0);
    assert.equal(relSim.a_provisionar, 1, 'sim: só X precisa provisionar');
    assert.equal(relSim.provisionadas, 0, 'sim: nada foi gravado');
    assert.equal(relSim.modelos_criados, 4);
    assert.equal(relSim.regras_criadas, 8);
    assert.deepEqual(relSim.linhas, [
      "modo=simulacao", "organizacoes=3", "com_patio=2", "a_provisionar=1",
      "provisionadas=0", "modelos_criados=4", "regras_criadas=8", "falhas=0", "incompletas_depois=0",
    ]);
    await comContexto(h, tX, async (tx) => {
      assert.equal((await contarMarcadores(tx, tX)).length, 0, "simulação não persiste os modelos contados");
    });

    const relSimFalha = await provisionarModelosDePatio(h.role.client, {
      aplicar: false,
      somenteOrganizacoes: [tX],
      provisionar: async () => { throw new Error("falha sintética da simulação"); },
    });
    assert.equal(relSimFalha.codigoDeSaida, 1);
    assert.equal(relSimFalha.falhas, 1);
    assert.ok(relSimFalha.linhas.includes("modo=simulacao"));
    assert.ok(relSimFalha.linhas.includes(`falha=${tX}`));
    assert.equal(relSimFalha.linhas.at(-1), "FALHOU");

    // (ii) aplicar provisiona X, não Y (já tem) nem Z (sem pátio)
    const relApl = await provisionarModelosDePatio(h.role.client, {
      aplicar: true,
      somenteOrganizacoes: [tX, tY, tZ],
      provisionar: provisionYardChecklistTemplates,
    });
    assert.equal(relApl.codigoDeSaida, 0);
    assert.equal(relApl.falhas, 0);
    assert.equal(relApl.incompletas_depois, 0, 'conferência pós-aplicação OK');
    assert.equal(relApl.provisionadas, 1);

    await comContexto(h, tX, async (tx) => {
      const mX = await contarMarcadores(tx, tX);
      assert.equal(mX.length, 4);
    });

    await comContexto(h, tY, async (tx) => {
      const yRow = await tx.$queryRawUnsafe<Array<{ name: string }>>(
        `SELECT name FROM checklist_templates WHERE tenant_id = $1::uuid AND schema->>'vehicleInspectionType' = 'CAR' AND schema->>'kind' = 'yard_inspection'`,
        tY,
      );
      assert.equal(yRow[0]!.name, "Y Editado");
    });

    await comContexto(h, tZ, async (tx) => {
      const mZ = await contarMarcadores(tx, tZ);
      assert.equal(mZ.length, 0);
    });

    // (iii) 2ª execução: nada criado
    const rel2 = await provisionarModelosDePatio(h.role.client, {
      aplicar: true,
      somenteOrganizacoes: [tX, tY, tZ],
      provisionar: provisionYardChecklistTemplates,
    });
    assert.equal(rel2.codigoDeSaida, 0);
    assert.equal(rel2.modelos_criados, 0);

    // (iv) cliente administrador recusado com código 2
    const relAdmin = await provisionarModelosDePatio(h.admin, {
      aplicar: true,
      somenteOrganizacoes: [tX, tY, tZ],
      provisionar: provisionYardChecklistTemplates,
    });
    assert.equal(relAdmin.codigoDeSaida, 2);
    assert.ok(relAdmin.linhas.includes('recusado=papel_com_bypass'));
    assert.equal(relAdmin.organizacoes, 0);
    assert.equal(relAdmin.modelos_criados, 0);

    // (v) falha em uma não para as outras
    const failingProv: YardProvisioner = async (tx, input) => {
      if (input.tenantId === tX) throw new Error("falha forçada");
      return provisionYardChecklistTemplates(tx, input);
    };
    // Limpar X primeiro
    await h.admin.$executeRawUnsafe(`DELETE FROM checklist_template_components WHERE tenant_id = $1::uuid`, tX);
    await h.admin.$executeRawUnsafe(`DELETE FROM checklist_applicability_rules WHERE tenant_id = $1::uuid`, tX);
    await h.admin.$executeRawUnsafe(`DELETE FROM checklist_templates WHERE tenant_id = $1::uuid`, tX);
    await h.admin.$executeRawUnsafe(`DELETE FROM audit_logs WHERE tenant_id = $1::uuid`, tX);

    const relFalha = await provisionarModelosDePatio(h.role.client, {
      aplicar: true,
      somenteOrganizacoes: [tX, tY, tZ],
      provisionar: failingProv,
    });
    assert.equal(relFalha.codigoDeSaida, 1);
    assert.equal(relFalha.falhas, 1, "deve reportar 1 falha");

    await comContexto(h, tY, async (tx) => {
      const mYpos = await contarMarcadores(tx, tY);
      assert.equal(mYpos.length, 4);
    });
  });
}
