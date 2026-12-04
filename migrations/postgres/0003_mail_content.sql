ALTER TABLE mail_messages ADD COLUMN html TEXT;
ALTER TABLE mail_messages ADD COLUMN sender_name TEXT NOT NULL DEFAULT '';
ALTER TABLE mail_messages ADD COLUMN attachments TEXT NOT NULL DEFAULT '[]';
