import "dotenv/config";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import path from "node:path";
import test, { after, before } from "node:test";
import { fileURLToPath } from "node:url";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { PrismaExternalLookupRepository } from "../src/modules/parties/external-lookup/external-lookup-prisma.repository.js";
import { ExternalLookupService } from "../src/modules/parties/external-lookup/external-lookup.service.js";
import { ExternalLookupError } from "../src/modules/parties/external-lookup/external-lookup.types.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { insertFilialSql } from "./helpers/yard-branch-seed.js";

// -----------------------------------------------------------------------------------------------
// B-LEG-M08-10 · conserto A2 (VOLTA conf-pr711-seg-7-4, MÉDIA) — a bateria nominal só exercitava o
// repositório em memória; a mutação histórica que removia o filtro tenant_id do repositório Prisma
// de produção sobrevivia. Este arquivo executa o PrismaExternalLookupRepository REAL contra um
// Postgres próprio (CREATE DATABASE + prisma migrate deploy, molde de
// tests/impound-document-prisma-repository-db.test.ts) e prende, por execução:
//   [R1] getContext nunca retorna processo de outra organização (filtro explícito sob conexão
//        privilegiada — RLS não mascara a ausência do filtro) e devolve as dimensões de escopo;
//   [R2] reserve falha fechado sem teto e respeita teto por organização/usuário no dia de negócio SP;
//   [R3] recordFailure devolve a reserva no dia CONGELADO, de forma idempotente, e preserva o log FAILED;
//   [R4] recordResult marca CONSUMED — falha posterior não devolve cota de sucesso;
//   [R5] t1-14 no banco: documento divergente não toca proprietário/contatos e devolve sugestão mascarada;
//   [R6] RLS sob papel efêmero NOSUPERUSER/NOBYPASSRLS: só as linhas da organização do GUC.
// -----------------------------------------------------------------------------------------------

const connectionString = process.env.DATABASE_URL;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

