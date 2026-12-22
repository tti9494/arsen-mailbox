"""Verify a backup of the synthetic preview D1 in a separate temporary SQLite database."""
import json
import sqlite3
import sys
import tempfile
from pathlib import Path

fixture = Path(sys.argv[1]).resolve()
assert json.loads(fixture.read_text())["base"] == "http://127.0.0.1:18157"
state = Path(str(fixture) + ".state")
databases = [p for p in (state / "d1").rglob("*.sqlite") if p.is_file() and p.name != "metadata.sqlite"]
assert len(databases) == 1, "Expected a single isolated preview database"
source = sqlite3.connect(databases[0].as_uri() + "?mode=ro", uri=True)
with tempfile.TemporaryDirectory(prefix="arsen-mailbox-restore-") as temp:
    restored = sqlite3.connect(Path(temp) / "restored.sqlite")
    source.backup(restored)
    assert restored.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
    assert not restored.execute("PRAGMA foreign_key_check").fetchall()
    tables = source.execute("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").fetchall()
    assert tables == restored.execute("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").fetchall()
    credentials = json.load(sys.stdin) if "--check-credentials" in sys.argv else []
    assert all(isinstance(c, str) and len(c) > 12 for c in credentials)
    for (table,) in tables:
        name = '"' + table.replace('"', '""') + '"'
        # Tables are compared in memory; synthetic credentials and content never enter the report.
        rows = restored.execute("SELECT * FROM " + name).fetchall()
        assert source.execute("SELECT * FROM " + name).fetchall() == rows, table
        for row in rows:
            for value in row:
                if isinstance(value, str):
                    assert not any(c in value for c in credentials), "Credential present in restored DB"
    assert restored.execute("SELECT COUNT(*) FROM account_methods").fetchone()[0] >= 3
    assert restored.execute("SELECT COUNT(*) FROM account_spaces").fetchone()[0] >= 2
    print(f"PASS isolated local D1 backup, {len(tables)} tables, identical rows, integrity and foreign keys")
    if credentials:
        print(f"PASS {len(credentials)} synthetic raw credentials absent across all restored tables")
    restored.close()
source.close()
