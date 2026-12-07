-- The 6-digit email code's store (joinwestpeek.com), Scooter 28 Nov 2026. Additive only.
-- One D1 per environment: west-peek-community-give-take-preview / -production, bound as GIVE_TAKE_DB
-- on the join-west-peek-main Pages project by `npm run give-take:setup`. Needed by every Network OS
-- form's newsletter box and by Give and Take. Only a keyed hash of each code is kept.
-- The same statements live in functions/_lib/email-code.mjs (MIGRATIONS), which the setup script applies;
-- scripts/test_lead_delivery.mjs fails if these files and that list ever differ.
CREATE TABLE IF NOT EXISTS gt_schema_version (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS gt_email_code (id INTEGER PRIMARY KEY AUTOINCREMENT, email TEXT NOT NULL, code_hash TEXT NOT NULL, ip_hash TEXT, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, tries INTEGER NOT NULL DEFAULT 0, used_at INTEGER);
CREATE INDEX IF NOT EXISTS gt_email_code_email ON gt_email_code (email, created_at);
