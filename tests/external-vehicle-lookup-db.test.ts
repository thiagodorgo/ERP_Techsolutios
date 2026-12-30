import "dotenv/config";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import path from "node:path";
import test, { before, after } from "node:test";
import { fileURLToPath } from "node:url";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { RlsUserAccessScopeRepository } from "../src/modules/core-saas/repositories/user-access-scope.repository.js";
import { PrismaExternalLookupRepository } from "../src/modules/parties/external-lookup/external-lookup-prisma.repository.js";
import { ExternalVehicleLookupService } from "../src/modules/parties/external-lookup/external-vehicle-lookup.service.js";
import { ExternalLookupError } from "../src/modules/parties/external-lookup/external-lookup.types.js";
import { RlsPrismaImpoundRepository } from "../src/modules/impound/impound-prisma.repository.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { assertApplicationNamePropagated, buildApplicationName, countBlockedStatements, withApplicationName } from "./helpers/pg-barrier.js";

const connectionString = process.env.DATABASE_URL;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const APPLICATION_NAME = buildApplicationName("vehicle-lookup");
const providerResult = { status: "FOUND" as const, vehicle: { brand: "Marca Externa", model: "Modelo Externo", color: "Azul", year: 2020, chassis: "9BWZZZ377VT004251", renavam: "12345678901" }, restrictions: [{ code: "JUDICIAL_HOLD" }], observedAt: new Date("2026-12-07T00:00:00Z") };
if (!connectionString) {
  test("B-LEG-M01-13a1 exige DATABASE_URL para testes de banco", { skip: "DATABASE_URL ausente" });
} else {
  let admin: any, db: any, repository: PrismaExternalLookupRepository, databaseName: string | undefined;
  let role: EphemeralRole | undefined;
  before(async () => {
    admin = createPrismaClient(connectionString);
    const source = new URL(connectionString); const base = decodeURIComponent(source.pathname.slice(1)) || "postgres";
    databaseName = `${base}_vehicle_${randomUUID().replaceAll("-", "").slice(0, 8)}`.slice(0, 63);
    assert.match(databaseName, /^[a-z0-9_]+$/);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${databaseName}" TEMPLATE template0`);
    source.pathname = `/${databaseName}`;
    const cli = createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js");
    execFileSync(process.execPath, [cli, "migrate", "deploy"], { cwd: ROOT, env: { ...process.env, DATABASE_URL: source.toString() }, stdio: "pipe", timeout: 900_000 });
    db = createPrismaClient(withApplicationName(source.toString(), APPLICATION_NAME));
    await assertApplicationNamePropagated(db, APPLICATION_NAME);
    repository = new PrismaExternalLookupRepository(db);
  });
  after(async () => {
    await role?.drop(); await db?.$disconnect();
    if (admin && databaseName) await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    await admin?.$disconnect();
  });
  async function fixture(unidentified = false) {
    const slug = `vehicle-${randomUUID().slice(0, 8)}`;
    const [tenant] = await db.$queryRawUnsafe<Array<{ id: string }>>(`INSERT INTO tenants (name,slug) VALUES ($1,$1) RETURNING id::text`, slug);
    const tenantId = tenant!.id;
    const [user] = await db.$queryRawUnsafe<Array<{ id: string }>>(`INSERT INTO users (tenant_id,name,email,status) VALUES ($1::uuid,$2,$3,'ACTIVE') RETURNING id::text`, tenantId, "Operador Sintético", `${slug}@example.invalid`);
    const userId = user!.id;
    const [profile] = await db.$queryRawUnsafe<Array<{ id: string }>>(`INSERT INTO jurisdiction_profiles (tenant_id,name,scope) VALUES ($1::uuid,'Perfil Sintético','PUBLIC_AGREEMENT') RETURNING id::text`, tenantId);
    const [process] = await db.$queryRawUnsafe<Array<{ id: string }>>(`INSERT INTO impound_processes (tenant_id,profile_id,vehicle_plate,origin_authority,vehicle_unidentified,unidentified_reason,status,entered_at,custody_seq_head,custody_hash_head) VALUES ($1::uuid,$2::uuid,'ABC1D23','Autoridade Sintética',$3,$4,'ACTIVE_CUSTODY',now(),1,$5) RETURNING id::text`, tenantId, profile!.id, unidentified, unidentified ? "Identificação pendente" : null, "b".repeat(64));
    const processId = process!.id;
    await repository.setDailyLimit(tenantId, userId, 10, userId);
    const actor = { tenantId, userId, roles: ["operator"] as const, permissions: ["parties:external_lookup"] as const };
    const provider = { ready: true, source: "synthetic", unitCost: "1.000000", vehicleUnitCost: "2.000000", currency: "BRL", lookupOwnerByPlate: async () => ({ status: "NOT_FOUND" as const, opaqueResult: {} }), lookupVehicleByPlate: async () => providerResult };
    const scopes = { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] };
    const service = new ExternalVehicleLookupService(repository, provider, scopes);
    return { tenantId, userId, processId, actor, service, provider, scopes };
  }
  const lookup = (f: Awaited<ReturnType<typeof fixture>>, actionId = randomUUID()) => f.service.lookupVehicle(f.actor, f.processId, actionId);
  async function rows<T>(sql: string, ...params: unknown[]): Promise<T[]> { return db.$queryRawUnsafe<T[]>(sql, ...params); }

  test("[V1] FOUND preenche vazios, apensa ADJUSTMENT e atualiza ator", async () => {
    const f = await fixture();
    await db.$executeRawUnsafe(`UPDATE impound_processes SET vehicle_brand='Marca Manual' WHERE id=$1::uuid`, f.processId);
    const result = await lookup(f);
    assert.equal(result.status, "FOUND"); assert.equal(result.vehicleApplication, "FILLED");
    assert.equal(result.unitCost, "2.000000");
    assert.equal(result.currency, "BRL");
    const history = await f.service.listVehicleCalls(f.actor, f.processId, 1, undefined);
    assert.equal(history.items.length, 1);
    const [entry] = history.items;
    assert.equal(entry!.id, result.id);
    assert.equal(entry!.unitCost, "2.000000");
    assert.equal(entry!.currency, "BRL");
    assert.equal(entry!.source, "synthetic");
    assert.deepEqual(entry!.observedAt, providerResult.observedAt);
    assert.deepEqual(entry!.restrictions, providerResult.restrictions);
    const [process] = await rows<{ vehicle_brand: string; vehicle_model: string; updated_by: string; status: string }>(`SELECT vehicle_brand,vehicle_model,updated_by::text,status FROM impound_processes WHERE id=$1::uuid`, f.processId);
    assert.equal(process!.vehicle_brand, "Marca Manual"); assert.equal(process!.vehicle_model, "Modelo Externo"); assert.equal(process!.updated_by, f.userId);
    assert.equal(process!.status, "ACTIVE_CUSTODY");
    const events = await rows<{ type: string; payload: object }>(`SELECT type,payload FROM custody_events WHERE process_id=$1::uuid ORDER BY seq`, f.processId);
    assert.equal(events.at(-1)?.type, "ADJUSTMENT");
    assert.equal(JSON.stringify(events.at(-1)?.payload).includes("Marca Externa"), false);
  });

  test("[V2] consulta não altera identidades ou eventos de mescla", async () => {
    const f = await fixture();
    const [canonical] = await rows<{ id: string }>(`INSERT INTO third_party_vehicle_identities(tenant_id,plate_raw,plate_key,brand,confidence,updated_by) VALUES ($1::uuid,'ABC1D23','ABC1D23','Marca canônica','CONFIRMED',$2::uuid) RETURNING id::text`, f.tenantId, f.userId);
    const [merged] = await rows<{ id: string }>(`INSERT INTO third_party_vehicle_identities(tenant_id,plate_raw,plate_key,brand,confidence,canonical_identity_id,updated_by) VALUES ($1::uuid,'XYZ9A88','XYZ9A88','Marca mesclada','MERGED',$3::uuid,$2::uuid) RETURNING id::text`, f.tenantId, f.userId, canonical!.id);
    await db.$executeRawUnsafe(`UPDATE impound_processes SET identity_id=$1::uuid WHERE id=$2::uuid`, merged!.id, f.processId);
    await db.$executeRawUnsafe(`INSERT INTO third_party_vehicle_identity_merge_events(tenant_id,target_identity_id,merged_identity_id,reason,actor_id,snapshot_before) VALUES ($1::uuid,$2::uuid,$3::uuid,'Teste sintético',$4::uuid,'{}'::jsonb)`, f.tenantId, canonical!.id, merged!.id, f.userId);
    const active = await fixture();
    const [activeIdentity] = await rows<{ id: string }>(`INSERT INTO third_party_vehicle_identities(tenant_id,plate_raw,plate_key,confidence) VALUES ($1::uuid,'ABC1D23','ABC1D23','CONFIRMED') RETURNING id::text`, active.tenantId);
    await db.$executeRawUnsafe(`UPDATE impound_processes SET identity_id=$1::uuid WHERE id=$2::uuid`, activeIdentity!.id, active.processId);
    const before = await rows<object>(`SELECT * FROM third_party_vehicle_identities WHERE tenant_id IN ($1::uuid,$2::uuid) ORDER BY id`, f.tenantId, active.tenantId);
    const beforeEvents = await rows<object>(`SELECT * FROM third_party_vehicle_identity_merge_events WHERE tenant_id=$1::uuid ORDER BY id`, f.tenantId);
    await lookup(f);
    await lookup(active);
    assert.deepEqual(await rows<object>(`SELECT * FROM third_party_vehicle_identities WHERE tenant_id IN ($1::uuid,$2::uuid) ORDER BY id`, f.tenantId, active.tenantId), before);
    assert.deepEqual(await rows<object>(`SELECT * FROM third_party_vehicle_identity_merge_events WHERE tenant_id=$1::uuid ORDER BY id`, f.tenantId), beforeEvents);
  });

  test("[V2 sem identidade] consulta preenche a ficha sem criar nem vincular identidade veicular", async () => {
    const f = await fixture();
    const before = await rows<{ identity_id: string | null }>(
      `SELECT identity_id FROM impound_processes WHERE id=$1::uuid`, f.processId,
    );
    assert.deepEqual(before, [{ identity_id: null }]);

    const result = await lookup(f);

    assert.equal(result.vehicleApplication, "FILLED");
    const after = await rows<{ identity_id: string | null; vehicle_model: string }>(
      `SELECT identity_id, vehicle_model FROM impound_processes WHERE id=$1::uuid`, f.processId,
    );
    assert.deepEqual(after, [{ identity_id: null, vehicle_model: providerResult.vehicle.model }]);
    assert.deepEqual(await rows<object>(
      `SELECT id FROM third_party_vehicle_identities WHERE tenant_id=$1::uuid`, f.tenantId,
    ), []);
    assert.deepEqual(await rows<object>(
      `SELECT id FROM third_party_vehicle_identity_merge_events WHERE tenant_id=$1::uuid`, f.tenantId,
    ), []);
  });

  test("[V1 alcance] histórico usa o alcance efetivo do administrador persistido", async () => {
    const f = await fixture();
    const result = await lookup(f);
    const slug = `historico-${randomUUID()}`;
    const person = await db.user.create({ data: { tenant_id: f.tenantId, name: "Administrador sintético", email: `${slug}@example.invalid`, status: "ACTIVE" } });
    const role = await db.role.create({ data: { tenant_id: f.tenantId, key: "tenant_admin", name: "Administrador sintético", scope: "tenant" } });
    await db.userRoleAssignment.create({ data: { tenant_id: f.tenantId, user_id: person.id, role_id: role.id } });

    const service = new ExternalVehicleLookupService(repository, f.provider, new RlsUserAccessScopeRepository(db));
    const history = await service.listVehicleCalls({ ...f.actor, userId: person.id }, f.processId, 1, undefined);
    assert.deepEqual(history.items.map(({ id }) => id), [result.id]);
  });

  test("[V3] erro na escrita deixa ficha intacta, preserva custo e responde erro", async () => {
    const f = await fixture();
    await db.$executeRawUnsafe(`CREATE FUNCTION block_vehicle_filled() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.lookup_kind='VEHICLE' AND NEW.vehicle_application='FILLED' THEN RAISE EXCEPTION 'blocked fixture'; END IF; RETURN NEW; END $$`);
    await db.$executeRawUnsafe(`CREATE TRIGGER block_vehicle_filled_trigger BEFORE INSERT ON external_lookup_calls FOR EACH ROW EXECUTE FUNCTION block_vehicle_filled()`);
    try {
      await assert.rejects(() => lookup(f));
      const [process] = await rows<{ vehicle_brand: string | null }>(`SELECT vehicle_brand FROM impound_processes WHERE id=$1::uuid`, f.processId);
      assert.equal(process!.vehicle_brand, null);
      const calls = await rows<{ vehicle_application: string; unit_cost: string }>(`SELECT vehicle_application,unit_cost::text FROM external_lookup_calls WHERE process_id=$1::uuid`, f.processId);
      assert.equal(calls.length, 1); assert.equal(calls[0]!.vehicle_application, "NOT_APPLIED"); assert.equal(calls[0]!.unit_cost, "2.000000");
      const reservations = await rows<{ status: string }>(`SELECT status FROM external_lookup_reservations WHERE process_id=$1::uuid`, f.processId);
      assert.equal(reservations[0]!.status, "CONSUMED");
    } finally {
      await db.$executeRawUnsafe(`DROP TRIGGER block_vehicle_filled_trigger ON external_lookup_calls`);
      await db.$executeRawUnsafe(`DROP FUNCTION block_vehicle_filled()`);
    }
  });

  test("[V4] ação repetida em sequência é recusada antes do provedor", async () => {
    const f = await fixture(); let calls = 0;
    const service = new ExternalVehicleLookupService(repository, { ...f.provider, lookupVehicleByPlate: async () => { calls++; return { status: "NOT_FOUND" as const }; } }, f.scopes);
    const id = randomUUID(); await service.lookupVehicle(f.actor, f.processId, id);
    await assert.rejects(() => service.lookupVehicle(f.actor, f.processId, id), (error: unknown) => error instanceof ExternalLookupError && error.statusCode === 409 && error.reason === "duplicate_client_action_id");
    assert.equal(calls, 1);
  });

  test("[V5] ação repetida em corrida chama provedor uma vez", async () => {
    const f = await fixture(); let calls = 0;
    const service = new ExternalVehicleLookupService(repository, { ...f.provider, lookupVehicleByPlate: async () => { calls++; return { status: "NOT_FOUND" as const }; } }, f.scopes);
    const id = randomUUID();
    let release!: () => void; const released = new Promise<void>((resolve) => { release = resolve; });
    let markHeld!: () => void; const held = new Promise<void>((resolve) => { markHeld = resolve; });
    // Segura a linha do limite diário: as duas consultas chegam à reserva e esperam a mesma trava.
    const holder = db.$transaction(async (tx: any) => {
      await tx.$queryRaw`SELECT daily_limit FROM external_lookup_limits WHERE tenant_id=${f.tenantId}::uuid AND user_id=${f.userId}::uuid FOR UPDATE`;
      markHeld();
      await released;
    }, { timeout: 30_000 });
    let race: Promise<PromiseSettledResult<unknown>[]> | undefined;
    try {
      await Promise.race([held, holder]);
      race = Promise.allSettled([service.lookupVehicle(f.actor, f.processId, id), service.lookupVehicle(f.actor, f.processId, id)]);
      const deadline = Date.now() + 15_000; let waiting = 0;
      while (waiting < 2 && Date.now() < deadline) {
        waiting = await countBlockedStatements(db, { fragment: "FROM external_lookup_limits", applicationName: APPLICATION_NAME });
        if (waiting < 2) await new Promise((resolve) => setTimeout(resolve, 25));
      }
      assert.equal(waiting, 2, "as duas consultas têm de esperar a mesma trava ao mesmo tempo");
      assert.equal(calls, 0, "o provedor pago não é chamado antes da reserva");
    } finally {
      release(); await holder; await race;
    }
    const outcomes = await race!;
    assert.deepEqual(outcomes.map((o) => o.status).sort(), ["fulfilled", "rejected"]);
    const refused = outcomes.find((o): o is PromiseRejectedResult => o.status === "rejected")!.reason;
    assert.ok(refused instanceof ExternalLookupError); assert.equal(refused.statusCode, 409); assert.equal(refused.reason, "duplicate_client_action_id");
    assert.equal(calls, 1);
    const [usage] = await rows<{ used: number }>(`SELECT sum(used_count)::int AS used FROM external_lookup_daily_usages WHERE tenant_id=$1::uuid AND user_id=$2::uuid`, f.tenantId, f.userId);
    assert.equal(usage!.used, 1);
    const charged = await rows<{ id: string }>(`SELECT id::text FROM external_lookup_calls WHERE process_id=$1::uuid`, f.processId);
    assert.equal(charged.length, 1);
  });

  test("[V6] filtro explícito impede leitura cruzada sob conexão privilegiada", async () => {
    const a = await fixture(), b = await fixture(); await lookup(b);
    assert.equal(await repository.getVehicleContext(a.tenantId, b.processId), undefined);
    assert.equal((await repository.listVehicleCallsByProcess(a.tenantId, b.processId, { limit: 20 })).items.length, 0);
  });

  test("[V7] RLS sob papel sem privilégio mostra só a organização ativa", async () => {
    const a = await fixture(), b = await fixture(), c = await fixture();
    await lookup(a); await lookup(b); await lookup(c);
    const source = new URL(connectionString); source.pathname = `/${databaseName}`;
    role = await createEphemeralRole(db, source.toString());
    for (const current of [a, b, c]) {
      const visible = await withTenantRls(role.client, current.tenantId, async (tx: any) =>
        tx.$queryRawUnsafe<Array<{ tenant_id: string }>>(`SELECT tenant_id::text FROM external_lookup_calls`));
      assert.ok(visible.length >= 1, "cada organização tem ao menos uma consulta própria");
      assert.ok(
        visible.every((row) => row.tenant_id === current.tenantId),
        "cada uma das três organizações vê somente as próprias linhas",
      );
    }
  });

  test("[13r] a consulta grava a restrição uma vez, com trilha, sem mudar a situação nem alcançar outra organização", async () => {
    const f = await fixture(), other = await fixture();
    const answer = { ...providerResult, restrictions: [{ code: "outrasRestricoes1", description: "RENAJUD - Nome Sintético" }, { code: "outrasRestricoes2", description: "Texto novo" }] };
    const source = new URL(connectionString); source.pathname = `/${databaseName}`;
    const limited = await createEphemeralRole(db, source.toString());
    try {
      const service = new ExternalVehicleLookupService(new PrismaExternalLookupRepository(limited.client), { ...f.provider, lookupVehicleByPlate: async () => answer }, f.scopes);
      const saved = () => rows<{ type: string; origin: string; reason: string; valid_from: Date; valid_to: Date | null; created_by: string }>(
        `SELECT type,origin,reason,valid_from,valid_to,created_by::text FROM process_legal_restrictions WHERE tenant_id=$1::uuid AND process_id=$2::uuid ORDER BY type`, f.tenantId, f.processId);
      const common = { origin: "EXTERNAL_LOOKUP", valid_from: providerResult.observedAt, valid_to: null, created_by: f.userId };
      const expected = [
        { type: "BLOCK", reason: "Informado pela consulta externa: restrição a conferir.", ...common },
        { type: "RENAJUD", reason: "Informado pela consulta externa: Renajud.", ...common },
      ];
      await service.lookupVehicle(f.actor, f.processId, randomUUID());
      assert.deepEqual(await saved(), expected);
      await service.lookupVehicle(f.actor, f.processId, randomUUID());
      assert.deepEqual(await saved(), expected, "repetir a consulta não duplica");
      const audits = await rows<{ metadata: object }>(`SELECT metadata FROM audit_logs WHERE tenant_id=$1::uuid AND action='impound.legal_restriction.created' ORDER BY metadata->>'type'`, f.tenantId);
      assert.deepEqual(audits.map(({ metadata }) => metadata), [{ type: "BLOCK", origin: "EXTERNAL_LOOKUP" }, { type: "RENAJUD", origin: "EXTERNAL_LOOKUP" }]);
      assert.deepEqual(await rows(`SELECT status FROM impound_processes WHERE id=$1::uuid`, f.processId), [{ status: "ACTIVE_CUSTODY" }]);
      assert.deepEqual(await rows(`SELECT id FROM process_legal_restrictions WHERE tenant_id=$1::uuid`, other.tenantId), []);
    } finally {
      await limited.drop();
    }
  });

  test("[V8] linha privada guarda o custo e a moeda da consulta veicular", async () => {
    const f = await fixture(); const result = await lookup(f);
    const [call] = await rows<{ unit_cost: string; currency: string }>(`SELECT unit_cost::text,currency FROM external_lookup_calls WHERE id=$1::uuid`, result.id);
    assert.equal(call!.unit_cost, "2.000000"); assert.equal(call!.currency, "BRL");
    assert.equal(result.unitCost, call!.unit_cost);
    assert.equal(result.currency, call!.currency);
  });

  test("[V9] histórico de proprietário exclui veículo e vice versa", async () => {
    const f = await fixture(); await lookup(f);
    assert.equal((await repository.listCallsByProcess(f.tenantId, f.processId, { limit: 20 })).items.length, 0);
    assert.equal((await repository.listVehicleCallsByProcess(f.tenantId, f.processId, { limit: 20 })).items.length, 1);
  });

  test("[V10] consulta e correção manual concorrentes mantêm cadeia contígua", async () => {
    const f = await fixture();
    const manual = new RlsPrismaImpoundRepository(db);
    await Promise.all([
      lookup(f),
      manual.updateProcess({ tenantId: f.tenantId, processId: f.processId, vehicleColor: "Cor manual", updatedBy: f.userId,
        event: { type: "ADJUSTMENT", payload: { fields: ["vehicleColor"], reason: "manual" }, actorId: f.userId, occurredAt: new Date() } }),
    ]);
    const events = await rows<{ seq: number }>(`SELECT seq FROM custody_events WHERE process_id=$1::uuid ORDER BY seq`, f.processId);
    assert.equal(events.length, 2);
    assert.deepEqual(events.map((event) => event.seq), events.map((_, index) => events[0]!.seq + index));
  });

  test("[V11] consulta e transação de mescla concorrentes terminam sem tocar identidade pela consulta", async () => {
    const f = await fixture();
    const [target] = await rows<{ id: string }>(`INSERT INTO third_party_vehicle_identities(tenant_id,plate_raw,plate_key,brand,confidence) VALUES ($1::uuid,'AAA1A11','AAA1A11','Marca alvo','CONFIRMED') RETURNING id::text`, f.tenantId);
    const [source] = await rows<{ id: string }>(`INSERT INTO third_party_vehicle_identities(tenant_id,plate_raw,plate_key,brand,confidence) VALUES ($1::uuid,'ABC1D23','ABC1D23','Marca origem','CONFIRMED') RETURNING id::text`, f.tenantId);
    await db.$executeRawUnsafe(`UPDATE impound_processes SET identity_id=$1::uuid WHERE id=$2::uuid`, source!.id, f.processId);
    await Promise.all([
      lookup(f),
      db.$transaction(async (tx: any) => {
        await tx.$queryRawUnsafe(`SELECT id FROM third_party_vehicle_identities WHERE tenant_id=$1::uuid AND id IN ($2::uuid,$3::uuid) ORDER BY id FOR UPDATE`, f.tenantId, source!.id, target!.id);
        await tx.$executeRawUnsafe(`UPDATE third_party_vehicle_identities SET confidence='MERGED',canonical_identity_id=$1::uuid WHERE tenant_id=$2::uuid AND id=$3::uuid`, target!.id, f.tenantId, source!.id);
        await tx.$executeRawUnsafe(`UPDATE impound_processes SET identity_id=$1::uuid WHERE tenant_id=$2::uuid AND id=$3::uuid`, target!.id, f.tenantId, f.processId);
      }),
    ]);
    const [identity] = await rows<{ brand: string; confidence: string; canonical_identity_id: string }>(`SELECT brand,confidence,canonical_identity_id::text FROM third_party_vehicle_identities WHERE id=$1::uuid`, source!.id);
    assert.deepEqual(identity, { brand: "Marca origem", confidence: "MERGED", canonical_identity_id: target!.id });
    const [process] = await rows<{ identity_id: string }>(`SELECT identity_id::text FROM impound_processes WHERE id=$1::uuid`, f.processId);
    assert.equal(process!.identity_id, target!.id);
  });
}
