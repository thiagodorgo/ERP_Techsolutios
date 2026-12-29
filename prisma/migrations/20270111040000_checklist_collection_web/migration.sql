-- d15colsrv (D-DONO-2912-VISTORIA-DE-COLETA-PELA-WEB + D-DONO-2912-VISTORIA-COLETA-WEB-TRES-REGRAS, F1) —
-- vistoria de COLETA e de ENTREGA pela web, com justificativa obrigatória.
--
-- O QUE RESOLVE. A vistoria de coleta (e de entrega no destino) nasceu para ser feita no APP pelo guincheiro.
-- Para não perder o trabalho da web, o dono autoriza: pela web só do Gestor de unidade para cima, com
-- justificativa obrigatória de por que não foi feita no local, e o SERVIDOR decide em toda porta de escrita.
--
-- DUAS PARTES, no MESMO BEGIN/COMMIT (aditiva, up-only):
--   (1) armazenamento em `checklist_runs`: `execution_template_type` (tipo do modelo congelado na criação) e
--       as três colunas anuláveis da justificativa (texto, autor, hora), com CHECK tudo-nulo-ou-tudo-preenchido
--       e trigger de imutabilidade uma vez gravadas;
--   (2) provisão da permissão `checklist_runs:execute_collection_exception` no banco (permissions +
--       role_permissions). O catálogo em código é outra fonte; sem esta provisão a rota nasce MORTA em
--       produção (`deploy-production.yml` roda só `prisma migrate deploy`, nunca seed) — o mesmo split-brain
--       medido na migração 20260861000000.
--
-- SEM BACKFILL de fase/tipo (decisão do dono): toda run anterior fica NULL (execution_template_type) e o
-- `role` continua como está. Nada de carimbo retroativo.
--
-- RLS: HERDADA. `checklist_runs` já tem policy de isolamento por tenant. Nenhuma policy a re-emitir.
--
-- ROLLBACK (runbook):
--   DROP TRIGGER IF EXISTS "checklist_runs_collection_justification_trg" ON "checklist_runs";
--   DROP FUNCTION IF EXISTS "checklist_runs_collection_justification_immutable"();
--   ALTER TABLE "checklist_runs" DROP CONSTRAINT IF EXISTS "checklist_runs_collection_justification_chk";
--   ALTER TABLE "checklist_runs"
--     DROP COLUMN IF EXISTS "collection_justified_at",
--     DROP COLUMN IF EXISTS "collection_justified_by",
--     DROP COLUMN IF EXISTS "collection_justification",
--     DROP COLUMN IF EXISTS "execution_template_type";

BEGIN;

-- AlterTable — quatro colunas anuláveis sem default (backfill implícito NULL, sem reescrita de linha).
ALTER TABLE "checklist_runs" ADD COLUMN "execution_template_type" TEXT;
ALTER TABLE "checklist_runs" ADD COLUMN "collection_justification" TEXT;
ALTER TABLE "checklist_runs" ADD COLUMN "collection_justified_by" UUID;
ALTER TABLE "checklist_runs" ADD COLUMN "collection_justified_at" TIMESTAMPTZ(6);

-- CHECK do conjunto de campos: todos nulos (vistoria sem justificativa) OU todos preenchidos com texto não
-- branco. O `IS NULL OR` explícito de propósito: deixa a ausência PERMITIDA POR DESENHO legível para quem lê
-- a constraint (vistoria feita no app/legada nunca tem justificativa). O que o CHECK barra é o conjunto
-- INCOMPLETO (texto sem autor/hora, ou vice-versa) e o texto só de espaços.
ALTER TABLE "checklist_runs"
  ADD CONSTRAINT "checklist_runs_collection_justification_chk"
  CHECK (
    ("collection_justification" IS NULL AND "collection_justified_by" IS NULL AND "collection_justified_at" IS NULL)
    OR (
      "collection_justification" IS NOT NULL
      AND "collection_justified_by" IS NOT NULL
      AND "collection_justified_at" IS NOT NULL
      AND btrim("collection_justification") <> ''
    )
  );

-- TRAVA de imutabilidade: uma vez gravada (collection_justified_at preenchido), o trio não muda nem é apagado.
-- A primeira gravação usa UPDATE condicional (`WHERE collection_justified_at IS NULL`); esta trigger é a
-- segunda linha de defesa contra qualquer UPDATE que tente alterar/apagar valores já registrados.
CREATE OR REPLACE FUNCTION "checklist_runs_collection_justification_immutable"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD."collection_justified_at" IS NOT NULL THEN
    IF NEW."collection_justification" IS DISTINCT FROM OLD."collection_justification"
       OR NEW."collection_justified_by" IS DISTINCT FROM OLD."collection_justified_by"
       OR NEW."collection_justified_at" IS DISTINCT FROM OLD."collection_justified_at" THEN
      RAISE EXCEPTION 'checklist_runs.collection_justification is immutable once recorded'
        USING ERRCODE = '23001';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "checklist_runs_collection_justification_trg"
BEFORE UPDATE ON "checklist_runs"
FOR EACH ROW
EXECUTE FUNCTION "checklist_runs_collection_justification_immutable"();

-- ---------------------------------------------------------------------------------------------------------
-- PROVISIONAMENTO DA PERMISSÃO (paridade DB x catálogo). Idempotente: ON CONFLICT DO NOTHING nos dois passos.
-- `roles` globais (tenant_id NULL) e `role_permissions` tem UNIQUE (role_id, permission_id).
--
-- DISTRIBUIÇÃO (D-DONO-2912-VISTORIA-COLETA-WEB-TRES-REGRAS + Emenda 2):
--   super_admin, tenant_admin, manager e Gestor de unidade (`legacy_unit_manager`).
--   `platform_admin` não existe como role no banco (pseudo-papel de plataforma, herda o catálogo integral em
--   código) — não entra aqui, como na migração 20260861000000.
--   Supervisor de pátio (`legacy_yard_supervisor`) NÃO recebe: o dono só autoriza a consulta.
--   Gestor de unidade — autoridade (`legacy_unit_authority_manager`) NÃO recebe: rótulo distinto e escopo do
--   portal da autoridade, não do pátio (precedente de RBAC_MATRIX.md:261).
-- ---------------------------------------------------------------------------------------------------------

INSERT INTO permissions (key, description)
VALUES (
  'checklist_runs:execute_collection_exception',
  'Executar vistoria de coleta/entrega pela web (Gestor de unidade para cima), com justificativa obrigatória.'
)
ON CONFLICT (key) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
  FROM roles r
 CROSS JOIN permissions p
 WHERE p.key = 'checklist_runs:execute_collection_exception'
   AND r.key IN ('super_admin', 'tenant_admin', 'manager', 'legacy_unit_manager')
ON CONFLICT (role_id, permission_id) DO NOTHING;

COMMIT;