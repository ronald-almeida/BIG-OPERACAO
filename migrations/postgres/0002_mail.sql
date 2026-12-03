CREATE UNIQUE INDEX IF NOT EXISTS mailbox_address_unique ON records ((data::jsonb->>'address')) WHERE collection='mailboxes';
CREATE TABLE IF NOT EXISTS mail_messages (
  id TEXT PRIMARY KEY,
  mailbox_id TEXT NOT NULL,
  sender TEXT NOT NULL,
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  received BIGINT NOT NULL,
  read_at BIGINT
);
CREATE INDEX IF NOT EXISTS mail_inbox ON mail_messages(mailbox_id,received DESC,id DESC);
