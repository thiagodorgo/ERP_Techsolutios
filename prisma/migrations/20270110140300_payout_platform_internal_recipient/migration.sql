BEGIN;

ALTER TABLE "payout_recipients"
  DROP CONSTRAINT "payout_recipients_active_account_check",
  ADD CONSTRAINT "payout_recipients_active_account_check" CHECK (
    ("kind" = 'PLATFORM' AND "payment_account_ref" IS NULL AND "account_confirmed_at" IS NULL)
    OR ("kind" <> 'PLATFORM' AND (
      "status" <> 'ACTIVE' OR ("payment_account_ref" IS NOT NULL AND "account_confirmed_at" IS NOT NULL)
    ))
  );

COMMIT;
