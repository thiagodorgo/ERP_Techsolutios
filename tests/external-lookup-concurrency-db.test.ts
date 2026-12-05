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
import { ExternalLookupError, ExternalLookupReservationSettledError } from "../src/modules/parties/external-lookup/external-lookup.types.js";
import type { ExternalLookupReservation, VehicleRegistryLookupResult, VehicleRegistryProvider } from "../src/modules/parties/external-lookup/external-lookup.types.js";
import { assertApplicationNamePropagated, buildApplicationName, captureSettled, waitForOwnBlockedOrSettled, withApplicationName } from "./helpers/pg-barrier.js";

// -----------------------------------------------------------------------------------------------
// B-LEG-M08-10C · §6.3 do plano e Emenda 1 §E1.1.4 — concorrência no Postgres com o serviço real, o repositório
// Prisma real e o provedor dublê. A suíte carimba `application_name` no cliente da aplicação e prova que chegou;
// a barreira (tests/helpers/pg-barrier.ts) só conta sentenças DESTA suíte bloqueadas, nunca tempo. Uma conexão
// crua (cliente à parte) segura a linha certa com FOR UPDATE até os N concorrentes estarem bloqueados.
//   [K-1] A11 (M1, M28) · [K-2] A12 · [K-3] A13′ com sucesso e falha alternados · [K-4a]–[K-4e] e [K-4d′] transição única,
//   20 rodadas cada (M2, M3, M19, M21, M22, M30) · [K-5] A10 (M4) · [K-6] A14 (M5) · [K-6b] A14 na virada de mês (M5).
// Depois de cada cenário roda a conferência A13′ (i)–(iv) por SQL. Dados só sintéticos.
// -----------------------------------------------------------------------------------------------

const connectionString = process.env.DATABASE_URL;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const APP = buildApplicationName("m0810c-k");
const ROUNDS = 20;

function syntheticCpf(base9: string): string {
  const digits = base9.split("").map(Number);
  for (const length of [9, 10]) {
    const rest = (digits.slice(0, length).reduce((total, digit, index) => total + digit * (length + 1 - index), 0) * 10) % 11;
    digits.push(rest === 10 ? 0 : rest);
  }
  return digits.join("");
}
const CPF = syntheticCpf("900000031");
const FOUND: VehicleRegistryLookupResult = {
  status: "FOUND",
  owner: { displayName: "Pessoa Sintética Externa", documentType: "CPF", documentKey: CPF, phone: "00000000009", email: "pessoa.externa@example.invalid" },
  opaqueResult: { privateField: "valor-privado-sintetico" },
};
const NOT_FOUND: VehicleRegistryLookupResult = { status: "NOT_FOUND", opaqueResult: {} };
const organizationWide = { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] };

function provider(next: (arrival: number) => VehicleRegistryLookupResult | Error): VehicleRegistryProvider {
  let arrival = 0;
  return {
    ready: true, source: "dublê", unitCost: "1.250000", currency: "BRL",
    async lookupOwnerByPlate() {
      arrival += 1;
      const value = next(arrival);
      if (value instanceof Error) throw value;
      return value;
    },
  };
}

