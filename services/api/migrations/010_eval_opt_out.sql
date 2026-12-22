-- NULL allows automatic evaluation when the server runs it.
ALTER TABLE users ADD COLUMN eval_opted_out_at TEXT;
