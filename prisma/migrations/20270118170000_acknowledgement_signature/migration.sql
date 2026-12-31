BEGIN;

-- A assinatura da ciência usa o cofre e a leitura protegida dos anexos existentes.
-- A chave local não muda no reenvio, inclusive quando o recibo do upload se perde.
CREATE UNIQUE INDEX "checklist_ack_signature_client_key"
  ON "checklist_attachments" ("tenant_id", "run_id", "created_by", ("metadata"->>'clientActionId'))
  WHERE "metadata"->>'purpose' = 'acknowledgement_signature';

COMMIT;
