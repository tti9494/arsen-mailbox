-- 730: optional display profile from social sign-in (Kakao profile_nickname/profile_image, Google profile).
-- Only filled when the member agreed on the provider's consent screen; a sign-in without it clears that provider's row.
-- A separate 1:1 table keeps older Worker versions valid. Deleted with the account (CASCADE).
-- Rollback: DROP TABLE account_profiles;
CREATE TABLE account_profiles (
  account_id TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK(provider IN ('google','kakao')),
  nickname TEXT CHECK(nickname IS NULL OR length(nickname) BETWEEN 1 AND 40),
  picture TEXT CHECK(picture IS NULL OR length(picture) <= 500),
  updated_at INTEGER NOT NULL
);
