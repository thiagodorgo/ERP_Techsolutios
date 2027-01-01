BEGIN;

-- Configuração global por grupo econômico, como economic_groups (não pertence a um tenant).
-- Somente o administrador da plataforma escreve; leituras móveis cruzam associação vigente sob RLS.
CREATE TABLE economic_group_navigation_settings (
  group_id uuid PRIMARY KEY REFERENCES economic_groups(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  mode text NOT NULL DEFAULT 'off',
  version integer NOT NULL DEFAULT 1,
  updated_by uuid NOT NULL,
  updated_at timestamptz(6) NOT NULL DEFAULT now(),
  reason text NOT NULL,
  CONSTRAINT economic_group_navigation_mode_check CHECK (mode IN ('off','open','aws')),
  CONSTRAINT economic_group_navigation_version_check CHECK (version > 0),
  CONSTRAINT economic_group_navigation_reason_check CHECK (char_length(btrim(reason)) BETWEEN 5 AND 300)
);

COMMIT;
