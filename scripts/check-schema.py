"""Execute D1-compatible SQL using a synthetic, ephemeral SQLite database.

Inputs: ordered migration files. Output: assertion-based pass/fail and one
summary line. Nothing is written to a production database, and no network is used.
"""

import json
import sqlite3
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
with sqlite3.connect(":memory:") as db:
    # Apply the same ordered migration files to a fresh in-memory database.
    for path in sorted((ROOT / "drizzle").glob("*.sql")):
        db.executescript(path.read_text(encoding="utf-8"))

    # Verify both expected tables exist before testing query semantics.
    tables = db.execute(
        "SELECT name FROM sqlite_master WHERE type='table'"
    ).fetchall()
    assert {"connections", "samples", "weather_config", "control_plans", "cook_sessions"}.issubset({row[0] for row in tables})

    # Insert two fake owners and exercise the single-owner UPSERT.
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

    # Same grill ID under two test owners demonstrates the owner filter.
    for owner, timestamp, degrees in [
        ("owner-a", "2026-01-01T01:00:00Z", 50),
        ("owner-b", "2026-01-01T01:00:00Z", 100),
        ("owner-a", "2026-01-01T02:00:00Z", 70),
    ]:
        db.execute(
            "INSERT INTO samples(user_id,grill_id,observed_at,payload) VALUES(?,?,?,?)",
            (owner, "same-grill-id", timestamp, json.dumps({"probe_f": degrees})),
        )
    # Read newest-first; assert that another owner’s sample is excluded.
    rows = db.execute(
        "SELECT payload FROM samples WHERE user_id=? AND grill_id=? AND observed_at>=? "
        "ORDER BY observed_at DESC LIMIT 600",
        ("owner-a", "same-grill-id", "2026-01-01"),
    ).fetchall()
    assert [json.loads(row[0])["probe_f"] for row in rows] == [70, 50]

    # Weather settings are keyed by the same verified owner/grill pair.
    db.execute("INSERT INTO weather_config VALUES(?,?,?,?)", ("owner-a", "same-grill-id", 40.1, -100.6))
    db.execute("INSERT INTO weather_config VALUES(?,?,?,?)", ("owner-b", "same-grill-id", 41.1, -101.6))
    db.execute("DELETE FROM weather_config WHERE user_id=? AND grill_id=?", ("owner-a", "same-grill-id"))
    assert db.execute("SELECT latitude,longitude FROM weather_config WHERE user_id=? AND grill_id=?",
                      ("owner-b", "same-grill-id")).fetchone() == (41.1, -101.6)

    # Owner scope and independent one-active-proposal uniqueness.
    for owner in ("owner-a", "owner-b"):
        db.execute("INSERT INTO control_plans(user_id,grill_id,plan_id,created_ms,expires_ms,status,proposal,baseline) VALUES(?,?,?,?,?,'pending',?,?)",
                   (owner, "same-grill-id", "p1", 1, 100, "{}", "{}"))
    try:
        db.execute("INSERT INTO control_plans(user_id,grill_id,plan_id,created_ms,expires_ms,status,proposal,baseline) VALUES(?,?,?,?,?,'approved',?,?)",
                   ("owner-a", "same-grill-id", "p2", 2, 100, "{}", "{}"))
        raise AssertionError("Multiple outstanding owner/grill proposals")
    except sqlite3.IntegrityError:
        pass
    db.execute("UPDATE control_plans SET status='cancelled' WHERE user_id=? AND grill_id=? AND plan_id=?",
               ("owner-a", "same-grill-id", "p1"))
    assert db.execute("SELECT status FROM control_plans WHERE user_id=?", ("owner-b",)).fetchone() == ("pending",)

    # Disconnect removes only the selected owner’s connection, retaining history.
    db.execute("DELETE FROM connections WHERE user_id=?", ("owner-a",))
    assert db.execute("SELECT count(*) FROM samples WHERE user_id=?", ("owner-a",)).fetchone() == (2,)
    assert db.execute("SELECT count(*) FROM connections WHERE user_id=?", ("owner-b",)).fetchone() == (1,)

print("PASS: SQL migrations, owner-scoped auth and sample history, disconnect semantics")
