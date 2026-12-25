"""Exercise the schema with two synthetic owners in an in-memory SQLite DB."""

import json
import sqlite3
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
with sqlite3.connect(":memory:") as db:
    for path in sorted((ROOT / "drizzle").glob("*.sql")):
        db.executescript(path.read_text(encoding="utf-8"))

    tables = db.execute(
        "SELECT name FROM sqlite_master WHERE type='table'"
    ).fetchall()
    assert {"connections", "samples"}.issubset({row[0] for row in tables})

    db.execute("INSERT INTO connections VALUES(?,?,?)", ("owner-a", "cipher-a", "t0"))
    db.execute("INSERT INTO connections VALUES(?,?,?)", ("owner-b", "cipher-b", "t0"))
    db.execute(
        "INSERT INTO connections VALUES(?,?,?) "
        "ON CONFLICT(user_id) DO UPDATE SET "
        "encrypted_auth=excluded.encrypted_auth,updated_at=excluded.updated_at",
        ("owner-a", "cipher-new", "t1"),
    )
    assert db.execute(
        "SELECT encrypted_auth FROM connections WHERE user_id=?",
        ("owner-a",),
    ).fetchone() == ("cipher-new",)
    assert db.execute(
        "SELECT encrypted_auth FROM connections WHERE user_id=?",
        ("owner-b",),
    ).fetchone() == ("cipher-b",)

    for owner, timestamp, degrees in [
        ("owner-a", "2026-01-01T01:00:00Z", 50),
        ("owner-b", "2026-01-01T01:00:00Z", 100),
        ("owner-a", "2026-01-01T02:00:00Z", 70),
    ]:
        db.execute(
            "INSERT INTO samples(user_id,grill_id,observed_at,payload) VALUES(?,?,?,?)",
            (owner, "same-grill-id", timestamp, json.dumps({"probe_f": degrees})),
        )
    rows = db.execute(
        "SELECT payload FROM samples WHERE user_id=? AND grill_id=? AND observed_at>=? "
        "ORDER BY observed_at DESC LIMIT 600",
        ("owner-a", "same-grill-id", "2026-01-01"),
    ).fetchall()
    assert [json.loads(row[0])["probe_f"] for row in rows] == [70, 50]

    db.execute("DELETE FROM connections WHERE user_id=?", ("owner-a",))
    assert db.execute("SELECT count(*) FROM samples WHERE user_id=?", ("owner-a",)).fetchone() == (2,)
    assert db.execute("SELECT count(*) FROM connections WHERE user_id=?", ("owner-b",)).fetchone() == (1,)

print("PASS: SQL migrations, owner-scoped auth and sample history, disconnect semantics")
