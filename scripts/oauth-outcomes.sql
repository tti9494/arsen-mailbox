-- Offline read-only aggregate. Older snapshots lack this table and cannot reconstruct outcomes.
SELECT outcome,total FROM oauth_outcomes ORDER BY outcome;
