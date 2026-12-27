BEGIN;

-- A conexão de migração deve ver todas as organizações, ou o backfill deve falhar.
SET LOCAL row_security = off;
LOCK TABLE public.fiscal_service_classifications, public.fiscal_tax_rules IN SHARE ROW EXCLUSIVE MODE;

CREATE TABLE public.fiscal_open_occupancy (
  tenant_id uuid NOT NULL,
  fiscal_code text NOT NULL,
  scope_kind text NOT NULL,
  scope_id uuid NOT NULL,
  open_count bigint NOT NULL,
  CONSTRAINT fiscal_open_occupancy_pkey PRIMARY KEY (tenant_id, fiscal_code, scope_kind, scope_id),
  CONSTRAINT fiscal_open_occupancy_count_chk CHECK (open_count >= 0),
  CONSTRAINT fiscal_open_occupancy_scope_chk CHECK (
    (scope_kind = 'CLASSIFICATION' AND scope_id = '00000000-0000-0000-0000-000000000000'::uuid)
    OR scope_kind IN ('GROUP', 'YARD')
  )
);

INSERT INTO public.fiscal_open_occupancy (tenant_id, fiscal_code, scope_kind, scope_id, open_count)
SELECT tenant_id, service_code, 'CLASSIFICATION', '00000000-0000-0000-0000-000000000000'::uuid, count(*)
FROM public.fiscal_service_classifications
WHERE status <> 'RETIRED'
GROUP BY tenant_id, service_code
UNION ALL
SELECT tenant_id, tax_code, scope_type,
  CASE WHEN scope_type = 'GROUP' THEN economic_group_id ELSE yard_id END, count(*)
FROM public.fiscal_tax_rules
WHERE status <> 'RETIRED'
GROUP BY tenant_id, tax_code, scope_type,
  CASE WHEN scope_type = 'GROUP' THEN economic_group_id ELSE yard_id END;

ALTER TABLE public.fiscal_open_occupancy ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fiscal_open_occupancy FORCE ROW LEVEL SECURITY;
CREATE POLICY fiscal_open_occupancy_tenant_isolation ON public.fiscal_open_occupancy
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

CREATE FUNCTION public.fiscal_open_occupancy_guard_write() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF pg_trigger_depth() < 2 THEN
    RAISE insufficient_privilege USING MESSAGE = 'fiscal_open_occupancy is maintained by fiscal source triggers';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER fiscal_open_occupancy_guard_write
  BEFORE INSERT OR UPDATE OR DELETE ON public.fiscal_open_occupancy
  FOR EACH ROW EXECUTE FUNCTION public.fiscal_open_occupancy_guard_write();

CREATE FUNCTION public.fiscal_open_occupancy_track_source() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  classification_scope CONSTANT uuid := '00000000-0000-0000-0000-000000000000';
  old_slot public.fiscal_open_occupancy%ROWTYPE;
  new_slot public.fiscal_open_occupancy%ROWTYPE;
  slot record;
  remaining bigint;
BEGIN
  IF TG_OP <> 'INSERT' AND OLD.status <> 'RETIRED' THEN
    IF TG_TABLE_NAME = 'fiscal_service_classifications' THEN
      old_slot := ROW(OLD.tenant_id, OLD.service_code, 'CLASSIFICATION', classification_scope, 0);
    ELSE
      old_slot := ROW(OLD.tenant_id, OLD.tax_code, OLD.scope_type,
        CASE WHEN OLD.scope_type = 'GROUP' THEN OLD.economic_group_id ELSE OLD.yard_id END, 0);
    END IF;
  END IF;

  IF TG_OP <> 'DELETE' AND NEW.status <> 'RETIRED' THEN
    IF TG_TABLE_NAME = 'fiscal_service_classifications' THEN
      new_slot := ROW(NEW.tenant_id, NEW.service_code, 'CLASSIFICATION', classification_scope, 0);
    ELSE
      new_slot := ROW(NEW.tenant_id, NEW.tax_code, NEW.scope_type,
        CASE WHEN NEW.scope_type = 'GROUP' THEN NEW.economic_group_id ELSE NEW.yard_id END, 0);
    END IF;
  END IF;

  IF old_slot IS NOT DISTINCT FROM new_slot THEN
    RETURN NULL;
  END IF;

  -- Cada operação adquire a trava da sua chave. A ordenação é a mesma para
  -- os dois sentidos de um movimento, inclusive quando o destino ainda não existe.
  FOR slot IN
    SELECT *
    FROM (VALUES
      (old_slot.tenant_id, old_slot.fiscal_code, old_slot.scope_kind, old_slot.scope_id, false),
      (new_slot.tenant_id, new_slot.fiscal_code, new_slot.scope_kind, new_slot.scope_id, true)
    ) AS changes(tenant_id, fiscal_code, scope_kind, scope_id, reserve)
    WHERE changes.tenant_id IS NOT NULL
    ORDER BY tenant_id, fiscal_code COLLATE "C", scope_kind COLLATE "C", scope_id
  LOOP
    IF slot.reserve THEN
      INSERT INTO public.fiscal_open_occupancy AS occupied (tenant_id, fiscal_code, scope_kind, scope_id, open_count)
      VALUES (slot.tenant_id, slot.fiscal_code, slot.scope_kind, slot.scope_id, 1)
      ON CONFLICT (tenant_id, fiscal_code, scope_kind, scope_id) DO UPDATE
        SET open_count = occupied.open_count + 1
        WHERE occupied.open_count = 0;

      IF NOT FOUND THEN
        RAISE unique_violation USING
          MESSAGE = 'fiscal key already occupied',
          CONSTRAINT = 'fiscal_open_occupancy_pkey';
      END IF;
    ELSE
      UPDATE public.fiscal_open_occupancy
      SET open_count = open_count - 1
      WHERE tenant_id = slot.tenant_id AND fiscal_code = slot.fiscal_code
        AND scope_kind = slot.scope_kind AND scope_id = slot.scope_id
      RETURNING open_count INTO STRICT remaining;

      IF remaining = 0 THEN
        DELETE FROM public.fiscal_open_occupancy
        WHERE tenant_id = slot.tenant_id AND fiscal_code = slot.fiscal_code
          AND scope_kind = slot.scope_kind AND scope_id = slot.scope_id;
      END IF;
    END IF;
  END LOOP;

  RETURN NULL;
END;
$$;

-- AFTER ROW só contabiliza escritas efetivamente realizadas pela tabela de origem.
CREATE TRIGGER fiscal_service_classifications_track_occupancy
  AFTER INSERT OR UPDATE OR DELETE ON public.fiscal_service_classifications
  FOR EACH ROW EXECUTE FUNCTION public.fiscal_open_occupancy_track_source();

CREATE TRIGGER fiscal_tax_rules_track_occupancy
  AFTER INSERT OR UPDATE OR DELETE ON public.fiscal_tax_rules
  FOR EACH ROW EXECUTE FUNCTION public.fiscal_open_occupancy_track_source();

COMMIT;
