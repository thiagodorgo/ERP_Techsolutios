BEGIN;

CREATE OR REPLACE FUNCTION impound_presentations_record_original() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  -- O escritor da importação grava a versão 1 completa na mesma transação.
  IF NEW.origin = 'LEGACY_IMPORT' THEN
    RETURN NEW;
  END IF;
  INSERT INTO impound_presentation_versions (
    tenant_id, presentation_id, process_id, version, kind, snapshot,
    previous_due_at, due_at, recorded_by, recorded_at
  )
  SELECT NEW.tenant_id, NEW.id, NEW.process_id, 1, 'ORIGINAL',
    jsonb_build_object(
      'vehiclePlate', p.vehicle_plate, 'vehicleBrand', p.vehicle_brand, 'vehicleModel', p.vehicle_model,
      'vehicleColor', p.vehicle_color, 'vehicleChassis', p.vehicle_chassis, 'vehicleRenavam', p.vehicle_renavam,
      'ownerName', coalesce(owner.snapshot->>'displayName', p.owner_name),
      'ownerDocument', owner.snapshot->>'documentKey',
      'ownerCnh', jsonb_path_query_first(owner.snapshot, '$.documents[*] ? (@.type == "CNH")')->>'value',
      'ownerPhone', jsonb_path_query_first(owner.snapshot, '$.contacts[*] ? (@.kind == "PHONE")')->>'phone',
      'ownerPostalCode', coalesce(address.value->>'postalCode', p.owner_postal_code),
      'ownerStreet', coalesce(address.value->>'street', p.owner_street),
      'ownerNumber', coalesce(address.value->>'number', p.owner_number),
      'ownerComplement', coalesce(address.value->>'complement', p.owner_complement),
      'ownerNeighborhood', coalesce(address.value->>'neighborhood', p.owner_neighborhood),
      'ownerCity', coalesce(address.value->>'city', p.owner_city),
      'ownerState', coalesce(address.value->>'state', p.owner_state),
      'releasedAt', to_char(r.released_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'dueAt', to_char(NEW.due_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
    ),
    NEW.due_at, NEW.due_at, NEW.created_by, NEW.created_at
  FROM impound_processes p
  JOIN impound_releases r ON r.tenant_id = p.tenant_id AND r.process_id = p.id AND r.id = NEW.release_id
  LEFT JOIN LATERAL (
    SELECT role.snapshot FROM process_party_roles role
    WHERE role.tenant_id = p.tenant_id AND role.process_id = p.id AND role.role = 'OWNER' AND role.ended_at IS NULL
    ORDER BY role.effective_at DESC, role.id DESC LIMIT 1
  ) owner ON true
  CROSS JOIN LATERAL (
    SELECT jsonb_path_query_first(owner.snapshot, '$.contacts[*] ? (@.kind == "ADDRESS")') AS value
  ) address
  WHERE p.tenant_id = NEW.tenant_id AND p.id = NEW.process_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Presentation original requires its process and release';
  END IF;
  RETURN NEW;
END
$$;

CREATE OR REPLACE FUNCTION impound_presentations_require_closure_evidence() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND (OLD.presented_at IS NOT NULL OR OLD.voided_at IS NOT NULL) THEN
    IF (NEW.presented_at, NEW.presented_by, NEW.presented_reason, NEW.voided_at,
        NEW.voided_by, NEW.void_reason, NEW.closure_proof_id)
       IS DISTINCT FROM (OLD.presented_at, OLD.presented_by, OLD.presented_reason, OLD.voided_at,
                         OLD.voided_by, OLD.void_reason, OLD.closure_proof_id) THEN
      RAISE EXCEPTION 'Recorded presentation closure evidence is immutable' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.presented_at IS NULL AND NEW.voided_at IS NULL THEN
    RETURN NEW;
  END IF;
  -- A versão é gravada após a abertura e vinculada junto com a baixa.
  -- O vínculo de aviso não qualifica a baixa.
  IF TG_OP = 'UPDATE' AND NEW.origin = 'LEGACY_IMPORT'
    AND NEW.legacy_closure_version_id IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM impound_presentation_versions v
      WHERE v.tenant_id = NEW.tenant_id AND v.process_id = NEW.process_id
        AND v.presentation_id = NEW.id AND v.id = NEW.legacy_closure_version_id
        AND v.kind = 'LEGACY_IMPORT'
        AND v.snapshot @> jsonb_build_object('origin', NEW.origin, 'legacySourceKey', NEW.legacy_source_key)
        AND CASE v.snapshot->>'closure'
          WHEN 'PRESENTED' THEN NEW.voided_at IS NULL
            AND NEW.presented_at = (v.snapshot->>'presentedAt')::timestamptz
          WHEN 'VOIDED' THEN NEW.presented_at IS NULL
            AND NEW.voided_at = (v.snapshot->>'voidedAt')::timestamptz
          ELSE false
        END
    ) THEN
    RETURN NEW;
  END IF;
  -- A custódia de retorno já fecha automaticamente a obrigação. O próprio
  -- dossiê RETURNED é a fonte do fechamento automático, que não é uma baixa manual.
  IF TG_OP = 'UPDATE' AND NEW.voided_at IS NULL AND NEW.closure_proof_id IS NULL
    AND NEW.presented_reason IS NULL AND EXISTS (
      SELECT 1 FROM impound_releases r
      WHERE r.tenant_id = NEW.tenant_id AND r.process_id = NEW.process_id
        AND r.id = NEW.release_id AND r.kind = 'FOR_REPAIR' AND r.status = 'RETURNED'
    ) THEN
    RETURN NEW;
  END IF;
  IF NEW.closure_proof_id IS NULL OR (
    NEW.presented_at IS NOT NULL AND (NEW.presented_by IS NULL OR NEW.presented_reason IS NULL)
  ) OR (
    NEW.voided_at IS NOT NULL AND (NEW.voided_by IS NULL OR NEW.void_reason IS NULL)
  ) THEN
    RAISE EXCEPTION 'Presentation closure requires an author, reason and stored proof' USING ERRCODE = '23514';
  END IF;
  PERFORM id FROM attachments
  WHERE tenant_id = NEW.tenant_id AND id = NEW.closure_proof_id
    AND entity_type = 'impound_presentation' AND entity_id = NEW.id AND status = 'stored' AND deleted_at IS NULL
  FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Presentation closure proof does not belong to the act' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;

COMMIT;
