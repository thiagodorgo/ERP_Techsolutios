import { randomUUID } from "node:crypto";

import type { PrismaClient } from "@prisma/client";

import { PrismaLegacyImportRepository } from "../../src/modules/legacy-import/legacy-import-prisma.repository.js";
import type { RunLegacyImportInput } from "../../src/modules/legacy-import/import-batch.runner.js";
import type { M03ArchiveSource } from "../../src/modules/legacy-import/importers/m03.import.js";
import {
  m03RehearsalCounters, m03RehearsalInput, m03RehearsalLoader, m03RehearsalState, reconcileM03Rehearsal,
} from "../../scripts/legacy-import/m03-rehearsal.mjs";

export type M03RehearsalRows = M03ArchiveSource["rows"];

/** Organização vazia, só para o teste; as cargas usam o papel sem BYPASSRLS. */
export async function openM03RehearsalOrganization(admin: PrismaClient, appClient: PrismaClient, rows: M03RehearsalRows) {
  const tenant = await admin.tenant.create({ data: { name: "Ensaio sintético M03", slug: "m03-ensaio-" + randomUUID() } });
  const input = await m03RehearsalInput(rows, {
    tenantId: tenant.id, sourceSnapshot: "m03-rehearsal-synthetic",
  }) as unknown as RunLegacyImportInput;
  return { tenantId: tenant.id, input, repository: new PrismaLegacyImportRepository(appClient) };
}

export async function readM03Records(admin: PrismaClient, tenantId: string) {
  const records = await admin.historicalRecord.findMany({
    where: { tenant_id: tenantId }, orderBy: [{ source_table: "asc" }, { source_key: "asc" }],
  });
  return records.map((record) => ({
    id: record.id, table: record.source_table, key: record.source_key,
    periodState: record.period_state, payload: record.payload as Record<string, unknown>,
  }));
}

/** Conta as linhas da organização em TODA tabela que tem `tenant_id`, sem lista escrita à mão. */
export async function countOrganizationRows(admin: PrismaClient, tenantId: string): Promise<Record<string, number>> {
  const tables = await admin.$queryRaw<Array<{ name: string }>>`
    SELECT c.relname::text AS name FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped
     WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') ORDER BY c.relname`;
  const counts: Record<string, number> = {};
  for (const { name } of tables) {
    const [row] = await admin.$queryRawUnsafe<Array<{ total: number }>>(
      `SELECT count(*)::int AS total FROM public."${name.replaceAll('"', '""')}" WHERE tenant_id::text = $1`, tenantId,
    );
    if (row!.total > 0) counts[name] = row!.total;
  }
  return counts;
}

export async function clearM03Import(admin: PrismaClient, tenantId: string): Promise<void> {
  const where = { tenant_id: tenantId };
  await admin.legacyImportTenantLease.deleteMany({ where });
  await admin.historicalLink.deleteMany({ where });
  await admin.legacyRecordMap.deleteMany({ where });
  await admin.legacyImportIssue.deleteMany({ where });
  await admin.historicalRecord.deleteMany({ where });
  await admin.legacyImportBatch.deleteMany({ where });
}

/** Destino do ensaio sobre o PostgreSQL descartável do CI. */
export async function createM03DbRehearsalTarget(admin: PrismaClient, appClient: PrismaClient, rows: M03RehearsalRows) {
  const organization = await openM03RehearsalOrganization(admin, appClient, rows);
  const { tenantId, input, repository } = organization;
  const findBatch = () => admin.legacyImportBatch.findFirst({ where: { tenant_id: tenantId } });
  return {
    tenantId,
    snapshot: async () => {
      const state = m03RehearsalState(await readM03Records(admin, tenantId), m03RehearsalCounters(await findBatch()));
      return { ...state, counts: { ...state.counts, ...await countOrganizationRows(admin, tenantId) } };
    },
    load: m03RehearsalLoader(repository, async () => input, async () => (await findBatch())?.id),
    reconcile: async () => reconcileM03Rehearsal(rows, await readM03Records(admin, tenantId)),
    restoreBaseline: () => clearM03Import(admin, tenantId),
  };
}
