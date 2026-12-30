BEGIN;
DELETE FROM role_permissions rp USING permissions p
WHERE rp.permission_id = p.id
AND p.key IN ('screen:telemetry.rastreamento', 'screen:telemetry.quilometragem');
COMMIT;
