-- Deserto encerra o lote do edital. A retirada já usa withdrawn_at.
-- Reversão: restaurar o backup dos lotes encerrados antes de remover as colunas.
BEGIN;

ALTER TABLE auction_lots
  ADD COLUMN close_reason TEXT,
  ADD COLUMN closed_at TIMESTAMPTZ(6),
  ADD CONSTRAINT auction_lots_close_reason_chk CHECK (
    (close_reason IS NULL AND closed_at IS NULL)
    OR (close_reason IS NOT NULL AND close_reason = 'DESERTED' AND closed_at IS NOT NULL AND status = 'CANCELLED')
  );

SET LOCAL row_security = off;

-- Vínculo pelo edital da tentativa e pelo evento encadeado. Um deserto
-- anterior à inclusão, ou de outro evento, não encerra o lote.
WITH deserted AS (
  SELECT lot.id, lot.tenant_id, min(action.occurred_at) AS closed_at
  FROM auction_lots AS lot
  JOIN impound_processes AS process
    ON process.tenant_id = lot.tenant_id AND process.id = lot.process_id
  JOIN auction_edicts AS edict
    ON edict.tenant_id = lot.tenant_id AND edict.process_id = lot.process_id AND edict.event_id = lot.event_id
  JOIN auction_attempts AS attempt
    ON attempt.tenant_id = edict.tenant_id AND attempt.process_id = edict.process_id AND attempt.round_number = edict.round_number
  JOIN custody_events AS action
    ON action.tenant_id = lot.tenant_id AND action.process_id = lot.process_id
    AND action.type = 'AUCTION_CLOSED' AND action.payload->>'attemptId' = attempt.id::text
    AND action.payload->>'outcome' = 'DESERTED' AND action.occurred_at >= lot.created_at
  WHERE lot.status = 'PLANNED' AND lot.withdrawn_at IS NULL AND attempt.outcome = 'DESERTED'
    AND process.status IN ('ACTIVE_CUSTODY', 'AUCTION_ELIGIBLE', 'DIRECT_RECYCLING')
    AND NOT EXISTS (
      SELECT 1 FROM auction_attempts AS sale
      LEFT JOIN auction_edicts AS sale_edict
        ON sale_edict.tenant_id = sale.tenant_id AND sale_edict.process_id = sale.process_id
        AND sale_edict.round_number = sale.round_number
      WHERE sale.tenant_id = lot.tenant_id AND sale.process_id = lot.process_id AND sale.outcome = 'SOLD'
        AND (sale_edict.event_id = lot.event_id OR sale_edict.event_id IS NULL)
    )
  GROUP BY lot.id, lot.tenant_id
)
UPDATE auction_lots AS lot
SET status = 'CANCELLED', close_reason = 'DESERTED', closed_at = deserted.closed_at, updated_at = now()
FROM deserted
WHERE lot.tenant_id = deserted.tenant_id AND lot.id = deserted.id;

COMMIT;
