import type { Prisma } from "@prisma/client";

export type M09ReadinessSnapshot = Readonly<{
  batch: Readonly<{
    id: string; tenantId: string; sourceSnapshot: string; scope: string;
    extractorVersion: string; transformerVersion: string; dictionaryVersion: string;
    mappingVersion: string | null; state: string; dryRun: boolean;
  }>;
  originals: readonly Readonly<{
    id: string; sourceSystem: string; sourceTable: string; sourceKey: string; integritySha256: string | null;
  }>[];
  maps: readonly Readonly<{
    id: string; sourceSystem: string; sourceTable: string; sourceKey: string; targetModel: string; targetId: string;
  }>[];
  processes: readonly Readonly<{ id: string }>[];
}>;

/** Recebe a transação da virada. Uma instrução SQL = um único retrato MVCC, inclusive em ReadCommitted. */
export class M09ReadinessRepository {
  async readSnapshot(
    tx: Pick<Prisma.TransactionClient, "$queryRaw">, tenantId: string, batchId: string,
  ): Promise<M09ReadinessSnapshot | undefined> {
    const [row] = await tx.$queryRaw<{ snapshot: M09ReadinessSnapshot }[]>`
      SELECT jsonb_build_object(
        'batch', jsonb_build_object(
          'id', b.id, 'tenantId', b.tenant_id, 'sourceSnapshot', b.source_snapshot, 'scope', b.scope,
          'extractorVersion', b.extractor_version, 'transformerVersion', b.transformer_version,
          'dictionaryVersion', b.dictionary_version, 'mappingVersion', b.source_organization_map_version,
          'state', b.state, 'dryRun', b.dry_run
        ),
        'originals', COALESCE((
          SELECT jsonb_agg(jsonb_build_object(
            'id', h.id, 'sourceSystem', h.source_system, 'sourceTable', h.source_table,
            'sourceKey', h.source_key, 'integritySha256', h.integrity_sha256
          ) ORDER BY h.id)
          FROM historical_records h
          WHERE h.tenant_id = ${tenantId}::uuid AND h.import_batch_id = b.id
        ), '[]'::jsonb),
        'maps', COALESCE((
          SELECT jsonb_agg(jsonb_build_object(
            'id', m.id, 'sourceSystem', m.source_system, 'sourceTable', m.source_table,
            'sourceKey', m.source_key, 'targetModel', m.target_model, 'targetId', m.target_id
          ) ORDER BY m.id)
          FROM legacy_record_maps m
          WHERE m.tenant_id = ${tenantId}::uuid AND m.import_batch_id = b.id
        ), '[]'::jsonb),
        'processes', COALESCE((
          SELECT jsonb_agg(jsonb_build_object('id', p.id) ORDER BY p.id)
          FROM impound_processes p
          WHERE p.tenant_id = ${tenantId}::uuid AND EXISTS (
            SELECT 1 FROM legacy_record_maps pm
            WHERE pm.tenant_id = ${tenantId}::uuid AND pm.import_batch_id = b.id
              AND pm.target_model = 'ImpoundProcess' AND pm.target_id = p.id
          )
        ), '[]'::jsonb)
      ) AS snapshot
      FROM legacy_import_batches b
      WHERE b.tenant_id = ${tenantId}::uuid AND b.id = ${batchId}::uuid
    `;
    return row?.snapshot;
  }
}
