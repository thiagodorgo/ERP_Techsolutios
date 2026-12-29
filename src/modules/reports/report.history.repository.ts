import { Prisma } from "@prisma/client";

import { M04_FINANCIAL_REPORT_CONTRACT as contract } from "../legacy-import/m04-financial-report.contract.js";
import { LEGACY_M04_PAIR_CLAIM_ACTOR_ID } from "../legacy-import/importers/m04.import.js";

const entryActionPattern = contract.actionPrefix + "%";
const allowedEvidence = Prisma.join(Object.entries(contract.evidenceVersions).map(([table, version]) =>
  Prisma.sql`(${contract.archivePrefix + table}, ${version})`));

// Work from committed ledger targets, never from an archive payload. A title
// with two origins still has one ledger ID. Only excluded IDs leave this query.
export async function readUnconfirmedM04TitleIds(tx: Prisma.TransactionClient, tenantId: string): Promise<string[]> {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    WITH effect_maps AS (
      SELECT m.tenant_id, m.source_system, m.source_table, m.source_key, m.target_model, m.target_id,
        m.relation_type = '1:1' AND b.state = ${contract.doneState} AND NOT b.dry_run
          AND b.finished_at IS NOT NULL AND b.checkpoint->'complete' = 'true'::jsonb
          AND jsonb_typeof(b.checkpoint->'m04') = 'object' AS finished
      FROM legacy_record_maps m
      JOIN legacy_import_batches b ON b.tenant_id = m.tenant_id AND b.id = m.import_batch_id
      WHERE m.tenant_id = ${tenantId}::uuid
        AND left(m.source_table, length(${contract.archivePrefix})) = ${contract.archivePrefix}
        AND m.target_model IN (${contract.titleModel}, ${contract.entryModel}, ${contract.adjustmentModel})
    ),
    evidence AS (
      SELECT m.tenant_id, m.source_system, m.source_table, m.source_key, h.source_key AS revision_key,
        (h.source_table, h.payload_schema_version) IN (${allowedEvidence}) AS compatible
      FROM legacy_record_maps m
      JOIN historical_records h ON h.tenant_id = m.tenant_id AND h.id = m.target_id
        AND h.source_system = m.source_system AND h.source_table = m.source_table
      WHERE m.tenant_id = ${tenantId}::uuid AND m.target_model = ${contract.archivedEvidenceModel}
        AND m.relation_type = '1:N'
        AND left(m.source_table, length(${contract.archivePrefix})) = ${contract.archivePrefix}
    ),
    proven AS (
      SELECT effect.*
      FROM effect_maps effect
      WHERE effect.finished
        -- A reconciliação financeira G ainda não publica confirmação por lote.
        AND FALSE
        AND EXISTS (
          SELECT 1 FROM evidence e
          WHERE e.tenant_id = effect.tenant_id AND e.source_system = effect.source_system
            AND e.source_table = effect.source_table AND e.compatible
            AND CASE WHEN effect.target_model = ${contract.adjustmentModel}
              THEN e.revision_key = effect.source_key ELSE e.source_key = effect.source_key END
        )
        AND NOT EXISTS (
          SELECT 1 FROM evidence e
          WHERE e.tenant_id = effect.tenant_id AND e.source_system = effect.source_system
            AND e.source_table = effect.source_table AND NOT e.compatible
            AND CASE WHEN effect.target_model = ${contract.adjustmentModel}
              THEN e.revision_key = effect.source_key ELSE e.source_key = effect.source_key END
        )
    ),
    imported_titles AS (
      SELECT m.tenant_id, m.target_id AS id FROM effect_maps m WHERE m.target_model = ${contract.titleModel}
      UNION
      SELECT t.tenant_id, t.id
      FROM financial_title_launches l
      JOIN financial_titles t ON t.tenant_id = l.tenant_id AND t.launch_id = l.id
      WHERE l.tenant_id = ${tenantId}::uuid AND l.created_by = ${LEGACY_M04_PAIR_CLAIM_ACTOR_ID}::uuid
        AND l.client_action_id LIKE ${entryActionPattern}
    )
    SELECT t.id FROM imported_titles t
    WHERE NOT EXISTS (
      SELECT 1 FROM proven m WHERE m.tenant_id = t.tenant_id AND m.target_id = t.id
        AND m.target_model = ${contract.titleModel}
    )
    OR EXISTS (
      SELECT 1 FROM effect_maps m WHERE m.tenant_id = t.tenant_id AND m.target_id = t.id
        AND m.target_model = ${contract.titleModel} AND NOT EXISTS (
          SELECT 1 FROM proven p WHERE p.tenant_id = m.tenant_id AND p.target_id = m.target_id
            AND p.target_model = m.target_model AND p.source_system = m.source_system
            AND p.source_table = m.source_table AND p.source_key = m.source_key
        )
    )
    OR EXISTS (
      SELECT 1 FROM financial_entries e
      WHERE e.tenant_id = t.tenant_id AND e.title_id = t.id AND e.deleted_at IS NULL
        AND e.client_action_id LIKE ${entryActionPattern}
        AND NOT EXISTS (
          SELECT 1 FROM proven payment
          JOIN proven title ON title.tenant_id = payment.tenant_id
            AND title.source_system = payment.source_system AND title.source_table = payment.source_table
            AND title.source_key = payment.source_key AND title.target_model = ${contract.titleModel}
          WHERE payment.tenant_id = e.tenant_id AND payment.target_id = e.id
            AND payment.target_model = ${contract.entryModel} AND title.target_id = t.id
        )
    )
    OR EXISTS (
      SELECT 1 FROM financial_title_changes c JOIN effect_maps m
        ON m.tenant_id = c.tenant_id AND m.target_id = c.id AND m.target_model = ${contract.adjustmentModel}
      WHERE c.tenant_id = t.tenant_id AND c.title_id = t.id
        AND NOT EXISTS (
          SELECT 1 FROM proven p WHERE p.tenant_id = m.tenant_id AND p.target_id = m.target_id
            AND p.target_model = m.target_model AND p.source_system = m.source_system
            AND p.source_table = m.source_table AND p.source_key = m.source_key
        )
    )
  `;
  return rows.map(({ id }) => id);
}
