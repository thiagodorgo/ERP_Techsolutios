import "dotenv/config";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import path from "node:path";
import test, { after, before } from "node:test";
import { fileURLToPath } from "node:url";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { PrismaExternalLookupRepository } from "../src/modules/parties/external-lookup/external-lookup-prisma.repository.js";
import { ExternalLookupService } from "../src/modules/parties/external-lookup/external-lookup.service.js";
import { ExternalLookupReservationSettledError } from "../src/modules/parties/external-lookup/external-lookup.types.js";
import type { ExternalOwner, RecordLookupInput, VehicleRegistryLookupResult, VehicleRegistryProvider } from "../src/modules/parties/external-lookup/external-lookup.types.js";
import { PrismaPartyRepository } from "../src/modules/parties/party-prisma.repository.js";
import { PrismaProcessPartyRoleRepository } from "../src/modules/parties/process-party-prisma.repository.js";
import { toProcessPartyDto } from "../src/modules/parties/process-party.dto.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

// -----------------------------------------------------------------------------------------------
// B-LEG-M08-10C · §6.2 do plano (com as Emendas 1 e 2) — leituras e durabilidade no Postgres, com o
// PrismaExternalLookupRepository REAL num banco próprio (CREATE DATABASE + prisma migrate deploy; molde de
// tests/external-lookup-prisma-repository-db.test.ts):
//   [L-R1] isolamento sob conexão privilegiada (o filtro explícito; M9, M10) · [L-R2] sob papel efêmero
//   NOSUPERUSER/NOBYPASSRLS · [L-R3] dia de SP (A3) · [L-R3b] virada de mês/ano/fevereiro (A3′; M27) ·
//   [L-R4] application nas 6 situações com o recordResult real (M20) · [L-R5] paginação com instantes iguais ·
//   [P-1] o leitor do #708 lê o retrato (M17) · [P-2] documento pontuado e inválido (M15) · [P-3] CEP/UF (M16) ·
//   [P-5] nenhuma resposta dentro do tipo derruba por CHECK · [P-4] A15 · [P-4b] commit incerto (M22) ·
//   [P-4c] as duas escritas falham (M25, M26, M29) · [P-4e] a reserva existe quando o provedor é chamado (M28).
// Dados só sintéticos; relógio sempre injetado; provedor só dublê.
// -----------------------------------------------------------------------------------------------

const connectionString = process.env.DATABASE_URL;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function syntheticCpf(base9: string): string {
  const digits = base9.split("").map(Number);
  for (const length of [9, 10]) {
    const rest = (digits.slice(0, length).reduce((total, digit, index) => total + digit * (length + 1 - index), 0) * 10) % 11;
    digits.push(rest === 10 ? 0 : rest);
  }
  return digits.join("");
}
const CPF_X = syntheticCpf("900000021");
const CPF_Y = syntheticCpf("900000022");
const CPF_Z = syntheticCpf("900000023");
const pontuado = (cpf: string) => `${cpf.slice(0, 3)}.${cpf.slice(3, 6)}.${cpf.slice(6, 9)}-${cpf.slice(9)}`;
const OWNER_NAME = "Pessoa Sintética Externa";
const PHONE = "00000000009";
const EMAIL = "pessoa.externa@example.invalid";
const organizationWide = { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] };

function owner(documentKey?: string, extra: Partial<ExternalOwner> = {}): ExternalOwner {
  return { displayName: OWNER_NAME, documentType: documentKey ? "CPF" : "NONE", ...(documentKey ? { documentKey } : {}), address: { street: "Via Sintética", city: "Cidade Sintética", state: "sp", postalCode: "01001-000" }, phone: PHONE, email: EMAIL, ...extra };
}
const found = (o: ExternalOwner): VehicleRegistryLookupResult => ({ status: "FOUND", owner: o, opaqueResult: { privateField: "valor-privado-sintetico" } });
function provider(queue: Array<VehicleRegistryLookupResult | Error>, hook?: () => Promise<void>): VehicleRegistryProvider {
  return {
    ready: true, source: "dublê", unitCost: "1.250000", currency: "BRL",
    async lookupOwnerByPlate() {
      await hook?.();
      const next = queue.shift() ?? { status: "NOT_FOUND", opaqueResult: {} };
      if (next instanceof Error) throw next;
      return next;
    },
  };
}

