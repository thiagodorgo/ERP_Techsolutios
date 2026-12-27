BEGIN;

ALTER TABLE password_recovery_challenges ADD COLUMN recipient_email TEXT;

COMMIT;
