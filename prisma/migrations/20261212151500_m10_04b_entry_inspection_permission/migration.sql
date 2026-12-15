-- B-LEG-M10-04b — uma identidade de permissão, ZERO vínculos de fábrica.
-- A chave estreita do guincho (registrar vistoria de entrada e fotos de chegada) NÃO nasce em
-- nenhum papel: o administrador da organização concede por pessoa (grant individual), com motivo,
-- vigência e expiração, pelo usuário-alvo já existente. Dado de catálogo somente.
-- SEG-PERM: admin nenhum; motivo: chave da 04b bloqueada por padrão (decisoes-dono 13:55 e ideia 5)

BEGIN;

INSERT INTO permissions (key, description)
VALUES
  ('impound:record_entry_inspection', 'Registrar a vistoria de entrada e as fotos de chegada pelo app do guincho.')
ON CONFLICT (key) DO NOTHING;

COMMIT;
