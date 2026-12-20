-- B-FROTA-DANO-APROVACAO fatia F1 — MÁQUINA DE DECISÃO DE DESCONTO DO DANO.
-- Decisão do dono D-DONO-1812-DANO-MOTORISTA-E-APROVACAO (registrar dano NÃO lança débito: só a
-- decisão "cobrar do motorista" de quem tem `damages:approve_discount` lança). ALTER ADITIVA sobre
-- `damages` (colunas, CHECKs de coerência, índice e a permissão nova). NÃO cria tabela, NÃO altera
-- tipo de coluna existente, NÃO recalcula nem apaga débito já lançado no extrato.
--
-- (1) discount_status — máquina de decisão do desconto. NOT NULL com DEFAULT 'legacy' só para o
--     backfill das linhas pré-migração (o legado entra como está); o DEFAULT é RETIRADO na mesma
--     transação, então quem insere tem de dizer a situação (Prisma sem @default = erro de compilação).
-- (2) discount_proposed_* — PROPOSTA de quem registrou (valor/parcelas/1º vencimento). Nunca é o
--     valor final: o valor DECIDIDO vive apenas no extrato (statementDebit.totalAmount, ERRATA 3).
-- (3) discount_decided_by/at/action_id — quem (do token), quando (relógio do servidor) e a ação
--     idempotente (client_action_id) da decisão. reason — motivo do "não cobrar" (3..500 após trim).
-- (4) permissão `damages:approve_discount` — nasce na tabela `permissions` e é concedida SÓ ao
--     `tenant_admin` por papel (nasce bloqueada para super_admin/platform_admin; sem grão por lista).
--
-- As quatro restrições de coerência têm nomes FIXOS (o drill T-13 as confere). `legacy` fica FORA
-- dessas coerências (o legado entra como veio); a policy de RLS cobre as colunas novas sem mudança.
--
-- ROLLBACK (runbook, MANUAL; nesta ordem por causa da FK):
--   DELETE FROM role_permissions rp USING permissions p
--     WHERE rp.permission_id = p.id AND p.key = 'damages:approve_discount';
--   DELETE FROM permissions WHERE key = 'damages:approve_discount';
--   DROP INDEX IF EXISTS "damages_tenant_discount_status_idx";
--   ALTER TABLE "damages" DROP CONSTRAINT IF EXISTS "damages_discount_reason_check";
--   ALTER TABLE "damages" DROP CONSTRAINT IF EXISTS "damages_discount_decided_check";
--   ALTER TABLE "damages" DROP CONSTRAINT IF EXISTS "damages_discount_driver_check";
--   ALTER TABLE "damages" DROP CONSTRAINT IF EXISTS "damages_discount_status_check";
--   ALTER TABLE "damages" DROP COLUMN IF EXISTS "discount_decision_action_id";
--   ALTER TABLE "damages" DROP COLUMN IF EXISTS "discount_decision_reason";
--   ALTER TABLE "damages" DROP COLUMN IF EXISTS "discount_decided_at";
--   ALTER TABLE "damages" DROP COLUMN IF EXISTS "discount_decided_by";
--   ALTER TABLE "damages" DROP COLUMN IF EXISTS "discount_proposed_first_due_date";
--   ALTER TABLE "damages" DROP COLUMN IF EXISTS "discount_proposed_installments";
--   ALTER TABLE "damages" DROP COLUMN IF EXISTS "discount_proposed_amount";
--   ALTER TABLE "damages" ALTER COLUMN "discount_status" SET DEFAULT 'legacy';
--   ALTER TABLE "damages" DROP COLUMN IF EXISTS "discount_status";
BEGIN;

ALTER TABLE "damages" ADD COLUMN "discount_status" TEXT NOT NULL DEFAULT 'legacy';

ALTER TABLE "damages" ADD COLUMN "discount_proposed_amount" DECIMAL(12,2);

ALTER TABLE "damages" ADD COLUMN "discount_proposed_installments" INTEGER;

ALTER TABLE "damages" ADD COLUMN "discount_proposed_first_due_date" TIMESTAMPTZ(6);

ALTER TABLE "damages" ADD COLUMN "discount_decided_by" UUID;

ALTER TABLE "damages" ADD COLUMN "discount_decided_at" TIMESTAMPTZ(6);

ALTER TABLE "damages" ADD COLUMN "discount_decision_reason" TEXT;

ALTER TABLE "damages" ADD COLUMN "discount_decision_action_id" UUID;

ALTER TABLE "damages" ADD CONSTRAINT "damages_discount_status_check"
  CHECK ("discount_status" IN ('legacy', 'no_driver', 'pending', 'approved', 'rejected'));

ALTER TABLE "damages" ADD CONSTRAINT "damages_discount_driver_check"
  CHECK (
    ("discount_status" <> 'no_driver' OR "responsible_operator_profile_id" IS NULL)
    AND ("discount_status" NOT IN ('pending', 'approved', 'rejected') OR "responsible_operator_profile_id" IS NOT NULL)
  );

ALTER TABLE "damages" ADD CONSTRAINT "damages_discount_decided_check"
  CHECK (
    ("discount_status" NOT IN ('approved', 'rejected') OR (
      "discount_decided_by" IS NOT NULL
      AND "discount_decided_at" IS NOT NULL
      AND "discount_decision_action_id" IS NOT NULL
    ))
    AND ("discount_status" NOT IN ('no_driver', 'pending') OR (
      "discount_decided_by" IS NULL
      AND "discount_decided_at" IS NULL
      AND "discount_decision_action_id" IS NULL
    ))
  );

ALTER TABLE "damages" ADD CONSTRAINT "damages_discount_reason_check"
  CHECK ("discount_status" <> 'rejected' OR length(btrim("discount_decision_reason")) >= 3);

CREATE INDEX "damages_tenant_discount_status_idx"
  ON "damages"("tenant_id", "discount_status");

ALTER TABLE "damages" ALTER COLUMN "discount_status" DROP DEFAULT;

INSERT INTO permissions (key, description)
VALUES
  ('damages:approve_discount', 'Decidir o desconto de um dano (cobrar do motorista ou não cobrar), com auditoria crítica.')
ON CONFLICT (key) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
  FROM roles r
 CROSS JOIN permissions p
 WHERE p.key = 'damages:approve_discount'
   AND r.key IN ('tenant_admin')
ON CONFLICT (role_id, permission_id) DO NOTHING;

COMMIT;