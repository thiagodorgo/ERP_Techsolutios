BEGIN;

ALTER TABLE user_email_changes ADD COLUMN previous_email text;
ALTER TABLE user_email_changes ADD COLUMN notice_sent_at timestamptz;

COMMIT;
