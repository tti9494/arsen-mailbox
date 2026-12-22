import { requireSql } from "./transaction";

// 716 (owner-approved): a first Google or Kakao sign-in whose provider-verified e-mail equals the e-mail of
// exactly one existing account joins that account as a new sign-in method. The callers only reach this after
// Google email_verified=true or Kakao is_email_valid && is_email_verified (account-oauth.ts), and every
// accounts.email was itself verified when the account was created (Google, Kakao or e-mail confirmation).
// Accounts that already share an e-mail are never merged, and an account never gets two methods of one provider.

/** The single account this verified e-mail may join, or null to keep the old behaviour (a new account). */
export async function sameEmailAccount(db: D1Database, provider: string, email: string) {
  const { results } = await db.prepare("SELECT id FROM accounts WHERE email=? LIMIT 2").bind(email).all<{ id: string }>();
  if (results.length !== 1) return null;
  const id = results[0].id;
  if (await db.prepare("SELECT 1 FROM account_methods WHERE account_id=? AND provider=?").bind(id, provider).first()) return null;
  return id;
}

/** Re-checks the same conditions inside the session batch, then adds the method. */
export function joinSameEmail(db: D1Database, provider: string, subject: string, email: string, id: string) {
  return [
    requireSql(db, "forbidden",
      "(SELECT count(*) FROM accounts WHERE email=?)=1 AND EXISTS(SELECT 1 FROM accounts WHERE id=? AND email=?)" +
      " AND NOT EXISTS(SELECT 1 FROM account_methods WHERE provider=? AND (subject=? OR account_id=?))",
      email, id, email, provider, subject, id),
    db.prepare("INSERT INTO account_methods(provider,subject,account_id) VALUES(?,?,?)").bind(provider, subject, id),
  ];
}