if (!connectionString) {
  test("B-LEG-M08-10C §6.2 · leituras e durabilidade no Postgres exigem DATABASE_URL", { skip: "Executado no backend-postgres do CI." });
} else {
  let admin: any;
  let db: any;
  let repository: PrismaExternalLookupRepository;
  let databaseName: string | undefined;
  let role: EphemeralRole | undefined;

  before(async () => {
    admin = createPrismaClient(connectionString);
    const source = new URL(connectionString);
    const base = decodeURIComponent(source.pathname.replace(/^\//, "")) || "postgres";
    databaseName = `${base}_ext_reads_${randomUUID().replaceAll("-", "").slice(0, 8)}`.slice(0, 63);
    assert.match(databaseName, /^[a-z0-9_]+$/);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${databaseName}" TEMPLATE template0`);
    const target = new URL(connectionString);
    target.pathname = `/${databaseName}`;
    const prismaCli = createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js");
    execFileSync(process.execPath, [prismaCli, "migrate", "deploy"], { cwd: ROOT, env: { ...process.env, DATABASE_URL: target.toString() }, stdio: "pipe", timeout: 900_000 });
    db = createPrismaClient(target.toString());
    repository = new PrismaExternalLookupRepository(db);
  });

  after(async () => {
    await role?.drop();
    await db?.$disconnect();
    if (admin && databaseName) await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    await admin?.$disconnect();
  });

  async function world(limit = 5) {
    const slug = `ext-reads-${randomUUID().replaceAll("-", "").slice(0, 8)}`;
    const [tenant] = await db.$queryRawUnsafe(`INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id::text`, slug);
    const tenantId = tenant.id as string;
    const [user] = await db.$queryRawUnsafe(`INSERT INTO users (tenant_id, name, email, status) VALUES ($1::uuid, 'Operador Sintético', $2, 'ACTIVE') RETURNING id::text`, tenantId, `u-${randomUUID().slice(0, 8)}@example.invalid`);
    const userId = user.id as string;
    const [profile] = await db.$queryRawUnsafe(`INSERT INTO jurisdiction_profiles (tenant_id, name, scope) VALUES ($1::uuid, 'Perfil Sintético', 'PUBLIC_AGREEMENT') RETURNING id::text`, tenantId);
    const newProcess = async () => {
      const [row] = await db.$queryRawUnsafe(
        `INSERT INTO impound_processes (tenant_id, profile_id, yard_id, vehicle_plate, origin_authority, vehicle_unidentified, unidentified_reason, status, entered_at, custody_seq_head, custody_hash_head)
         VALUES ($1::uuid, $2::uuid, NULL, 'TST1A23', 'Autoridade Sintética', true, 'Placa legível', 'ACTIVE_CUSTODY', now(), 1, $3) RETURNING id::text`, tenantId, profile.id, "b".repeat(64));
      return row.id as string;
    };
    const processId = await newProcess();
    await db.$executeRawUnsafe(`INSERT INTO external_lookup_limits (tenant_id, user_id, daily_limit) VALUES ($1::uuid, $2::uuid, $3)`, tenantId, userId, limit);
    const actor = { tenantId, userId, roles: ["operator"], permissions: ["parties:external_lookup"] };
    return { tenantId, userId, processId, newProcess, actor };
  }
  async function newParty(tenantId: string, documentKey: string | null) {
    const [row] = await db.$queryRawUnsafe(
      `INSERT INTO parties (tenant_id, kind, display_name, document_type, document_key, identity_confidence)
       VALUES ($1::uuid, 'PERSON', 'Pessoa Cadastrada', CASE WHEN $2::text IS NULL THEN 'NONE' ELSE 'CPF' END, $2::text, CASE WHEN $2::text IS NULL THEN 'PROVISIONAL' ELSE 'CONFIRMED' END) RETURNING id::text`, tenantId, documentKey);
    return row.id as string;
  }
  async function linkOwner(tenantId: string, processId: string, partyId: string) {
    await db.$executeRawUnsafe(`INSERT INTO process_party_roles (tenant_id, process_id, party_id, role, source, snapshot) VALUES ($1::uuid, $2::uuid, $3::uuid, 'OWNER', 'operator', '{}'::jsonb)`, tenantId, processId, partyId);
  }
  async function counts(tenantId: string) {
    const [row] = await db.$queryRawUnsafe(
      `SELECT (SELECT count(*) FROM parties WHERE tenant_id=$1::uuid)::int AS parties, (SELECT count(*) FROM party_contacts WHERE tenant_id=$1::uuid)::int AS contacts,
              (SELECT count(*) FROM process_party_roles WHERE tenant_id=$1::uuid)::int AS roles, (SELECT count(*) FROM external_lookup_calls WHERE tenant_id=$1::uuid)::int AS calls,
              (SELECT coalesce(sum(used_count),0) FROM external_lookup_daily_usages WHERE tenant_id=$1::uuid)::int AS used`, tenantId);
    return row as { parties: number; contacts: number; roles: number; calls: number; used: number };
  }
  async function reservations(tenantId: string) {
    return db.$queryRawUnsafe(`SELECT id::text, status, process_id::text AS "processId", user_id::text AS "userId" FROM external_lookup_reservations WHERE tenant_id=$1::uuid ORDER BY created_at`, tenantId) as Promise<Array<{ id: string; status: string; processId: string | null; userId: string }>>;
  }
  const at = (iso: string) => () => new Date(iso);

  test("[L-R1] A7 sob conexão privilegiada: L1, L2 e L3 só devolvem a organização do ator (filtro explícito; M9, M10)", async () => {
    const a = await world();
    const b = await world();
    for (const w of [a, b]) await new ExternalLookupService(repository, provider([found(owner(CPF_X))]), organizationWide, at("2026-12-04T15:00:00.000Z")).lookupOwner(w.actor, w.processId);
    const now = new Date("2026-12-04T15:00:00.000Z");
    const foreign = await repository.getQuotaState(a.tenantId, b.userId, now);
    assert.deepEqual([foreign.dailyLimit, foreign.usedToday, foreign.unsettledToday], [null, 0, 0], "L1 de A não enxerga o teto nem o uso de B");
    const limits = await repository.listLimits(a.tenantId, now, { limit: 50 });
    assert.deepEqual(limits.items.map((item) => item.userId), [a.userId], "L3 de A só lista A");
    assert.deepEqual((await repository.listCallsByProcess(a.tenantId, b.processId, { limit: 20 })).items, [], "L2 de A não lê chamada de processo de B");
    assert.equal((await repository.listCallsByProcess(a.tenantId, a.processId, { limit: 20 })).items.length, 1);
  });

  test("[L-R2] A7 sob papel efêmero NOSUPERUSER/NOBYPASSRLS: as 3 leituras só da organização do GUC", async () => {
    const a = await world();
    const b = await world();
    for (const w of [a, b]) await new ExternalLookupService(repository, provider([found(owner(CPF_X))]), organizationWide, at("2026-12-04T15:00:00.000Z")).lookupOwner(w.actor, w.processId);
    const source = new URL(connectionString!);
    source.pathname = `/${databaseName}`;
    role = role ?? await createEphemeralRole(db, source.toString());
    const limited = new PrismaExternalLookupRepository(role.client as any);
    const now = new Date("2026-12-04T15:00:00.000Z");
    assert.equal((await limited.getQuotaState(a.tenantId, a.userId, now)).usedToday, 1);
    assert.equal((await limited.getQuotaState(a.tenantId, b.userId, now)).dailyLimit, null);
    assert.deepEqual((await limited.listLimits(a.tenantId, now, { limit: 50 })).items.map((item) => item.userId), [a.userId]);
    assert.deepEqual((await limited.listCallsByProcess(a.tenantId, b.processId, { limit: 20 })).items, []);
    assert.equal((await limited.listCallsByProcess(a.tenantId, a.processId, { limit: 20 })).items.length, 1);
  });

  test("[L-R3] A3 no banco: 20:59/21:00 SP mesmo dia; 02:59:59Z dia anterior com resetsAt 03:00Z; 03:00Z vira (M6, M7)", async () => {
    const w = await world();
    await new ExternalLookupService(repository, provider([]), organizationWide, at("2026-12-03T23:59:59.000Z")).lookupOwner(w.actor, w.processId);
    const read = async (iso: string) => {
      const now = new Date(iso);
      const me = await repository.getQuotaState(w.tenantId, w.userId, now);
      const l3 = await repository.listLimits(w.tenantId, now, { limit: 50 });
      return [me.businessDate, me.resetsAt.toISOString(), me.usedToday, l3.businessDate, l3.resetsAt.toISOString(), l3.items[0]?.usedToday];
    };
    const same = ["2026-12-03", "2026-12-04T03:00:00.000Z", 1, "2026-12-03", "2026-12-04T03:00:00.000Z", 1];
    assert.deepEqual(await read("2026-12-03T23:59:59.000Z"), same);
    assert.deepEqual(await read("2026-12-04T00:00:00.000Z"), same);
    assert.deepEqual(await read("2026-12-04T02:59:59.000Z"), same);
    assert.deepEqual(await read("2026-12-04T03:00:00.000Z"), ["2026-12-04", "2026-12-05T03:00:00.000Z", 0, "2026-12-04", "2026-12-05T03:00:00.000Z", 0]);
  });

  test("[L-R3b] A3′ no banco: virada de mês, de ano e de fevereiro em L1 e L3 (M6, M27)", async () => {
    const cases = [
      ["2026-11-30T15:00:00.000Z", "2026-12-01T02:59:59.999Z", "2026-11-30", "2026-12-01T03:00:00.000Z", "2026-12-01T03:00:00.000Z", "2026-12-01", "2026-12-02T03:00:00.000Z"],
      ["2026-12-31T15:00:00.000Z", "2027-01-01T02:59:59.999Z", "2026-12-31", "2027-01-01T03:00:00.000Z", "2027-01-01T03:00:00.000Z", "2027-01-01", "2027-01-02T03:00:00.000Z"],
      ["2027-02-28T15:00:00.000Z", "2027-03-01T02:59:59.999Z", "2027-02-28", "2027-03-01T03:00:00.000Z", "2027-03-01T03:00:00.000Z", "2027-03-01", "2027-03-02T03:00:00.000Z"],
    ] as const;
    for (const [lookupAt, before, beforeDay, beforeResets, afterAt, afterDay, afterResets] of cases) {
      const w = await world();
      await new ExternalLookupService(repository, provider([]), organizationWide, at(lookupAt)).lookupOwner(w.actor, w.processId);
      for (const [iso, day, resets, used] of [[before, beforeDay, beforeResets, 1], [afterAt, afterDay, afterResets, 0]] as const) {
        const me = await repository.getQuotaState(w.tenantId, w.userId, new Date(iso));
        const l3 = await repository.listLimits(w.tenantId, new Date(iso), { limit: 50 });
        assert.deepEqual([me.businessDate, me.resetsAt.toISOString(), me.usedToday], [day, resets, used], `L1 ${iso}`);
        assert.deepEqual([l3.businessDate, l3.resetsAt.toISOString(), l3.items[0]?.usedToday], [day, resets, used], `L3 ${iso}`);
      }
    }
  });

  test("[L-R4] A4 com o recordResult real: application e contactsAdded nas 6 situações, mais NOT_FOUND e FAILED (M20)", async () => {
    const w = await world(50);
    const linked = await newParty(w.tenantId, CPF_X);
    const owned = await newParty(w.tenantId, CPF_Y);
    const ownedNone = await newParty(w.tenantId, null);
    const situations: Array<[string, string | null, VehicleRegistryLookupResult | Error, string, string | null, number | null]> = [
      ["OWNER_CREATED", null, found(owner(CPF_Z)), "FOUND", "OWNER_CREATED", 3],
      ["OWNER_LINKED", null, found(owner(pontuado(CPF_X))), "FOUND", "OWNER_LINKED", 3],
      ["CONTACTS_MERGED", owned, found(owner(CPF_Y)), "FOUND", "CONTACTS_MERGED", 3],
      ["SUGGESTION_MISMATCH", owned, found(owner(CPF_Z)), "FOUND", "SUGGESTION_MISMATCH", 0],
      ["SUGGESTION_UNCONFIRMED", ownedNone, found(owner(CPF_Z)), "FOUND", "SUGGESTION_UNCONFIRMED", 0],
      ["NOT_APPLIED", null, found(owner(CPF_Z, { displayName: "   " })), "FOUND", "NOT_APPLIED", null],
      ["NOT_FOUND", null, { status: "NOT_FOUND", opaqueResult: {} }, "NOT_FOUND", null, null],
      ["FAILED", null, new Error("falha-sintetica"), "FAILED", null, null],
    ];
    for (const [name, ownerParty, result, status, application, contactsAdded] of situations) {
      const processId = await w.newProcess();
      if (ownerParty) await linkOwner(w.tenantId, processId, ownerParty);
      await new ExternalLookupService(repository, provider([result]), organizationWide, at("2026-12-04T15:00:00.000Z")).lookupOwner(w.actor, processId).catch(() => undefined);
      const page = await repository.listCallsByProcess(w.tenantId, processId, { limit: 20 });
      assert.deepEqual(page.items.map((item) => [item.status, item.application, item.contactsAdded, item.failureReason]), [[status, application, contactsAdded, status === "FAILED" ? "provider_unavailable" : null]], name);
      assert.deepEqual(page.items[0]!.performedBy, { userId: w.userId, name: "Operador Sintético" }, name);
    }
    assert.ok(linked);
  });

  test("[L-R5] paginação com occurred_at iguais: ordem occurred_at DESC, id DESC; nenhuma repetida, nenhuma perdida", async () => {
    const w = await world();
    const ids: string[] = [];
    for (let index = 0; index < 5; index += 1) {
      const [reservation] = await db.$queryRawUnsafe(`INSERT INTO external_lookup_reservations (tenant_id, user_id, usage_date, status, process_id) VALUES ($1::uuid, $2::uuid, '2026-12-04', 'CONSUMED', $3::uuid) RETURNING id::text`, w.tenantId, w.userId, w.processId);
      const [call] = await db.$queryRawUnsafe(
        `INSERT INTO external_lookup_calls (tenant_id, user_id, process_id, source, status, unit_cost, currency, reservation_id, occurred_at)
         VALUES ($1::uuid, $2::uuid, $3::uuid, 'dublê', 'NOT_FOUND', 0, 'BRL', $4::uuid, '2026-12-04T15:00:00.123456Z') RETURNING id::text`, w.tenantId, w.userId, w.processId, reservation.id);
      ids.push(call.id);
    }
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await repository.listCallsByProcess(w.tenantId, w.processId, { limit: 2, ...(cursor ? { cursor } : {}) });
      seen.push(...page.items.map((item) => item.id));
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    assert.deepEqual(seen, [...ids].sort().reverse());
  });

  test("[P-1] A8: depois da busca que cria o proprietário, o leitor do #708 lê o retrato sem erro e com contatos mascarados (M17)", async () => {
    const w = await world();
    await new ExternalLookupService(repository, provider([found(owner(CPF_Z))]), organizationWide, at("2026-12-04T15:00:00.000Z")).lookupOwner(w.actor, w.processId);
    const roles = await new PrismaProcessPartyRoleRepository(db).listByProcess(w.tenantId, w.processId);
    assert.equal(roles.length, 1);
    const party = await new PrismaPartyRepository(db).findById(w.tenantId, roles[0]!.partyId);
    assert.ok(party);
    const masked = toProcessPartyDto({ role: roles[0]!, party: party! }, false);
    assert.equal(masked.snapshot.contacts.length, 3);
    const text = JSON.stringify(masked.snapshot);
    for (const raw of [PHONE, EMAIL, CPF_Z, OWNER_NAME]) assert.equal(text.includes(raw), false, `retrato mascarado não traz ${raw}`);
    const personal = toProcessPartyDto({ role: roles[0]!, party: party! }, true);
    assert.equal(personal.snapshot.document, CPF_Z);
  });

  test("[P-2] A9: documento pontuado reutiliza a pessoa (1 pessoa, OWNER_LINKED); dígito inválido não cria pessoa e a consulta fica registrada (M15, F12)", async () => {
    const w = await world();
    await newParty(w.tenantId, CPF_X);
    await new ExternalLookupService(repository, provider([found(owner(pontuado(CPF_X)))]), organizationWide, at("2026-12-04T15:00:00.000Z")).lookupOwner(w.actor, w.processId);
    const [same] = await db.$queryRawUnsafe(`SELECT count(*)::int AS n FROM parties WHERE tenant_id=$1::uuid AND document_key=$2`, w.tenantId, CPF_X);
    assert.equal(same.n, 1);
    assert.equal((await repository.listCallsByProcess(w.tenantId, w.processId, { limit: 5 })).items[0]?.application, "OWNER_LINKED");
    const other = await w.newProcess();
    const invalid = `${CPF_Y.slice(0, 10)}${(Number(CPF_Y[10]) + 1) % 10}`;
    await new ExternalLookupService(repository, provider([found(owner(invalid, { displayName: "Pessoa Sem Documento Válido" }))]), organizationWide, at("2026-12-04T15:00:00.000Z")).lookupOwner(w.actor, other);
    // F12: pessoa sem documento válido não nasce pela busca externa. A resposta fica na consulta, sem vínculo.
    const created = await db.$queryRawUnsafe(`SELECT id FROM parties WHERE tenant_id=$1::uuid AND display_name='Pessoa Sem Documento Válido'`, w.tenantId);
    assert.equal(created.length, 0);
    const [call] = (await repository.listCallsByProcess(w.tenantId, other, { limit: 5 })).items;
    assert.deepEqual([call?.status, call?.application], ["FOUND", "NOT_APPLIED"]);
    assert.equal((await new PrismaProcessPartyRoleRepository(db).listByProcess(w.tenantId, other)).length, 0);
  });

  test("[P-3] A9: CEP com hífen e UF minúscula entram normalizados (M16)", async () => {
    const w = await world();
    await new ExternalLookupService(repository, provider([found(owner(CPF_Z))]), organizationWide, at("2026-12-04T15:00:00.000Z")).lookupOwner(w.actor, w.processId);
    const [address] = await db.$queryRawUnsafe(`SELECT postal_code, state FROM party_contacts WHERE tenant_id=$1::uuid AND kind='ADDRESS'`, w.tenantId);
    assert.deepEqual([address.postal_code, address.state], ["01001000", "SP"]);
  });

  test("[P-5] A9: nenhuma resposta dentro do tipo ExternalOwner derruba a gravação por CHECK", async () => {
    const w = await world(50);
    // Com documento e contato, o dado estranho é gravado; sem um dos dois (F12), nada nasce, e a consulta fica registrada.
    // Documento estrangeiro sem país não conta como documento (caso 0).
    const odd: ExternalOwner[] = [
      owner(undefined, { documentType: "FOREIGN", documentKey: " ab-12 " }),
      owner(undefined, { documentType: "FOREIGN", documentKey: "ab12", documentCountry: " py " }),
      owner(undefined, { documentType: "CNPJ", documentKey: "11111111111111" }),
      owner(undefined, { documentType: "CPF", documentKey: "   " }),
      owner(CPF_Z, { address: { street: "Via", city: "Cidade", state: "XYZ", postalCode: "123" } }),
      owner(CPF_Z, { address: { street: " ", city: "Cidade", state: "SP" } }),
      owner(undefined, { phone: "   ", email: "" }),
      owner(CPF_Z, { documentCountry: "BR" }),
    ];
    const applied = [false, true, false, false, true, true, false, true];
    for (const [index, o] of odd.entries()) {
      const processId = await w.newProcess();
      const result = await new ExternalLookupService(repository, provider([found(o)]), organizationWide, at("2026-12-04T15:00:00.000Z")).lookupOwner(w.actor, processId);
      assert.equal(result.status, "FOUND", JSON.stringify(o.documentType));
      assert.equal(result.application !== "NOT_APPLIED", applied[index], `caso ${index}: aplicado só com documento e contato`);
      const calls = (await repository.listCallsByProcess(w.tenantId, processId, { limit: 5 })).items;
      assert.deepEqual(calls.map((item) => item.status), ["FOUND"], `caso ${index}: uma consulta, sem cair no registro de falha`);
    }
  });

  test("[P-4] A15 no banco: recordResult forçado a falhar → 1 chamada NOT_APPLIED, reserva CONSUMED, sem FAILED, o erro original sobe (M18, M19, M26)", async () => {
    const w = await world();
    let failures = 0;
    class Failing extends PrismaExternalLookupRepository {
      override async recordResult(): Promise<never> { throw new Error("persistencia-indisponivel"); }
      override async recordFailure(input: Omit<RecordLookupInput, "result">, reason: string) { failures += 1; return super.recordFailure(input, reason); }
    }
    const before = await counts(w.tenantId);
    await assert.rejects(new ExternalLookupService(new Failing(db), provider([found(owner(CPF_Z))]), organizationWide, at("2026-12-04T15:00:00.000Z")).lookupOwner(w.actor, w.processId), /persistencia-indisponivel/);
    assert.equal(failures, 0);
    const rows = await db.$queryRawUnsafe(`SELECT status, application, result_opaque IS NOT NULL AS opaque, reservation_id IS NOT NULL AS linked FROM external_lookup_calls WHERE tenant_id=$1::uuid`, w.tenantId);
    assert.deepEqual(rows.map((r: any) => [r.status, r.application, r.opaque, r.linked]), [["FOUND", "NOT_APPLIED", true, true]]);
    assert.deepEqual((await reservations(w.tenantId)).map((r) => r.status), ["CONSUMED"]);
    const after = await counts(w.tenantId);
    assert.deepEqual([after.parties, after.contacts, after.roles, after.used], [before.parties, before.contacts, before.roles, 1]);
  });

  test("[P-4b] commit incerto: recordResult grava e lança; recordUnappliedResult perde (CONSUMED); 1 respondida só (M22)", async () => {
    const w = await world();
    const settled: string[] = [];
    class Uncertain extends PrismaExternalLookupRepository {
      override async recordResult(input: RecordLookupInput) { await super.recordResult(input); throw new Error("ack-perdido"); }
      override async recordUnappliedResult(input: RecordLookupInput) {
        try { return await super.recordUnappliedResult(input); } catch (error) { if (error instanceof ExternalLookupReservationSettledError) settled.push(error.settledAs); throw error; }
      }
    }
    await assert.rejects(new ExternalLookupService(new Uncertain(db), provider([found(owner(CPF_Z))]), organizationWide, at("2026-12-04T15:00:00.000Z")).lookupOwner(w.actor, w.processId), /ack-perdido/);
    assert.deepEqual(settled, ["CONSUMED"]);
    const rows = await db.$queryRawUnsafe(`SELECT application FROM external_lookup_calls WHERE tenant_id=$1::uuid`, w.tenantId);
    assert.deepEqual(rows.map((r: any) => r.application), ["OWNER_CREATED"]);
    assert.equal((await counts(w.tenantId)).used, 1);
  });

  test("[P-4c] as duas escritas falham: o erro de recordResult sobe; a reserva fica RESERVED com processo e ator; 0 chamadas (M25, M26, M29)", async () => {
    const w = await world();
    let failures = 0;
    class BothFail extends PrismaExternalLookupRepository {
      override async recordResult(): Promise<never> { throw new Error("primeira-escrita"); }
      override async recordUnappliedResult(): Promise<never> { throw new Error("segunda-escrita"); }
      override async recordFailure(input: Omit<RecordLookupInput, "result">, reason: string) { failures += 1; return super.recordFailure(input, reason); }
    }
    await assert.rejects(new ExternalLookupService(new BothFail(db), provider([found(owner(CPF_Z))]), organizationWide, at("2026-12-04T15:00:00.000Z")).lookupOwner(w.actor, w.processId), /primeira-escrita/);
    assert.equal(failures, 0);
    assert.deepEqual((await reservations(w.tenantId)).map((r) => [r.status, r.processId, r.userId]), [["RESERVED", w.processId, w.userId]]);
    const after = await counts(w.tenantId);
    assert.deepEqual([after.calls, after.used], [0, 1]);
  });

  test("[P-4e] no instante em que o provedor é chamado, outra conexão já enxerga 1 reserva RESERVED do processo (M28)", async () => {
    const w = await world();
    const seen: number[] = [];
    const hook = async () => {
      const [row] = await db.$queryRawUnsafe(`SELECT count(*)::int AS n FROM external_lookup_reservations WHERE tenant_id=$1::uuid AND process_id=$2::uuid AND status='RESERVED'`, w.tenantId, w.processId);
      seen.push(row.n);
    };
    await new ExternalLookupService(repository, provider([{ status: "NOT_FOUND", opaqueResult: {} }], hook), organizationWide, at("2026-12-04T15:00:00.000Z")).lookupOwner(w.actor, w.processId);
    assert.deepEqual(seen, [1]);
  });
}
