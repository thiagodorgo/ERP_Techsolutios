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
import { RlsPrismaImpoundRepository } from "../src/modules/impound/impound-prisma.repository.js";
import { PrismaExternalLookupRepository } from "../src/modules/parties/external-lookup/external-lookup-prisma.repository.js";
import { ExternalLookupService } from "../src/modules/parties/external-lookup/external-lookup.service.js";
import type { VehicleRegistryProvider, VehicleRegistryVehicleResult } from "../src/modules/parties/external-lookup/external-lookup.types.js";
import { ExternalLookupError } from "../src/modules/parties/external-lookup/external-lookup.types.js";
import { ExternalVehicleLookupService } from "../src/modules/parties/external-lookup/external-vehicle-lookup.service.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { assertApplicationNamePropagated, buildApplicationName, captureSettled, waitForOwnBlockedOrSettled, withApplicationName } from "./helpers/pg-barrier.js";

// -----------------------------------------------------------------------------------------------
// B-LEG-M01-13a1 §8.2 — Postgres 16 real, repositório Prisma REAL, serviço real, provedor dublê
// (molde de tests/external-lookup-prisma-repository-db.test.ts e
// tests/external-lookup-concurrency-db.test.ts). Cada execução cria o próprio banco
// (CREATE DATABASE + prisma migrate deploy). Prende:
//   [V1] FOUND preenche colunas vazias, ADJUSTMENT contíguo na cadeia, updated_by (A1.4, A1.5);
//   [V2] identidades e eventos de mescla IDÊNTICOS depois das consultas (A1.6, M12);
//   [V3] falha ao gravar → ficha/cadeia intactas, 1 chamada NOT_APPLIED com custo, reserva
//        CONSUMED, resposta de erro (A1.9, M9);
//   [V4] mesmo client_action_id em sequência → 409 antes do provedor (A1.3, M4);
//   [V5] mesmo client_action_id em corrida (barreira pg) → provedor 1 vez (A1.3, M16);
//   [V6] conexão privilegiada: contexto e histórico não cruzam organização (A1.11, M10, M21);
//   [V7] RLS sob papel NOSUPERUSER NOBYPASSRLS, três organizações (A1.11, M15);
//   [V8] linha privada guarda custo de veículo e moeda; nada público expõe (A1.10, M17);
//   [V9] histórico de proprietário filtra OWNER; o de veículo, VEHICLE (A1.13, M11);
//   [V10] consulta × correção manual concorrentes: as duas terminam, cadeia contígua (A1.5);
//   [V11] consulta × mescla de identidade concorrentes: as duas terminam, sem 40P01 (A1.6).
// Papel de aplicação criado pelo arnês (createEphemeralRole): NOSUPERUSER NOBYPASSRLS.
// Dados só sintéticos; nenhuma conexão sai de 127.0.0.1.
// -----------------------------------------------------------------------------------------------

const connectionString = process.env.DATABASE_URL;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const APP = buildApplicationName("m0113-v");
const NOW = new Date("2026-12-04T15:00:00.000Z"); // dia de negócio SP 2026-12-04, longe do relógio real
const DAY = "2026-12-04";
const OWNER_COST = "1.250000";
const VEHICLE_COST = "2.750000";
const GENESIS_HASH = "b".repeat(64);

const FOUND_VEHICLE: VehicleRegistryVehicleResult = {
  status: "FOUND",
  vehicle: { chassis: "9BWZZZ3778332011", renavam: "12345678901", brand: "Marca Externa", model: "Modelo Externo", color: "Vermelho", year: 2020 },
  restrictions: [{ code: "RJ-1" }],
  observedAt: "2026-12-01T10:00:00Z",
};

const organizationWide = { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] };

type Counters = { ownerCalls: number; vehicleCalls: number };
function provider(counters: Counters, options: { vehicle?: () => VehicleRegistryVehicleResult } = {}): VehicleRegistryProvider {
  return {
    ready: true,
    source: "fake-registry",
    unitCost: OWNER_COST,
    vehicleUnitCost: VEHICLE_COST,
    currency: "BRL",
    async lookupOwnerByPlate() {
      counters.ownerCalls += 1;
      return { status: "NOT_FOUND", opaqueResult: {} };
    },
    async lookupVehicleByPlate() {
      counters.vehicleCalls += 1;
      const value = options.vehicle ? options.vehicle() : FOUND_VEHICLE;
      if (value instanceof Error) throw value;
      return value;
    },
  };
}
const actor = (tenantId: string, userId: string) => ({ tenantId, userId, roles: ["operator"] as const, permissions: ["parties:external_lookup"] as const });

