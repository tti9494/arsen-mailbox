-- Numbers through 0026 are reserved by the account, store and SSO integration.
ALTER TABLE participants ADD COLUMN agent_scope TEXT
  CHECK(agent_scope IS NULL OR (agent_scope IN ('read','reply','attach') AND kind='assistant' AND is_owner=0 AND delivery='header'));
