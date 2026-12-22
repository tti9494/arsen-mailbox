import type { Env } from "./app";

// 730: optional display profile from social sign-in. Requested only for the providers listed in LOGIN_PROFILE_SCOPES
// ("google", "kakao" or both), so the privacy policy and the Kakao consent items can be switched on first.
// Declining on the provider's consent screen leaves sign-in unchanged; nothing else is requested or stored.
export type Provider = "google" | "kakao";
export type Profile = { nickname: string | null; picture: string | null };

export function profileScopes(env: Env) {
  return (env.LOGIN_PROFILE_SCOPES ?? "").split(",").map(s => s.trim()).filter(p => p === "google" || p === "kakao");
}
export function profileScope(env: Env, provider: Provider) {
  return profileScopes(env).includes(provider);
}
export function scopeFor(env: Env, provider: Provider) {
  const extra = profileScope(env, provider);
  return provider === "google"
    ? "openid email" + (extra ? " profile" : "")
    : "openid account_email" + (extra ? " profile_nickname profile_image" : "");
}

// Image hosts the account page may load (CSP img-src in v2.ts uses the same list).
export const PICTURE_HOSTS = ["https://*.kakaocdn.net", "https://*.googleusercontent.com"];
const PICTURE = /^(?:[a-z0-9-]+\.)+(?:kakaocdn\.net|googleusercontent\.com)$/;

export function cleanNickname(value: unknown) {
  if (typeof value !== "string") return null;
  // eslint-disable-next-line no-control-regex
  const text = value.normalize("NFC").replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩]/g, "").trim();
  return text ? [...text].slice(0, 40).join("") : null;
}
export function cleanPicture(value: unknown) {
  if (typeof value !== "string" || value.length > 500) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password || url.port || !PICTURE.test(url.hostname)) return null;
    return url.href;
  } catch {
    return null;
  }
}

/** Kakao /v2/user/me: profile is present only when the member agreed to profile_nickname / profile_image. */
export function kakaoProfile(account: { profile?: { nickname?: unknown; profile_image_url?: unknown; is_default_image?: unknown } } | undefined): Profile | null {
  const p = account?.profile;
  if (!p) return null;
  const nickname = cleanNickname(p.nickname);
  const picture = p.is_default_image === true ? null : cleanPicture(p.profile_image_url);
  return nickname || picture ? { nickname, picture } : null;
}
/** Google ID token claims with the profile scope. */
export function googleProfile(claims: Record<string, unknown>): Profile | null {
  const nickname = cleanNickname(claims.name), picture = cleanPicture(claims.picture);
  return nickname || picture ? { nickname, picture } : null;
}

/**
 * Batched with the session issue. With a profile the row is replaced; without one (declined or withdrawn on the
 * provider's consent screen) the row from this provider is removed so a withdrawn consent does not leave stale data.
 */
export function profileWrite(env: Env, accountId: string, provider: Provider, profile: Profile | null): D1PreparedStatement[] {
  // With the scope off nothing is written, so this code is also safe before migration 0059 is applied.
  if (!profileScope(env, provider)) return [];
  const db = env.DB;
  return [profile
    ? db.prepare("INSERT INTO account_profiles(account_id,provider,nickname,picture,updated_at) VALUES(?,?,?,?,unixepoch())" +
      " ON CONFLICT(account_id) DO UPDATE SET provider=excluded.provider,nickname=excluded.nickname,picture=excluded.picture,updated_at=excluded.updated_at")
      .bind(accountId, provider, profile.nickname, profile.picture)
    : db.prepare("DELETE FROM account_profiles WHERE account_id=? AND provider=?").bind(accountId, provider)];
}

/** Shown on the member's own account page only. Read only while a profile scope is on (table from migration 0059). */
export async function ownProfile(env: Env, accountId: string): Promise<Profile | null> {
  if (!profileScopes(env).length) return null;
  return await env.DB.prepare("SELECT nickname,picture FROM account_profiles WHERE account_id=?").bind(accountId).first<Profile>();
}
