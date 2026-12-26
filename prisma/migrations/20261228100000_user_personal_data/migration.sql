BEGIN;

-- O diagnostico informa apenas a quantidade, sem expor documentos pessoais.
-- A trava preserva o diagnostico ate a criacao do indice, mesmo com escritas concorrentes.
LOCK TABLE users IN SHARE ROW EXCLUSIVE MODE;

DO $$
DECLARE duplicate_groups bigint;
BEGIN
  SELECT count(*) INTO duplicate_groups
  FROM (
    SELECT tenant_id, document_key
    FROM users
    WHERE document_key IS NOT NULL
    GROUP BY tenant_id, document_key
    HAVING count(*) > 1
  ) duplicates;
  IF duplicate_groups > 0 THEN
    RAISE EXCEPTION 'CPF duplicado: % grupos; migração cancelada', duplicate_groups;
  END IF;
END $$;

CREATE UNIQUE INDEX users_tenant_id_document_key_key ON users (tenant_id, document_key);
ALTER TABLE users
  ADD COLUMN phone TEXT,
  ADD COLUMN personal_data_origin TEXT,
  ADD COLUMN personal_data_clock_started_at TIMESTAMPTZ(6),
  ADD COLUMN personal_data_completed_at TIMESTAMPTZ(6),
  ADD COLUMN personal_data_name_confirmed_at TIMESTAMPTZ(6),
  ADD COLUMN personal_data_email_confirmed_at TIMESTAMPTZ(6),
  ADD COLUMN personal_data_blocked_at TIMESTAMPTZ(6);

COMMIT;
