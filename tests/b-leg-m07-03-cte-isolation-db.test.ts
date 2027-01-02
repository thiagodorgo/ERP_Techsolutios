import { RBAC_WRITE_LOCK_SQL } from "./helpers/rbac-table-locks.js";
// B-LEG-M07-03 · A9 — 3 tenants, RLS sob papel NOSUPERUSER NOBYPASSRLS, escopo por pátio,
// cross-tenant/cross-pátio 404: três organizações, cada uma só lê o seu CT-e.
// A leitura exercita o PRODUTO (FiscalDocumentService.listCteForProcess — a mesma superfície da
// rota GET /impound-processes/:processId/cte) com repositórios sobre conexão de papel efêmero sem
// bypass (padrão tests/b-nfse-nacional-db.test.ts), e o banco é atacado direto sob o mesmo papel:
// leitura adversa filtrada pelo USING, UPDATE alheio sem efeito, INSERT alheio recusado pelo
// WITH CHECK, sessão sem GUC fail-closed.
//
// VERMELHO-CONTROLE (qual regra, removida, derruba este teste):
// - RC1: mutar o predicado da policy fiscal_cte_documents_tenant_isolation para TRUE (ou dropped
//   a policy) — as sondas adversas passam a ver/atualizar o CT-e alheio e as contagens
//   "alheio invisível"/"UPDATE sem efeito"/"sem GUC é vazio" ficam vermelhas.
// - RC2: remover o filtro por organização de loadProcessContext (fiscal-document-prisma.repository.ts)
//   — o processo da outra organização resolve e listCteForProcess devolve o CT-e alheio em vez do
//   404 process_not_found.
// - RC3: remover assertYardScope de listCteForProcess (fiscal-document.service.ts) — o processo do
//   segundo pátio, fora do escopo pessoal do ator, devolve linhas em vez de 404.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { PrismaFiscalDocumentRepository } from "../src/modules/fiscal/fiscal-document-prisma.repository.js";
import { PrismaFiscalDocumentActionRepository } from "../src/modules/fiscal/fiscal-document-action-prisma.repository.js";
import { FiscalDocumentService, FiscalPersonalYardScope } from "../src/modules/fiscal/fiscal-document.service.js";
import { FiscalService, PrismaFiscalOrgAuthorizer, PrismaFiscalYardAuthorizer } from "../src/modules/fiscal/fiscal.service.js";
import { RlsPrismaFiscalRepository } from "../src/modules/fiscal/fiscal-prisma.repository.js";
import { CteCancellationService } from "../src/modules/fiscal/cte-cancel.service.js";
import { PrismaCteCancelRepository } from "../src/modules/fiscal/cte-cancel-prisma.repository.js";
import { ClosedCTeIssuer } from "../src/modules/fiscal/cte-issuer.port.js";
import { ClosedNfseIssuer } from "../src/modules/fiscal/nfse-issuer.port.js";
import type { FiscalActor } from "../src/modules/fiscal/fiscal.types.js";
import { RlsPrismaProcessPartyRoleRepository } from "../src/modules/parties/process-party-prisma.repository.js";
import { RlsUserAccessScopeRepository } from "../src/modules/core-saas/repositories/user-access-scope.repository.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { sweepTenant } from "./helpers/sweep-tenant.js";
import { insertFilialSql } from "./helpers/yard-branch-seed.js";

const connectionString = process.env.DATABASE_URL;
const ISSUER_DOCUMENT = "0".repeat(14);
const SERIES = "007";
const ENVIRONMENT = "HOMOLOGATION";

type CteOrg = {
  readonly tenantId: string;
  readonly userId: string;
  readonly yardId: string;
  readonly processId: string;
  readonly cteId: string;
  readonly accessKey: string;
  readonly second?: { readonly yardId: string; readonly processId: string; readonly cteId: string };
};

