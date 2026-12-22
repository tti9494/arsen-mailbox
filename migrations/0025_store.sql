CREATE TABLE store_entitlements (
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  product_id TEXT NOT NULL,
  source TEXT NOT NULL CHECK(source IN ('free','trial')),
  acquired_at INTEGER NOT NULL DEFAULT (unixepoch()),
  PRIMARY KEY(account_id, product_id)
);
CREATE TABLE store_room_settings (
  room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  account_id TEXT NOT NULL,
  product_id TEXT NOT NULL,
  version TEXT NOT NULL,
  PRIMARY KEY(room_id, product_id),
  FOREIGN KEY(account_id, product_id) REFERENCES store_entitlements(account_id, product_id) ON DELETE CASCADE
);
CREATE INDEX store_settings_entitlement ON store_room_settings(account_id, product_id);
