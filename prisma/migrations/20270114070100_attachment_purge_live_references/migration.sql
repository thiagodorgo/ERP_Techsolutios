BEGIN;

ALTER TABLE attachments ADD COLUMN purge_started_at timestamptz(6);
ALTER TABLE attachments ADD CONSTRAINT attachments_purge_start_check CHECK (
  purge_started_at IS NULL OR (purge_requested_at IS NOT NULL AND deleted_at IS NULL)
);

-- A mesma lista alimenta a checagem de retenção, o inventário de FKs e as travas nos escritores.
CREATE FUNCTION attachment_reference_rules()
RETURNS TABLE (source_table regclass, source_column name, reason text, has_fk boolean)
LANGUAGE sql STABLE SET search_path FROM CURRENT AS $$
  VALUES
    ('cash_out_requests'::regclass, 'receipt_id'::name, 'attachment_retained_by_cash_out', false),
    ('release_internal_approval_undos', 'document_id', 'attachment_supports_release', true),
    ('impound_releases', 'authority_document_id', 'attachment_supports_release', true),
    ('process_exits', 'authorization_document_id', 'attachment_supports_release', true),
    ('process_exits', 'order_document_id', 'attachment_supports_release', true),
    ('yard_transfers', 'authorization_document_id', 'attachment_supports_release', true),
    ('process_notifications', 'issue_proof_id', 'attachment_retained_by_reference', true),
    ('impound_presentations', 'closure_proof_id', 'attachment_retained_by_reference', true),
    ('official_signatories', 'attachment_id', 'attachment_retained_by_reference', true),
    ('official_authority_seals', 'attachment_id', 'attachment_retained_by_reference', true),
    ('branches', 'logo_attachment_id', 'attachment_retained_by_reference', false),
    ('release_requirement_checks', 'attachment_id', 'attachment_retained_by_reference', false)
$$;

