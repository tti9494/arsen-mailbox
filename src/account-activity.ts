/** Sign-in bookkeeping, batched with the session issue. New accounts get created_at; older ones stay NULL. */
export function loginActivity(db: D1Database, accountId: string, created: boolean) {
  return created
    ? db.prepare("INSERT INTO account_activity(account_id,created_at,last_login_at) VALUES(?,unixepoch(),unixepoch())" +
      " ON CONFLICT(account_id) DO UPDATE SET last_login_at=excluded.last_login_at").bind(accountId)
    : db.prepare("INSERT INTO account_activity(account_id,created_at,last_login_at) VALUES(?,NULL,unixepoch())" +
      " ON CONFLICT(account_id) DO UPDATE SET last_login_at=excluded.last_login_at").bind(accountId);
}

/** E-mail sign-up confirms the address without starting a session. */
export function signupActivity(db: D1Database, accountId: string) {
  return db.prepare("INSERT INTO account_activity(account_id,created_at) VALUES(?,unixepoch())").bind(accountId);
}
