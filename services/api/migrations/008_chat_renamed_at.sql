-- When the user named the chat themselves (#374), NULL for a name the server gave it.
ALTER TABLE chat_sessions ADD COLUMN renamed_at TEXT;