async function seedOrg(
  db: ReturnType<typeof createPrismaClient>,
  tenants: string[],
  label: string,
  withSecondYard: boolean,
): Promise<CteOrg> {
  const suffix = `${label}-${randomUUID()}`;
  const tenant = await db.tenant.create({ data: { name: `CT-e ${label}`, slug: `cte-a9-${suffix}`, status: "active", modules: ["patios"] } });
  tenants.push(tenant.id);
  const tenantId = tenant.id;
  return withTenantRls(db, tenantId, async (tx) => {
    const { id: userId } = await tx.user.create({
      data: { tenant_id: tenantId, name: `Leitor ${label}`, email: `${suffix}@example.invalid`, status: "active" },
    });
    const branchId = await insertFilialSql(tx, tenantId);
    const makeYard = async (name: string) => tx.yard.create({
      data: { tenant_id: tenantId, branch_id: branchId, name, address: "Rua X, 1", city_ibge_code: "3550308" },
    });
    const yard = await makeYard(`Pátio ${label} 1`);
    const profile = await tx.jurisdictionProfile.create({
      data: { tenant_id: tenantId, name: `Perfil ${label}`, scope: "PUBLIC_AGREEMENT", daily_model: "ROLLING_24H", daily_cap: "SIX_MONTHS" },
    });
    const issuer = await tx.tenantFiscalSetting.create({
      data: {
        tenant_id: tenantId, scope_type: "TENANT", issuer_document: ISSUER_DOCUMENT,
        issuer_municipality_code: "3550308", credential_secret_ref: "synthetic-reference",
        status: "DRAFT", created_by: userId,
      },
    });
    await tx.fiscalCteProfile.create({
      data: {
        tenant_id: tenantId, issuer_setting_id: issuer.id, version: 1, model: 57, uf: "SP", cfop: "9999",
        series: SERIES, environment: ENVIRONMENT, nature: "Operação sintética",
        source_ref: "fixtures/cte-synthetic.txt:12", created_by: userId,
      },
    });
    // Número de CT-e emitido não se repete na mesma série (fiscal_cte_documents_issued_number_key): um por documento.
    const lastNumber = withSecondYard ? 2 : 1;
    await tx.$executeRawUnsafe(
      `INSERT INTO fiscal_sequences (tenant_id, issuer_document, document_type, model, series, environment,
         next_number, confirmed_last_number, confirmed_by)
       VALUES ($1::uuid,$2,'CTE',57,$3,$4,$6,$7,$5::uuid)`,
      tenantId, ISSUER_DOCUMENT, SERIES, ENVIRONMENT, userId, lastNumber + 1, lastNumber,
    );

    const makeCte = async (yardId: string, plate: string, number: number) => {
      const [process] = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO impound_processes
          (tenant_id, profile_id, yard_id, branch_id, origin_authority, status, entered_at,
            vehicle_plate, vehicle_brand, vehicle_model, vehicle_color)
        VALUES
          (${tenantId}::uuid, ${profile.id}::uuid, ${yardId}::uuid, ${branchId}::uuid, 'Autoridade sintética',
            'RELEASED', now(), ${plate}, 'Fabricante sintético', 'Modelo sintético', 'Prata')
        RETURNING id
      `;
      assert.ok(process);
      await tx.fiscalCteTransportConfirmation.create({
        data: {
          tenant_id: tenantId, process_id: process.id, version: 1, confirmed_by_user_id: userId, confirmed_at: new Date(),
          origin_city: "São Paulo", origin_uf: "SP", origin_ibge: "3550308",
          destination_city: "Santos", destination_uf: "SP", destination_ibge: "3548500",
        },
      });
      const accessKey = randomUUID().replaceAll("-", "") + randomUUID().replaceAll("-", "").slice(0, 10);
      const [cte] = await tx.$queryRawUnsafe<Array<{ id: string }>>(
        `INSERT INTO fiscal_cte_documents (tenant_id, process_id, yard_id, profile_version, confirmation_version,
           issuer_document, document_type, model, series, environment, number, status, total_amount, currency,
           recipient_role, recipient_snapshot, service_snapshot, actor_id, client_action_id, payload_digest,
           dispatch_state, external_id, access_key, confirmed_at)
         VALUES ($1::uuid,$2::uuid,$3::uuid,1,1,$4,'CTE',57,$5,$6,$14,'CONFIRMED',100.00,'BRL',
           'OWNER',$7::jsonb,$8::jsonb,$9::uuid,$10,$11,'DONE',$12,$13,now())
         RETURNING id`,
        tenantId, process.id, yardId, ISSUER_DOCUMENT, SERIES, ENVIRONMENT,
        JSON.stringify({ role: "OWNER", displayName: "Tomador sintético" }),
        JSON.stringify({}), userId, randomUUID(), "a".repeat(64),
        `CTE-${accessKey.slice(0, 12)}`, accessKey, number,
      );
      assert.ok(cte);
      return { processId: process.id, cteId: cte.id, yardId, accessKey };
    };

    const first = await makeCte(yard.id, `AAA0A0${tenants.length}`, 1);
    // Escopo pessoal do leitor: SÓ o primeiro pátio — o segundo pátio fica fora do alcance.
    await tx.userAccessScope.create({
      data: { tenant_id: tenantId, user_id: userId, scope_type: "YARD", yard_id: yard.id, created_by: userId, updated_by: userId },
    });
    if (!withSecondYard) {
      return { tenantId, userId, yardId: yard.id, processId: first.processId, cteId: first.cteId, accessKey: first.accessKey };
    }
    const secondYard = await makeYard(`Pátio ${label} 2`);
    const second = await makeCte(secondYard.id, `BBB0B0${tenants.length}`, 2);
    return {
      tenantId, userId, yardId: yard.id, processId: first.processId, cteId: first.cteId, accessKey: first.accessKey,
      second: { yardId: secondYard.id, processId: second.processId, cteId: second.cteId },
    };
  });
}

const actorOf = (org: CteOrg): FiscalActor => ({
  tenantId: org.tenantId, userId: org.userId, roles: ["manager"], permissions: ["fiscal_documents:read"],
});

test("A9 PostgreSQL | três organizações, cada uma só lê o seu CT-e, sob papel NOSUPERUSER NOBYPASSRLS; cross-tenant e cross-pátio 404", {
  skip: !connectionString && "Roda no job backend-postgres.",
}, async () => {
  assert.ok(connectionString);
  const db = createPrismaClient(connectionString);
  const tenants: string[] = [];
  let role: EphemeralRole | undefined;
  try {
    const [orgA, orgB, orgC] = [
      await seedOrg(db, tenants, "a9a", true),
      await seedOrg(db, tenants, "a9b", false),
      await seedOrg(db, tenants, "a9c", false),
    ];
    role = await createEphemeralRole(db, connectionString);

    const flags = await role.client.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>(
      "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user",
    );
    assert.deepEqual(flags, [{ rolsuper: false, rolbypassrls: false }], "papel NOSUPERUSER NOBYPASSRLS");

    // Produto inteiro sobre a conexão do papel sem bypass.
    const service = new FiscalDocumentService(
      new PrismaFiscalDocumentRepository(role.client),
      new FiscalService(new RlsPrismaFiscalRepository(role.client)),
      new RlsPrismaProcessPartyRoleRepository(role.client),
      new PrismaFiscalYardAuthorizer(role.client),
      new ClosedNfseIssuer(),
      new PrismaFiscalDocumentActionRepository(role.client),
      new FiscalPersonalYardScope(new RlsUserAccessScopeRepository(role.client)),
      new PrismaFiscalOrgAuthorizer(role.client),
      new CteCancellationService(new PrismaCteCancelRepository(role.client), new ClosedCTeIssuer()),
    );

    // 1) Cada organização lê o SEU CT-e — e só o seu.
    const ownA = await service.listCteForProcess(actorOf(orgA), orgA.processId);
    assert.equal(ownA.length, 1, "A vê exatamente o seu CT-e");
    assert.equal(ownA[0]!.id, orgA.cteId);
    assert.equal(ownA[0]!.documentType, "CTE");
    assert.equal(ownA[0]!.status, "CONFIRMED");
    assert.equal(ownA[0]!.details.accessKey, orgA.accessKey, "a chave do CT-e próprio é legível");
    assert.equal(ownA[0]!.details.origin, "São Paulo/SP");
    assert.equal(ownA[0]!.details.destination, "Santos/SP");
    const ownB = await service.listCteForProcess(actorOf(orgB), orgB.processId);
    assert.deepEqual(ownB.map((row) => row.id), [orgB.cteId], "B vê exatamente o seu CT-e");
    const ownC = await service.listCteForProcess(actorOf(orgC), orgC.processId);
    assert.deepEqual(ownC.map((row) => row.id), [orgC.cteId], "C vê exatamente o seu CT-e");

    // 2) Cross-tenant e cross-pátio: 404 uniforme (o mesmo contrato do inexistente — nunca 403).
    const notFound = (error: unknown): boolean => {
      const failure = error as { statusCode?: number; code?: string; reason?: string };
      return failure?.statusCode === 404 && failure?.code === "NOT_FOUND" && failure?.reason === "process_not_found";
    };
    await assert.rejects(service.listCteForProcess(actorOf(orgA), orgB.processId), notFound, "A não lê o processo de B");
    await assert.rejects(service.listCteForProcess(actorOf(orgA), orgC.processId), notFound, "A não lê o processo de C");
    await assert.rejects(service.listCteForProcess(actorOf(orgB), orgA.processId), notFound, "B não lê o processo de A");
    await assert.rejects(service.listCteForProcess(actorOf(orgB), orgC.processId), notFound, "B não lê o processo de C");
    await assert.rejects(service.listCteForProcess(actorOf(orgC), orgA.processId), notFound, "C não lê o processo de A");
    await assert.rejects(service.listCteForProcess(actorOf(orgC), orgB.processId), notFound, "C não lê o processo de B");
    await assert.rejects(service.listCteForProcess(actorOf(orgA), randomUUID()), notFound, "inexistente tem o mesmo 404");
    // Cross-pátio DENTRO da organização A: o segundo pátio está fora do escopo pessoal do leitor.
    assert.ok(orgA.second);
    await assert.rejects(service.listCteForProcess(actorOf(orgA), orgA.second.processId), notFound, "pátio fora do escopo também é 404");

    // 3) Banco atacado direto sob o papel sem bypass: USING filtra, WITH CHECK recusa, sem GUC é vazio.
    const scoped = await withTenantRls(role.client, orgA.tenantId, async (tx) => {
      const own = await tx.$queryRaw<Array<{ n: number }>>`
        SELECT count(*)::int AS n FROM fiscal_cte_documents WHERE tenant_id = ${orgA.tenantId}::uuid`;
      const adverse = await tx.$queryRaw<Array<{ n: number }>>`
        SELECT count(*)::int AS n FROM fiscal_cte_documents WHERE tenant_id = ${orgB.tenantId}::uuid`;
      const unfiltered = await tx.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM fiscal_cte_documents`;
      const touched = await tx.$executeRawUnsafe(
        `UPDATE fiscal_cte_documents SET number = 999 WHERE tenant_id = $1::uuid`, orgB.tenantId,
      );
      return { own: own[0]!.n, adverse: adverse[0]!.n, unfiltered: unfiltered[0]!.n, touched };
    });
    assert.equal(scoped.own, 2, "A vê os seus dois CT-e (pátio 1 e pátio 2)");
    assert.equal(scoped.adverse, 0, "o CT-e alheio é invisível sob USING");
    assert.equal(scoped.unfiltered, 2, "sem filtro de tenant o RLS ainda reduz à organização da sessão");
    assert.equal(scoped.touched, 0, "UPDATE alheio não toca em nenhuma linha");
    const untouched = await db.$queryRawUnsafe<Array<{ n: number }>>(
      `SELECT count(*)::int AS n FROM fiscal_cte_documents WHERE tenant_id = $1::uuid AND number = 1`, orgB.tenantId,
    );
    assert.equal(untouched[0]!.n, 1, "o CT-e de B segue com o número original");

    const insertError = await withTenantRls(role.client, orgA.tenantId, (tx) =>
      tx.$executeRawUnsafe(
        `INSERT INTO fiscal_cte_documents (tenant_id, process_id, yard_id, profile_version, confirmation_version,
           issuer_document, series, environment, number, status, total_amount, currency, recipient_role,
           recipient_snapshot, service_snapshot, actor_id, client_action_id, payload_digest, dispatch_state)
         VALUES ($1::uuid,$2::uuid,$3::uuid,1,1,$4,$5,$6,999,'DRAFT',100.00,'BRL','OWNER',$7::jsonb,$8::jsonb,
           $9::uuid,$10,$11,'PENDING')`,
        orgB.tenantId, orgB.processId, orgB.yardId, ISSUER_DOCUMENT, SERIES, ENVIRONMENT,
        JSON.stringify({ role: "OWNER" }), JSON.stringify({}), orgB.userId, randomUUID(), "b".repeat(64),
      ),
    ).then(() => undefined, (error: unknown) => error as { code?: string; message?: string });
    assert.ok(insertError, "INSERT de linha alheia deve ser recusado");
    assert.equal(insertError.code, "P2010", "Prisma embrulha a falha de RLS; o código PG 42501 vem no texto");
    assert.match(String(insertError.message), /42501|row-level security/i, "row-level security recusou a escrita alheia");
    const foreignCount = await db.$queryRawUnsafe<Array<{ n: number }>>(
      `SELECT count(*)::int AS n FROM fiscal_cte_documents WHERE tenant_id = $1::uuid`, orgB.tenantId,
    );
    assert.equal(foreignCount[0]!.n, 1, "nada foi gravado na organização alheia");

    const withoutGuc = await role.client.$queryRawUnsafe<Array<{ n: number }>>(
      `SELECT count(*)::int AS n FROM fiscal_cte_documents`,
    );
    assert.equal(withoutGuc[0]!.n, 0, "sem contexto de organização a tabela é vazia (fail-closed)");

    const catalog = await role.client.$queryRawUnsafe<Array<{ enabled: boolean; forced: boolean }>>(
      `SELECT c.relrowsecurity AS enabled, c.relforcerowsecurity AS forced
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relname = 'fiscal_cte_documents'`,
    );
    assert.deepEqual(catalog[0], { enabled: true, forced: true }, "RLS ENABLE e FORCE em fiscal_cte_documents");
  } finally {
    try {
      await role?.drop();
    } finally {
      try {
        // Perfil e conferência do CT-e só recebem linha nova: a limpeza da organização sintética desliga os gatilhos na transação.
        for (const tenant of tenants) {
          await db.$transaction(async (tx) => {
            await tx.$executeRawUnsafe(RBAC_WRITE_LOCK_SQL);
            await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
            await sweepTenant(tx, tenant, []);
          }, { timeout: 120_000 });
        }
      } finally {
        await db.$disconnect();
      }
    }
  }
});
