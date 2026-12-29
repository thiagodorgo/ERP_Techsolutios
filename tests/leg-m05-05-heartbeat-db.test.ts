import "dotenv/config";
import { getMemoryUserAccessScopeStoreForTests } from "../src/modules/core-saas/services/user-access-scope.service.js";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test, { after, before } from "node:test";

import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { LEGACY_ARCHIVE_PAYLOAD_SCHEMAS } from "../src/modules/legacy-archive/legacy-archive.types.js";
import { LegacyImportBatchRunner, type RunLegacyImportInput } from "../src/modules/legacy-import/import-batch.runner.js";
import type { M05ArchiveInput } from "../src/modules/legacy-import/importers/m05.import.js";
import { LEGACY_M05_TABLES } from "../src/modules/legacy-import/importers/m05.js";
import { compileLegacyColumnPlan, type LegacyColumnInventoryRow } from "../src/modules/legacy-import/legacy-column-plan.js";
import { LegacyImportLeaseLostError } from "../src/modules/legacy-import/legacy-import-lease.js";
import { legacyM05TaxReader } from "../src/modules/legacy-import/legacy-import-m05-tax-reader.js";
import { PrismaLegacyImportRepository } from "../src/modules/legacy-import/legacy-import-prisma.repository.js";
import { RlsPrismaPayoutRepository } from "../src/modules/payouts/payout-prisma.repository.js";
import { PayoutService } from "../src/modules/payouts/payout.service.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

// B-INT962-M05-HEARTBEAT: a renovação da trava que cai entre o snapshot e o fence do M05 aborta a transação com erro de
// serialização; o repositório repete a transação INTEIRA (no máximo cinco vezes, só por código de erro). A colisão é
// provocada no ponto exato, por interceptação da consulta do fence, nunca por tempo. Papel NOSUPERUSER NOBYPASSRLS.
const NOW = new Date("2026-12-18T15:00:00.000Z");
const clock = () => NOW;

const connectionString = process.env.DATABASE_URL;
assert.ok(connectionString, "B-INT962-M05 -db exige DATABASE_URL em Postgres próprio ou no CI");

let admin: PrismaClient;
let role: EphemeralRole;

before(async () => {
  admin = createPrismaClient(connectionString);
  role = await createEphemeralRole(admin, connectionString);
  const flags = await admin.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>(
    "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname=$1", role.roleName,
  );
  assert.deepEqual(flags, [{ rolsuper: false, rolbypassrls: false }]);
});

after(async () => {
  await role?.drop();
  await admin?.$disconnect();
});