if (!connectionString) {
  test("B-LEG-M08-10 A2 · repositório Prisma da consulta externa exige DATABASE_URL e CREATE DATABASE", {
    skip: "Defina DATABASE_URL para executar (no CI roda no job backend-postgres).",
  });
} else {
  let admin: any;
  let db: any;
  let repository: PrismaExternalLookupRepository;
  let databaseName: string | undefined;
  let role: EphemeralRole | undefined;

  before(async () => {
    admin = createPrismaClient(connectionString!);
    const source = new URL(connectionString!);
    const base = decodeURIComponent(source.pathname.replace(/^\//, "")) || "postgres";
    databaseName = `${base}_ext_lookup_${randomUUID().replaceAll("-", "").slice(0, 8)}`.slice(0, 63);
    assert.match(databaseName, /^[a-z0-9_]+$/);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${databaseName}" TEMPLATE template0`);
    const target = new URL(connectionString!);
    target.pathname = `/${databaseName}`;
    const drillUrl = target.toString();
    const prismaCli = createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js");
    execFileSync(process.execPath, [prismaCli, "migrate", "deploy"], {
      cwd: ROOT,
      env: { ...process.env, DATABASE_URL: drillUrl },
      stdio: "pipe",
      timeout: 900_000,
    });
    db = createPrismaClient(drillUrl);
    repository = new PrismaExternalLookupRepository(db);
  });

  after(async () => {
    await role?.drop();
    await db?.$disconnect();
    if (admin && databaseName) {
      await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    }
    await admin?.$disconnect();
  });

  async function newTenant(): Promise<string> {
    const slug = `ext-lookup-${randomUUID().replaceAll("-", "").slice(0, 8)}`;
    const [row] = await db.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id::text`, slug);
    return row!.id;
  }
  async function newUser(tenantId: string): Promise<string> {
    const email = `u-${randomUUID().slice(0, 8)}@ext-lookup.test`;
    const [row] = await db.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO users (tenant_id, name, email, status) VALUES ($1::uuid, $2, $2, 'ACTIVE') RETURNING id::text`, tenantId, email);
    return row!.id;
  }
  async function newProfile(tenantId: string): Promise<string> {
    const [row] = await db.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO jurisdiction_profiles (tenant_id, name, scope) VALUES ($1::uuid, 'Perfil Sintético', 'PUBLIC_AGREEMENT') RETURNING id::text`, tenantId);
    return row!.id;
  }
  async function newYard(tenantId: string): Promise<string> {
    const branchId = await insertFilialSql(db, tenantId);
    const [row] = await db.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO yards (tenant_id, branch_id, name, address) VALUES ($1::uuid, $2::uuid, 'Pátio Sintético', 'Endereço Sintético') RETURNING id::text`, tenantId, branchId);
    return row!.id;
  }
  async function newProcess(tenantId: string, profileId: string, yardId: string | null, plate: string): Promise<string> {
    const [row] = await db.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO impound_processes (tenant_id, profile_id, yard_id, vehicle_plate, origin_authority, vehicle_unidentified, unidentified_reason, status, entered_at, custody_seq_head, custody_hash_head)
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4, 'Autoridade Sintética', true, 'Placa legível', 'ACTIVE_CUSTODY', now(), 1, $5) RETURNING id::text`,
      tenantId, profileId, yardId, plate, "b".repeat(64));
    return row!.id;
  }
  async function newParty(tenantId: string, documentType: string, documentKey: string | null, documentCountry: string | null = null): Promise<string> {
    const [row] = await db.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO parties (tenant_id, kind, display_name, document_type, document_key, document_country, identity_confidence)
       VALUES ($1::uuid, 'PERSON', 'Pessoa Sintética', $2, $3::text, $4, CASE WHEN $3::text IS NULL THEN 'PROVISIONAL' ELSE 'CONFIRMED' END) RETURNING id::text`,
      tenantId, documentType, documentKey, documentCountry);
    return row!.id;
  }
  async function contactCount(tenantId: string, partyId: string): Promise<number> {
    const [row] = await db.$queryRawUnsafe<Array<{ n: number }>>(
      `SELECT count(*)::int AS n FROM party_contacts WHERE tenant_id = $1::uuid AND party_id = $2::uuid`, tenantId, partyId);
    return row!.n;
  }
  async function usedCount(tenantId: string, userId: string, usageDate: string): Promise<number> {
    const [row] = await db.$queryRawUnsafe<Array<{ n: number }>>(
      `SELECT coalesce(sum(used_count), 0)::int AS n FROM external_lookup_daily_usages WHERE tenant_id = $1::uuid AND user_id = $2::uuid AND usage_date = $3::date`, tenantId, userId, usageDate);
    return row!.n;
  }
  async function reservationStatus(reservationId: string): Promise<string> {
    const [row] = await db.$queryRawUnsafe<Array<{ status: string }>>(
      `SELECT status FROM external_lookup_reservations WHERE id = $1::uuid`, reservationId);
    return row!.status;
  }
  function found(owner: Record<string, unknown>) {
    return { status: "FOUND" as const, owner: owner as any, opaqueResult: { providerReference: "db-fixture", privateField: "never-returned" } };
  }
  const commonCall = { source: "fake-registry", unitCost: "1.250000", currency: "BRL" };

  test("busca sem contato não cria pessoa nem vínculo no banco", async () => {
    const tenantId = await newTenant();
    const userId = await newUser(tenantId);
    const processId = await newProcess(tenantId, await newProfile(tenantId), null, "ABC1D23");
    await repository.setDailyLimit(tenantId, userId, 1, userId);
    const reservation = await repository.reserve(tenantId, userId, new Date("2026-12-03T15:00:00.000Z"), processId);
    const outcome = await repository.recordResult({ tenantId, userId, processId, ...commonCall, reservation,
      result: found({ displayName: "Pessoa Sintética", documentType: "CPF", documentKey: "11144477735" }) });
    assert.equal(outcome.status, "FOUND");
    assert.equal(outcome.application, "NOT_APPLIED");
    assert.equal(outcome.partyCreated, false);
    assert.equal(await db.party.count({ where: { tenant_id: tenantId } }), 0);
    assert.equal(await db.processPartyRole.count({ where: { tenant_id: tenantId, process_id: processId } }), 0);
    assert.equal(await reservationStatus(reservation.id), "CONSUMED");
    assert.equal(await db.externalLookupCall.count({ where: { tenant_id: tenantId, process_id: processId, status: "FOUND" } }), 1);
  });

  test("[R1] Prisma getContext nunca retorna processo de outra organização e devolve as dimensões de escopo", async () => {
    const tenantA = await newTenant();
    const tenantB = await newTenant();
    const profileA = await newProfile(tenantA);
    const yardA = await newYard(tenantA);
    const processA = await newProcess(tenantA, profileA, yardA, "abc-1d23");
    const contextA = await repository.getContext(tenantA, processA);
    assert.ok(contextA, "o processo existe para a própria organização");
    assert.equal(contextA.plate, "ABC1D23", "placa normalizada");
    assert.equal(contextA.yardId, yardA, "dimensão pátio para o escopo do ator");
    assert.equal(contextA.authorityId, profileA, "dimensão autoridade para o escopo do ator");
    assert.equal(await repository.getContext(tenantB, processA), undefined, "filtro explícito por tenant_id (conexão privilegiada: RLS não pode mascarar)");
  });

  test("[R2] reserve falha fechado sem teto e respeita teto por organização/usuário no dia de negócio SP", async () => {
    const tenantA = await newTenant();
    const userA = await newUser(tenantA);
    const userB = await newUser(tenantA);
    // B-LEG-M08-10C (Emenda 1 §E1.2.7): a reserva passa a guardar o processo; só o ponto de chamada muda.
    const processA = await newProcess(tenantA, await newProfile(tenantA), null, "ABC1D23");
    await assert.rejects(() => repository.reserve(tenantA, userA, new Date("2026-12-03T15:00:00.000Z"), processA),
      (error: unknown) => error instanceof ExternalLookupError && error.statusCode === 403 && error.reason === "daily_limit_not_configured");
    await repository.setDailyLimit(tenantA, userA, 1, userA);
    await repository.setDailyLimit(tenantA, userB, 1, userA);
    const first = await repository.reserve(tenantA, userA, new Date("2026-12-03T23:59:59.000Z"), processA); // 20:59 SP 03/12
    assert.equal(first.remaining, 0);
    assert.equal(first.usageDate, "2026-12-03", "dia de negócio SP");
    await assert.rejects(() => repository.reserve(tenantA, userA, new Date("2026-12-04T02:59:59.000Z"), processA), // 23:59 SP 03/12 — MESMO dia
      (error: unknown) => error instanceof ExternalLookupError && error.statusCode === 429);
    const otherUser = await repository.reserve(tenantA, userB, new Date("2026-12-04T02:59:59.000Z"), processA);
    assert.equal(otherUser.remaining, 0, "o teto é por usuário");
    const nextDay = await repository.reserve(tenantA, userA, new Date("2026-12-04T03:00:00.000Z"), processA); // 00:00 SP 04/12 — dia NOVO
    assert.equal(nextDay.usageDate, "2026-12-04");
    assert.equal(await usedCount(tenantA, userA, "2026-12-03"), 1);
    assert.equal(await usedCount(tenantA, userA, "2026-12-04"), 1);
  });

  test("[R3] recordFailure devolve a reserva no dia congelado, é idempotente e preserva o log FAILED", async () => {
    const tenantA = await newTenant();
    const userA = await newUser(tenantA);
    const profileA = await newProfile(tenantA);
    const processA = await newProcess(tenantA, profileA, null, "ABC1D23");
    await repository.setDailyLimit(tenantA, userA, 1, userA);
    const reservation = await repository.reserve(tenantA, userA, new Date("2026-12-03T23:59:59.000Z"), processA); // dia SP 2026-12-03
    assert.equal(await usedCount(tenantA, userA, "2026-12-03"), 1);
    const failureInput = { tenantId: tenantA, userId: userA, processId: processA, ...commonCall, reservation };
    const outcome = await repository.recordFailure(failureInput, "provider_unavailable");
    assert.equal(outcome.status, "FAILED");
    assert.equal(await reservationStatus(reservation.id), "RELEASED");
    assert.equal(await usedCount(tenantA, userA, "2026-12-03"), 0, "a cota voltou no dia CONGELADO da reserva");
    await repository.recordFailure(failureInput, "provider_unavailable");
    assert.equal(await usedCount(tenantA, userA, "2026-12-03"), 0, "repetir a compensação não devolve outra cota");
    const [failedCalls] = await db.$queryRawUnsafe<Array<{ n: number; no_cost: number }>>(
      `SELECT count(*)::int AS n, (count(*) FILTER (WHERE unit_cost = 0))::int AS no_cost
       FROM external_lookup_calls WHERE tenant_id = $1::uuid AND status = 'FAILED'`, tenantA);
    assert.equal(failedCalls.no_cost, 2, "P1: cada falha gravada tem custo zero");
    assert.equal(failedCalls.n, 2, "o registro de chamada é append-only: as duas falhas ficam gravadas");
    const retry = await repository.reserve(tenantA, userA, new Date("2026-12-04T02:00:00.000Z"), processA); // ainda dia SP 03/12
    assert.equal(retry.remaining, 0, "com a cota devolvida, a nova tentativa no MESMO dia SP é permitida");
  });

  test("[R4] recordResult marca CONSUMED e falha posterior não devolve cota de sucesso", async () => {
    const tenantA = await newTenant();
    const userA = await newUser(tenantA);
    const profileA = await newProfile(tenantA);
    const processA = await newProcess(tenantA, profileA, null, "ABC1D23");
    await repository.setDailyLimit(tenantA, userA, 1, userA);
    const reservation = await repository.reserve(tenantA, userA, new Date("2026-12-03T15:00:00.000Z"), processA);
    const outcome = await repository.recordResult({ tenantId: tenantA, userId: userA, processId: processA, ...commonCall, reservation, result: { status: "NOT_FOUND", opaqueResult: { providerReference: "db-fixture" } } });
    assert.equal(outcome.status, "NOT_FOUND");
    assert.equal(await reservationStatus(reservation.id), "CONSUMED");
    await repository.recordFailure({ tenantId: tenantA, userId: userA, processId: processA, ...commonCall, reservation }, "provider_unavailable");
    assert.equal(await usedCount(tenantA, userA, "2026-12-03"), 1, "sucesso já consumido nunca é compensado");
  });

  test("[R5] documento externo divergente preserva proprietário e contatos e devolve sugestão mascarada", async () => {
    const tenantA = await newTenant();
    const userA = await newUser(tenantA);
    const profileA = await newProfile(tenantA);
    const processA = await newProcess(tenantA, profileA, null, "ABC1D23");
    const ownerParty = await newParty(tenantA, "CPF", "11122233344");
    await db.$executeRawUnsafe(
      `INSERT INTO party_contacts (tenant_id, party_id, kind, source, phone) VALUES ($1::uuid, $2::uuid, 'PHONE', 'operator', '11111111111')`, tenantA, ownerParty);
    await db.$executeRawUnsafe(
      `INSERT INTO process_party_roles (tenant_id, process_id, party_id, role, source, snapshot) VALUES ($1::uuid, $2::uuid, $3::uuid, 'OWNER', 'operator', '{}'::jsonb)`, tenantA, processA, ownerParty);

    await repository.setDailyLimit(tenantA, userA, 5, userA);
    const reservation1 = await repository.reserve(tenantA, userA, new Date("2026-12-03T15:00:00.000Z"), processA);
    const divergente = await repository.recordResult({
      tenantId: tenantA, userId: userA, processId: processA, ...commonCall, reservation: reservation1,
      result: found({ displayName: "Outra Pessoa Sintética", documentType: "CPF", documentKey: "99988877766", phone: "22222222222" }),
    });
    assert.equal(divergente.contactsAdded, 0);
    assert.equal(divergente.partyId, ownerParty, "o vínculo OWNER existente não é substituído");
    assert.equal(await contactCount(tenantA, ownerParty), 1, "nenhum contato de outra pessoa foi anexado");
    assert.ok(divergente.ownerSuggestion, "sugestão para ação explícita do operador");
    assert.equal(divergente.ownerSuggestion!.reason, "IDENTITY_MISMATCH");
    assert.equal(divergente.ownerSuggestion!.externalDocumentMasked, `${"*".repeat(8)}766`);
    assert.equal(JSON.stringify(divergente).includes("99988877766"), false, "PII bruta não sai do repositório");
    const roleRows = await db.$queryRawUnsafe<Array<{ party_id: string }>>(
      `SELECT party_id::text FROM process_party_roles WHERE tenant_id = $1::uuid AND process_id = $2::uuid AND role = 'OWNER' AND ended_at IS NULL`, tenantA, processA);
    assert.equal(roleRows.length, 1, "nenhum papel OWNER novo foi criado");
    assert.equal(roleRows[0]!.party_id, ownerParty);

    const reservation2 = await repository.reserve(tenantA, userA, new Date("2026-12-03T15:10:00.000Z"), processA);
    const coincidente = await repository.recordResult({
      tenantId: tenantA, userId: userA, processId: processA, ...commonCall, reservation: reservation2,
      result: found({ displayName: "Pessoa Sintética da Base", documentType: "CPF", documentKey: "111.222.333-44", phone: "33333333333" }),
    });
    assert.equal(coincidente.contactsAdded, 1, "documento normalizado igual permite mesclar");
    assert.equal(await contactCount(tenantA, ownerParty), 2);
    assert.equal(coincidente.ownerSuggestion, undefined);
  });

  test("[R6] RLS sob papel efêmero NOSUPERUSER/NOBYPASSRLS: só as linhas da organização do GUC", async () => {
    const tenantA = await newTenant();
    const tenantB = await newTenant();
    const userA = await newUser(tenantA);
    const userB = await newUser(tenantB);
    const source = new URL(connectionString!);
    source.pathname = `/${databaseName}`;
    // Os GRANTs do papel efêmero valem por BANCO: o arnês roda sobre o cliente já conectado à base do drill.
    role = await createEphemeralRole(db, source.toString());
    for (const [tenantId, userId] of [[tenantA, userA], [tenantB, userB]] as const) {
      const profileId = await newProfile(tenantId);
      const processId = await newProcess(tenantId, profileId, null, "ABC1D23");
      await withTenantRls(db, tenantId, async (tx: any) => {
        await tx.$executeRawUnsafe(`INSERT INTO external_lookup_limits (tenant_id, user_id, daily_limit) VALUES ($1::uuid, $2::uuid, 2)`, tenantId, userId);
      });
      const reservation = await repository.reserve(tenantId, userId, new Date("2026-12-03T15:00:00.000Z"), processId);
      await repository.recordFailure({ tenantId, userId, processId, ...commonCall, reservation }, "provider_unavailable");
    }
    const visible = await withTenantRls(role.client, tenantA, async (tx: any) => {
      const limits = await tx.$queryRawUnsafe<Array<{ n: number }>>(`SELECT count(*)::int AS n FROM external_lookup_limits`);
      const usages = await tx.$queryRawUnsafe<Array<{ n: number }>>(`SELECT count(*)::int AS n FROM external_lookup_daily_usages`);
      const reservations = await tx.$queryRawUnsafe<Array<{ n: number }>>(`SELECT count(*)::int AS n FROM external_lookup_reservations`);
      const calls = await tx.$queryRawUnsafe<Array<{ n: number }>>(`SELECT count(*)::int AS n FROM external_lookup_calls`);
      return { limits: limits[0].n, usages: usages[0].n, reservations: reservations[0].n, calls: calls[0].n };
    });
    assert.deepEqual(visible, { limits: 1, usages: 1, reservations: 1, calls: 1 }, "o papel limitado só enxerga a organização do GUC");
  });

  test("[R7] A01 pelo SERVIÇO com repositório Prisma: erro estruturado do provedor grava FAILED e devolve a reserva no dia congelado", async () => {
    const tenantA = await newTenant();
    const userA = await newUser(tenantA);
    const profileA = await newProfile(tenantA);
    const processA = await newProcess(tenantA, profileA, null, "ABC1D23");
    const actor = { tenantId: tenantA, userId: userA, roles: ["operator"] as const, permissions: ["parties:external_lookup"] as const };
    const counter = { calls: 0 };
    const provider = {
      ready: true,
      source: "fake-registry",
      unitCost: "1.250000",
      currency: "BRL",
      async lookupOwnerByPlate() {
        counter.calls += 1;
        if (counter.calls === 1) throw new ExternalLookupError(503, "SYNTHETIC_UPSTREAM_CODE", "synthetic_upstream_reason", "upstream-detail-synthetic");
        return { status: "NOT_FOUND" as const, opaqueResult: {} };
      },
    };
    const service = new ExternalLookupService(repository, provider, { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] }, () => new Date("2026-12-03T15:00:00.000Z"));
    await repository.setDailyLimit(tenantA, userA, 1, userA);
    await assert.rejects(() => service.lookupOwner(actor, processA),
      (error: unknown) => error instanceof ExternalLookupError && error.statusCode === 503 && error.code === "EXTERNAL_LOOKUP_UNAVAILABLE" && error.reason === "provider_unavailable");
    assert.equal(await usedCount(tenantA, userA, "2026-12-03"), 0, "a cota voltou no dia CONGELADO da reserva");
    const reservations = (await db.$queryRawUnsafe(
      `SELECT status FROM external_lookup_reservations WHERE tenant_id = $1::uuid`, tenantA)) as Array<{ status: string }>;
    assert.deepEqual(reservations.map((row) => row.status), ["RELEASED"]);
    const failures = (await db.$queryRawUnsafe(
      `SELECT count(*)::int AS n, min(failure_reason) AS failure_reason FROM external_lookup_calls WHERE tenant_id = $1::uuid AND status = 'FAILED'`, tenantA)) as Array<{ n: number; failure_reason: string | null }>;
    assert.equal(failures[0]!.n, 1, "a tentativa ficou registrada como FAILED");
    assert.equal(failures[0]!.failure_reason, "provider_unavailable", "sem detalhe do provedor no registro");
    const second = await service.lookupOwner(actor, processA);
    assert.equal(second.status, "NOT_FOUND");
    assert.equal(counter.calls, 2, "a consulta seguinte chega ao provedor");
    assert.equal(await usedCount(tenantA, userA, "2026-12-03"), 1, "consumo final 1");
  });
}