if (!connectionString) {
  test("B-LEG-M08-10C §6.3 · concorrência no Postgres exige DATABASE_URL", { skip: "Executado no backend-postgres do CI." });
} else {
  let admin: any;
  let holder: any; // conexão crua: segura a linha
  let app: any; // conexão da aplicação: carimbada com APP
  let repository: PrismaExternalLookupRepository;
  let databaseName: string | undefined;

  before(async () => {
    admin = createPrismaClient(connectionString);
    const source = new URL(connectionString);
    const base = decodeURIComponent(source.pathname.replace(/^\//, "")) || "postgres";
    databaseName = `${base}_ext_conc_${randomUUID().replaceAll("-", "").slice(0, 8)}`.slice(0, 63);
    assert.match(databaseName, /^[a-z0-9_]+$/);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${databaseName}" TEMPLATE template0`);
    const target = new URL(connectionString);
    target.pathname = `/${databaseName}`;
    const prismaCli = createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js");
    execFileSync(process.execPath, [prismaCli, "migrate", "deploy"], { cwd: ROOT, env: { ...process.env, DATABASE_URL: target.toString() }, stdio: "pipe", timeout: 900_000 });
    holder = createPrismaClient(target.toString(), { max: 4 });
    app = createPrismaClient(withApplicationName(target.toString(), APP), { max: 12 });
    await assertApplicationNamePropagated(app, APP);
    repository = new PrismaExternalLookupRepository(app);
  });

  after(async () => {
    await app?.$disconnect();
    await holder?.$disconnect();
    if (admin && databaseName) await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    await admin?.$disconnect();
  });

  async function world(limit: number) {
    const slug = `ext-conc-${randomUUID().replaceAll("-", "").slice(0, 8)}`;
    const [tenant] = await holder.$queryRawUnsafe(`INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id::text`, slug);
    const tenantId = tenant.id as string;
    const [profile] = await holder.$queryRawUnsafe(`INSERT INTO jurisdiction_profiles (tenant_id, name, scope) VALUES ($1::uuid, 'Perfil Sintético', 'PUBLIC_AGREEMENT') RETURNING id::text`, tenantId);
    const newUser = async () => {
      const [user] = await holder.$queryRawUnsafe(`INSERT INTO users (tenant_id, name, email, status) VALUES ($1::uuid, 'Operador Sintético', $2, 'ACTIVE') RETURNING id::text`, tenantId, `u-${randomUUID().slice(0, 8)}@example.invalid`);
      await holder.$executeRawUnsafe(`INSERT INTO external_lookup_limits (tenant_id, user_id, daily_limit) VALUES ($1::uuid, $2::uuid, $3)`, tenantId, user.id, limit);
      return user.id as string;
    };
    const newProcess = async () => {
      const [row] = await holder.$queryRawUnsafe(
        `INSERT INTO impound_processes (tenant_id, profile_id, yard_id, vehicle_plate, origin_authority, vehicle_unidentified, unidentified_reason, status, entered_at, custody_seq_head, custody_hash_head)
         VALUES ($1::uuid, $2::uuid, NULL, 'TST1A23', 'Autoridade Sintética', true, 'Placa legível', 'ACTIVE_CUSTODY', now(), 1, $3) RETURNING id::text`, tenantId, profile.id, "b".repeat(64));
      return row.id as string;
    };
    const userId = await newUser();
    const processId = await newProcess();
    return { tenantId, userId, processId, newUser, newProcess, actor: (u = userId) => ({ tenantId, userId: u, roles: ["operator"], permissions: ["parties:external_lookup"] }) };
  }

  /** Segura uma linha com FOR UPDATE numa transação da conexão crua até `release()`. */
  async function hold(sql: string, ...params: unknown[]) {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let locked!: () => void;
    const ready = new Promise<void>((resolve) => { locked = resolve; });
    const done = holder.$transaction(async (tx: any) => {
      const rows = await tx.$queryRawUnsafe(sql, ...params);
      assert.equal(rows.length, 1, `a conexão crua tem de segurar 1 linha: ${sql}`);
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

  /** A13′ (i)–(iv), por SQL, para a organização inteira. */
  async function checkA13(tenantId: string, label: string) {
    const usage = await holder.$queryRawUnsafe(
      `SELECT u.user_id::text, u.usage_date::text, u.used_count,
              (SELECT count(*)::int FROM external_lookup_reservations r WHERE r.tenant_id=u.tenant_id AND r.user_id=u.user_id AND r.usage_date=u.usage_date AND r.status IN ('RESERVED','CONSUMED')) AS held
       FROM external_lookup_daily_usages u WHERE u.tenant_id=$1::uuid`, tenantId);
    for (const row of usage) assert.equal(row.used_count, row.held, `${label} A13′(i) ${row.usage_date}`);
    const perReservation = await holder.$queryRawUnsafe(
      `SELECT r.id::text, r.status,
              (SELECT count(*)::int FROM external_lookup_calls c WHERE c.tenant_id=r.tenant_id AND c.reservation_id=r.id AND c.status IN ('FOUND','NOT_FOUND')) AS answered,
              (SELECT count(*)::int FROM external_lookup_calls c WHERE c.tenant_id=r.tenant_id AND c.reservation_id=r.id AND c.status='FAILED') AS failed
       FROM external_lookup_reservations r WHERE r.tenant_id=$1::uuid`, tenantId);
    for (const row of perReservation) {
      assert.equal(row.answered, row.status === "CONSUMED" ? 1 : 0, `${label} A13′(ii) ${row.status}`);
      if (row.status === "RELEASED") assert.ok(row.failed >= 1, `${label} A13′(iii)`);
    }
    const [orphan] = await holder.$queryRawUnsafe(`SELECT count(*)::int AS n FROM external_lookup_calls WHERE tenant_id=$1::uuid AND reservation_id IS NULL`, tenantId);
    assert.equal(orphan.n, 0, `${label} A13′(iv)`);
  }

  async function used(tenantId: string, userId: string, day: string) {
    const [row] = await holder.$queryRawUnsafe(`SELECT coalesce(sum(used_count),0)::int AS n FROM external_lookup_daily_usages WHERE tenant_id=$1::uuid AND user_id=$2::uuid AND usage_date=$3::date`, tenantId, userId, day);
    return row.n as number;
  }
  async function ownerState(tenantId: string) {
    const [row] = await holder.$queryRawUnsafe(
      `SELECT (SELECT count(*) FROM parties WHERE tenant_id=$1::uuid)::int AS parties, (SELECT count(*) FROM party_contacts WHERE tenant_id=$1::uuid)::int AS contacts,
              (SELECT count(*) FROM process_party_roles WHERE tenant_id=$1::uuid AND role='OWNER' AND ended_at IS NULL)::int AS owners`, tenantId);
    return row as { parties: number; contacts: number; owners: number };
  }
  const NOW = new Date("2026-11-16T15:00:00.000Z"); // dia de SP 2026-11-16, longe do relógio real (M5)
  const DAY = "2026-11-16";
  const isLimit = (o: { status: string; reason?: unknown }) => o.status === "rejected" && o.reason instanceof ExternalLookupError && o.reason.statusCode === 429;

  test("[K-1] A11: teto 3, 8 simultâneas bloqueadas na linha do teto → 3 × 201 e 5 × 429 (M1, M28)", async () => {
    const w = await world(3);
    let providerCalls = 0;
    const service = new ExternalLookupService(repository, provider(() => { providerCalls += 1; return NOT_FOUND; }), organizationWide, () => NOW);
    const release = await hold(`SELECT 1 FROM external_lookup_limits WHERE tenant_id=$1::uuid AND user_id=$2::uuid FOR UPDATE`, w.tenantId, w.userId);
    const outcomes = Array.from({ length: 8 }, () => captureSettled(service.lookupOwner(w.actor(), w.processId)));
    await waitBlocked(8, Promise.all(outcomes), "[K-1]");
    await release();
    const settled = await Promise.all(outcomes);
    assert.equal(settled.filter((o) => o.status === "fulfilled").length, 3);
    assert.equal(settled.filter(isLimit).length, 5);
    assert.equal(providerCalls, 3, "o provedor só é chamado por quem reservou");
    assert.equal(await used(w.tenantId, w.userId, DAY), 3);
    await checkA13(w.tenantId, "[K-1]");
  });

  test("[K-2] A12: teto 2, 6 simultâneas, provedor sempre falha → uso 0, toda reserva RELEASED, 1 FAILED por chamada; a seguinte passa", async () => {
    const w = await world(2);
    let providerCalls = 0;
    const failing = new ExternalLookupService(repository, provider(() => { providerCalls += 1; return new Error("falha-sintetica"); }), organizationWide, () => NOW);
    const release = await hold(`SELECT 1 FROM external_lookup_limits WHERE tenant_id=$1::uuid AND user_id=$2::uuid FOR UPDATE`, w.tenantId, w.userId);
    const outcomes = Array.from({ length: 6 }, () => captureSettled(failing.lookupOwner(w.actor(), w.processId)));
    await waitBlocked(6, Promise.all(outcomes), "[K-2]");
    await release();
    const settled = await Promise.all(outcomes);
    const unavailable = settled.filter((o) => o.status === "rejected" && o.reason instanceof ExternalLookupError && o.reason.statusCode === 503).length;
    assert.equal(unavailable + settled.filter(isLimit).length, 6);
    assert.equal(unavailable, providerCalls);
    assert.equal(await used(w.tenantId, w.userId, DAY), 0);
    const statuses = await holder.$queryRawUnsafe(`SELECT DISTINCT status FROM external_lookup_reservations WHERE tenant_id=$1::uuid`, w.tenantId);
    assert.deepEqual(statuses.map((r: any) => r.status), ["RELEASED"]);
    const [failed] = await holder.$queryRawUnsafe(`SELECT count(*)::int AS n FROM external_lookup_calls WHERE tenant_id=$1::uuid AND status='FAILED'`, w.tenantId);
    assert.equal(failed.n, providerCalls);
    await new ExternalLookupService(repository, provider(() => NOT_FOUND), organizationWide, () => NOW).lookupOwner(w.actor(), w.processId);
    assert.equal(await used(w.tenantId, w.userId, DAY), 1);
    await checkA13(w.tenantId, "[K-2]");
  });

  test("[K-3] teto 4, 8 simultâneas, sucesso e falha alternados pela chegada: uso final = número de 201; A13′", async () => {
    const w = await world(4);
    const service = new ExternalLookupService(repository, provider((arrival) => (arrival % 2 === 1 ? NOT_FOUND : new Error("falha-sintetica"))), organizationWide, () => NOW);
    const release = await hold(`SELECT 1 FROM external_lookup_limits WHERE tenant_id=$1::uuid AND user_id=$2::uuid FOR UPDATE`, w.tenantId, w.userId);
    const outcomes = Array.from({ length: 8 }, () => captureSettled(service.lookupOwner(w.actor(), w.processId)));
    await waitBlocked(8, Promise.all(outcomes), "[K-3]");
    await release();
    const settled = await Promise.all(outcomes);
    const ok = settled.filter((o) => o.status === "fulfilled").length;
    assert.ok(ok >= 1 && ok <= 4);
    assert.equal(await used(w.tenantId, w.userId, DAY), ok);
    await checkA13(w.tenantId, "[K-3]");
  });

  type Op = "result" | "unapplied" | "failure";
  async function race(label: string, first: Op, second: Op, verify: (r: { a: Awaited<ReturnType<typeof captureSettled>>; b: Awaited<ReturnType<typeof captureSettled>>; reservation: ExternalLookupReservation; w: Awaited<ReturnType<typeof world>>; processId: string; before: { parties: number; contacts: number; owners: number } }) => Promise<void>) {
    const w = await world(1000);
    // âncora de cota: uma busca já consumida, para que devolução a mais apareça na A13′(i)
    await new ExternalLookupService(repository, provider(() => NOT_FOUND), organizationWide, () => NOW).lookupOwner(w.actor(), w.processId);
    for (let round = 1; round <= ROUNDS; round += 1) {
      const processId = await w.newProcess();
      const reservation = await repository.reserve(w.tenantId, w.userId, NOW, processId);
      const common = { tenantId: w.tenantId, userId: w.userId, processId, source: "dublê", unitCost: "1.250000", currency: "BRL", reservation };
      const call = (op: Op) => op === "result" ? repository.recordResult({ ...common, result: FOUND }) : op === "unapplied" ? repository.recordUnappliedResult({ ...common, result: FOUND }) : repository.recordFailure(common, "provider_unavailable");
      const before = await ownerState(w.tenantId);
      const release = await hold(`SELECT 1 FROM external_lookup_reservations WHERE tenant_id=$1::uuid AND id=$2::uuid FOR UPDATE`, w.tenantId, reservation.id);
      const a = captureSettled(call(first));
      await waitBlocked(1, a, `${label} rodada ${round} (1º)`);
      const b = captureSettled(call(second));
      await waitBlocked(2, Promise.all([a, b]), `${label} rodada ${round} (2º)`);
      await release();
      await verify({ a: await a, b: await b, reservation, w, processId, before });
      await checkA13(w.tenantId, `${label} rodada ${round}`);
    }
  }
  const settledAs = (outcome: { status: string; reason?: unknown }, as: "CONSUMED" | "RELEASED") =>
    outcome.status === "rejected" && outcome.reason instanceof ExternalLookupReservationSettledError && outcome.reason.reason === "reservation_already_settled" && outcome.reason.statusCode === 409 && outcome.reason.settledAs === as;
  async function perReservation(tenantId: string, id: string) {
    const [row] = await holder.$queryRawUnsafe(
      `SELECT r.status, (SELECT count(*)::int FROM external_lookup_calls c WHERE c.tenant_id=r.tenant_id AND c.reservation_id=r.id AND c.status IN ('FOUND','NOT_FOUND')) AS answered,
              (SELECT count(*)::int FROM external_lookup_calls c WHERE c.tenant_id=r.tenant_id AND c.reservation_id=r.id AND c.status='FAILED') AS failed
       FROM external_lookup_reservations r WHERE r.tenant_id=$1::uuid AND r.id=$2::uuid`, tenantId, id);
    return row as { status: string; answered: number; failed: number };
  }

  test("[K-4a] recordFailure entra primeiro, recordResult depois: a falha vence, o resultado rejeita RELEASED e nada grava (§E1.1.2 item 5; M21)", async () => {
    await race("[K-4a]", "failure", "result", async ({ a, b, reservation, w, before }) => {
      assert.equal(a.status, "fulfilled");
      assert.ok(settledAs(b, "RELEASED"), `o perdedor rejeita reservation_already_settled/RELEASED: ${String((b as { reason?: unknown }).reason)}`);
      assert.deepEqual(await perReservation(w.tenantId, reservation.id), { status: "RELEASED", answered: 0, failed: 1 });
      assert.deepEqual(await ownerState(w.tenantId), before, "pessoas, contatos e papéis não mudam");
    });
  });

  test("[K-4b] recordResult entra primeiro, recordFailure depois: CONSUMED com 1 respondida; a falha grava 1 FAILED e não devolve a cota (M2, M3, M30)", async () => {
    await race("[K-4b]", "result", "failure", async ({ a, b, reservation, w }) => {
      assert.equal(a.status, "fulfilled");
      assert.equal(b.status, "fulfilled");
      assert.deepEqual(await perReservation(w.tenantId, reservation.id), { status: "CONSUMED", answered: 1, failed: 1 });
    });
  });

  test("[K-4c] recordResult ∥ recordResult na mesma reserva: 1 resolve, 1 rejeita CONSUMED; 1 respondida, 1 pessoa, ≤ 1 OWNER (M21)", async () => {
    await race("[K-4c]", "result", "result", async ({ a, b, reservation, w, before }) => {
      assert.equal(a.status, "fulfilled");
      assert.ok(settledAs(b, "CONSUMED"), `o perdedor rejeita CONSUMED: ${String((b as { reason?: unknown }).reason)}`);
      assert.deepEqual(await perReservation(w.tenantId, reservation.id), { status: "CONSUMED", answered: 1, failed: 0 });
      const after = await ownerState(w.tenantId);
      assert.ok(after.parties - before.parties <= 1 && after.owners - before.owners <= 1);
    });
  });

  test("[K-4d] recordResult ∥ recordUnappliedResult: 1 resolve, 1 rejeita; 1 respondida (M19, M22)", async () => {
    await race("[K-4d]", "result", "unapplied", async ({ a, b, reservation, w }) => {
      assert.equal(a.status, "fulfilled");
      assert.ok(settledAs(b, "CONSUMED"), `o perdedor rejeita CONSUMED: ${String((b as { reason?: unknown }).reason)}`);
      assert.deepEqual(await perReservation(w.tenantId, reservation.id), { status: "CONSUMED", answered: 1, failed: 0 });
    });
  });

  test("[K-4d′] recordUnappliedResult entra primeiro, recordResult depois: o não aplicado vence (CONSUMED), o resultado rejeita CONSUMED e não grava pessoa (M19)", async () => {
    await race("[K-4d′]", "unapplied", "result", async ({ a, b, reservation, w, before }) => {
      assert.equal(a.status, "fulfilled");
      assert.ok(settledAs(b, "CONSUMED"), `o perdedor rejeita CONSUMED: ${String((b as { reason?: unknown }).reason)}`);
      assert.deepEqual(await perReservation(w.tenantId, reservation.id), { status: "CONSUMED", answered: 1, failed: 0 });
      assert.deepEqual(await ownerState(w.tenantId), before, "pessoas, contatos e papéis não mudam");
    });
  });

  test("[K-4e] recordFailure ∥ recordFailure: só uma devolve; 2 FAILED; 0 respondidas (M2)", async () => {
    await race("[K-4e]", "failure", "failure", async ({ a, b, reservation, w }) => {
      assert.equal(a.status, "fulfilled");
      assert.equal(b.status, "fulfilled");
      assert.deepEqual(await perReservation(w.tenantId, reservation.id), { status: "RELEASED", answered: 0, failed: 2 });
    });
  });

  test("[K-5] A10: duas recordResult (usuários diferentes, mesmo proprietário) bloqueadas no processo → 1 OWNER, 1 pessoa, 2 chamadas, nenhum erro (M4)", async () => {
    const w = await world(10);
    const otherUser = await w.newUser();
    const before = await ownerState(w.tenantId);
    const r1 = await repository.reserve(w.tenantId, w.userId, NOW, w.processId);
    const r2 = await repository.reserve(w.tenantId, otherUser, NOW, w.processId);
    const common = (userId: string, reservation: ExternalLookupReservation) => ({ tenantId: w.tenantId, userId, processId: w.processId, source: "dublê", unitCost: "1.250000", currency: "BRL", reservation, result: FOUND });
    const release = await hold(`SELECT 1 FROM impound_processes WHERE tenant_id=$1::uuid AND id=$2::uuid FOR UPDATE`, w.tenantId, w.processId);
    const a = captureSettled(repository.recordResult(common(w.userId, r1)));
    const b = captureSettled(repository.recordResult(common(otherUser, r2)));
    await waitBlocked(2, Promise.all([a, b]), "[K-5]");
    await release();
    const outcomes = [await a, await b];
    assert.deepEqual(outcomes.map((o) => o.status), ["fulfilled", "fulfilled"], String(outcomes.map((o) => (o as { reason?: unknown }).reason)));
    const after = await ownerState(w.tenantId);
    assert.deepEqual([after.parties - before.parties, after.owners - before.owners], [1, 1]);
    const [calls] = await holder.$queryRawUnsafe(`SELECT count(*)::int AS n FROM external_lookup_calls WHERE tenant_id=$1::uuid AND process_id=$2::uuid`, w.tenantId, w.processId);
    assert.equal(calls.n, 2);
    await checkA13(w.tenantId, "[K-5]");
  });

  async function frozenDay(reserveAt: Date, reserveDay: string, nextAt: Date, nextDay: string, label: string) {
    const w = await world(10);
    const reservation = await repository.reserve(w.tenantId, w.userId, reserveAt, w.processId);
    assert.equal(reservation.usageDate, reserveDay);
    const release = await hold(`SELECT 1 FROM external_lookup_reservations WHERE tenant_id=$1::uuid AND id=$2::uuid FOR UPDATE`, w.tenantId, reservation.id);
    const failure = captureSettled(repository.recordFailure({ tenantId: w.tenantId, userId: w.userId, processId: w.processId, source: "dublê", unitCost: "1.250000", currency: "BRL", reservation }, "provider_unavailable"));
    await waitBlocked(1, failure, label);
    const next = await repository.reserve(w.tenantId, w.userId, nextAt, w.processId);
    assert.equal(next.usageDate, nextDay);
    await release();
    assert.equal((await failure).status, "fulfilled");
    assert.deepEqual([await used(w.tenantId, w.userId, reserveDay), await used(w.tenantId, w.userId, nextDay)], [0, 1], `${label}: a devolução cai no dia congelado da reserva`);
    await checkA13(w.tenantId, label);
  }

  test("[K-6] A14: a devolução usa o dia congelado da reserva mesmo concorrendo com uma reserva do dia seguinte (M5)", async () => {
    await frozenDay(new Date("2026-11-16T15:00:00.000Z"), "2026-11-16", new Date("2026-11-17T15:00:00.000Z"), "2026-11-17", "[K-6]");
  });

  test("[K-6b] A14 na virada de mês: reserva às 2026-12-01T02:59:59Z (dia 30/11), falha depois das 03:00Z → devolve no 30/11 (M5)", async () => {
    await frozenDay(new Date("2026-12-01T02:59:59.000Z"), "2026-11-30", new Date("2026-12-01T03:00:00.000Z"), "2026-12-01", "[K-6b]");
  });
}
