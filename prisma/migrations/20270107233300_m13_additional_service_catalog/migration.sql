BEGIN;

CREATE TABLE additional_service_catalog_items (
  code TEXT NOT NULL,
  label TEXT NOT NULL,
  description TEXT NOT NULL,
  active BOOLEAN NOT NULL,
  unit_price DECIMAL(12, 2) NOT NULL,
  CONSTRAINT additional_service_catalog_items_pkey PRIMARY KEY (code),
  CONSTRAINT additional_service_catalog_items_unit_price_nonnegative_check CHECK (unit_price >= 0),
  CONSTRAINT additional_service_catalog_items_unit_price_not_nan_check CHECK (unit_price <> 'NaN'::numeric)
);

COMMIT;

-- Volta somente antes de cadastrar itens, para preservar a configuração da plataforma.
-- rollback: BEGIN;
-- rollback: DROP TABLE additional_service_catalog_items;
-- rollback: COMMIT;