-- Retratos de atos também contêm referências, mesmo quando a relação não é uma FK.
CREATE FUNCTION attachment_snapshot_ids(snapshot jsonb) RETURNS SETOF text
LANGUAGE sql IMMUTABLE SET search_path FROM CURRENT AS $$
  SELECT lower(value #>> '{}') FROM jsonb_path_query(snapshot, 'lax $.**.attachmentId') AS value
  UNION
  SELECT lower(value #>> '{}') FROM jsonb_path_query(snapshot, 'lax $.**.attachment_id') AS value
  UNION
  SELECT lower(value #>> '{}') FROM jsonb_path_query(snapshot, 'lax $.**.logoAttachmentId') AS value
  UNION
  SELECT lower(value #>> '{}') FROM jsonb_path_query(snapshot, 'lax $.**.functionalCardAttachmentId') AS value
$$;

CREATE FUNCTION attachment_live_reference(p_tenant uuid, p_attachment uuid, p_include_requirements boolean)
RETURNS text
LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
DECLARE
  rule record;
  linked boolean;
BEGIN
  -- Sem regra explícita para as colunas exatas da FK, qualquer expurgo fica bloqueado.
  IF EXISTS (
    SELECT 1 FROM pg_constraint fk
    WHERE fk.contype = 'f' AND fk.confrelid = 'attachments'::regclass
      AND NOT EXISTS (
        SELECT 1
        FROM attachment_reference_rules() known_rule
        JOIN pg_attribute scope ON scope.attrelid = known_rule.source_table AND scope.attname = 'tenant_id'
        JOIN pg_attribute pointer ON pointer.attrelid = known_rule.source_table AND pointer.attname = known_rule.source_column
        JOIN pg_attribute target_scope ON target_scope.attrelid = fk.confrelid AND target_scope.attname = 'tenant_id'
        JOIN pg_attribute target_id ON target_id.attrelid = fk.confrelid AND target_id.attname = 'id'
        WHERE known_rule.has_fk AND fk.conrelid = known_rule.source_table
          AND fk.conkey = ARRAY[scope.attnum, pointer.attnum]
          AND fk.confkey = ARRAY[target_scope.attnum, target_id.attnum]
      )
  ) OR EXISTS (
    SELECT 1
    FROM pg_class source
    JOIN pg_attribute pointer ON pointer.attrelid = source.oid
    WHERE source.relnamespace = (SELECT relnamespace FROM pg_class WHERE oid = 'attachments'::regclass)
      AND source.relkind IN ('r', 'p') AND pointer.attnum > 0 AND NOT pointer.attisdropped
      AND pointer.atttypid = 'uuid'::regtype
      AND (pointer.attname = 'attachment_id' OR right(pointer.attname::text, 14) = '_attachment_id')
      AND NOT EXISTS (
        SELECT 1 FROM attachment_reference_rules() known_rule
        WHERE known_rule.source_table = source.oid AND known_rule.source_column = pointer.attname
      )
  ) THEN
    RETURN 'attachment_reference_rule_missing';
  END IF;

  FOR rule IN SELECT * FROM attachment_reference_rules() LOOP
    -- A projeção de um requisito em aberto pode trocar de anexo com o recálculo de custódia.
    -- Se continuar apontando para o anexo depois do recálculo, a transação é recusada.
    IF rule.source_table = 'release_requirement_checks'::regclass AND NOT p_include_requirements THEN
      CONTINUE;
    END IF;
    -- Autorização revogada não sustenta mais a saída: o documento dela volta a poder ser apagado,
    -- salvo se outra regra desta lista também o citar.
    EXECUTE format('SELECT EXISTS (SELECT 1 FROM %s WHERE tenant_id = $1 AND %I = $2%s)',
      rule.source_table, rule.source_column,
      CASE WHEN rule.source_table = 'impound_releases'::regclass THEN ' AND status <> ''REVOKED''' ELSE '' END
    ) INTO linked USING p_tenant, p_attachment;
    IF linked THEN
      RETURN rule.reason;
    END IF;
  END LOOP;

  IF EXISTS (
    SELECT 1 FROM impound_process_documents d
    WHERE d.tenant_id = p_tenant AND p_attachment::text IN (SELECT attachment_snapshot_ids(d.payload))
  ) OR EXISTS (
    SELECT 1 FROM impound_intake_inspection_versions v
    WHERE v.tenant_id = p_tenant AND p_attachment::text IN (SELECT attachment_snapshot_ids(v.snapshot))
  ) OR EXISTS (
    SELECT 1 FROM impound_manual_settlements s
    WHERE s.tenant_id = p_tenant AND lower(s.receipt_snapshot #>> '{letterhead,logoAttachmentId}') = p_attachment::text
  ) THEN
    RETURN 'attachment_retained_by_reference';
  END IF;

  RETURN NULL;
END
$$;

CREATE FUNCTION attachments_check_purge_mark() RETURNS trigger
LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
DECLARE
  retained_reason text;
BEGIN
  -- A marca e o recálculo são avaliados juntos, no estado que será confirmado.
  IF EXISTS (
    SELECT 1 FROM attachments a WHERE a.tenant_id = NEW.tenant_id AND a.id = NEW.id
      AND a.purge_requested_at = NEW.purge_requested_at AND a.deleted_at IS NULL
  ) THEN
    retained_reason := attachment_live_reference(NEW.tenant_id, NEW.id, true);
    IF retained_reason IS NOT NULL THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = retained_reason;
    END IF;
  END IF;
  RETURN NULL;
END
$$;

CREATE CONSTRAINT TRIGGER attachments_check_purge_mark
  AFTER UPDATE OF purge_requested_at ON attachments
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN (NEW.purge_requested_at IS NOT NULL AND OLD.purge_requested_at IS DISTINCT FROM NEW.purge_requested_at)
  EXECUTE FUNCTION attachments_check_purge_mark();

CREATE CONSTRAINT TRIGGER attachments_check_inserted_purge_mark
  AFTER INSERT ON attachments DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN (NEW.purge_requested_at IS NOT NULL)
  EXECUTE FUNCTION attachments_check_purge_mark();

-- Confere e trava a própria linha que o varredor usa para gravar o início durável da remoção.
-- A marca, sozinha, ainda permite um vínculo tardio. O início da remoção fecha essa janela.
CREATE FUNCTION attachment_lock_new_reference(p_tenant uuid, p_attachment uuid) RETURNS void
LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
DECLARE
  unavailable boolean;
BEGIN
  SELECT a.deleted_at IS NOT NULL OR a.purge_started_at IS NOT NULL INTO unavailable
    FROM attachments a WHERE a.tenant_id = p_tenant AND a.id = p_attachment FOR SHARE;
  IF unavailable THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'attachment_purge_already_started';
  END IF;
END
$$;

CREATE FUNCTION attachment_guard_new_reference() RETURNS trigger
LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
DECLARE
  pointer uuid := (to_jsonb(NEW) ->> TG_ARGV[0])::uuid;
BEGIN
  IF pointer IS NOT NULL THEN
    IF TG_OP = 'INSERT' THEN
      PERFORM attachment_lock_new_reference(NEW.tenant_id, pointer);
    ELSIF (NEW.tenant_id, pointer) IS DISTINCT FROM (OLD.tenant_id, (to_jsonb(OLD) ->> TG_ARGV[0])::uuid) THEN
      PERFORM attachment_lock_new_reference(NEW.tenant_id, pointer);
    END IF;
  END IF;
  RETURN NEW;
END
$$;

DO $$
DECLARE
  rule record;
BEGIN
  FOR rule IN SELECT * FROM attachment_reference_rules() LOOP
    -- Sem a cláusula "UPDATE OF tenant_id, <coluna>": ela grava no pg_depend uma dependência
    -- gatilho→coluna que faz todo rodapé de rollback com DROP COLUMN morrer em 2BP01. Sem o OF,
    -- o gatilho dispara em qualquer UPDATE e a função já compara OLD e NEW, travando só quando o
    -- ponteiro muda de fato — o comportamento é o mesmo.
    EXECUTE format('CREATE TRIGGER %I BEFORE INSERT OR UPDATE ON %s
      FOR EACH ROW EXECUTE FUNCTION attachment_guard_new_reference(%L)',
      'attachment_guard_' || rule.source_column, rule.source_table, rule.source_column);
  END LOOP;
END
$$;

CREATE FUNCTION attachment_guard_snapshot_references() RETURNS trigger
LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
DECLARE
  pointer text;
BEGIN
  FOR pointer IN
    SELECT id FROM attachment_snapshot_ids(to_jsonb(NEW) -> TG_ARGV[0]) AS id
    WHERE id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    ORDER BY id
  LOOP
    PERFORM attachment_lock_new_reference(NEW.tenant_id, pointer::uuid);
  END LOOP;
  RETURN NEW;
END
$$;

CREATE TRIGGER attachment_guard_document_snapshot BEFORE INSERT ON impound_process_documents
  FOR EACH ROW EXECUTE FUNCTION attachment_guard_snapshot_references('payload');
CREATE TRIGGER attachment_guard_inspection_snapshot BEFORE INSERT ON impound_intake_inspection_versions
  FOR EACH ROW EXECUTE FUNCTION attachment_guard_snapshot_references('snapshot');
CREATE TRIGGER attachment_guard_receipt_snapshot BEFORE INSERT ON impound_manual_settlements
  FOR EACH ROW EXECUTE FUNCTION attachment_guard_snapshot_references('receipt_snapshot');

COMMIT;

-- Rollback (runbook): desfaz só o que esta migração criou — gatilhos antes das funções, nunca CASCADE.
-- Os ensaios de migração que voltam por esta tabela ou por colunas com gatilho de guarda executam
-- este rodapé primeiro (da dependente mais nova para a mais antiga), pelo mesmo mecanismo dos demais.
-- ROLLBACK SQL
--   DROP TRIGGER IF EXISTS attachment_guard_receipt_id ON cash_out_requests;
--   DROP TRIGGER IF EXISTS attachment_guard_document_id ON release_internal_approval_undos;
--   DROP TRIGGER IF EXISTS attachment_guard_authority_document_id ON impound_releases;
--   DROP TRIGGER IF EXISTS attachment_guard_authorization_document_id ON process_exits;
--   DROP TRIGGER IF EXISTS attachment_guard_order_document_id ON process_exits;
--   DROP TRIGGER IF EXISTS attachment_guard_authorization_document_id ON yard_transfers;
--   DROP TRIGGER IF EXISTS attachment_guard_issue_proof_id ON process_notifications;
--   DROP TRIGGER IF EXISTS attachment_guard_closure_proof_id ON impound_presentations;
--   DROP TRIGGER IF EXISTS attachment_guard_attachment_id ON official_signatories;
--   DROP TRIGGER IF EXISTS attachment_guard_attachment_id ON official_authority_seals;
--   DROP TRIGGER IF EXISTS attachment_guard_logo_attachment_id ON branches;
--   DROP TRIGGER IF EXISTS attachment_guard_attachment_id ON release_requirement_checks;
--   DROP TRIGGER IF EXISTS attachment_guard_document_snapshot ON impound_process_documents;
--   DROP TRIGGER IF EXISTS attachment_guard_inspection_snapshot ON impound_intake_inspection_versions;
--   DROP TRIGGER IF EXISTS attachment_guard_receipt_snapshot ON impound_manual_settlements;
--   DROP TRIGGER IF EXISTS attachments_check_purge_mark ON attachments;
--   DROP TRIGGER IF EXISTS attachments_check_inserted_purge_mark ON attachments;
--   DROP FUNCTION IF EXISTS attachment_guard_snapshot_references();
--   DROP FUNCTION IF EXISTS attachment_guard_new_reference();
--   DROP FUNCTION IF EXISTS attachment_lock_new_reference(uuid, uuid);
--   DROP FUNCTION IF EXISTS attachments_check_purge_mark();
--   DROP FUNCTION IF EXISTS attachment_live_reference(uuid, uuid, boolean);
--   DROP FUNCTION IF EXISTS attachment_snapshot_ids(jsonb);
--   DROP FUNCTION IF EXISTS attachment_reference_rules();
--   ALTER TABLE attachments DROP CONSTRAINT IF EXISTS attachments_purge_start_check;
--   ALTER TABLE attachments DROP COLUMN IF EXISTS purge_started_at;
