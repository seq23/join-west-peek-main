-- Give and Take, Scooter's answers of 28 Nov 2026. Additive only: the 6-digit email code (only a
-- hash is kept), when an ask's or offer's email was confirmed, and when the newsletter box was ticked.
-- The same statements live in functions/_lib/give-take.mjs (MIGRATIONS version 3).
CREATE TABLE IF NOT EXISTS gt_email_code (id INTEGER PRIMARY KEY AUTOINCREMENT, email TEXT NOT NULL, code_hash TEXT NOT NULL, ip_hash TEXT, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, tries INTEGER NOT NULL DEFAULT 0, used_at INTEGER);
CREATE INDEX IF NOT EXISTS gt_email_code_email ON gt_email_code (email, created_at);
ALTER TABLE gt_ask ADD COLUMN email_verified_at INTEGER;
ALTER TABLE gt_ask ADD COLUMN newsletter_at INTEGER;
ALTER TABLE gt_offer ADD COLUMN email_verified_at INTEGER;
ALTER TABLE gt_offer ADD COLUMN newsletter_at INTEGER;
