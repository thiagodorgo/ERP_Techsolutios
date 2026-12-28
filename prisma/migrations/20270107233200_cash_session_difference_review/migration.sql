BEGIN;

ALTER TABLE "financial_cash_sessions"
    ADD COLUMN "difference_reviewed_by" UUID,
    ADD COLUMN "difference_reviewed_at" TIMESTAMPTZ(6),
    ADD COLUMN "difference_review_note" VARCHAR(500);

ALTER TABLE "financial_cash_sessions"
    ADD CONSTRAINT "financial_cash_sessions_review_all_or_none" CHECK (
        ("difference_reviewed_by" IS NULL AND "difference_reviewed_at" IS NULL AND "difference_review_note" IS NULL)
        OR
        ("difference_reviewed_by" IS NOT NULL AND "difference_reviewed_at" IS NOT NULL AND "difference_review_note" IS NOT NULL)
    );

COMMIT;

-- Volta manual: execute somente se as três colunas estiverem vazias em todas as linhas.
-- O bloqueio mantém essa condição até o fim da transação.
-- rollback: BEGIN;
-- Se as políticas de linha limitarem a consulta, a volta aborta.
-- rollback: SET LOCAL row_security = off;
-- rollback: LOCK TABLE "financial_cash_sessions" IN ACCESS EXCLUSIVE MODE;
-- rollback: DO $rollback$
-- rollback: BEGIN
-- rollback:     IF EXISTS (
-- rollback:         SELECT 1 FROM "financial_cash_sessions"
-- rollback:         WHERE "difference_reviewed_by" IS NOT NULL
-- rollback:            OR "difference_reviewed_at" IS NOT NULL
-- rollback:            OR "difference_review_note" IS NOT NULL
-- rollback:     ) THEN
-- rollback:         RAISE EXCEPTION 'Existem marcas de conferencia em financial_cash_sessions';
-- rollback:     END IF;
-- rollback: END;
-- rollback: $rollback$;
-- rollback: ALTER TABLE "financial_cash_sessions"
-- rollback:     DROP CONSTRAINT "financial_cash_sessions_review_all_or_none",
-- rollback:     DROP COLUMN "difference_reviewed_by",
-- rollback:     DROP COLUMN "difference_reviewed_at",
-- rollback:     DROP COLUMN "difference_review_note";
-- rollback: COMMIT;
