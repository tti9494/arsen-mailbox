CREATE INDEX ops_loss_expiry ON ops_loss_requests(unixepoch(ended_at,'unixepoch','+1 year'),seq) WHERE ended_at IS NOT NULL;
