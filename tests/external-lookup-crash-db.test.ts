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
import type { VehicleRegistryLookupResult, VehicleRegistryProvider } from "../src/modules/parties/external-lookup/external-lookup.types.js";
import { startChildServer, type ChildServer } from "./helpers/child-server.js";
import { waitForOwnBlockedStatement, withApplicationName } from "./helpers/pg-barrier.js";

// -----------------------------------------------------------------------------------------------
// B-LEG-M08-10C · Emenda 2 §E2.1.4 — a queda do processo na janela "reserva confirmada → liquidação confirmada".
// O próprio arquivo se reexecuta como processo-filho (helper gerenciado `startChildServer`, `--import tsx`, variável
// M0810C_CRASH_CHILD; avisos por linha no stdout, o "vai" do pai pelo stdin, morte da árvore pelo `stop()`): o filho roda o serviço real + o repositório Prisma real + um provedor dublê, num banco próprio.
//   [P-4f] o dublê avisa PROVIDER_RESPONDED no stdout e o filho sai com exit 97 ANTES de devolver (M28, M31, M32);
//   [P-4g] o filho entra em recordResult e fica bloqueado na linha da reserva (segura pelo pai; visto em
//          pg_stat_activity pelo application_name do filho); o pai mata o filho, SOLTA a trava e só então espera a
//          sessão do filho sumir (lição medida na §E2.1.1) (M31, M32, M34);
//   [P-4h] depois da queda: nova busca do mesmo usuário no mesmo dia não devolve a órfã; no dia seguinte de SP ela
//          sai do "hoje" e continua RESERVED (M33, M35).
// Sem sleep, retry ou skip; dados só sintéticos; provedor só dublê.
// -----------------------------------------------------------------------------------------------

const SELF = fileURLToPath(import.meta.url);
const ROOT = path.resolve(path.dirname(SELF), "..");
const CHILD = process.env.M0810C_CRASH_CHILD;
const FOUND: VehicleRegistryLookupResult = {
  status: "FOUND",
  owner: { displayName: "Pessoa Sintética Externa", documentType: "NONE", phone: "00000000009", email: "pessoa.externa@example.invalid" },
  opaqueResult: { privateField: "valor-privado-sintetico" },
};
const organizationWide = { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] };
const NOW_ISO = "2026-11-16T15:00:00.000Z"; // dia de SP 2026-11-16
const DAY = "2026-11-16";

