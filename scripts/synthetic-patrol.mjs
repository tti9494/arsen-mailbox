// This demonstration has no mailbox connection, provider URL, API key or scheduler.
const fixture = [
  { id: 1, check: "import", state: "ok", detail: "Synthetic import completed" },
  { id: 2, check: "import", state: "error", detail: "password=test-fixture-only" },
  { id: 3, check: "export", state: "ok", detail: "Synthetic export completed" },
];

function mockReview(rows) {
  const findings = [];
  for (const row of rows) {
    if (row.state !== "error") continue;
    findings.push({ kind: "error", evidence: [row.id] });
    const opposite = rows.find(r => r.check === row.check && r.state === "ok");
    if (opposite) findings.push({ kind: "contradiction", evidence: [opposite.id, row.id] });
  }
  return findings;
}

// Summaries contain only verified classifications and fixture IDs, never free model text.
export function verifyFinding(finding, rows) {
  if (!finding || !Array.isArray(finding.evidence)) return false;
  const [a, b] = finding.evidence.map(id => rows.find(row => row.id === id));
  if (finding.kind === "error") return finding.evidence.length === 1 && a?.state === "error";
  return finding.kind === "contradiction" && finding.evidence.length === 2 &&
    a?.state === "ok" && b?.state === "error" && a.check === b.check;
}

export function syntheticPatrol(options, seen) {
  if (options.patrol !== "1" || options.model !== "mock") throw new Error("patrol_disabled");
  // An allowlist drops arbitrary message content before the mock model receives its input.
  const rows = fixture.map(({ id, check, state }) => ({ id, check, state, detail: "[redacted]" }));
  const proposals = mockReview(rows);
  if (!proposals.every(f => verifyFinding(f, rows))) throw new Error("summary_invalid");
  const findings = proposals.filter(f => {
    const key = JSON.stringify([f.kind, f.evidence]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return { room: "synthetic-demo", findings, summary: { errors: findings.filter(f => f.kind === "error").length,
    contradictions: findings.filter(f => f.kind === "contradiction").length } };
}
