-- SEG-PERM: a chave nasce sem concessão a papéis, conforme o catálogo.
BEGIN;

INSERT INTO permissions (key, description)
VALUES ('purchase_quotes:share', 'Compartilhar cotação de compra por link.')
ON CONFLICT (key) DO NOTHING;

COMMIT;
