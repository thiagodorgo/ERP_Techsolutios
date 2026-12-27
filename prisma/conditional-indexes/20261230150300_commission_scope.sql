-- Aplicar somente após C-55/C-65 confirmar ausência de duplicatas ativas na base sombra.
CREATE UNIQUE INDEX commission_policies_tenant_name_active_unique ON commission_policies (tenant_id, name) WHERE status <> 'archived';
CREATE UNIQUE INDEX payout_recipients_yard_name_active_unique ON payout_recipients (tenant_id, yard_id, display_name) WHERE status <> 'INACTIVE';