if (CHILD) {
  // ---------------- processo-filho ----------------
  const client = createPrismaClient(process.env.DATABASE_URL!, { max: 4 });
  const provider: VehicleRegistryProvider = {
    ready: true, source: "dublê", unitCost: "1.250000", currency: "BRL",
    async lookupOwnerByPlate() {
      process.stdout.write("PROVIDER_RESPONDED\n");
      if (CHILD === "exit-after-response") process.exit(97);
      await new Promise<void>((resolve) => process.stdin.once("data", () => resolve())); // "vai" do pai
      process.stdout.write("TX_OPEN\n");
      return FOUND;
    },
  };
  const service = new ExternalLookupService(new PrismaExternalLookupRepository(client), provider, organizationWide, () => new Date(NOW_ISO));
  const actor = { tenantId: process.env.M0810C_TENANT!, userId: process.env.M0810C_USER!, roles: ["operator"], permissions: ["parties:external_lookup"] };
  service.lookupOwner(actor, process.env.M0810C_PROCESS!).then(
    () => { process.stdout.write("DONE\n"); process.exit(0); },
    () => { process.stdout.write("ERROR\n"); process.exit(1); },
  );
} else if (!process.env.DATABASE_URL) {
  test("B-LEG-M08-10C §E2.1.4 · queda do processo exige DATABASE_URL", { skip: "Executado no backend-postgres do CI." });
} else {
  const connectionString = process.env.DATABASE_URL;
  let admin: any;
  let db: any;
  let drillUrl: string;
  let repository: PrismaExternalLookupRepository;
  let databaseName: string | undefined;

  before(async () => {
    admin = createPrismaClient(connectionString);
    const source = new URL(connectionString);
    const base = decodeURIComponent(source.pathname.replace(/^\//, "")) || "postgres";
    databaseName = `${base}_ext_crash_${randomUUID().replaceAll("-", "").slice(0, 8)}`.slice(0, 63);
    assert.match(databaseName, /^[a-z0-9_]+$/);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${databaseName}" TEMPLATE template0`);
    const target = new URL(connectionString);
    target.pathname = `/${databaseName}`;
    drillUrl = target.toString();
    const prismaCli = createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js");
    execFileSync(process.execPath, [prismaCli, "migrate", "deploy"], { cwd: ROOT, env: { ...process.env, DATABASE_URL: drillUrl }, stdio: "pipe", timeout: 900_000 });
    db = createPrismaClient(drillUrl, { max: 4 });
    repository = new PrismaExternalLookupRepository(db);
  });

  after(async () => {
    await Promise.all(children.map((child) => child.stop()));
    await db?.$disconnect();
    if (admin && databaseName) await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    await admin?.$disconnect();
  });

  async function world(limit: number) {
    const slug = `ext-crash-${randomUUID().replaceAll("-", "").slice(0, 8)}`;
    const [tenant] = await db.$queryRawUnsafe(`INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id::text`, slug);
    const tenantId = tenant.id as string;
    const [user] = await db.$queryRawUnsafe(`INSERT INTO users (tenant_id, name, email, status) VALUES ($1::uuid, 'Operador Sintético', $2, 'ACTIVE') RETURNING id::text`, tenantId, `u-${randomUUID().slice(0, 8)}@example.invalid`);
    const [profile] = await db.$queryRawUnsafe(`INSERT INTO jurisdiction_profiles (tenant_id, name, scope) VALUES ($1::uuid, 'Perfil Sintético', 'PUBLIC_AGREEMENT') RETURNING id::text`, tenantId);
    const [process_] = await db.$queryRawUnsafe(
      `INSERT INTO impound_processes (tenant_id, profile_id, yard_id, vehicle_plate, origin_authority, vehicle_unidentified, unidentified_reason, status, entered_at, custody_seq_head, custody_hash_head)
       VALUES ($1::uuid, $2::uuid, NULL, 'TST1A23', 'Autoridade Sintética', true, 'Placa legível', 'ACTIVE_CUSTODY', now(), 1, $3) RETURNING id::text`, tenantId, profile.id, "b".repeat(64));
    await db.$executeRawUnsafe(`INSERT INTO external_lookup_limits (tenant_id, user_id, daily_limit) VALUES ($1::uuid, $2::uuid, $3)`, tenantId, user.id, limit);
    return { tenantId, userId: user.id as string, processId: process_.id as string, actor: { tenantId, userId: user.id as string, roles: ["operator"], permissions: ["parties:external_lookup"] } };
  }

  const children: ChildServer[] = [];
  async function spawnChild(mode: string, w: Awaited<ReturnType<typeof world>>, applicationName: string) {
    const server = await startChildServer({
      args: ["--import", "tsx", SELF],
      cwd: ROOT,
      env: { ...process.env, M0810C_CRASH_CHILD: mode, DATABASE_URL: withApplicationName(drillUrl, applicationName), M0810C_TENANT: w.tenantId, M0810C_USER: w.userId, M0810C_PROCESS: w.processId, LOG_LEVEL: "silent" },
      waitForReady: false,
    });
    children.push(server);
    const closed = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
      if (server.child.exitCode !== null || server.child.signalCode !== null) resolve({ code: server.child.exitCode, signal: server.child.signalCode });
      else server.child.once("close", (code, signal) => resolve({ code, signal }));
    });
    return { server, closed };
  }

  async function sessionsOf(applicationName: string): Promise<number> {
    const [row] = await db.$queryRawUnsafe(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE application_name = $1`, applicationName);
    return row.n as number;
  }
  /** Espera a sessão do filho morto sumir (o backend só percebe o cliente morto ao sair da espera). Sem relógio como sincronização: o prazo só vira falha com diagnóstico. */
  async function waitSessionGone(applicationName: string) {
    const deadline = Date.now() + 30_000;
    while ((await sessionsOf(applicationName)) > 0) {
      if (Date.now() > deadline) assert.fail(`a sessão ${applicationName} não sumiu depois da queda`);
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }

  async function state(w: Awaited<ReturnType<typeof world>>) {
    const [row] = await db.$queryRawUnsafe(
      `SELECT (SELECT count(*) FROM parties WHERE tenant_id=$1::uuid)::int AS parties, (SELECT count(*) FROM party_contacts WHERE tenant_id=$1::uuid)::int AS contacts,
              (SELECT count(*) FROM process_party_roles WHERE tenant_id=$1::uuid)::int AS roles, (SELECT count(*) FROM external_lookup_calls WHERE tenant_id=$1::uuid)::int AS calls,
              (SELECT coalesce(sum(used_count),0) FROM external_lookup_daily_usages WHERE tenant_id=$1::uuid AND usage_date=$2::date)::int AS used`, w.tenantId, DAY);
    const reservations = await db.$queryRawUnsafe(`SELECT status, process_id::text AS "processId", user_id::text AS "userId" FROM external_lookup_reservations WHERE tenant_id=$1::uuid ORDER BY created_at`, w.tenantId);
    return { ...row, reservations: reservations.map((r: any) => [r.status, r.processId, r.userId]) };
  }

  async function assertResidue(w: Awaited<ReturnType<typeof world>>, before: { parties: number; contacts: number; roles: number }, label: string) {
    const after = await state(w);
    assert.deepEqual(after.reservations, [["RESERVED", w.processId, w.userId]], `${label}: a reserva fica RESERVED com processo e usuário`);
    assert.deepEqual([after.used, after.calls], [1, 0], `${label}: used 1 e 0 chamadas`);
    assert.deepEqual([after.parties, after.contacts, after.roles], [before.parties, before.contacts, before.roles], `${label}: nada parcial`);
    const service = new ExternalLookupService(repository, { ready: true, source: "dublê", unitCost: "1.250000", currency: "BRL", async lookupOwnerByPlate() { return FOUND; } }, organizationWide, () => new Date(NOW_ISO));
    const me = await service.getMyState(w.actor);
    assert.deepEqual([me.usedToday, me.unsettledToday, me.remainingToday], [1, 1, 2], `${label}: L1`);
    const l3 = await service.listLimits(w.actor, undefined, undefined);
    assert.deepEqual(l3.items.map((item) => [item.userId, item.unsettledToday]), [[w.userId, 1]], `${label}: L3`);
  }

  let crashed: Awaited<ReturnType<typeof world>> | undefined;

  test("[P-4f] A15″: o filho morre depois de o provedor responder e antes de recordResult → RESERVED, used 1, 0 chamadas, L1/L3 com unsettledToday 1", async () => {
    const w = await world(3);
    const before = await state(w);
    const app = `m0810c-crash-f-${process.pid}`;
    const run = await spawnChild("exit-after-response", w, app);
    const status = await run.closed; // "close" vem depois de o stdout acabar: a linha já está lida
    assert.ok(run.server.stdout().split(/\r?\n/).includes("PROVIDER_RESPONDED"), `o dublê respondeu antes da saída: ${run.server.output().slice(-2000)}`);
    assert.equal(status.code, 97, `saída do filho: ${JSON.stringify(status)} ${run.server.stderr().slice(-2000)}`);
    await waitSessionGone(app);
    await assertResidue(w, before, "[P-4f]");
    crashed = w;
  });

  test("[P-4g] A15″: o filho morre DENTRO da transação de recordResult (bloqueado na reserva) → o mesmo estado, nada parcial", async () => {
    const w = await world(3);
    const before = await state(w);
    const app = `m0810c-crash-g-${process.pid}`;
    const run = await spawnChild("block-in-tx", w, app);
    await run.server.waitFor("PROVIDER_RESPONDED");
    const [reservation] = await db.$queryRawUnsafe(`SELECT id::text FROM external_lookup_reservations WHERE tenant_id=$1::uuid AND process_id=$2::uuid AND status='RESERVED'`, w.tenantId, w.processId);
    assert.ok(reservation, "a reserva já existe quando o provedor responde");
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let locked!: () => void;
    const ready = new Promise<void>((resolve) => { locked = resolve; });
    const holding = db.$transaction(async (tx: any) => {
      await tx.$queryRawUnsafe(`SELECT 1 FROM external_lookup_reservations WHERE tenant_id=$1::uuid AND id=$2::uuid FOR UPDATE`, w.tenantId, reservation.id);
      locked();
      await gate;
    }, { timeout: 120_000, maxWait: 60_000 });
    await ready;
    run.server.write("vai");
    await run.server.waitFor("TX_OPEN");
    const probe = createPrismaClient(drillUrl, { max: 1 });
    try {
      await waitForOwnBlockedStatement(probe, { applicationName: app, fragment: "external_lookup_reservations", label: "[P-4g] filho bloqueado em recordResult" });
    } finally { await probe.$disconnect(); }
    await run.server.stop(); // mata a árvore (taskkill /F no Windows; sinal no grupo no Linux) e espera a saída
    await run.closed;
    release();
    await holding;
    await waitSessionGone(app);
    await assertResidue(w, before, "[P-4g]");
  });

  test("[P-4h] A15″: a órfã não é devolvida às cegas por uma busca nova; no dia seguinte de SP sai do hoje e continua RESERVED (M33, M35)", async () => {
    assert.ok(crashed, "depende do estado deixado pelo [P-4f]");
    const w = crashed!;
    const service = new ExternalLookupService(repository, { ready: true, source: "dublê", unitCost: "1.250000", currency: "BRL", async lookupOwnerByPlate() { return { status: "NOT_FOUND", opaqueResult: {} }; } }, organizationWide, () => new Date(NOW_ISO));
    await service.lookupOwner(w.actor, w.processId);
    const after = await state(w);
    assert.deepEqual(after.reservations.map((r: string[]) => r[0]), ["RESERVED", "CONSUMED"], "a órfã continua RESERVED");
    assert.equal(after.used, 2);
    const tomorrow = new ExternalLookupService(repository, { ready: true, source: "dublê", unitCost: "1.250000", currency: "BRL", async lookupOwnerByPlate() { return { status: "NOT_FOUND", opaqueResult: {} }; } }, organizationWide, () => new Date("2026-11-17T03:00:00.000Z"));
    const me = await tomorrow.getMyState(w.actor);
    assert.deepEqual([me.businessDate, me.usedToday, me.unsettledToday], ["2026-11-17", 0, 0]);
    assert.equal((await tomorrow.listLimits(w.actor, undefined, undefined)).items[0]?.unsettledToday, 0);
    assert.deepEqual((await state(w)).reservations.map((r: string[]) => r[0]), ["RESERVED", "CONSUMED"]);
  });
}
