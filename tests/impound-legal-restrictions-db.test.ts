import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { ImpoundError, type ImpoundActorContext } from "../src/modules/impound/impound.types.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";
import { seedVehicleType, withSeededVehicleType } from "./helpers/tipo-de-veiculo-db.js";

// -------------------------------------------------------------------------------------------------------------
// B-LEG-M01-04a — contraprova de BANCO das restrições legais e do perfil operacional. O que só o PostgreSQL
// prova: CHECK real (intervalo, km/valor não negativos, enums), RLS ENABLE+FORCE sob papel de aplicação
// NOSUPERUSER NOBYPASSRLS, isolamento entre três organizações na escrita e na leitura, `legacy_block_code`
// byte a byte, e o filtro por restrição ativa com total coerente (M20/M21 atacam o predicado e a ordem).
// A camada de memória/rota mora em `impound-legal-restrictions.test.ts`; o drill da migração, em
// `impound-legal-restrictions-migration-drill-db.test.ts`. Dado sintético; teardown por organização criada aqui.
// -------------------------------------------------------------------------------------------------------------

const connectionString = process.env.DATABASE_URL;

const WRITE: ImpoundActorContext["permissions"] = ["impound:read", "impound:create", "impound:update", "impound:transition"];
const READ_ONLY: ImpoundActorContext["permissions"] = ["impound:read"];

type Admin = ReturnType<typeof createPrismaClient>;
type Service = import("../src/modules/impound/impound.service.js").ImpoundService;
type TenantCtx = {
  readonly tenantId: string;
  readonly profileId: string;
  readonly yardId: string;
  readonly userId: string;
  readonly manager: ImpoundActorContext;
  readonly reader: ImpoundActorContext;
};

function uniq(): string {
  return randomUUID().replaceAll("-", "").slice(0, 12);
}

async function bootstrap(connection: string) {
  const { RlsPrismaImpoundRepository } = await import("../src/modules/impound/impound-prisma.repository.js");
  const { ImpoundService } = await import("../src/modules/impound/impound.service.js");
  const admin = createPrismaClient(connection);
  try {
    const role = await createEphemeralRole(admin, connection);
    const repository = new RlsPrismaImpoundRepository(role.client);
    return {
      admin,
      role,
      service: new ImpoundService(repository),
      repository,
      predicateRepository: new RlsPrismaImpoundRepository(admin),
    };
  } catch (error) {
    await admin.$disconnect();
    throw error;
  }
}

async function seedTenant(admin: Admin, suffix: string): Promise<TenantCtx> {
  const tenant = await admin.tenant.create({ data: { name: `Restricao Legal ${suffix}`, slug: `restricao-${suffix}` } });
  await seedVehicleType(admin, tenant.id);
  const branchId = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(admin, tenant.id);
  const { profileId, yardId, userId, readerId } = await withTenantRls(admin, tenant.id, async (tx) => {
    const profiles = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO jurisdiction_profiles (tenant_id, name, scope)
      VALUES (${tenant.id}::uuid, ${`Perfil ${suffix}`}, 'PUBLIC_AGREEMENT') RETURNING id
    `;
    const yards = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO yards (tenant_id, branch_id, name, address)
      VALUES (${tenant.id}::uuid, ${branchId}::uuid, ${`Pátio ${suffix}`}, 'Rua Sintética, 1') RETURNING id
    `;
    const users = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO users (tenant_id, name, email)
      VALUES (${tenant.id}::uuid, 'Gestor de Teste', ${`gestor-${suffix}@example.invalid`}) RETURNING id
    `;
    const readers = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO users (tenant_id, name, email)
      VALUES (${tenant.id}::uuid, 'Auditor de Teste', ${`auditor-${suffix}@example.invalid`}) RETURNING id
    `;
    return { profileId: profiles[0]!.id, yardId: yards[0]!.id, userId: users[0]!.id, readerId: readers[0]!.id };
  });
  return {
    tenantId: tenant.id,
    profileId,
    yardId,
    userId,
    manager: { tenantId: tenant.id, userId, roles: ["manager"], permissions: WRITE },
    reader: { tenantId: tenant.id, userId: readerId, roles: ["auditor"], permissions: READ_ONLY },
  };
}

async function openProcess(service: Service, ctx: TenantCtx, plate = "ABC1D23"): Promise<string> {
  const process = await service.create(ctx.manager, withSeededVehicleType(ctx.manager, {
    profile_id: ctx.profileId,
    origin_authority: "Autoridade de teste",
    vehicle_plate: plate,
    vehicle_brand: "Fiat",
    owner_name: "Proprietario de teste",
    vehicle_model: "Uno",
    vehicle_color: "Prata",
    removal_document_number: "REM-2026-0001",
    yard_id: ctx.yardId,
  }));
  return process.id;
}

