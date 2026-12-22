-- No callback contents, provider identities, dates, path values or user identifiers.
CREATE TABLE oauth_outcomes (
 outcome TEXT PRIMARY KEY CHECK(outcome IN ('flow','response','exchange','token','signature','identity','session','issued')),
 total INTEGER NOT NULL CHECK(total>=0)
);
