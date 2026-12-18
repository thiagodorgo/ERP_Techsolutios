-- B-LEG-M02-12 (12a) — uma identidade de permissão, ZERO vínculos de fábrica.
-- A tela de emissão/impressão dos termos do ato (screen:patios:termos:imprimir) NÃO nasce em nenhum
-- papel: super_admin, platform_admin, tenant_admin e os demais recebem 403 e não veem a ação enquanto
-- não houver concessão individual explícita (delegated-only), com motivo, vigência e expiração.
-- Dado de catálogo somente. (PLANO/B-LEG-M02-12 §4.4)
-- SEG-PERM: nenhum papel herda; chave da 12a bloqueada por padrão (decisões-dono e plano fatia 12a)

BEGIN;

INSERT INTO permissions (key, description)
VALUES
  ('screen:patios:termos:imprimir', 'Emitir e imprimir os termos do ato do processo de pátio (termo de liberação, termo do arrematante, termo de apresentação para reparo e termo de liberação judicial).')
ON CONFLICT (key) DO NOTHING;

COMMIT;
