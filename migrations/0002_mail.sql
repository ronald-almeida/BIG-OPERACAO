CREATE UNIQUE INDEX IF NOT EXISTS mailbox_address_unique ON records (json_extract(data,'$.address')) WHERE collection='mailboxes';
CREATE TABLE IF NOT EXISTS mail_messages (
  id TEXT PRIMARY KEY,
  mailbox_id TEXT NOT NULL,
  sender TEXT NOT NULL,
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  received INTEGER NOT NULL,
  read_at INTEGER
);
CREATE INDEX IF NOT EXISTS mail_inbox ON mail_messages(mailbox_id,received DESC,id DESC);
