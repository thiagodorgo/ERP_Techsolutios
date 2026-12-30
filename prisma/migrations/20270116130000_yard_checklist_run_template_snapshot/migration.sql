BEGIN;

ALTER TABLE checklist_runs ADD COLUMN template_snapshot jsonb;

COMMIT;
