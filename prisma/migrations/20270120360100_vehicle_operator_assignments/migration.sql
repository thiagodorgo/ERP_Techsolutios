BEGIN;

CREATE TABLE vehicle_operator_assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  vehicle_id uuid NOT NULL,
  operator_user_id uuid NOT NULL,
  started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  started_by uuid NOT NULL,
  ended_at timestamptz,
  ended_by uuid,
  end_reason text CHECK (end_reason IN ('replaced', 'released', 'user_inactive', 'vehicle_inactive')),
  FOREIGN KEY (tenant_id, vehicle_id) REFERENCES vehicles(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, operator_user_id) REFERENCES users(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, started_by) REFERENCES users(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, ended_by) REFERENCES users(tenant_id, id) ON DELETE RESTRICT,
  CHECK (ended_at IS NULL OR ended_at >= started_at),
  CHECK ((ended_at IS NULL AND ended_by IS NULL AND end_reason IS NULL) OR (ended_at IS NOT NULL AND end_reason IS NOT NULL))
);
CREATE UNIQUE INDEX vehicle_operator_assignments_one_open_vehicle
  ON vehicle_operator_assignments(tenant_id, vehicle_id) WHERE ended_at IS NULL;
CREATE UNIQUE INDEX vehicle_operator_assignments_one_open_operator
  ON vehicle_operator_assignments(tenant_id, operator_user_id) WHERE ended_at IS NULL;
CREATE INDEX vehicle_operator_assignments_history ON vehicle_operator_assignments(tenant_id, vehicle_id, started_at DESC);
ALTER TABLE vehicle_operator_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE vehicle_operator_assignments FORCE ROW LEVEL SECURITY;
CREATE POLICY vehicle_operator_assignments_tenant ON vehicle_operator_assignments
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

CREATE FUNCTION close_inactive_vehicle_operator_assignment() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public AS $$
DECLARE previous_tenant text := current_setting('app.current_tenant_id', true);
BEGIN
  -- O alvo vem exclusivamente da linha desativada, inclusive na administração de plataforma.
  -- Sem privilégio elevado: quem desativa já escreve nesta tabela, e o contexto abaixo satisfaz a política de RLS.
  PERFORM set_config('app.current_tenant_id', NEW.tenant_id::text, true);
  IF TG_TABLE_NAME = 'vehicles' THEN
    UPDATE public.vehicle_operator_assignments SET ended_at = GREATEST(clock_timestamp(), started_at), ended_by = NULL, end_reason = 'vehicle_inactive'
      WHERE tenant_id = NEW.tenant_id AND vehicle_id = NEW.id AND ended_at IS NULL;
  ELSIF TG_TABLE_NAME = 'users' THEN
    UPDATE public.vehicle_operator_assignments SET ended_at = GREATEST(clock_timestamp(), started_at), ended_by = NULL, end_reason = 'user_inactive'
      WHERE tenant_id = NEW.tenant_id AND operator_user_id = NEW.id AND ended_at IS NULL;
  ELSE
    UPDATE public.vehicle_operator_assignments SET ended_at = GREATEST(clock_timestamp(), started_at), ended_by = NULL, end_reason = 'user_inactive'
      WHERE tenant_id = NEW.tenant_id AND operator_user_id = NEW.user_id AND ended_at IS NULL;
  END IF;
  PERFORM set_config('app.current_tenant_id', COALESCE(previous_tenant, ''), true);
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION close_inactive_vehicle_operator_assignment() FROM PUBLIC;
CREATE TRIGGER vehicle_assignment_vehicle_inactive AFTER UPDATE OF is_active ON vehicles
  FOR EACH ROW WHEN (OLD.is_active AND NOT NEW.is_active) EXECUTE FUNCTION close_inactive_vehicle_operator_assignment();
CREATE TRIGGER vehicle_assignment_user_inactive AFTER UPDATE OF status ON users
  FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status AND NEW.status <> 'active') EXECUTE FUNCTION close_inactive_vehicle_operator_assignment();
CREATE TRIGGER vehicle_assignment_profile_inactive AFTER UPDATE OF is_active ON operator_profiles
  FOR EACH ROW WHEN (OLD.is_active AND NOT NEW.is_active) EXECUTE FUNCTION close_inactive_vehicle_operator_assignment();

ALTER TABLE field_dispatch_events DROP CONSTRAINT field_dispatch_events_event_type_check;
ALTER TABLE field_dispatch_events ADD CONSTRAINT field_dispatch_events_event_type_check CHECK (event_type IN (
  'field_dispatch_created', 'field_dispatch_status_changed', 'field_dispatch_reassigned',
  'field_dispatch_cancelled', 'field_dispatch_checklist_run_failed', 'field_dispatch_vehicle_changed'
));

COMMIT;
