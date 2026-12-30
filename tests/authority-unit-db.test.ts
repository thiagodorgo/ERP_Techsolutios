import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import type { PrismaClient, Tenant } from "@prisma/client";

import type { AuthorityUnitActorContext } from "../src/modules/authority/authority-unit.types.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("authority units -db requires DATABASE_URL", { skip: "PostgreSQL integration" });
} else {
  const databaseUrl: string = connectionString;

  // B-LEG-M09-02 §7.6 — T-021-db..T-027-db: o cinto do BANCO do módulo de unidades/credenciais —
  // RLS ENABLE+FORCE (leitura e WITH CHECK), UNIQUE(tenant_id, username), CHECK de status e de kind,
  // FKs compostas tenant-first (pareamento cross-tenant não existe) e a CTE recursiva do escopo sob
  // papel NOSUPERUSER NOBYPASSRLS (raiz de outro tenant ⇒ VAZIO, fail-closed).
  //
  // B-FIX-761 (P-761-TESTE-COMPOSTO-DB) — os 7 casos viviam dentro de UM `test()` composto: o TAP
  // publicava 1 teste e, quando caía, o painel não isolava qual caso tinha falhado. Cada caso tem agora
  // o seu `test()` de topo, com as asserções movidas 1:1 e seed próprio pela fixture abaixo (suffix
  // próprio, nenhum estado compartilhado). T-030-db e T-031-db são os casos novos do bloco.
  // B-SEG-RECORTE-PATIO F10c — a escrita exige o leitor de alcance; estes casos supõem a organização inteira.
  const ORGANIZATION_READER = { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] };

  type UnitsFixture = {
    readonly admin: PrismaClient;
    readonly role: EphemeralRole | undefined;
    readonly tenantA: Tenant;
    readonly tenantB: Tenant;
    readonly unitIds: Record<string, string>;
    readonly suffix: string;
  };

  // E-4 (opção FIXA): o papel efêmero é criado sob demanda. T-031-db mede a camada SQL SOZINHA, sem
  // RLS, então chama com `{ role: false }` e usa só o `admin`; os demais casos usam o default.
  type UnitsFixtureOptions = { readonly role?: boolean };

  async function withUnitsFixture(
    run: (fixture: UnitsFixture) => Promise<void>,
    options?: UnitsFixtureOptions,
  ): Promise<void> {
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    const admin = createPrismaClient(databaseUrl);
    const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const tenantIds: string[] = [];
    const unitIds: Record<string, string> = {};
    let role: EphemeralRole | undefined;
    let tenantA: Tenant | undefined;
    let tenantB: Tenant | undefined;

    const insertUnit = async (tenantId: string, key: string, kind: string, parentKey?: string) => {
      const rows = await admin.$queryRaw<Array<{ id: string }>>`
        INSERT INTO authority_units (tenant_id, kind, name, parent_unit_id, is_active)
        VALUES (${tenantId}::uuid, ${kind}::text, ${`Unidade ${key} ${suffix}`}, ${parentKey ? unitIds[parentKey]! : null}::uuid, true)
        RETURNING id
      `;
      unitIds[key] = rows[0]!.id;
    };

    try {
      tenantA = await admin.tenant.create({ data: { name: `Unidades A ${suffix}`, slug: `m0902-un-a-${suffix}` } });
      tenantB = await admin.tenant.create({ data: { name: `Unidades B ${suffix}`, slug: `m0902-un-b-${suffix}` } });
      tenantIds.push(tenantA.id, tenantB.id);

      // Árvore de A: a1 (ORGAO) → a2 (DELEGACIA) → a3 (SETOR); a4 (SETOR) pendurado direto em a1.
      await insertUnit(tenantA.id, "a1", "ORGAO");
      await insertUnit(tenantA.id, "a2", "DELEGACIA", "a1");
      await insertUnit(tenantA.id, "a3", "SETOR", "a2");
      await insertUnit(tenantA.id, "a4", "SETOR", "a1");
      await insertUnit(tenantB.id, "b1", "ORGAO");

      // F13 (credential_unit_not_null): credencial só nasce com unidade — a1/b1 já foram semeadas acima (dado de fixture).
      await admin.$executeRaw`
        INSERT INTO authority_credentials (tenant_id, authority_name, username, password_hash, authority_unit_id)
        VALUES (${tenantA.id}::uuid, 'Autoridade A', ${`ua-${suffix}`}, 'scrypt$1024$8$1$c2FsdA$aGFzaA', ${unitIds.a1}::uuid)
      `;
      await admin.$executeRaw`
        INSERT INTO authority_credentials (tenant_id, authority_name, username, password_hash, authority_unit_id)
        VALUES (${tenantB.id}::uuid, 'Autoridade B', ${`ub-${suffix}`}, 'scrypt$1024$8$1$c2FsdA$aGFzaA', ${unitIds.b1}::uuid)
      `;
      await admin.$executeRaw`
        INSERT INTO work_orders (tenant_id, code, title, authority_unit_id)
        VALUES (${tenantA.id}::uuid, ${`WO-A-${suffix}`}, 'Remocao sintetica A', ${unitIds.a1}::uuid)
      `;
      await admin.$executeRaw`
        INSERT INTO work_orders (tenant_id, code, title, authority_unit_id)
        VALUES (${tenantB.id}::uuid, ${`WO-B-${suffix}`}, 'Remocao sintetica B', ${unitIds.b1}::uuid)
      `;

      if (options?.role ?? true) {
        role = await createEphemeralRole(admin, databaseUrl);
      }

      await run({ admin, role, tenantA, tenantB, unitIds, suffix });
    } finally {
      try {
        if (role) await role.drop();
      } catch {
        // limpeza do papel efêmero é melhor-esforço; o sweep de órfãs do helper recolhe depois.
      }
      if (tenantIds.length > 0) {
        await admin.$transaction(async (tx) => {
          await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
          await tx.$executeRaw`DELETE FROM work_orders WHERE tenant_id = ANY(${tenantIds}::uuid[])`;
          await tx.$executeRaw`DELETE FROM authority_credentials WHERE tenant_id = ANY(${tenantIds}::uuid[])`;
          await tx.$executeRaw`DELETE FROM authority_units WHERE tenant_id = ANY(${tenantIds}::uuid[])`;
          await tx.$executeRaw`DELETE FROM audit_logs WHERE tenant_id = ANY(${tenantIds}::uuid[])`;
        });
        await admin.tenant.deleteMany({ where: { id: { in: tenantIds } } });
      }
      await admin.$disconnect();
    }
  }

  function requireRole(fixture: UnitsFixture): EphemeralRole {
    if (!fixture.role) {
      throw new Error("withUnitsFixture: este caso exige o papel efêmero (não chame com { role: false }).");
    }
    return fixture.role;
  }

  test("B-LEG-M09-02 (T-021-db): RLS authority_units - GUC de A ve so a arvore de A; INSERT com tenant de B e recusado", async () => {
    await withUnitsFixture(async (fixture) => {
      const { tenantA, tenantB, unitIds } = fixture;
      const role = requireRole(fixture);
      const { withTenantRls } = await import("../src/database/rls.js");

      // RLS authority_units: sob o GUC de A só a árvore de A existe; INSERT de unidade com
      // tenant_id de B é recusado pelo braço WITH CHECK da política (transações separadas: um erro não
      // contamina o estado abortado da seguinte).
      const visibleUnits = await withTenantRls(role.client, tenantA.id, (tx) =>
        tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM authority_units`,
      );
      assert.deepEqual(
        new Set(visibleUnits.map((row) => row.id)),
        new Set([unitIds.a1, unitIds.a2, unitIds.a3, unitIds.a4]),
      );
      await assert.rejects(
        () => withTenantRls(role.client, tenantA.id, (tx) => tx.$executeRaw`
          INSERT INTO authority_units (tenant_id, kind, name)
          VALUES (${tenantB.id}::uuid, 'ORGAO', 'Invasao de escopo')
        `),
        /row-level security|42501/i,
      );
    });
  });

  test("B-LEG-M09-02 (T-022-db): RLS authority_credentials - leitura e escrita sob o GUC de A; INSERT cross-tenant recusado", async () => {
    await withUnitsFixture(async (fixture) => {
      const { tenantA, tenantB, unitIds, suffix } = fixture;
      const role = requireRole(fixture);
      const { withTenantRls } = await import("../src/database/rls.js");

      // RLS authority_credentials: mesmo cinto (leitura e escrita).
      const visibleCreds = await withTenantRls(role.client, tenantA.id, (tx) =>
        tx.$queryRaw<Array<{ username: string }>>`SELECT username FROM authority_credentials`,
      );
      assert.deepEqual(visibleCreds.map((row) => row.username), [`ua-${suffix}`]);
      await assert.rejects(
        () => withTenantRls(role.client, tenantA.id, (tx) => tx.$executeRaw`
          INSERT INTO authority_credentials (tenant_id, authority_name, username, password_hash, authority_unit_id)
          VALUES (${tenantB.id}::uuid, 'Autoridade B', ${`forjada-${suffix}`}, 'scrypt$1024$8$1$c2FsdA$aGFzaA', ${unitIds.b1}::uuid)
        `),
        /row-level security|42501/i,
      );
    });
  });

  test("B-LEG-M09-02 (T-023-db): UNIQUE(tenant_id, username) - duplicata recusada pelo indice unico", async () => {
    await withUnitsFixture(async (fixture) => {
      const { tenantA, unitIds, suffix } = fixture;
      const role = requireRole(fixture);
      const { withTenantRls } = await import("../src/database/rls.js");

      // UNIQUE(tenant_id, username): duplicata rejeitada pelo índice único.
      await assert.rejects(
        () => withTenantRls(role.client, tenantA.id, (tx) => tx.$executeRaw`
          INSERT INTO authority_credentials (tenant_id, authority_name, username, password_hash, authority_unit_id)
          VALUES (${tenantA.id}::uuid, 'Autoridade A', ${`ua-${suffix}`}, 'scrypt$1024$8$1$c2FsdA$aGFzaA', ${unitIds.a1}::uuid)
        `),
        /authority_credentials_tenant_id_username_key|duplicate key/i,
      );
    });
  });

  test("B-LEG-M09-02 (T-024-db): CHECK de status - valor INVALIDO recusado pelo predicado do banco", async () => {
    await withUnitsFixture(async (fixture) => {
      const { tenantA, unitIds, suffix } = fixture;
      const role = requireRole(fixture);
      const { withTenantRls } = await import("../src/database/rls.js");

      // CHECK de status: 'INVALIDO' rejeitado pelo predicado do banco.
      await assert.rejects(
        () => withTenantRls(role.client, tenantA.id, (tx) => tx.$executeRaw`
          INSERT INTO authority_credentials (tenant_id, authority_name, username, password_hash, status, authority_unit_id)
          VALUES (${tenantA.id}::uuid, 'Autoridade A', ${`uc-${suffix}`}, 'scrypt$1024$8$1$c2FsdA$aGFzaA', 'INVALIDO', ${unitIds.a1}::uuid)
        `),
        /authority_credentials_status_chk/i,
      );
    });
  });

  test("B-LEG-M09-02 (T-025-db): CHECK de kind de unidade - valor INVALIDO recusado", async () => {
    await withUnitsFixture(async (fixture) => {
      const { tenantA } = fixture;
      const role = requireRole(fixture);
      const { withTenantRls } = await import("../src/database/rls.js");

      // CHECK de kind da unidade: 'INVALIDO' rejeitado.
      await assert.rejects(
        () => withTenantRls(role.client, tenantA.id, (tx) => tx.$executeRaw`
          INSERT INTO authority_units (tenant_id, kind, name)
          VALUES (${tenantA.id}::uuid, 'INVALIDO', 'Especie invalida')
        `),
        /authority_units_kind_chk/i,
      );
    });
  });

  test("B-LEG-M09-02 (T-026-db): FKs compostas tenant-first - parear A com unidade de B recusado em credenciais e OS", async () => {
    await withUnitsFixture(async (fixture) => {
      const { admin, tenantA, unitIds, suffix } = fixture;
      requireRole(fixture);

      // FKs compostas tenant-first: parear tenant A com unidade de B não existe como linha —
      // o INSERT é rejeitado nas DUAS tabelas que referenciam authority_units (credenciais e OS).
      await assert.rejects(
        () => admin.$executeRaw`
          INSERT INTO authority_credentials (tenant_id, authority_name, username, password_hash, authority_unit_id)
          VALUES (${tenantA.id}::uuid, 'Autoridade A', ${`ud-${suffix}`}, 'scrypt$1024$8$1$c2FsdA$aGFzaA', ${unitIds.b1}::uuid)
        `,
        /authority_credentials_tenant_id_authority_unit_id_fkey|foreign key/i,
      );
      await assert.rejects(
        () => admin.$executeRaw`
          INSERT INTO work_orders (tenant_id, code, title, authority_unit_id)
          VALUES (${tenantA.id}::uuid, ${`WO-X-${suffix}`}, 'OS com unidade de outro tenant', ${unitIds.b1}::uuid)
        `,
        /work_orders_tenant_id_authority_unit_id_fkey|foreign key/i,
      );
    });
  });

  test("B-LEG-M09-02 (T-027-db): CTE recursiva sob papel NOSUPERUSER - so a subarvore de A; raiz de B devolve conjunto vazio", async () => {
    await withUnitsFixture(async (fixture) => {
      const { tenantA, tenantB, unitIds } = fixture;
      const role = requireRole(fixture);
      const { PrismaAuthorityUnitRepository } = await import("../src/modules/authority/authority-unit.repository.js");

      // CTE recursiva sob RLS (papel NOSUPERUSER NOBYPASSRLS): devolve SÓ a subárvore do
      // tenant corrente; filha não puxa o pai; raiz de outro tenant ⇒ VAZIO (fail-closed).
      const units = new PrismaAuthorityUnitRepository(role.client);
      assert.deepEqual(
        new Set(await units.descendantUnitIds(tenantA.id, unitIds.a1!)),
        new Set([unitIds.a1, unitIds.a2, unitIds.a3, unitIds.a4]),
      );
      assert.deepEqual(
        new Set(await units.descendantUnitIds(tenantA.id, unitIds.a2!)),
        new Set([unitIds.a2, unitIds.a3]),
      );
      assert.deepEqual(await units.descendantUnitIds(tenantA.id, unitIds.b1!), []);
      assert.deepEqual(new Set(await units.descendantUnitIds(tenantB.id, unitIds.b1!)), new Set([unitIds.b1]));
    });
  });

  // B-FIX-761 (T-030-db) — camada RLS+GUC intacta COM o predicado tenant-first novo no WHERE (A3).
  // Verde na ref (a RLS já garante); o papel dele é prender a regressão do caminho RLS+GUC: sob M7
  // (transação sem o GUC de tenant) a escrita PRÓPRIA deixa de enxergar a linha e o caso morre.
  test("B-FIX-761 (T-030-db): repositorio sob papel NOSUPERUSER - escrita propria passa; leitura e escrita de outra org devolvem 404 ou conjunto vazio", async () => {
    await withUnitsFixture(async (fixture) => {
      const { tenantA, unitIds } = fixture;
      const role = requireRole(fixture);
      const { PrismaAuthorityUnitRepository } = await import("../src/modules/authority/authority-unit.repository.js");
      const { AuthorityUnitService } = await import("../src/modules/authority/authority-unit.service.js");
      const { AuthorityUnitError } = await import("../src/modules/authority/authority-unit.types.js");

      const units = new PrismaAuthorityUnitRepository(role.client);
      const actorA: AuthorityUnitActorContext = { tenantId: tenantA.id, userId: randomUUID() };
      const service = new AuthorityUnitService(units, ORGANIZATION_READER);
      const b1 = unitIds.b1!;

      // Caminho positivo: a escrita na PRÓPRIA organização passa e devolve a linha atualizada.
      const renomeada = await units.update(tenantA.id, unitIds.a1!, { name: "Unidade A1 renomeada" });
      assert.equal(renomeada?.id, unitIds.a1);
      assert.equal(renomeada?.name, "Unidade A1 renomeada");

      // Outra organização: leitura vazia, escrita ausente, recursão fail-closed e serviço em 404.
      assert.equal(await units.findById(tenantA.id, b1), undefined);
      assert.equal((await units.list(tenantA.id)).some((unit) => unit.id === b1), false);
      assert.equal(await units.update(tenantA.id, b1, { name: "Invasao" }), undefined);
      assert.deepEqual(await units.descendantUnitIds(tenantA.id, b1), []);
      await assert.rejects(
        () => service.update(actorA, b1, { name: "Invasao" }),
        (error: unknown) => error instanceof AuthorityUnitError && error.statusCode === 404,
      );
    });
  });

  // B-FIX-761 (T-031-db) — a prova direta de P-761-UNIDADES-SEM-TENANT-NO-WHERE (A2). Cliente
  // SUPERUSER: a RLS é bypassada mesmo com FORCE (precedente medido na ref — o próprio seed deste
  // arquivo insere nos DOIS tenants via `admin`, sem GUC). Resta UMA camada: o texto SQL.
  test("B-FIX-761 (T-031-db): defesa em profundidade sem RLS (cliente superuser) - WHERE tenant-first filtra findById, list, update e CTE e preserva a linha alheia", async () => {
    await withUnitsFixture(async (fixture) => {
      const { admin, tenantA, unitIds } = fixture;
      const { PrismaAuthorityUnitRepository } = await import("../src/modules/authority/authority-unit.repository.js");
      const { AuthorityUnitService } = await import("../src/modules/authority/authority-unit.service.js");
      const { AuthorityUnitError } = await import("../src/modules/authority/authority-unit.types.js");

      const units = new PrismaAuthorityUnitRepository(admin);
      const actorA: AuthorityUnitActorContext = { tenantId: tenantA.id, userId: randomUUID() };
      const service = new AuthorityUnitService(units, ORGANIZATION_READER);
      const b1 = unitIds.b1!;

      const nomeOriginalDeB1 = (
        await admin.$queryRaw<Array<{ name: string }>>`SELECT name FROM authority_units WHERE id = ${b1}::uuid`
      )[0]!.name;

      const porId = await units.findById(tenantA.id, b1);
      const idsVisiveisNoList = (await units.list(tenantA.id)).map((unit) => unit.id).sort();
      const updateRetornado = await units.update(tenantA.id, b1, { name: "Invasao" });
      const nomeDeB1AposTentativa = (
        await admin.$queryRaw<Array<{ name: string }>>`SELECT name FROM authority_units WHERE id = ${b1}::uuid`
      )[0]!.name;
      const descendentesDaRaizAlheia = await units.descendantUnitIds(tenantA.id, b1);

      let servicoRejeitaCom404 = false;
      try {
        await service.update(actorA, b1, { name: "Invasao" });
      } catch (error) {
        servicoRejeitaCom404 = error instanceof AuthorityUnitError && error.statusCode === 404;
      }

      // Assert AGREGADO de propósito: uma única falha publica TODOS os valores recebidos (o F0 do
      // §6.1 do plano), e a régua de perda de dado do dono (04/12) aparece como propriedade própria —
      // a linha de B tem de continuar com o nome ORIGINAL depois da tentativa de A; um retorno
      // undefined sozinho não basta.
      assert.deepStrictEqual(
        {
          findByIdDeOutraOrg: porId,
          idsVisiveisNoList,
          updateDeOutraOrg: updateRetornado,
          nomeDeB1AposTentativa,
          descendentesDaRaizAlheia,
          servicoRejeitaCom404,
        },
        {
          findByIdDeOutraOrg: undefined,
          idsVisiveisNoList: [unitIds.a1, unitIds.a2, unitIds.a3, unitIds.a4].sort(),
          updateDeOutraOrg: undefined,
          nomeDeB1AposTentativa: nomeOriginalDeB1,
          descendentesDaRaizAlheia: [],
          servicoRejeitaCom404: true,
        },
      );
    }, { role: false });
  });
}