function restrictionInput(ctx: TenantCtx, processId: string, overrides: Record<string, unknown> = {}) {
  return {
    tenantId: ctx.tenantId,
    processId,
    type: "RENAJUD" as const,
    reason: "Restrição registrada pelo órgão de trânsito",
    origin: "MANUAL" as const,
    validFrom: new Date("2026-12-01T00:00:00.000Z"),
    createdBy: ctx.userId,
    ...overrides,
  };
}

function isImpoundError(status: number, reason?: string) {
  return (error: unknown): boolean =>
    error instanceof ImpoundError && error.statusCode === status && (reason === undefined || error.reason === reason);
}

if (!connectionString) {
  test("B-LEG-M01-04a · restrições legais contra o PostgreSQL exige DATABASE_URL", {
    skip: "Defina DATABASE_URL, suba o PostgreSQL 16 e aplique as migrações para executar esta suíte.",
  });
} else {
  const { admin, role, service, repository, predicateRepository } = await bootstrap(connectionString);
  test.after(async () => {
    try {
      await role.drop();
    } finally {
      await admin.$disconnect();
    }
  });

  test.before(async () => {
    const [posture] = await role.client.$queryRaw<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>`
      SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user
    `;
    assert.deepEqual(posture, { rolsuper: false, rolbypassrls: false });
  });

  // ── T-05 · o CHECK real recusa o que a validação da rota também recusa ────────────────────────────────────
  test("T-05 -db: CHECK do banco recusa intervalo invertido, km negativo, valor negativo e enum inválido", async () => {
    const ctx = await seedTenant(admin, uniq());
    const processId = await openProcess(service, ctx);
    const execute = (sql: string, ...params: unknown[]) =>
      withTenantRls(role.client, ctx.tenantId, (tx) => tx.$executeRawUnsafe(sql, ...params));

    await assert.rejects(
      execute(
        `INSERT INTO process_legal_restrictions (tenant_id, process_id, type, reason, origin, valid_from, valid_to, closure_reason)
         VALUES ($1::uuid, $2::uuid, 'RENAJUD', 'Motivo', 'MANUAL', '2026-12-10T00:00:00Z', '2026-12-01T00:00:00Z', 'Baixa')`,
        ctx.tenantId,
        processId,
      ),
      /process_legal_restrictions_validity_ck/,
      "valid_to anterior a valid_from tem de ser recusado pelo CHECK",
    );

    const [row] = await withTenantRls(role.client, ctx.tenantId, (tx) => tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO process_legal_restrictions (tenant_id, process_id, type, reason, origin, valid_from)
      VALUES (${ctx.tenantId}::uuid, ${processId}::uuid, 'BLOCK', 'Motivo', 'MANUAL', '2026-12-01T00:00:00Z')
      RETURNING id::text
    `);
    await assert.rejects(
      execute(
        `UPDATE process_legal_restrictions SET valid_to = '2026-11-01T00:00:00Z', closure_reason = 'Baixa' WHERE id = $1::uuid`,
        row!.id,
      ),
      /process_legal_restrictions_validity_ck/,
      "o UPDATE que inverte o intervalo também tem de ser recusado",
    );

    await assert.rejects(
      execute(
        `INSERT INTO process_legal_restrictions (tenant_id, process_id, type, reason, origin, valid_from)
         VALUES ($1::uuid, $2::uuid, 'GRAVAME', 'Motivo', 'MANUAL', '2026-12-01T00:00:00Z')`,
        ctx.tenantId,
        processId,
      ),
      /process_legal_restrictions_type_ck/,
      "tipo fora da allowlist tem de ser recusado pelo CHECK",
    );
    await assert.rejects(
      execute(
        `INSERT INTO process_legal_restrictions (tenant_id, process_id, type, reason, origin, valid_from)
         VALUES ($1::uuid, $2::uuid, 'RENAJUD', 'Motivo', 'CONSULTA', '2026-12-01T00:00:00Z')`,
        ctx.tenantId,
        processId,
      ),
      /process_legal_restrictions_origin_ck/,
      "origem fora da allowlist tem de ser recusada pelo CHECK",
    );
    await assert.rejects(
      execute(
        `INSERT INTO process_legal_restrictions (tenant_id, process_id, type, reason, origin, valid_from, valid_to, closure_reason)
         VALUES ($1::uuid, $2::uuid, 'RENAJUD', 'Motivo', 'MANUAL', '2026-12-01T00:00:00Z', '2026-12-05T00:00:00Z', NULL)`,
        ctx.tenantId,
        processId,
      ),
      /process_legal_restrictions_closure_reason_ck/,
      "baixa sem motivo escrito tem de ser recusada pelo CHECK",
    );

    await assert.rejects(
      execute(
        `INSERT INTO process_operational_profiles (tenant_id, process_id, removal_km) VALUES ($1::uuid, $2::uuid, -1)`,
        ctx.tenantId,
        processId,
      ),
      /process_operational_profiles_removal_km_nonnegative_ck/,
      "km negativo tem de ser recusado pelo CHECK",
    );
    await assert.rejects(
      execute(
        `INSERT INTO process_operational_profiles (tenant_id, process_id, declared_vehicle_value) VALUES ($1::uuid, $2::uuid, -0.01)`,
        ctx.tenantId,
        processId,
      ),
      /process_operational_profiles_value_nonnegative_ck/,
      "valor declarado negativo tem de ser recusado pelo CHECK",
    );

    // A rota/serviço recusa antes do banco, com o mesmo efeito observável (400 e nada gravado).
    await assert.rejects(
      () => service.updateOperationalProfile(ctx.manager, processId, { removal_km: "-12.5" }),
      isImpoundError(400, "invalid_removal_km"),
    );
    await assert.rejects(
      () => service.createLegalRestriction(ctx.manager, processId, {
        type: "RENAJUD", reason: "Motivo", origin: "MANUAL",
        valid_from: "2026-12-10T00:00:00.000Z", valid_to: "2026-12-01T00:00:00.000Z", closure_reason: "Baixa",
      }),
      isImpoundError(400, "invalid_valid_to"),
    );
    const perfil = await admin.$queryRawUnsafe<Array<{ n: number }>>(
      `SELECT count(*)::int AS n FROM process_operational_profiles WHERE tenant_id = $1::uuid`,
      ctx.tenantId,
    );
    assert.equal(perfil[0]!.n, 0, "nenhum perfil sobrevive às tentativas recusadas");
  });

  // ── T-06 · três organizações: leitura, escrita e body forjado ─────────────────────────────────────────────
  test("T-06 -db: três organizações isoladas em lista, dossiê, GET/POST/PATCH e body com tenant forjado", async () => {
    const [a, b, c] = await Promise.all([seedTenant(admin, uniq()), seedTenant(admin, uniq()), seedTenant(admin, uniq())]);
    const processA = await openProcess(service, a, "AAA1A11");
    const processB = await openProcess(service, b, "BBB1B11");
    await openProcess(service, c, "CCC1C11");
    const criada = await service.createLegalRestriction(a.manager, processA, {
      type: "RENAJUD", reason: "Restrição da organização A", origin: "MANUAL", valid_from: "2026-12-01T00:00:00.000Z",
    });

    // Leitura: B e C não veem o processo nem a restrição de A — 404, nunca 403 (não vaza existência).
    for (const estrangeiro of [b, c]) {
      await assert.rejects(() => service.getDetail(estrangeiro.manager, processA), isImpoundError(404));
      await assert.rejects(() => service.listLegalRestrictions(estrangeiro.manager, processA), isImpoundError(404));
      await assert.rejects(
        () => service.createLegalRestriction(estrangeiro.manager, processA, {
          type: "THEFT", reason: "Invasão", origin: "MANUAL", valid_from: "2026-12-01T00:00:00.000Z",
        }),
        isImpoundError(404),
      );
      await assert.rejects(
        () => service.updateLegalRestriction(estrangeiro.manager, processA, criada.id, { reason: "Adulterado" }),
        isImpoundError(404),
      );
    }

    // M1 — o predicado tenant_id do repositório é a ÚLTIMA barreira: chamada DIRETA (sem o portão 404 do
    // serviço) sob cliente superuser, onde o RLS não atua. Sem o predicado, a restrição de A vaza para B.
    assert.deepEqual(
      await predicateRepository.listLegalRestrictions(b.tenantId, processA),
      [],
      "a busca direta de B não alcança a restrição de A",
    );
    assert.deepEqual(
      await predicateRepository.listActiveLegalRestrictions(b.tenantId, [processA]),
      [],
      "os alertas diretos de B não alcançam a restrição de A",
    );
    assert.equal(
      await predicateRepository.updateLegalRestriction({
        tenantId: b.tenantId,
        processId: processA,
        restrictionId: criada.id,
        reason: "Adulterado direto",
        updatedBy: b.userId,
      }),
      undefined,
      "a escrita direta de B não alcança a restrição de A",
    );

    // Body forjado: o tenant do corpo é ignorado; a restrição nasce no tenant das claims.
    const forjada = await service.createLegalRestriction(a.manager, processA, {
      type: "BLOCK", reason: "Bloqueio com tenant forjado", origin: "MANUAL",
      valid_from: "2026-12-01T00:00:00.000Z", tenant_id: b.tenantId, tenantId: c.tenantId,
    });
    assert.equal(forjada.tenantId, a.tenantId, "o tenant do body não muda o tenant gravado");
    const linhas = (await admin.$queryRawUnsafe(
      `SELECT tenant_id::text FROM process_legal_restrictions WHERE id = $1::uuid`,
      forjada.id,
    )) as Array<{ tenant_id: string }>;
    assert.deepEqual(linhas, [{ tenant_id: a.tenantId }], "a linha gravada pertence à organização do ator");

    // Lista: cada organização só vê os próprios processos, e o alerta textual é o da própria organização.
    const listaA = await service.list(a.manager, { limit: 50 });
    assert.deepEqual(listaA.items.map((item) => item.id), [processA]);
    assert.deepEqual(listaA.items[0]!.restrictionAlerts!.map((alert) => alert.type).sort(), ["BLOCK", "RENAJUD"]);
    const listaB = await service.list(b.manager, { limit: 50 });
    assert.deepEqual(listaB.items.map((item) => item.id), [processB]);
    assert.deepEqual(listaB.items[0]!.restrictionAlerts, [], "a organização B não herda alerta da A");

    // Escrita sob o contexto de B não alcança a linha de A (RLS + predicado tenant_id).
    const atualizada = await service.updateLegalRestriction(a.manager, processA, criada.id, {
      valid_to: "2026-12-20T00:00:00.000Z", closure_reason: "Baixa fundamentada",
    });
    assert.equal(atualizada.validTo?.toISOString(), "2026-12-20T00:00:00.000Z");
    const vivas = (await admin.$queryRawUnsafe(
      `SELECT count(*)::int AS n FROM process_legal_restrictions WHERE tenant_id = $1::uuid AND valid_to IS NULL`,
      a.tenantId,
    )) as Array<{ n: number }>;
    assert.equal(vivas[0]!.n, 1, "só a restrição de bloqueio segue ativa");
  });

  // ── T-07 · RLS ENABLE+FORCE sob papel de aplicação NOSUPERUSER NOBYPASSRLS ────────────────────────────────
  test("T-07 -db: papel de aplicação não atravessa RLS; policy USING/WITH CHECK e catálogo conferidos", async () => {
    const ctx = await seedTenant(admin, uniq());
    const outro = await seedTenant(admin, uniq());
    const processId = await openProcess(service, ctx);
    const criada = await service.createLegalRestriction(ctx.manager, processId, {
      type: "RENAJUD", reason: "Restrição visível só para a dona", origin: "MANUAL", valid_from: "2026-12-01T00:00:00.000Z",
    });
    await service.updateOperationalProfile(ctx.manager, processId, { removal_km: "12.500", removal_platform_type: "Plataforma" });

    const postura = (await admin.$queryRawUnsafe(
      `SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class
       WHERE relname IN ('process_legal_restrictions','process_operational_profiles') AND relkind = 'r' ORDER BY relname`,
    )) as Array<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }>;
    assert.deepEqual(postura, [
      { relname: "process_legal_restrictions", relrowsecurity: true, relforcerowsecurity: true },
      { relname: "process_operational_profiles", relrowsecurity: true, relforcerowsecurity: true },
    ], "as duas tabelas têm RLS ligado E forçado");

    const politicas = (await admin.$queryRawUnsafe(
      `SELECT tablename, policyname, cmd, qual, with_check FROM pg_policies
       WHERE schemaname = 'public' AND tablename IN ('process_legal_restrictions','process_operational_profiles') ORDER BY tablename`,
    )) as Array<{ tablename: string; policyname: string; cmd: string; qual: string | null; with_check: string | null }>;
    assert.deepEqual(politicas.map((row) => ({ tabela: row.tablename, nome: row.policyname, cmd: row.cmd })), [
      { tabela: "process_legal_restrictions", nome: "process_legal_restrictions_tenant_isolation", cmd: "ALL" },
      { tabela: "process_operational_profiles", nome: "process_operational_profiles_tenant_isolation", cmd: "ALL" },
    ]);
    for (const politica of politicas) {
      const esperado = "(tenant_id = (NULLIF(current_setting('app.current_tenant_id'::text, true), ''::text))::uuid)";
      assert.equal((politica.qual ?? "").replace(/\s+/g, " "), esperado, `USING de ${politica.tablename}`);
      assert.equal((politica.with_check ?? "").replace(/\s+/g, " "), esperado, `WITH CHECK de ${politica.tablename}`);
    }

    const role = await createEphemeralRole(admin, connectionString!);
    try {
      const [atributos] = (await role.client.$queryRawUnsafe(
        `SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`,
      )) as Array<{ rolsuper: boolean; rolbypassrls: boolean }>;
      assert.deepEqual(atributos, { rolsuper: false, rolbypassrls: false }, "o papel de aplicação é NOSUPERUSER NOBYPASSRLS");

      // Leitura adversa: sem contexto de organização, o RLS FORÇADO devolve zero linha mesmo havendo dados.
      const semContexto = (await role.client.$queryRawUnsafe(
        `SELECT (SELECT count(*)::int FROM process_legal_restrictions) AS restricoes,
                (SELECT count(*)::int FROM process_operational_profiles) AS perfis`,
      )) as Array<{ restricoes: number; perfis: number }>;
      assert.deepEqual(semContexto[0], { restricoes: 0, perfis: 0 }, "sem contexto, o papel de aplicação não lê nada");

      // Leitura adversa sob o contexto de OUTRA organização: também zero linha.
      const contextoErrado = await withTenantRls(role.client, outro.tenantId, async (tx) =>
        (await tx.$queryRawUnsafe(`SELECT count(*)::int AS n FROM process_legal_restrictions`)) as Array<{ n: number }>);
      assert.equal(contextoErrado[0]!.n, 0, "sob o contexto de outra organização, a linha da dona não aparece");

      // Escrita adversa: WITH CHECK recusa inserir linha com tenant diferente do contexto.
      await withTenantRls(role.client, outro.tenantId, async (tx) => {
        await assert.rejects(
          tx.$executeRawUnsafe(
            `INSERT INTO process_legal_restrictions (tenant_id, process_id, type, reason, origin, valid_from)
             VALUES ($1::uuid, $2::uuid, 'THEFT', 'Invasão', 'MANUAL', '2026-12-01T00:00:00Z')`,
            ctx.tenantId,
            processId,
          ),
          /row-level security|row level security/i,
          "WITH CHECK tem de recusar a linha com tenant forjado",
        );
      });

      // Sob o contexto da dona: lê a restrição e o perfil, e grava uma linha nova.
      const sobContexto = await withTenantRls(role.client, ctx.tenantId, async (tx) => {
        const restricoes = (await tx.$queryRawUnsafe(
          `SELECT id::text, reason FROM process_legal_restrictions`,
        )) as Array<{ id: string; reason: string }>;
        const perfis = (await tx.$queryRawUnsafe(
          `SELECT removal_km::text FROM process_operational_profiles`,
        )) as Array<{ removal_km: string }>;
        const gravada = (await tx.$queryRawUnsafe(
          `INSERT INTO process_legal_restrictions (tenant_id, process_id, type, reason, origin, valid_from)
           VALUES ($1::uuid, $2::uuid, 'FINANCING', 'Gravada sob RLS', 'MANUAL', '2026-12-01T00:00:00Z') RETURNING id::text`,
          ctx.tenantId,
          processId,
        )) as Array<{ id: string }>;
        return { restricoes, perfis, gravada: gravada[0]!.id };
      });
      assert.deepEqual(sobContexto.restricoes, [{ id: criada.id, reason: "Restrição visível só para a dona" }]);
      assert.deepEqual(sobContexto.perfis, [{ removal_km: "12.500" }]);
      const confirmada = (await admin.$queryRawUnsafe(
        `SELECT tenant_id::text, reason FROM process_legal_restrictions WHERE id = $1::uuid`,
        sobContexto.gravada,
      )) as Array<{ tenant_id: string; reason: string }>;
      assert.deepEqual(confirmada, [{ tenant_id: ctx.tenantId, reason: "Gravada sob RLS" }], "a escrita sob o contexto da dona persiste");
    } finally {
      await role.drop();
    }
  });

  test("T-11 -db: auditoria da restrição guarda autor, ação e metadados permitidos", async () => {
    const ctx = await seedTenant(admin, uniq());
    const processId = await openProcess(service, ctx);
    const created = await service.createLegalRestriction(ctx.manager, processId, {
      type: "JUDICIAL_CASE", origin: "MANUAL", valid_from: "2026-12-01T00:00:00.000Z",
      case_number: "9999999-88.2026.9.99.9999", reason: "Motivo sintético da restrição",
    });
    await service.updateLegalRestriction(ctx.manager, processId, created.id, { reason: "Motivo sintético corrigido" });
    await service.updateLegalRestriction(ctx.manager, processId, created.id, {
      valid_to: "2026-12-02T00:00:00.000Z", closure_reason: "Motivo sintético da baixa",
    });
    const audit = await admin.auditLog.findMany({
      where: { tenant_id: ctx.tenantId, entity_id: created.id },
      select: { actor_user_id: true, action: true, entity: true, metadata: true },
      orderBy: { action: "asc" },
    });
    const row = { actor_user_id: ctx.userId, entity: "process_legal_restriction" };
    const metadata = { type: "JUDICIAL_CASE", origin: "MANUAL" };
    assert.deepEqual(audit, [
      { ...row, action: "impound.legal_restriction.closed", metadata: { ...metadata, closed: true } },
      { ...row, action: "impound.legal_restriction.created", metadata },
      { ...row, action: "impound.legal_restriction.updated", metadata: { ...metadata, closed: false } },
    ]);
  });

  // ── T-12 · documento de remoção do M01-03 aparece uma única vez no dossiê ────────────────────────────────
  test("T-12 -db: dossiê traz o documento de remoção uma única vez e a restrição não o altera", async () => {
    const { toImpoundProcessDetailDto } = await import("../src/modules/impound/impound.dto.js");
    const ctx = await seedTenant(admin, uniq());
    const processId = await openProcess(service, ctx);

    const antes = await service.getDetail(ctx.manager, processId);
    assert.equal(antes.process.removalDocumentNumber, "REM-2026-0001", "o documento de remoção do M01-03 está no dossiê");
    assert.deepEqual(antes.legalRestrictions, [], "dossiê sem restrição devolve vetor vazio, não ausência do campo");
    const textoAntes = JSON.stringify(toImpoundProcessDetailDto(antes));
    assert.equal(textoAntes.split("REM-2026-0001").length - 1, 1, "o documento de remoção aparece uma única vez");

    const criada = await service.createLegalRestriction(ctx.manager, processId, {
      type: "JUDICIAL_CASE", reason: "Ação de busca e apreensão", origin: "OFFICIAL_DOCUMENT",
      valid_from: "2026-12-01T00:00:00.000Z", case_number: "0001111-22.2026.8.26.0100",
    });
    await service.updateLegalRestriction(ctx.manager, processId, criada.id, {
      valid_to: "2026-12-20T00:00:00.000Z", closure_reason: "Baixa deferida",
    });

    const depois = await service.getDetail(ctx.manager, processId);
    assert.equal(depois.process.removalDocumentNumber, "REM-2026-0001", "a restrição não muda o documento de remoção");
    const textoDepois = JSON.stringify(toImpoundProcessDetailDto(depois));
    assert.equal(textoDepois.split("REM-2026-0001").length - 1, 1, "segue uma única ocorrência depois da restrição");
    assert.equal(depois.legalRestrictions.length, 1, "a restrição encerrada permanece no dossiê");
    assert.equal(depois.legalRestrictions[0]!.closureReason, "Baixa deferida");
  });

  // ── T-21 · origem externa não é fabricável pelo cliente (E4/A16) ─────────────────────────────────────────
  test("T-21 -db: origin=EXTERNAL_LOOKUP é recusada no create e no update, com e sem HTTP, e nada é gravado", async () => {
    const ctx = await seedTenant(admin, uniq());
    const processId = await openProcess(service, ctx);
    const criada = await service.createLegalRestriction(ctx.manager, processId, {
      type: "RENAJUD", reason: "Restrição manual", origin: "MANUAL", valid_from: "2026-12-01T00:00:00.000Z",
    });

    // Chamada DIRETA do serviço (sem HTTP): o mesmo filtro vale.
    await assert.rejects(
      () => service.createLegalRestriction(ctx.manager, processId, {
        type: "THEFT", reason: "Origem fabricada", origin: "EXTERNAL_LOOKUP", valid_from: "2026-12-01T00:00:00.000Z",
      }),
      isImpoundError(400, "invalid_restriction_origin"),
    );
    await assert.rejects(
      () => service.updateLegalRestriction(ctx.manager, processId, criada.id, { origin: "EXTERNAL_LOOKUP" }),
      isImpoundError(400, "invalid_origin"),
    );

    const linhas = (await admin.$queryRawUnsafe(
      `SELECT type, origin FROM process_legal_restrictions WHERE tenant_id = $1::uuid ORDER BY created_at`,
      ctx.tenantId,
    )) as Array<{ type: string; origin: string }>;
    assert.deepEqual(linhas, [{ type: "RENAJUD", origin: "MANUAL" }], "nenhuma restrição externa foi criada nem alterada");

    // O enum do banco CONTINUA aceitando EXTERNAL_LOOKUP: o que fecha é a superfície pública, não o CHECK
    // (é isso que a M16 ataca — retirar o predicado do validador/guard sem tocar no enum).
    const interna = await repository.createLegalRestriction(restrictionInput(ctx, processId, {
      type: "THEFT", origin: "EXTERNAL_LOOKUP", reason: "Carga interna do adaptador",
    }));
    assert.equal(interna.origin, "EXTERNAL_LOOKUP", "o caminho interno do bloco 13 segue possível no banco");
  });

  // ── T-22 · legacy_block_code íntegro, byte a byte (E5/A3 reforçado) ──────────────────────────────────────
  test("T-22 -db: código legado de bloqueio é gravado e lido byte a byte; motivo não o altera; outro tenant não lê", async () => {
    const ctx = await seedTenant(admin, uniq());
    const outro = await seedTenant(admin, uniq());
    const processId = await openProcess(service, ctx);
    const codigo = "BLQ-§0001/2026-ÁÉÍÓÚ-☃-漢字";

    // A API manual NÃO escreve o código legado (A3 reforçado): só o caminho interno do repositório, que é o
    // que a carga do M14 vai usar.
    await assert.rejects(
      () => service.createLegalRestriction(ctx.manager, processId, {
        type: "BLOCK", reason: "Bloqueio", origin: "MANUAL", valid_from: "2026-12-01T00:00:00.000Z",
        legacy_block_code: codigo,
      }),
      isImpoundError(400, "invalid_legacy_block_code"),
    );

    const criada = await repository.createLegalRestriction(restrictionInput(ctx, processId, {
      type: "BLOCK", reason: "Bloqueio com código legado", legacyBlockCode: codigo,
    }));
    assert.equal(criada.legacyBlockCode, codigo, "a leitura devolve o código exato");

    const [linha] = (await admin.$queryRawUnsafe(
      `SELECT (legacy_block_code = $2::text) AS identico,
              octet_length(legacy_block_code) AS octetos_codigo,
              octet_length($2::text) AS octetos_esperados,
              md5(convert_to(legacy_block_code, 'UTF8')) AS md5_codigo,
              md5(convert_to($2::text, 'UTF8')) AS md5_esperado
       FROM process_legal_restrictions WHERE id = $1::uuid`,
      criada.id,
      codigo,
    )) as Array<{ identico: boolean; octetos_codigo: number; octetos_esperados: number; md5_codigo: string; md5_esperado: string }>;
    assert.equal(linha!.identico, true, "o texto é idêntico");
    assert.equal(linha!.octetos_codigo, linha!.octetos_esperados, "o comprimento em bytes é idêntico (sem truncar/normalizar)");
    assert.equal(linha!.md5_codigo, linha!.md5_esperado, "o md5 dos bytes UTF-8 é idêntico");
    assert.ok(linha!.octetos_codigo > codigo.length, "o código tem multibyte e não foi achatado para um byte por caractere");

    // Atualizar o motivo NÃO toca o código.
    await service.updateLegalRestriction(ctx.manager, processId, criada.id, { reason: "Motivo corrigido pelo gestor" });
    const depois = (await admin.$queryRawUnsafe(
      `SELECT reason, legacy_block_code FROM process_legal_restrictions WHERE id = $1::uuid`,
      criada.id,
    )) as Array<{ reason: string; legacy_block_code: string }>;
    assert.deepEqual(depois, [{ reason: "Motivo corrigido pelo gestor", legacy_block_code: codigo }]);

    // Outra organização não lê a linha: 404 no dossiê e vetor vazio na leitura pelo repositório.
    await assert.rejects(() => service.listLegalRestrictions(outro.manager, processId), isImpoundError(404));
    assert.deepEqual(await repository.listLegalRestrictions(outro.tenantId, processId), [],
      "a leitura no contexto de outra organização não devolve a linha");
  });

  // ── T-23 · restrição não muda estado, eventos nem a trava existente (P-D6 = A) ───────────────────────────
  test("T-23 -db: criar e encerrar restrição não muda status/eventos e JUDICIAL_HOLD segue sem aresta de liberação", async () => {
    const ctx = await seedTenant(admin, uniq());
    const processId = await openProcess(service, ctx);
    await service.transition(ctx.manager, processId, { to: "RECEPTION" });
    await admin.$executeRawUnsafe(
      `UPDATE impound_processes SET status = 'ACTIVE_CUSTODY' WHERE id = $1::uuid`,
      processId,
    );
    await service.transition(ctx.manager, processId, { to: "JUDICIAL_HOLD", reason: "Ordem judicial de retenção" });

    const snapshot = async () => {
      const [processo] = (await admin.$queryRawUnsafe(
        `SELECT status, entered_at, custody_seq_head, custody_hash_head FROM impound_processes WHERE id = $1::uuid`,
        processId,
      )) as Array<{ status: string; entered_at: Date | null; custody_seq_head: number; custody_hash_head: string | null }>;
      const eventos = (await admin.$queryRawUnsafe(
        `SELECT seq, type, prev_hash, hash FROM custody_events WHERE process_id = $1::uuid ORDER BY seq`,
        processId,
      )) as Array<{ seq: number; type: string; prev_hash: string; hash: string }>;
      const restricoes = (await admin.$queryRawUnsafe(
        `SELECT count(*)::int AS n FROM process_legal_restrictions WHERE process_id = $1::uuid`,
        processId,
      )) as Array<{ n: number }>;
      return { processo: processo!, eventos, restricoes: restricoes[0]!.n };
    };

    const antes = await snapshot();
    assert.equal(antes.processo.status, "JUDICIAL_HOLD", "ponto de partida: processo retido por ordem judicial");

    // JUDICIAL_HOLD continua sem aresta direta de liberação — comportamento ANTERIOR preservado.
    await assert.rejects(
      () => service.transition(ctx.manager, processId, { to: "RELEASE_IN_PROGRESS" }),
      isImpoundError(409, "invalid_transition"),
    );
    await assert.rejects(
      () => service.transition(ctx.manager, processId, { to: "RELEASED" }),
      isImpoundError(409, "invalid_transition"),
    );

    const criada = await service.createLegalRestriction(ctx.manager, processId, {
      type: "RENAJUD", reason: "Restrição registrada durante a retenção", origin: "MANUAL",
      valid_from: "2026-12-01T00:00:00.000Z",
    });
    const meio = await snapshot();
    assert.deepEqual({ processo: meio.processo, eventos: meio.eventos }, { processo: antes.processo, eventos: antes.eventos },
      "criar restrição não muda status, entered_at, cabeça da cadeia nem eventos");
    assert.equal(meio.restricoes, 1);

    await service.updateLegalRestriction(ctx.manager, processId, criada.id, {
      valid_to: "2026-12-20T00:00:00.000Z", closure_reason: "Baixa fundamentada pelo gestor",
    });
    const depois = await snapshot();
    assert.deepEqual({ processo: depois.processo, eventos: depois.eventos }, { processo: antes.processo, eventos: antes.eventos },
      "encerrar restrição também não muda estado nem cadeia");
    assert.equal(depois.processo.status, "JUDICIAL_HOLD", "a baixa da restrição não libera o processo");

    await assert.rejects(
      () => service.transition(ctx.manager, processId, { to: "RELEASE_IN_PROGRESS" }),
      isImpoundError(409, "invalid_transition"),
      "com a restrição baixada, JUDICIAL_HOLD continua bloqueando a liberação",
    );
  });

  // ── T-25 · filtro por restrição ativa: elegíveis, total e sem duplicar linha ─────────────────────────────
  test("T-25 -db: filtro por tipo ativo devolve só os elegíveis, com total correto, sem duplicar linha, em três organizações", async () => {
    const [a, b, c] = await Promise.all([seedTenant(admin, uniq()), seedTenant(admin, uniq()), seedTenant(admin, uniq())]);
    const p1 = await openProcess(service, a, "AAA1A21");
    const p2 = await openProcess(service, a, "AAA1A22");
    const p3 = await openProcess(service, a, "AAA1A23");
    const p4 = await openProcess(service, b, "BBB1B21");
    const p5 = await openProcess(service, c, "CCC1C21");

    // P1: duas restrições ATIVAS simultâneas (não podem fundir nem duplicar a linha).
    await service.createLegalRestriction(a.manager, p1, {
      type: "RENAJUD", reason: "Renajud ativo", origin: "MANUAL", valid_from: "2026-12-01T00:00:00.000Z",
    });
    await service.createLegalRestriction(a.manager, p1, {
      type: "THEFT", reason: "Registro de furto ativo", origin: "MANUAL", valid_from: "2026-12-01T00:00:00.000Z",
    });
    // P2: restrição do mesmo tipo, mas ENCERRADA — não qualifica.
    const encerrada = await service.createLegalRestriction(a.manager, p2, {
      type: "RENAJUD", reason: "Renajud baixado", origin: "MANUAL", valid_from: "2026-12-01T00:00:00.000Z",
    });
    await service.updateLegalRestriction(a.manager, p2, encerrada.id, {
      valid_to: "2026-12-10T00:00:00.000Z", closure_reason: "Baixa fundamentada",
    });
    // P4 (organização B): RENAJUD ativo — não pode aparecer para A nem somar no total de A.
    await service.createLegalRestriction(b.manager, p4, {
      type: "RENAJUD", reason: "Renajud da organização B", origin: "MANUAL", valid_from: "2026-12-01T00:00:00.000Z",
    });

    const renajudA = await service.list(a.manager, { restriction_type: "RENAJUD", limit: 50 });
    assert.deepEqual(renajudA.items.map((item) => item.id), [p1], "só o processo com RENAJUD ativo qualifica");
    assert.equal(renajudA.total, 1, "o total é calculado DEPOIS do filtro (M21)");
    assert.deepEqual(
      renajudA.items[0]!.restrictionAlerts!.map((alert) => `${alert.type}:${alert.reason}`).sort(),
      ["RENAJUD:Renajud ativo", "THEFT:Registro de furto ativo"],
      "as duas restrições ativas viram duas entradas de texto, sem fundir",
    );

    const furtoA = await service.list(a.manager, { restriction_type: "THEFT", limit: 50 });
    assert.deepEqual(furtoA.items.map((item) => item.id), [p1]);
    assert.equal(furtoA.total, 1);

    const renajudB = await service.list(b.manager, { restriction_type: "RENAJUD", limit: 50 });
    assert.deepEqual(renajudB.items.map((item) => item.id), [p4], "a organização B vê apenas o próprio processo");
    assert.equal(renajudB.total, 1, "o total de B não conta a restrição de A (M20)");

    const renajudC = await service.list(c.manager, { restriction_type: "RENAJUD", limit: 50 });
    assert.deepEqual(renajudC.items.map((item) => item.id), [], "a organização C não tem restrição");
    assert.equal(renajudC.total, 0);

    const semFiltro = await service.list(a.manager, { limit: 50 });
    assert.deepEqual(semFiltro.items.map((item) => item.id).sort(), [p1, p2, p3].sort(), "sem filtro, os três processos de A");
    assert.equal(semFiltro.total, 3);
    const alertas = Object.fromEntries(semFiltro.items.map((item) => [item.id, (item.restrictionAlerts ?? []).length]));
    assert.deepEqual(alertas, { [p1]: 2, [p2]: 0, [p3]: 0 }, "encerrada não gera alerta; ausente devolve vetor vazio");

    // Paginação coerente com o filtro: limite 1 mantém o total do conjunto filtrado.
    const paginado = await service.list(a.manager, { restriction_type: "RENAJUD", limit: 1, offset: 0 });
    assert.equal(paginado.items.length, 1);
    assert.equal(paginado.total, 1);
    assert.equal(p5 !== p1, true, "controle: os processos das três organizações são distintos");
  });
}
