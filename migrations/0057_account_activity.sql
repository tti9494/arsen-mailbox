-- 716: sign-up and last sign-in times.
-- A separate 1:1 table keeps `INSERT INTO accounts VALUES(?,?)` in older Worker versions valid,
-- so the migration can be applied before the code and the code can be rolled back without it.
-- Accounts created before this migration have no row (shown as unknown). Rollback: DROP TABLE account_activity;
CREATE TABLE account_activity (
  account_id TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  created_at INTEGER,
  last_login_at INTEGER
);
CREATE INDEX account_activity_created ON account_activity(created_at);
-- Same verified e-mail sign-in lookup (account-link.ts). Rollback: DROP INDEX accounts_email;
CREATE INDEX accounts_email ON accounts(email);