async function organization() {
  const suffix = randomUUID().slice(0, 8);
  const [group, source, tenant, user, approver] = [randomUUID(), randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  const yards = [randomUUID(), randomUUID()];
  await admin.$executeRawUnsafe("INSERT INTO economic_groups (id,name) VALUES ($1::uuid,$2)", group, `Grupo m0505 trava ${suffix}`);
  await admin.$executeRawUnsafe("INSERT INTO tenants (id,name,slug) VALUES ($1::uuid,$2,$3),($4::uuid,$5,$6)",
    source, "Fonte m0505 trava", `m0505hf-${suffix}`, tenant, "Organização m0505 trava", `m0505h-${suffix}`);
  await admin.$executeRawUnsafe("INSERT INTO users (id,tenant_id,name,email) VALUES ($1::uuid,$2::uuid,'Usuária da carga',$3)", user, tenant, `m0505h-${suffix}@example.test`);
  await admin.$executeRawUnsafe("INSERT INTO user_access_scopes (tenant_id,user_id,scope_type,created_by,updated_by,updated_at) VALUES ($1::uuid,$2::uuid,'ORGANIZATION',$2::uuid,$2::uuid,now())", tenant, user);
  await getMemoryUserAccessScopeStoreForTests().replace({ tenantId: tenant, userId: user, actorUserId: user, scopes: [{ scopeType: "ORGANIZATION", resourceId: null }] });
  await admin.$executeRawUnsafe("INSERT INTO economic_group_members (tenant_id,group_id,valid_from) VALUES ($1::uuid,$3::uuid,'2026-01-01'),($2::uuid,$3::uuid,'2026-01-01')", source, tenant, group);
  await admin.$executeRawUnsafe("INSERT INTO economic_group_fiscal_sources (group_id,source_tenant_id) VALUES ($1::uuid,$2::uuid)", group, source);
  await admin.$executeRawUnsafe(
    `INSERT INTO fiscal_tax_rules (tenant_id,economic_group_id,yard_id,scope_type,tax_level,tax_code,rate_percent,regime,status,effective_from,approved_by,approved_at,created_by)
     VALUES ($1::uuid,$2::uuid,NULL,'GROUP','MUNICIPAL','ISS',5,'1','ACTIVE','2026-01-01',$3::uuid,now(),$3::uuid),
            ($1::uuid,$2::uuid,NULL,'GROUP','STATE','ICMS',12,'1','ACTIVE','2026-01-01',$3::uuid,now(),$3::uuid)`,
    source, group, approver,
  );
  const mapBatch = (await admin.$queryRawUnsafe<Array<{ id: string }>>(
    `INSERT INTO legacy_import_batches (tenant_id, source_snapshot, extractor_version, transformer_version, dictionary_version, scope)
     VALUES ($1::uuid, 'synthetic', '1', '1', '1', 'finance') RETURNING id`, tenant,
  ))[0]!.id;
  const sourceSystem = `m05-heartbeat-${suffix}`;
  const payouts = new PayoutService(new RlsPrismaPayoutRepository(role.client as PrismaClient), clock, {
    async listByUserForTenant() { return [{ scope_type: "ORGANIZATION" }]; },
  });
  const actor = { tenantId: tenant, userId: user };
  const branchId = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(admin, tenant);
  for (const [index, yard] of yards.entries()) {
    await admin.$executeRawUnsafe("INSERT INTO yards (id,tenant_id,branch_id,name,address) VALUES ($1::uuid,$2::uuid,$4::uuid,$3,'Endereço sintético')", yard, tenant, `Pátio da carga ${index + 1}`, branchId);
    await admin.legacyRecordMap.create({ data: {
      tenant_id: tenant, source_system: sourceSystem, source_table: "patios", source_key: String(index + 1), source_key_normalized: String(index + 1),
      target_model: "Yard", target_id: yard, relation_type: "1:1", import_batch_id: mapBatch,
    } });
    const recipient = await payouts.createRecipient(actor, { effectiveFrom: "2026-01-01T00:00:00Z", yardId: yard, displayName: `Recebedor da carga ${index + 1}`, paymentAccountRef: "conta-sintetica" });
    await payouts.confirmRecipientAccount(actor, recipient.id, "conta-opaca");
    await payouts.publishYardPayoutProfile(actor, {
      yardId: yard, receiptMode: "PLATFORM_ACCOUNT", shares: [{ recipientId: recipient.id, percentage: "100" }],
    });
  }
  return { tenant, user, yards, mapBatch, sourceSystem, branchId };
}

type Org = Awaited<ReturnType<typeof organization>>;

function m05Source(): Pick<M05ArchiveInput, "inventory" | "rows"> {
  const schema = LEGACY_ARCHIVE_PAYLOAD_SCHEMAS.patios;
  const empty = { ...Object.fromEntries([...schema.payloadFields, ...schema.redactedFields].map((field) => [field, null])), pa_empresa: "empresa" };
  return {
    inventory: LEGACY_M05_TABLES.flatMap((source) => {
      const s = LEGACY_ARCHIVE_PAYLOAD_SCHEMAS[source];
      return [...s.payloadFields, ...s.redactedFields].map((column) => ({ itemId: `${source}.${column}`, description: "historico → HistoricalRecord", usage: "" }));
    }),
    rows: { patios: [{ ...empty, pa_id: "1", pa_perc: "75,25" }, { ...empty, pa_id: "2", pa_perc: "40" }] },
  };
}

const m05Input = (org: Org, batchId = org.mapBatch, actorUserId: string | undefined = org.user): M05ArchiveInput =>
  ({ ...m05Source(), sourceSystem: org.sourceSystem, importBatchId: batchId, actorUserId, sourceOrganizationMap: { empresa: org.branchId } });

/** Escritas da projeção M05 desta organização (o mapa operacional do pátio, criado antes da carga, fica de fora). */
async function m05Written(tenant: string) {
  const count = async (sql: string) => Number((await admin.$queryRawUnsafe<Array<{ n: bigint }>>(sql, tenant))[0]!.n);
  return {
    records: await count("SELECT count(*) AS n FROM historical_records WHERE tenant_id=$1::uuid AND source_table='patios'"),
    maps: await count("SELECT count(*) AS n FROM legacy_record_maps WHERE tenant_id=$1::uuid AND source_table='patios' AND target_model<>'Yard'"),
    historicalMaps: await count("SELECT count(*) AS n FROM legacy_record_maps WHERE tenant_id=$1::uuid AND source_table='patios' AND target_model='HistoricalRecord'"),
    payoutMaps: await count("SELECT count(*) AS n FROM legacy_record_maps WHERE tenant_id=$1::uuid AND source_table='patios' AND target_model='PayoutRule'"),
    issues: await count("SELECT count(*) AS n FROM legacy_import_issues WHERE tenant_id=$1::uuid AND source_table='patios'"),
    drafts: await count("SELECT count(*) AS n FROM payout_rules WHERE tenant_id=$1::uuid AND status='DRAFT'"),
    otherRules: await count("SELECT count(*) AS n FROM payout_rules WHERE tenant_id=$1::uuid AND status<>'DRAFT'"),
  };
}

<<<<<<< HEAD
const NOTHING = { records: 0, maps: 0, issues: 0, drafts: 0, otherRules: 0 };
// Um mapa do histórico e um da regra por pátio.
const ONCE = { records: 2, maps: 4, issues: 0, drafts: 2, otherRules: 0 };
=======
const NOTHING = { records: 0, maps: 0, historicalMaps: 0, payoutMaps: 0, issues: 0, drafts: 0, otherRules: 0 };
const ONCE = { records: 2, maps: 4, historicalMaps: 2, payoutMaps: 2, issues: 0, drafts: 2, otherRules: 0 };
>>>>>>> feat/n9zsrvsrv6

type Work = (tx: object) => Promise<unknown>;
type Hooks = {
  /** Abertura de cada transação M05 (a única em RepeatableRead); recebe a tentativa e a execução real. */
  readonly transaction?: (attempt: number, run: (work: Work) => Promise<unknown>, work: Work) => Promise<unknown>;
  /** Chamado quando o produto está para consultar o fence: o snapshot da tentativa já foi tirado. */
  readonly beforeFence?: (attempt: number) => Promise<void>;
};

/** Cliente real com ganchos só na transação M05; tudo o que não é gancho vai direto ao Prisma. */
function observedClient(hooks: Hooks) {
  const real = role.client as PrismaClient;
  const attempts: string[][] = [];
  const observeTx = (tx: object, attempt: number, log: string[]) => new Proxy(tx, {
    get(target, property) {
      const value = Reflect.get(target, property) as unknown;
      if (property === "$executeRaw" || property === "$queryRaw") {
        return async (...args: unknown[]) => {
          const sql = Array.isArray(args[0]) ? args[0].join("?") : "";
          if (sql.includes("app.current_tenant_id")) log.push("rls");
          else if (sql.includes("legacy_import_tenant_leases") && sql.includes("FOR UPDATE")) {
            log.push("fence");
            await hooks.beforeFence?.(attempt);
          } else log.push("raw");
          return Reflect.apply(value as (...rest: unknown[]) => unknown, target, args) as unknown;
        };
      }
      if (typeof property === "string" && /^[a-z]/.test(property) && property !== "then") log.push(property);
      return value;
    },
  });
  const client = new Proxy(real, {
    get(target, property) {
      if (property !== "$transaction") return Reflect.get(target, property) as unknown;
      return (work: Work, options?: { isolationLevel?: string }) => {
        const open = target.$transaction.bind(target) as unknown as (work: Work, options?: object) => Promise<unknown>;
        if (options?.isolationLevel !== "RepeatableRead") return open(work, options);
        const log: string[] = [];
        attempts.push(log);
        const attempt = attempts.length;
        const observed: Work = (tx) => work(observeTx(tx, attempt, log));
        const run = (inner: Work) => open(inner, options);
        return hooks.transaction ? hooks.transaction(attempt, run, observed) : run(observed);
      };
    },
  }) as PrismaClient;
  return { repository: new PrismaLegacyImportRepository(client, clock, legacyM05TaxReader), attempts };
}

const plainRepository = () => new PrismaLegacyImportRepository(role.client as PrismaClient, clock, legacyM05TaxReader);

const failure = (fields: object, message = "falha simulada") => Object.assign(new Error(message), fields);
const STRUCTURED_FAILURES = {
  P2034: () => failure({ code: "P2034" }),
  "40001 aninhado": () => failure({ code: "P2010", meta: { driverAdapterError: { cause: { originalCode: "40001" } } } }),
  "40P01": () => failure({ cause: { code: "40P01" } }),
  "TransactionWriteConflict aninhado": () => failure({ code: "P2010", meta: { driverAdapterError: { cause: { kind: "TransactionWriteConflict" } } } }),
} as const;

test("M05 heartbeat entre snapshot e fence repete a transação inteira e grava uma vez", async () => {
  const org = await organization();
  const lease = await plainRepository().acquireLeaseForBatch(org.tenant, org.mapBatch);
  const beats: number[] = [];
  const { repository, attempts } = observedClient({
    beforeFence: async (attempt) => {
      if (attempt > 1) return;
      // Outra conexão renova a MESMA trava e confirma, com o snapshot da tentativa 1 já fixado.
      await plainRepository().heartbeatLegacyImportLease(org.tenant, lease);
      beats.push(attempt);
    },
  });
  const result = await repository.projectM05Archive(org.tenant, m05Input(org), lease);
  assert.deepEqual(beats, [1]);
  assert.equal(attempts.length, 2, "a colisão real abortou a primeira transação e a segunda concluiu");
  assert.deepEqual(attempts[0], ["rls", "fence"], "a tentativa abortada não leu nem escreveu domínio");
  assert.equal(result.archived, 2);
  assert.deepEqual(await m05Written(org.tenant), ONCE);
});

test("M05 classifica somente códigos estruturados de serialização, inclusive aninhados", async () => {
  for (const [name, make] of Object.entries(STRUCTURED_FAILURES)) {
    const org = await organization();
    const { repository, attempts } = observedClient({
      transaction: (attempt, run, work) => attempt === 1 ? Promise.reject(make()) : run(work),
    });
    await repository.projectM05Archive(org.tenant, m05Input(org));
    assert.equal(attempts.length, 2, `${name} repete`);
    assert.deepEqual(await m05Written(org.tenant), ONCE, name);
  }
  const org = await organization();
  for (const error of [
    failure({}, "40001 could not serialize access P2034 40P01 TransactionWriteConflict"),
    failure({ code: "P2028" }),
    failure({ code: "P2002", meta: { target: ["40001"], message: "40001" } }),
  ]) {
    const { repository, attempts } = observedClient({ transaction: () => Promise.reject(error) });
    await assert.rejects(repository.projectM05Archive(org.tenant, m05Input(org)), (raised) => raised === error);
    assert.equal(attempts.length, 1, "sem código de serialização, não repete");
  }
  assert.deepEqual(await m05Written(org.tenant), NOTHING);
});

test("M05 não repete erro de domínio nem lease perdida e limita a cinco tentativas", async () => {
  const org = await organization();
  // Domínio: sem ator, o acervo já foi escrito no tx quando a primeira DRAFT exige quem a criou.
  const domain = observedClient({});
  await assert.rejects(
    domain.repository.projectM05Archive(org.tenant, { ...m05Input(org), actorUserId: undefined }),
    /m05_payout_draft_requires_actor/,
  );
  assert.equal(domain.attempts.length, 1);
  const lease = await plainRepository().acquireLeaseForBatch(org.tenant, org.mapBatch);
  const lost = observedClient({});
  await assert.rejects(
    lost.repository.projectM05Archive(org.tenant, m05Input(org), { ...lease, ownerToken: randomUUID() }),
    LegacyImportLeaseLostError,
  );
  assert.equal(lost.attempts.length, 1);
  // Esgotamento com colisão REAL em toda tentativa: a trava é renovada antes de cada fence.
  const exhausted = observedClient({ beforeFence: () => plainRepository().heartbeatLegacyImportLease(org.tenant, lease) });
  await assert.rejects(exhausted.repository.projectM05Archive(org.tenant, m05Input(org), lease));
  assert.equal(exhausted.attempts.length, 5);
  // No teto, quem chamou recebe a quinta falha, não a primeira.
  const raised: Error[] = [];
  const last = observedClient({ transaction: () => {
    raised.push(STRUCTURED_FAILURES.P2034());
    return Promise.reject(raised.at(-1));
  } });
  await assert.rejects(last.repository.projectM05Archive(org.tenant, m05Input(org), lease), (error) => error === raised[4]);
  assert.equal(raised.length, 5);
  assert.deepEqual(await m05Written(org.tenant), NOTHING);
});

test("runner retoma o mesmo lote após esgotamento sem escrita parcial nem duplicata", async () => {
  const org = await organization();
  const columns = compileLegacyColumnPlan(readInventory());
  const tables = syntheticTables(columns);
  const input: RunLegacyImportInput = {
    tenantId: org.tenant, sourceSystem: org.sourceSystem, sourceSnapshot: "m05-heartbeat", extractorVersion: "extractor-v1",
    transformerVersion: "transformer-v1", dictionaryVersion: "dictionary-v1", scope: "archive", columns, tables,
    manifest: Object.fromEntries(tables.map((table) => [table.name, table.rows.length])),
    sourceOrganizationMapVersion: "synthetic-approved-map-v1", sourceOrganizationMap: { empresa: org.branchId },
    actorUserId: org.user, m05Projection: m05Source(),
  };
  // Pior caso: cada tentativa faz TODAS as escritas do M05 no banco e só então falha, antes de confirmar.
  const writtenInside: number[] = [];
  const failing = observedClient({
    transaction: (_attempt, run, work) => run(async (tx) => {
      await work(tx);
      writtenInside.push(await (tx as PrismaClient).payoutRule.count({ where: { tenant_id: org.tenant } }));
      throw STRUCTURED_FAILURES["40001 aninhado"]();
    }),
  });
  await assert.rejects(new LegacyImportBatchRunner(failing.repository).run(input), /falha simulada/);
  assert.equal(failing.attempts.length, 5);
  assert.deepEqual(writtenInside, [2, 2, 2, 2, 2], "cada tentativa partiu do zero e escreveu dentro da própria transação");
  assert.deepEqual(await m05Written(org.tenant), NOTHING);

  const failed = await admin.legacyImportBatch.findFirstOrThrow({ where: { tenant_id: org.tenant, source_snapshot: "m05-heartbeat" } });
  assert.equal(failed.state, "failed");
  assert.equal(await leaseCount(org.tenant), 0, "a trava foi liberada");
  const archivedBefore = await admin.historicalRecord.count({ where: { tenant_id: org.tenant } });
  assert.ok(archivedBefore > 0, "os checkpoints anteriores ao M05 ficaram confirmados");

  const resumed = await new LegacyImportBatchRunner(plainRepository()).run({ ...input, existingBatchId: failed.id });
  assert.equal(resumed.id, failed.id);
  assert.equal(resumed.state, "done");
  assert.deepEqual(await m05Written(org.tenant), ONCE);
  assert.equal(await admin.historicalRecord.count({ where: { tenant_id: org.tenant } }), archivedBefore + ONCE.records);
  assert.equal(await leaseCount(org.tenant), 0);

  // Terceira passagem no mesmo lote: nada a acrescentar.
  await new LegacyImportBatchRunner(plainRepository()).run({ ...input, existingBatchId: failed.id });
  assert.deepEqual(await m05Written(org.tenant), ONCE);
});

test("nova tentativa refaz RLS e fence; lease tomada falha fechado entre organizações", async () => {
  const [org, other] = [await organization(), await organization()];
  const lease = await plainRepository().acquireLeaseForBatch(org.tenant, org.mapBatch);
  const otherLease = await plainRepository().acquireLeaseForBatch(other.tenant, other.mapBatch);
  // Outra carga toma a trava depois do snapshot: a tentativa 1 colide; a 2 enxerga o dono novo e recusa.
  const taken = observedClient({
    beforeFence: async (attempt) => {
      if (attempt > 1) return;
      await admin.$executeRawUnsafe(
        "UPDATE legacy_import_tenant_leases SET owner_token=$2::uuid, generation=generation+1 WHERE tenant_id=$1::uuid", org.tenant, randomUUID(),
      );
    },
  });
  await assert.rejects(taken.repository.projectM05Archive(org.tenant, m05Input(org), lease), LegacyImportLeaseLostError);
  assert.deepEqual(taken.attempts, [["rls", "fence"], ["rls", "fence"]], "contexto da organização e fence refeitos, nada de domínio");
  assert.deepEqual(await m05Written(org.tenant), NOTHING);

  // Trava e lote de outra organização não servem: falha fechado, sem repetição e sem linha em nenhuma das duas.
  const crossed = observedClient({});
  await assert.rejects(crossed.repository.projectM05Archive(org.tenant, m05Input(org, other.mapBatch), otherLease), LegacyImportLeaseLostError);
  assert.equal(crossed.attempts.length, 1);
  assert.deepEqual(await m05Written(org.tenant), NOTHING);

  // A outra organização, com colisão na própria trava, conclui e grava só nela.
  const own = observedClient({
    beforeFence: async (attempt) => {
      if (attempt === 1) await plainRepository().heartbeatLegacyImportLease(other.tenant, otherLease);
    },
  });
  await own.repository.projectM05Archive(other.tenant, m05Input(other), otherLease);
  assert.equal(own.attempts.length, 2);
  for (const log of own.attempts) assert.deepEqual(log.slice(0, 2), ["rls", "fence"], "RLS e fence antes do domínio em toda tentativa");
  assert.deepEqual(await m05Written(other.tenant), ONCE);
  assert.deepEqual(await m05Written(org.tenant), NOTHING);
  const drafts = await admin.payoutRule.findMany({ where: { tenant_id: other.tenant }, select: { yard_id: true } });
  assert.deepEqual(new Set(drafts.map((row) => row.yard_id)), new Set(other.yards));
});

async function leaseCount(tenant: string): Promise<number> {
  return Number((await admin.$queryRawUnsafe<Array<{ n: bigint }>>("SELECT count(*) AS n FROM legacy_import_tenant_leases WHERE tenant_id=$1::uuid", tenant))[0]!.n);
}

function syntheticTables(columns: ReturnType<typeof compileLegacyColumnPlan>) {
  const byTable = new Map<string, ReturnType<typeof compileLegacyColumnPlan>[number][]>();
  for (const column of columns) byTable.set(column.table, [...(byTable.get(column.table) ?? []), column]);
  return [...byTable.keys()].sort().map((name) => {
    const selected = byTable.get(name)!;
    const usable = (column: (typeof selected)[number]) => column.destination !== "structure_only" && column.destination !== "money_transport";
    const key = selected.find(usable)?.column ?? selected[0]!.column;
    const rows = selected.some(usable)
      ? [Object.fromEntries(selected.map((column) => [
          column.column,
          column.column === key ? "1" : !usable(column) || /(?:^|_)empresa$|(?:^|_)matriz$/.test(column.column) ? "" : `synthetic-${column.column}`,
        ]))]
      : [];
    return { name, keyColumns: [key], rows };
  });
}

function readInventory(): readonly LegacyColumnInventoryRow[] {
  return readFileSync(new URL("../docs/migracao-legado/inventario-esquema-m14.csv", import.meta.url), "utf8")
    .replaceAll("\r\n", "\n").trimEnd().split("\n").slice(1).map((line) => {
      const fields = line.split(";");
      return { itemId: fields[0]!, description: fields[3]!, usage: fields[5]! };
    });
}