if (!connectionString) {
  test("B-LEG-M01-13a1 · consulta de veículo no Postgres exige DATABASE_URL e CREATE DATABASE", {
    skip: "Defina DATABASE_URL para executar (no CI roda no job backend-postgres).",
  });
} else {
  let admin: any;
  let app: any;
  let holder: any;
  let repository: PrismaExternalLookupRepository;
  let databaseName: string | undefined;
  let role: EphemeralRole | undefined;

  before(async () => {
    admin = createPrismaClient(connectionString!);
    const source = new URL(connectionString!);
    const base = decodeURIComponent(source.pathname.replace(/^\//, "")) || "postgres";
    databaseName = `${base}_ext_veh_${randomUUID().replaceAll("-", "").slice(0, 8)}`.slice(0, 63);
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
    app = createPrismaClient(withApplicationName(drillUrl, APP), { max: 12 });
    await assertApplicationNamePropagated(app, APP);
    holder = createPrismaClient(drillUrl, { max: 6 });
    repository = new PrismaExternalLookupRepository(app);
  });

  after(async () => {
    await role?.drop();
    await app?.$disconnect();
    await holder?.$disconnect();
    if (admin && databaseName) await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    await admin?.$disconnect();
  });

  async function newTenant(): Promise<string> {
    const slug = `ext-veh-${randomUUID().replaceAll("-", "").slice(0, 8)}`;
    const [row] = await holder.$queryRawUnsafe<Array<{ id: string }>>(`INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id::text`, slug);
    return row!.id;
  }
  async function newUser(tenantId: string, dailyLimit: number | null = null): Promise<string> {
    const email = `u-${randomUUID().slice(0, 8)}@ext-veh.test`;
    const [row] = await holder.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO users (tenant_id, name, email, status) VALUES ($1::uuid, 'Operador Sintético', $2, 'ACTIVE') RETURNING id::text`, tenantId, email);
    if (dailyLimit !== null) {
      await holder.$executeRawUnsafe(`INSERT INTO external_lookup_limits (tenant_id, user_id, daily_limit) VALUES ($1::uuid, $2::uuid, $3)`, tenantId, row!.id, dailyLimit);
    }
    return row!.id;
  }
  async function newProfile(tenantId: string): Promise<string> {
    const [row] = await holder.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO jurisdiction_profiles (tenant_id, name, scope) VALUES ($1::uuid, 'Perfil Sintético', 'PUBLIC_AGREEMENT') RETURNING id::text`, tenantId);
    return row!.id;
  }
  async function newYard(tenantId: string): Promise<string> {
    const [row] = await holder.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO yards (tenant_id, name, address) VALUES ($1::uuid, 'Pátio Sintético', 'Endereço Sintético') RETURNING id::text`, tenantId);
    return row!.id;
  }
  type ProcessOptions = { yardId?: string | null; identityId?: string | null; status?: string; plate?: string; unidentified?: boolean };
  async function newProcess(tenantId: string, profileId: string, options: ProcessOptions = {}): Promise<string> {
    const [row] = await holder.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO impound_processes (tenant_id, profile_id, yard_id, vehicle_plate, origin_authority, vehicle_unidentified, unidentified_reason, status, entered_at, custody_seq_head, custody_hash_head, identity_id)
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4, 'Autoridade Sintética', $5, CASE WHEN $5 THEN 'Placa legível' END, $6, now(), 1, $7, $8::uuid) RETURNING id::text`,
      tenantId, profileId, options.yardId ?? null, options.plate ?? "ABC1D23", options.unidentified ?? false, options.status ?? "ACTIVE_CUSTODY", GENESIS_HASH, options.identityId ?? null);
    return row!.id;
  }
  async function newIdentity(tenantId: string, options: { confidence?: string; canonicalId?: string | null } = {}): Promise<string> {
    const [row] = await holder.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO third_party_vehicle_identities (tenant_id, plate_key, unidentified, confidence, canonical_identity_id)
       VALUES ($1::uuid, 'ABC1D23', false, $2, $3::uuid) RETURNING id::text`,
      tenantId, options.confidence ?? "CONFIRMED", options.canonicalId ?? null);
    return row!.id;
  }
  /** Mundo completo: organização, usuário com teto, perfil, pátio e processo identificado com a ficha vazia. */
  async function world(options: { limit?: number; process?: ProcessOptions } = {}) {
    const tenantId = await newTenant();
    const userId = await newUser(tenantId, options.limit ?? 5);
    const profileId = await newProfile(tenantId);
    const yardId = await newYard(tenantId);
    const processId = await newProcess(tenantId, profileId, { yardId, ...options.process });
    return { tenantId, userId, profileId, yardId, processId };
  }
  function services(counters: Counters, options: { vehicle?: () => VehicleRegistryVehicleResult } = {}) {
    const dublê = provider(counters, options);
    return {
      vehicle: new ExternalVehicleLookupService(repository, dublê, organizationWide, () => NOW),
      owner: new ExternalLookupService(repository, dublê, organizationWide, () => NOW),
    };
  }
  async function readProcess(tenantId: string, processId: string) {
    const [row] = await holder.$queryRawUnsafe<Array<Record<string, unknown>>>(
      `SELECT vehicle_brand, vehicle_model, vehicle_color, vehicle_year, vehicle_chassis, vehicle_renavam, updated_by::text, custody_seq_head, custody_hash_head, identity_id::text
       FROM impound_processes WHERE tenant_id = $1::uuid AND id = $2::uuid`, tenantId, processId);
    return row!;
  }
  async function readEvents(processId: string) {
    return holder.$queryRawUnsafe<Array<{ seq: number; type: string; payload: unknown; actor_id: string | null; prev_hash: string; hash: string }>>(
      `SELECT seq, type, payload, actor_id::text, prev_hash, hash FROM custody_events WHERE process_id = $1::uuid ORDER BY seq`, processId);
  }
  async function readCalls(tenantId: string) {
    return holder.$queryRawUnsafe<Array<Record<string, unknown>>>(
      `SELECT id::text, status, lookup_kind, vehicle_application, unit_cost::text, currency, failure_reason, reservation_id::text
       FROM external_lookup_calls WHERE tenant_id = $1::uuid ORDER BY occurred_at, id`, tenantId);
  }
  async function usedCount(tenantId: string, userId: string): Promise<number> {
    const [row] = await holder.$queryRawUnsafe<Array<{ n: number }>>(
      `SELECT coalesce(sum(used_count), 0)::int AS n FROM external_lookup_daily_usages WHERE tenant_id = $1::uuid AND user_id = $2::uuid AND usage_date = $3::date`, tenantId, userId, DAY);
    return row!.n;
  }
  async function reservationStatuses(tenantId: string): Promise<string[]> {
    const rows = await holder.$queryRawUnsafe<Array<{ status: string }>>(
      `SELECT status FROM external_lookup_reservations WHERE tenant_id = $1::uuid ORDER BY created_at, id`, tenantId);
    return rows.map((row) => row.status);
  }
  /** Segura linhas com FOR UPDATE numa transação da conexão crua até `release()` (barreira sem tempo). */
  async function hold(sql: string, ...params: unknown[]) {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let locked!: () => void;
    const ready = new Promise<void>((resolve) => { locked = resolve; });
    const done = holder.$transaction(async (tx: any) => {
      const rows = await tx.$queryRawUnsafe(sql, ...params);
      assert.equal(rows.length, 1, "a conexão crua tem de segurar 1 linha");
      locked();
      await gate;
    }, { timeout: 120_000, maxWait: 60_000 });
    await Promise.race([ready, done]);
    return async () => { release(); await done; };
  }
  async function waitBlocked(n: number, loser: Promise<unknown>, label: string) {
    const state = await waitForOwnBlockedOrSettled(app, { applicationName: APP, minBlocked: n, loser, label, timeoutMs: 30_000 });
    assert.match(state, /^bloqueado/, `${label}: os ${n} concorrentes têm de estar bloqueados antes de soltar (${state})`);
  }

  test("[V1] FOUND preenche colunas vazias, apensa ADJUSTMENT contíguo na cadeia e grava updated_by (A1.4, A1.5)", async () => {
    const w = await world({ limit: 5 });
    const counters = { ownerCalls: 0, vehicleCalls: 0 };
    const { vehicle } = services(counters);
    const result = await vehicle.lookupVehicle(actor(w.tenantId, w.userId), w.processId, randomUUID());
    assert.equal(result.status, "FOUND");
    assert.equal(result.vehicleApplication, "FILLED");
    assert.deepEqual([...result.filledFields], ["vehicleBrand", "vehicleChassis", "vehicleColor", "vehicleModel", "vehicleRenavam", "vehicleYear"]);
    const process = await readProcess(w.tenantId, w.processId);
    assert.equal(process.vehicle_brand, "Marca Externa");
    assert.equal(process.vehicle_model, "Modelo Externo");
    assert.equal(process.vehicle_color, "Vermelho");
    assert.equal(process.vehicle_year, 2020);
    assert.equal(process.vehicle_chassis, "9BWZZZ3778332011");
    assert.equal(process.vehicle_renavam, "12345678901");
    assert.equal(process.updated_by, w.userId, "updated_by grava o executor do preenchimento");
    assert.equal(process.custody_seq_head, 2, "1 evento apenso na cadeia");
    const events = await readEvents(w.processId);
    assert.equal(events.length, 1);
    const event = events[0]!;
    assert.equal(event.seq, 2, "contíguo: seq = cabeça travada + 1");
    assert.equal(event.type, "ADJUSTMENT");
    assert.equal(event.prev_hash, GENESIS_HASH);
    assert.equal(process.custody_hash_head, event.hash, "a cabeça da cadeia aponta para o evento novo");
    assert.equal(event.actor_id, w.userId);
    const payload = event.payload as Record<string, unknown>;
    assert.deepEqual(payload.fields, ["vehicleBrand", "vehicleChassis", "vehicleColor", "vehicleModel", "vehicleRenavam", "vehicleYear"], "NOMES de campo ordenados");
    assert.equal(payload.reason, "external_lookup_filled");
    assert.equal(payload.lookupCallId, result.id, "o evento cita o id da chamada gerada");
    const payloadText = JSON.stringify(payload);
    for (const proibido of ["Marca Externa", "9BWZZZ3778332011", "12345678901", OWNER_COST, VEHICLE_COST, "BRL", "currency", "unitCost", "observedAt"]) {
      assert.equal(payloadText.includes(proibido), false, `o evento não carrega valor de campo, custo nem resposta do provedor: ${proibido}`);
    }
    // segunda consulta com a ficha cheia: NO_EMPTY_FIELD, 0 evento (A1.5)
    const segunda = await vehicle.lookupVehicle(actor(w.tenantId, w.userId), w.processId, randomUUID());
    assert.equal(segunda.vehicleApplication, "NO_EMPTY_FIELD");
    assert.deepEqual([...segunda.filledFields], []);
    assert.equal((await readEvents(w.processId)).length, 1, "sem campo a preencher, 0 evento");
    assert.equal((await readProcess(w.tenantId, w.processId)).custody_seq_head, 2);
  });

  test("[V2] identidades e eventos de mescla idênticos depois de consultas em processo ativo, MERGED e sem vínculo (A1.6)", async () => {
    const tenantId = await newTenant();
    const userId = await newUser(tenantId, 9);
    const profileId = await newProfile(tenantId);
    const yardId = await newYard(tenantId);
    const target = await newIdentity(tenantId, { confidence: "CONFIRMED" });
    const merged = await newIdentity(tenantId, { confidence: "MERGED", canonicalId: target });
    await holder.$executeRawUnsafe(
      `INSERT INTO third_party_vehicle_identity_merge_events (tenant_id, target_identity_id, merged_identity_id, reason, snapshot_before)
       VALUES ($1::uuid, $2::uuid, $3::uuid, 'duplicate', '{"synthetic":"snapshot"}')`, tenantId, target, merged);
    const processoAtivo = await newProcess(tenantId, profileId, { yardId, identityId: target });
    const processoMesclado = await newProcess(tenantId, profileId, { yardId, identityId: merged });
    const processoSemVinculo = await newProcess(tenantId, profileId, { yardId });

    async function snapshotIdentities() {
      const identities = await holder.$queryRawUnsafe(
        `SELECT * FROM third_party_vehicle_identities WHERE tenant_id = $1::uuid ORDER BY id`, tenantId);
      const mergeEvents = await holder.$queryRawUnsafe(
        `SELECT * FROM third_party_vehicle_identity_merge_events WHERE tenant_id = $1::uuid ORDER BY id`, tenantId);
      // todas as colunas, inclusive updated_at, updated_by, confidence e canonical_identity_id
      return JSON.parse(JSON.stringify({ identities, mergeEvents }));
    }
    const antes = await snapshotIdentities();

    const counters = { ownerCalls: 0, vehicleCalls: 0 };
    const { vehicle } = services(counters);
    for (const processId of [processoAtivo, processoMesclado, processoSemVinculo]) {
      const result = await vehicle.lookupVehicle(actor(tenantId, userId), processId, randomUUID());
      assert.equal(result.status, "FOUND");
      assert.equal(result.vehicleApplication, "FILLED");
    }
    assert.equal(counters.vehicleCalls, 3);

    assert.deepEqual(await snapshotIdentities(), antes, "nenhuma linha de identidade ou de mescla muda — nem a MERGED");
    for (const processId of [processoAtivo, processoMesclado, processoSemVinculo]) {
      assert.equal((await readProcess(tenantId, processId)).vehicle_brand, "Marca Externa", "o que muda é a FICHA do processo");
    }
  });

  test("[V3] falha ao gravar depois de o provedor responder: ficha e cadeia intactas, 1 chamada NOT_APPLIED com custo, reserva CONSUMED, resposta de erro (A1.9)", async () => {
    const w = await world({ limit: 5 });
    const counters = { ownerCalls: 0, vehicleCalls: 0 };
    const { vehicle } = services(counters);
    const antes = await readProcess(w.tenantId, w.processId);
    try {
      // gatilho de teste: barra SÓ a inserção da chamada FILLED (destino (i)); NOT_APPLIED passa
      await holder.$executeRawUnsafe(
        `CREATE FUNCTION external_vehicle_lookup_v3_block() RETURNS trigger LANGUAGE plpgsql AS $fn$
         BEGIN
           IF NEW.vehicle_application = 'FILLED' THEN
             RAISE EXCEPTION 'v3-synthetic-write-failure';
           END IF;
           RETURN NEW;
         END $fn$`);
      await holder.$executeRawUnsafe(
        `CREATE TRIGGER external_vehicle_lookup_v3_block BEFORE INSERT ON external_lookup_calls FOR EACH ROW EXECUTE FUNCTION external_vehicle_lookup_v3_block()`);
      await assert.rejects(
        () => vehicle.lookupVehicle(actor(w.tenantId, w.userId), w.processId, randomUUID()),
        "o erro ORIGINAL sobe — a resposta HTTP é erro, nunca 201");
      assert.deepEqual(await readProcess(w.tenantId, w.processId), antes, "a ficha fica intacta (inclusive a cabeça da cadeia)");
      assert.equal((await readEvents(w.processId)).length, 0, "a cadeia fica intacta: 0 evento");
      const calls = await readCalls(w.tenantId);
      assert.equal(calls.length, 1, "existe exatamente 1 chamada gravada");
      assert.equal(calls[0]!.status, "FOUND");
      assert.equal(calls[0]!.lookup_kind, "VEHICLE");
      assert.equal(calls[0]!.vehicle_application, "NOT_APPLIED", "destino (ii): o custo fica gravado sem tocar a ficha (M9)");
      assert.equal(calls[0]!.unit_cost, VEHICLE_COST);
      assert.equal(calls[0]!.currency, "BRL");
      assert.deepEqual(await reservationStatuses(w.tenantId), ["CONSUMED"], "a reserva é liquidada — o dinheiro não some");
      assert.equal(await usedCount(w.tenantId, w.userId), 1, "o uso do dia é mantido");
    } finally {
      await holder.$executeRawUnsafe(`DROP TRIGGER IF EXISTS external_vehicle_lookup_v3_block ON external_lookup_calls`);
      await holder.$executeRawUnsafe(`DROP FUNCTION IF EXISTS external_vehicle_lookup_v3_block()`);
    }
  });

  test("[V4] mesmo client_action_id em sequência: 409 antes do provedor; uso sobe 1 (A1.3)", async () => {
    const w = await world({ limit: 5 });
    const counters = { ownerCalls: 0, vehicleCalls: 0 };
    const { vehicle } = services(counters);
    const clientActionId = randomUUID();
    const primeira = await vehicle.lookupVehicle(actor(w.tenantId, w.userId), w.processId, clientActionId);
    assert.equal(primeira.status, "FOUND");
    await assert.rejects(
      () => vehicle.lookupVehicle(actor(w.tenantId, w.userId), w.processId, clientActionId),
      (error: unknown) => error instanceof ExternalLookupError && error.statusCode === 409 && error.reason === "duplicate_client_action_id");
    assert.equal(counters.vehicleCalls, 1, "a segunda requisição não alcança o provedor (M4)");
    assert.equal(await usedCount(w.tenantId, w.userId), 1, "o uso do dia sobe 1");
    assert.deepEqual(await reservationStatuses(w.tenantId), ["CONSUMED"], "a reserva abortada não deixa linha");
    assert.equal((await readCalls(w.tenantId)).length, 1);
  });

  test("[V5] mesmo client_action_id em corrida (barreira pg): provedor chamado exatamente 1 vez (A1.3)", async () => {
    const w = await world({ limit: 5 });
    const counters = { ownerCalls: 0, vehicleCalls: 0 };
    const { vehicle } = services(counters);
    const clientActionId = randomUUID();
    const release = await hold(`SELECT 1 FROM external_lookup_limits WHERE tenant_id=$1::uuid AND user_id=$2::uuid FOR UPDATE`, w.tenantId, w.userId);
    const outcomes = Array.from({ length: 3 }, () => captureSettled(vehicle.lookupVehicle(actor(w.tenantId, w.userId), w.processId, clientActionId)));
    await waitBlocked(3, Promise.all(outcomes), "[V5]");
    await release();
    const settled = await Promise.all(outcomes);
    const fulfilled = settled.filter((o) => o.status === "fulfilled");
    const duplicates = settled.filter((o) => o.status === "rejected" && o.reason instanceof ExternalLookupError && o.reason.statusCode === 409 && o.reason.reason === "duplicate_client_action_id");
    assert.equal(fulfilled.length, 1, "exatamente um vence a reserva");
    assert.equal(duplicates.length, 2, "os demais recebem 409 duplicate_client_action_id");
    assert.equal(counters.vehicleCalls, 1, "o provedor é chamado exatamente 1 vez (M16: sem o índice único seriam 3)");
    assert.equal(await usedCount(w.tenantId, w.userId), 1, "as tentativas repetidas não consomem cota");
    assert.deepEqual(await reservationStatuses(w.tenantId), ["CONSUMED"]);
  });

  test("[V6] conexão privilegiada: getVehicleContext e listVehicleCallsByProcess não cruzam organização (A1.11)", async () => {
    const orgA = await world({ limit: 5 });
    const orgB = await world({ limit: 5 });
    const counters = { ownerCalls: 0, vehicleCalls: 0 };
    const { vehicle } = services(counters);
    const resultA = await vehicle.lookupVehicle(actor(orgA.tenantId, orgA.userId), orgA.processId, randomUUID());
    assert.equal(resultA.status, "FOUND");
    // o repositório roda sob conexão privilegiada (superuser): sem o filtro explícito, o RLS não esconde
    assert.equal(await repository.getVehicleContext(orgB.tenantId, orgA.processId), undefined, "id de processo alheio não devolve contexto (M10) — o serviço responde 404");
    const cruzado = await repository.listVehicleCallsByProcess(orgB.tenantId, orgA.processId, { limit: 20 });
    assert.deepEqual(cruzado.items, [], "o histórico da organização B não devolve nada da organização A (M21)");
    const proprio = await repository.listVehicleCallsByProcess(orgA.tenantId, orgA.processId, { limit: 20 });
    assert.equal(proprio.items.length, 1, "controle: a organização A vê a própria linha");
    assert.equal(proprio.items[0]!.id, resultA.id);
    await assert.rejects(
      () => vehicle.lookupVehicle(actor(orgB.tenantId, orgB.userId), orgA.processId, randomUUID()),
      (error: unknown) => error instanceof ExternalLookupError && error.statusCode === 404, "id de processo alheio → 404 no serviço");
    assert.equal(counters.vehicleCalls, 1, "a tentativa alheia não chama o provedor");
  });

  test("[V7] RLS sob papel NOSUPERUSER NOBYPASSRLS: três organizações, cada uma só vê as próprias linhas (A1.11)", async () => {
    const orgs = [];
    for (let indice = 0; indice < 3; indice += 1) {
      const w = await world({ limit: 5 });
      const counters = { ownerCalls: 0, vehicleCalls: 0 };
      const { vehicle } = services(counters);
      await vehicle.lookupVehicle(actor(w.tenantId, w.userId), w.processId, randomUUID());
      orgs.push(w);
    }
    // papel de aplicação efêmero criado pelo arnês (NOSUPERUSER NOBYPASSRLS), nunca DDL de papel escrito à mão
    const source = new URL(connectionString!);
    source.pathname = `/${databaseName}`;
    role = await createEphemeralRole(app, source.toString());
    for (const w of orgs) {
      const visible = await withTenantRls(role.client, w.tenantId, async (tx: any) => {
        const calls = await tx.$queryRawUnsafe<Array<{ n: number }>>(`SELECT count(*)::int AS n FROM external_lookup_calls`);
        const reservations = await tx.$queryRawUnsafe<Array<{ n: number }>>(`SELECT count(*)::int AS n FROM external_lookup_reservations`);
        const limits = await tx.$queryRawUnsafe<Array<{ n: number }>>(`SELECT count(*)::int AS n FROM external_lookup_limits`);
        const usages = await tx.$queryRawUnsafe<Array<{ n: number }>>(`SELECT count(*)::int AS n FROM external_lookup_daily_usages`);
        const processes = await tx.$queryRawUnsafe<Array<{ n: number }>>(`SELECT count(*)::int AS n FROM impound_processes`);
        return { calls: calls[0]!.n, reservations: reservations[0]!.n, limits: limits[0]!.n, usages: usages[0]!.n, processes: processes[0]!.n };
      });
      assert.deepEqual(visible, { calls: 1, reservations: 1, limits: 1, usages: 1, processes: 1 }, "o papel sem privilégio só enxerga as linhas da organização do GUC");
    }
  });

  test("[V8] a linha privada guarda custo de veículo e moeda; nenhuma resposta, log ou evento expõe (A1.10)", async () => {
    const w = await world({ limit: 5 });
    const counters = { ownerCalls: 0, vehicleCalls: 0 };
    const { vehicle } = services(counters);
    const result = await vehicle.lookupVehicle(actor(w.tenantId, w.userId), w.processId, randomUUID());
    assert.equal(result.status, "FOUND");
    const [call] = await holder.$queryRawUnsafe<Array<{ unit_cost: string; currency: string }>>(
      `SELECT unit_cost::text, currency FROM external_lookup_calls WHERE tenant_id = $1::uuid`, w.tenantId);
    assert.equal(call!.unit_cost, VEHICLE_COST, "unit_cost = vehicleUnitCost da porta, nunca o de proprietário (M17)");
    assert.equal(call!.currency, "BRL");
    const historico = await vehicle.listProcessVehicleCalls(actor(w.tenantId, w.userId), w.processId, undefined, undefined);
    const resposta = JSON.stringify({ resultado: result, historico });
    // custos no formato DECIMAL(20,6) completo: impossível colidir com dígitos de timestamp ISO
    for (const proibido of [VEHICLE_COST, OWNER_COST, "BRL", "unitCost", "currency", "unit_cost"]) {
      assert.equal(resposta.includes(proibido), false, `custo/moeda nunca saem na resposta pública: ${proibido}`);
    }
    const events = await readEvents(w.processId);
    assert.equal(events.length, 1);
    const evento = JSON.stringify(events[0]);
    for (const proibido of [VEHICLE_COST, OWNER_COST, "BRL"]) {
      assert.equal(evento.includes(proibido), false, `custo/moeda nunca saem no evento da cadeia: ${proibido}`);
    }
  });

  test("[V9] histórico de proprietário filtra OWNER; o de veículo, VEHICLE (A1.13)", async () => {
    const w = await world({ limit: 5 });
    const counters = { ownerCalls: 0, vehicleCalls: 0 };
    const { vehicle, owner } = services(counters);
    await owner.lookupOwner(actor(w.tenantId, w.userId), w.processId);
    const veiculo = await vehicle.lookupVehicle(actor(w.tenantId, w.userId), w.processId, randomUUID());
    const dono = await repository.listCallsByProcess(w.tenantId, w.processId, { limit: 20 });
    assert.equal(dono.items.length, 1, "o histórico de proprietário lista SÓ a chamada de proprietário (M11)");
    assert.notEqual(dono.items[0]!.id, veiculo.id, "a chamada de veículo não aparece no histórico de proprietário");
    const veiculos = await repository.listVehicleCallsByProcess(w.tenantId, w.processId, { limit: 20 });
    assert.equal(veiculos.items.length, 1, "o histórico de veículo lista SÓ a chamada de veículo");
    assert.equal(veiculos.items[0]!.id, veiculo.id);
    const rows = await readCalls(w.tenantId);
    assert.deepEqual(rows.map((row) => row.lookup_kind).sort(), ["OWNER", "VEHICLE"], "as duas linhas coexistem na mesma tabela, separadas por lookup_kind");
  });

  test("[V10] consulta e correção manual concorrentes no mesmo processo: as duas terminam, cadeia contígua, sem 40P01 (A1.5)", async () => {
    const w = await world({ limit: 5 });
    const counters = { ownerCalls: 0, vehicleCalls: 0 };
    const { vehicle } = services(counters);
    // caminho de producao da correcao manual: UMA transacao (withTenantRls) - o FOR UPDATE
    // do processo vale ate o commit e serializa com a transacao da consulta (plano 3.4)
    const impound = new RlsPrismaImpoundRepository(app);
    const [consulta, correcao] = await Promise.all([
      captureSettled(vehicle.lookupVehicle(actor(w.tenantId, w.userId), w.processId, randomUUID())),
      captureSettled(impound.updateProcess({
        tenantId: w.tenantId,
        processId: w.processId,
        vehicleColor: "Azul Manual",
        updatedBy: w.userId,
        event: { type: "ADJUSTMENT", payload: { fields: ["vehicleColor"], reason: "metadata_corrected" }, occurredAt: NOW, actorId: w.userId },
      })),
    ]);
    assert.equal(consulta.status, "fulfilled", `a consulta termina sem deadlock: ${consulta.status === "rejected" ? String(consulta.reason) : ""}`);
    assert.equal(correcao.status, "fulfilled", `a correção manual termina sem deadlock: ${correcao.status === "rejected" ? String(correcao.reason) : ""}`);
    const process = await readProcess(w.tenantId, w.processId);
    assert.equal(process.vehicle_color, "Azul Manual", "o que o operador escreveu vence, antes ou depois da consulta");
    assert.equal(process.vehicle_brand, "Marca Externa", "a consulta preenche os demais campos vazios");
    assert.equal(process.custody_seq_head, 3, "2 eventos apensos (cabeça inicial 1 + 2)");
    const events = await readEvents(w.processId);
    assert.deepEqual(events.map((e) => e.seq), [2, 3], "cadeia contígua, sem buraco");
    assert.equal(events[0]!.prev_hash, GENESIS_HASH);
    assert.equal(events[1]!.prev_hash, events[0]!.hash, "cada evento encadeia no hash do anterior");
    assert.equal(process.custody_hash_head, events[1]!.hash, "a cabeça aponta para o último evento");
    assert.deepEqual(events.map((e) => (e.payload as Record<string, unknown>).reason).sort(), ["external_lookup_filled", "metadata_corrected"]);
  });

  test("[V11] consulta e mescla da identidade ligada, concorrentes: as duas terminam, sem 40P01; identidade não tocada pela consulta (A1.6)", async () => {
    const tenantId = await newTenant();
    const userId = await newUser(tenantId, 5);
    const profileId = await newProfile(tenantId);
    const yardId = await newYard(tenantId);
    const target = await newIdentity(tenantId, { confidence: "CONFIRMED" });
    const dup = await newIdentity(tenantId, { confidence: "CONFIRMED" });
    const processId = await newProcess(tenantId, profileId, { yardId, identityId: dup });
    const counters = { ownerCalls: 0, vehicleCalls: 0 };
    const { vehicle } = services(counters);

    // colunas de DADO da identidade (as que a consulta jamais escreve); as de mescla mudam pela própria mescla
    const dataColumns = "id, tenant_id, plate_raw, plate_key, chassis, renavam_key, brand, model, color, year, unidentified, unidentified_reason, created_by, created_at";
    async function identitySnapshot() {
      const rows = await holder.$queryRawUnsafe(`SELECT ${dataColumns} FROM third_party_vehicle_identities WHERE tenant_id = $1::uuid ORDER BY id`, tenantId);
      return JSON.parse(JSON.stringify(rows));
    }
    const antes = await identitySnapshot();

    // mescla com a ordem de travas do módulo de identidades: identidades PRIMEIRO, processo DEPOIS
    // (a consulta trava só o processo e nunca trava identidade — logo não há ciclo, §0.1 ACHADO 1)
    const merge = app.$transaction(async (tx: any) => {
      await tx.$queryRawUnsafe(`SELECT id FROM third_party_vehicle_identities WHERE tenant_id = $1::uuid AND id IN ($2::uuid, $3::uuid) ORDER BY id FOR UPDATE`, tenantId, target, dup);
      await tx.$executeRawUnsafe(`UPDATE third_party_vehicle_identities SET confidence = 'MERGED', canonical_identity_id = $2::uuid, updated_by = $3::uuid WHERE tenant_id = $1::uuid AND id = $4::uuid`, tenantId, target, userId, dup);
      await tx.$executeRawUnsafe(`INSERT INTO third_party_vehicle_identity_merge_events (tenant_id, target_identity_id, merged_identity_id, reason, actor_id, snapshot_before) VALUES ($1::uuid, $2::uuid, $3::uuid, 'duplicate', $4::uuid, '{"synthetic":"snapshot"}')`, tenantId, target, dup, userId);
      await tx.$executeRawUnsafe(`UPDATE impound_processes SET identity_id = $2::uuid WHERE tenant_id = $1::uuid AND id = $3::uuid`, tenantId, target, processId);
    }, { timeout: 60_000 });

    const [consulta, mescla] = await Promise.all([
      captureSettled(vehicle.lookupVehicle(actor(tenantId, userId), processId, randomUUID())),
      captureSettled(merge),
    ]);
    assert.equal(consulta.status, "fulfilled", `a consulta termina sem deadlock: ${consulta.status === "rejected" ? String(consulta.reason) : ""}`);
    assert.equal(mescla.status, "fulfilled", `a mescla termina sem deadlock: ${mescla.status === "rejected" ? String(mescla.reason) : ""}`);
    assert.deepEqual(await identitySnapshot(), antes, "a consulta não escreve nas colunas de dado da identidade (M12)");
    const [mesclada] = await holder.$queryRawUnsafe<Array<{ confidence: string; canonical_identity_id: string }>>(
      `SELECT confidence, canonical_identity_id::text FROM third_party_vehicle_identities WHERE id = $1::uuid`, dup);
    assert.equal(mesclada!.confidence, "MERGED", "a mescla em si aconteceu");
    assert.equal(mesclada!.canonical_identity_id, target);
    const [mergeEvent] = await holder.$queryRawUnsafe<Array<{ n: number }>>(
      `SELECT count(*)::int AS n FROM third_party_vehicle_identity_merge_events WHERE tenant_id = $1::uuid`, tenantId);
    assert.equal(mergeEvent!.n, 1);
    const process = await readProcess(tenantId, processId);
    assert.equal(process.identity_id, target, "o processo passa a apontar para a identidade canônica");
    assert.equal(process.vehicle_brand, "Marca Externa", "a ficha foi preenchida pela consulta");
    assert.equal(process.custody_seq_head, 2, "1 evento ADJUSTMENT da consulta; a mescla não apensa evento de custodia");
  });
}
