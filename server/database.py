"""
SQLite data access layer for SteamPlayerCounts.

All SQL lives here. Route handlers call these functions and never
construct SQL themselves. Uses pure sqlite3 stdlib — no ORM.

Timestamps are Unix epoch seconds (integers) throughout.
"""

import os
import sqlite3
import time
from pathlib import Path

# DB path: configurable via env var, defaults to project root
DB_PATH: str = os.environ.get(
    "STEAM_DB_PATH",
    str(Path(__file__).resolve().parent.parent / "steam_player_counts.db"),
)

# Current schema version — bump this when adding migrations
SCHEMA_VERSION = 4


# ---------------------------------------------------------------------------
# Connection factory
# ---------------------------------------------------------------------------

def get_connection(db_path: str | None = None) -> sqlite3.Connection:
    """
    Create a new SQLite connection with performance and safety PRAGMAs.

    Uses Row factory so every fetch returns dict-like sqlite3.Row objects.
    """
    path = db_path or DB_PATH
    conn = sqlite3.connect(path)
    conn.row_factory = sqlite3.Row

    # WAL mode for concurrent reads during writes
    conn.execute("PRAGMA journal_mode = WAL")
    # NORMAL sync is safe with WAL and much faster than FULL
    conn.execute("PRAGMA synchronous = NORMAL")
    # Wait up to 5 s when the DB is locked by another writer
    conn.execute("PRAGMA busy_timeout = 5000")
    # 8 MB page cache (negative = KiB)
    conn.execute("PRAGMA cache_size = -8000")
    # Enforce foreign key constraints
    conn.execute("PRAGMA foreign_keys = ON")
    # Keep temp tables/indices in memory
    conn.execute("PRAGMA temp_store = MEMORY")

    return conn


# ---------------------------------------------------------------------------
# Schema & migrations
# ---------------------------------------------------------------------------

_CREATE_TABLES_SQL = """
CREATE TABLE IF NOT EXISTS games (
    id         INTEGER PRIMARY KEY,
    appid      INTEGER NOT NULL UNIQUE,
    name       TEXT    NOT NULL,
    developer  TEXT,
    color      TEXT    NOT NULL,
    peak_count INTEGER NOT NULL DEFAULT 0 CHECK(peak_count >= 0),
    active     INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS player_counts (
    id           INTEGER PRIMARY KEY,
    game_id      INTEGER NOT NULL REFERENCES games(id) ON DELETE RESTRICT,
    player_count INTEGER NOT NULL CHECK(player_count >= 0),
    timestamp    INTEGER NOT NULL,
    UNIQUE(game_id, timestamp)
);
"""


def _get_user_version(conn: sqlite3.Connection) -> int:
    """Read the current schema version from PRAGMA user_version."""
    row = conn.execute("PRAGMA user_version").fetchone()
    return row[0]


def _set_user_version(conn: sqlite3.Connection, version: int) -> None:
    """Set PRAGMA user_version (cannot be parameterised, but value is int-safe)."""
    conn.execute(f"PRAGMA user_version = {int(version)}")


def _migrate_v2_reject_zero_counts(conn: sqlite3.Connection) -> None:
    """
    Migration v2: tighten CHECK constraint from player_count >= 0 to > 0.

    Zero player counts are API errors, not real data. This migration:
      1. Deletes existing zero-count rows.
      2. Rebuilds player_counts with CHECK(player_count > 0).
    """
    import logging
    logger = logging.getLogger("steam_poller")

    # Count zeros before deleting so we can log what was cleaned up
    zero_count = conn.execute(
        "SELECT COUNT(*) FROM player_counts WHERE player_count = 0"
    ).fetchone()[0]

    if zero_count > 0:
        conn.execute("DELETE FROM player_counts WHERE player_count = 0")
        logger.info("Migration v2: deleted %d zero-count rows", zero_count)

    # Rebuild table with stricter constraint (SQLite has no ALTER CONSTRAINT)
    conn.executescript("""
        CREATE TABLE player_counts_new (
            id           INTEGER PRIMARY KEY,
            game_id      INTEGER NOT NULL REFERENCES games(id) ON DELETE RESTRICT,
            player_count INTEGER NOT NULL CHECK(player_count > 0),
            timestamp    INTEGER NOT NULL,
            UNIQUE(game_id, timestamp)
        );

        INSERT INTO player_counts_new (id, game_id, player_count, timestamp)
            SELECT id, game_id, player_count, timestamp
              FROM player_counts;

        DROP TABLE player_counts;

        ALTER TABLE player_counts_new RENAME TO player_counts;
    """)
    logger.info("Migration v2: rebuilt player_counts with CHECK(player_count > 0)")


def _migrate_v3_add_sort_order(conn: sqlite3.Connection) -> None:
    """
    Migration v3: add sort_order column to games table.

    Allows users to define a custom display order for tracked games.
    Existing games are assigned sort_order based on alphabetical name order.
    """
    import logging
    logger = logging.getLogger("steam_poller")

    conn.execute("ALTER TABLE games ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0")

    # Set initial sort_order by alphabetical name order
    rows = conn.execute("SELECT id FROM games ORDER BY name").fetchall()
    for i, row in enumerate(rows):
        conn.execute("UPDATE games SET sort_order = ? WHERE id = ?", (i, row["id"]))

    conn.commit()
    logger.info("Migration v3: added sort_order column to games (%d games ordered)", len(rows))


def _migrate_v4_add_trough_count(conn: sqlite3.Connection) -> None:
    """
    Migration v4: add trough_count column to games table.

    Tracks the all-time lowest player count for each game.
    Initialized to MAX int so the first real count wins via MIN().
    Backfilled from existing player_counts data.
    """
    import logging
    logger = logging.getLogger("steam_poller")

    conn.execute(
        "ALTER TABLE games ADD COLUMN trough_count INTEGER NOT NULL DEFAULT 2147483647"
    )

    # Backfill from existing data — set trough to the minimum recorded count
    conn.execute("""
        UPDATE games SET trough_count = COALESCE(
            (SELECT MIN(player_count) FROM player_counts WHERE player_counts.game_id = games.id),
            2147483647
        )
    """)
    conn.commit()

    count = conn.execute("SELECT COUNT(*) FROM games").fetchone()[0]
    logger.info("Migration v4: added trough_count column to games (%d games backfilled)", count)


def _apply_migrations(conn: sqlite3.Connection) -> None:
    """
    Run migrations sequentially from the current user_version up to
    SCHEMA_VERSION. Each migration is a function keyed by its *target*
    version number.
    """
    current = _get_user_version(conn)

    # Map of target_version -> migration callable
    migrations: dict[int, callable] = {
        # 1: initial schema — handled by CREATE TABLE IF NOT EXISTS
        2: _migrate_v2_reject_zero_counts,
        3: _migrate_v3_add_sort_order,
        4: _migrate_v4_add_trough_count,
    }

    for target in range(current + 1, SCHEMA_VERSION + 1):
        migrate_fn = migrations.get(target)
        if migrate_fn is not None:
            migrate_fn(conn)
        _set_user_version(conn, target)

    conn.commit()


def init_db(db_path: str | None = None) -> None:
    """
    Initialise the database: create tables if absent, run pending
    migrations, and seed default games.
    """
    conn = get_connection(db_path)
    try:
        conn.executescript(_CREATE_TABLES_SQL)
        _apply_migrations(conn)
        seed_initial_games(conn)
    finally:
        conn.close()


# ---------------------------------------------------------------------------
# Seed data
# ---------------------------------------------------------------------------

# Default games to insert on first run
_SEED_GAMES = [
    {"appid": 1808500, "name": "ARC Raiders", "developer": "Embark Studios", "color": "#ff6d00"},
    {"appid": 3065800, "name": "Marathon", "developer": "Bungie", "color": "#00e5ff"},
    {"appid": 1085660, "name": "Destiny 2", "developer": "Bungie", "color": "#b388ff"},
]


def seed_initial_games(conn: sqlite3.Connection) -> None:
    """
    Insert the default tracked games. Uses INSERT OR IGNORE so this is
    safe to call repeatedly (idempotent).
    """
    now = int(time.time())
    for game in _SEED_GAMES:
        conn.execute(
            """
            INSERT OR IGNORE INTO games (appid, name, developer, color, created_at)
            VALUES (?, ?, ?, ?, ?)
            """,
            (game["appid"], game["name"], game["developer"], game["color"], now),
        )
    conn.commit()


# ---------------------------------------------------------------------------
# Helper: convert sqlite3.Row to plain dict
# ---------------------------------------------------------------------------

def _row_to_dict(row: sqlite3.Row | None) -> dict | None:
    """Convert a sqlite3.Row to a plain dict, or return None."""
    if row is None:
        return None
    return dict(row)


def _rows_to_dicts(rows: list[sqlite3.Row]) -> list[dict]:
    """Convert a list of sqlite3.Rows to a list of plain dicts."""
    return [dict(r) for r in rows]


# ---------------------------------------------------------------------------
# Game CRUD
# ---------------------------------------------------------------------------

def get_active_games(conn: sqlite3.Connection) -> list[dict]:
    """Return all games where active = 1, ordered by sort_order."""
    rows = conn.execute(
        "SELECT * FROM games WHERE active = 1 ORDER BY sort_order, name"
    ).fetchall()
    return _rows_to_dicts(rows)


def get_all_games(conn: sqlite3.Connection, include_inactive: bool = False) -> list[dict]:
    """
    Return all games ordered by sort_order.

    If include_inactive is False (default), only active games are returned.
    """
    if include_inactive:
        rows = conn.execute("SELECT * FROM games ORDER BY sort_order, name").fetchall()
    else:
        rows = conn.execute(
            "SELECT * FROM games WHERE active = 1 ORDER BY sort_order, name"
        ).fetchall()
    return _rows_to_dicts(rows)


def reorder_games(conn: sqlite3.Connection, game_ids: list[int]) -> None:
    """
    Set sort_order for games based on the position in game_ids list.

    Each game ID in the list gets a sort_order equal to its index.
    Games not in the list keep their current sort_order.
    """
    for i, gid in enumerate(game_ids):
        conn.execute(
            "UPDATE games SET sort_order = ? WHERE id = ?",
            (i, gid),
        )
    conn.commit()


def get_game_by_appid(conn: sqlite3.Connection, appid: int) -> dict | None:
    """Look up a single game by its Steam appid."""
    row = conn.execute(
        "SELECT * FROM games WHERE appid = ?", (appid,)
    ).fetchone()
    return _row_to_dict(row)


def get_game_by_id(conn: sqlite3.Connection, game_id: int) -> dict | None:
    """Look up a single game by its internal id."""
    row = conn.execute(
        "SELECT * FROM games WHERE id = ?", (game_id,)
    ).fetchone()
    return _row_to_dict(row)


def add_game(
    conn: sqlite3.Connection,
    appid: int,
    name: str,
    developer: str | None,
    color: str,
) -> dict:
    """
    Add a new game. Uses INSERT OR IGNORE for duplicate safety — if the
    appid already exists the insert is silently skipped. Always returns
    the game row (existing or newly created).
    """
    now = int(time.time())
    # New games get sort_order after all existing games
    max_order = conn.execute("SELECT COALESCE(MAX(sort_order), -1) FROM games").fetchone()[0]
    conn.execute(
        """
        INSERT OR IGNORE INTO games (appid, name, developer, color, created_at, sort_order)
        VALUES (?, ?, ?, ?, ?, ?)
        """,
        (appid, name, developer, color, now, max_order + 1),
    )
    conn.commit()
    # Return the game whether it was just inserted or already existed
    return get_game_by_appid(conn, appid)


def deactivate_game(conn: sqlite3.Connection, game_id: int) -> dict | None:
    """Set active = 0 for the given game. Returns the updated game or None."""
    conn.execute(
        "UPDATE games SET active = 0 WHERE id = ?", (game_id,)
    )
    conn.commit()
    return get_game_by_id(conn, game_id)


def reactivate_game(conn: sqlite3.Connection, game_id: int) -> dict | None:
    """Set active = 1 for the given game. Returns the updated game or None."""
    conn.execute(
        "UPDATE games SET active = 1 WHERE id = ?", (game_id,)
    )
    conn.commit()
    return get_game_by_id(conn, game_id)


# ---------------------------------------------------------------------------
# Player count writes
# ---------------------------------------------------------------------------

def insert_player_counts(
    conn: sqlite3.Connection,
    records: list[tuple],
) -> None:
    """
    Batch-insert player count records in a single transaction.

    Each tuple in *records* is (game_id, player_count, timestamp).
    Uses INSERT OR IGNORE so duplicate (game_id, timestamp) pairs are
    silently skipped.
    """
    conn.executemany(
        """
        INSERT OR IGNORE INTO player_counts (game_id, player_count, timestamp)
        VALUES (?, ?, ?)
        """,
        records,
    )
    conn.commit()


def update_peak_count(
    conn: sqlite3.Connection,
    game_id: int,
    count: int,
) -> None:
    """
    Atomically update a game's peak_count — only raises it, never lowers.

    Uses MAX(peak_count, ?) so concurrent calls are safe.
    """
    conn.execute(
        "UPDATE games SET peak_count = MAX(peak_count, ?) WHERE id = ?",
        (count, game_id),
    )
    conn.commit()


def update_trough_count(
    conn: sqlite3.Connection,
    game_id: int,
    count: int,
) -> None:
    """
    Atomically update a game's trough_count — only lowers it, never raises.

    Uses MIN(trough_count, ?) so concurrent calls are safe.
    """
    conn.execute(
        "UPDATE games SET trough_count = MIN(trough_count, ?) WHERE id = ?",
        (count, game_id),
    )
    conn.commit()


# ---------------------------------------------------------------------------
# Player count reads
# ---------------------------------------------------------------------------

def get_latest_counts(conn: sqlite3.Connection) -> list[dict]:
    """
    Return the most recent player_count for every *active* game.

    Uses a correlated subquery to grab the row with the latest timestamp
    per game.
    """
    rows = conn.execute(
        """
        SELECT g.id         AS game_id,
               g.appid,
               g.name,
               g.color,
               g.peak_count,
               g.trough_count,
               pc.player_count,
               pc.timestamp
          FROM games g
          JOIN player_counts pc
            ON pc.game_id = g.id
           AND pc.timestamp = (
                   SELECT MAX(pc2.timestamp)
                     FROM player_counts pc2
                    WHERE pc2.game_id = g.id
               )
         WHERE g.active = 1
         ORDER BY g.sort_order, g.name
        """
    ).fetchall()
    return _rows_to_dicts(rows)


def get_history(
    conn: sqlite3.Connection,
    game_ids: list[int],
    start: int | None = None,
    end: int | None = None,
    max_points: int = 5000,
) -> tuple[dict, bool]:
    """
    Fetch player-count history for the given games within [start, end].

    Returns (data, downsampled) where:
      - data is {game_id: [{"t": timestamp, "v": player_count}, ...]}
      - downsampled is True if time-bucket averaging was applied

    If the raw point count would exceed max_points, the data is
    downsampled via SQL-level time-bucket aggregation. The bucket size
    is calculated dynamically from the time range and max_points.

    When start or end is None, the range is unbounded on that side.
    """
    import time as _time

    if not game_ids:
        return {}, False

    # Default start/end to cover all data
    if start is None:
        start = 0
    if end is None:
        end = int(_time.time()) + 86400  # tomorrow

    placeholders = ",".join("?" * len(game_ids))

    # Count total raw points to decide whether to downsample
    total = conn.execute(
        f"""
        SELECT COUNT(*)
          FROM player_counts
         WHERE game_id IN ({placeholders})
           AND timestamp BETWEEN ? AND ?
        """,
        [*game_ids, start, end],
    ).fetchone()[0]

    downsampled = total > max_points

    data: dict[int, list[dict]] = {gid: [] for gid in game_ids}

    if downsampled:
        # Calculate bucket size so total points fit within max_points
        time_range = end - start
        num_games = len(game_ids)
        # Points per game we can afford
        points_per_game = max(1, max_points // num_games)
        bucket = max(1, time_range // points_per_game)

        rows = conn.execute(
            f"""
            SELECT game_id,
                   (timestamp / ?) * ? AS t,
                   CAST(AVG(player_count) AS INTEGER) AS v
              FROM player_counts
             WHERE game_id IN ({placeholders})
               AND timestamp BETWEEN ? AND ?
             GROUP BY game_id, t
             ORDER BY game_id, t
            """,
            [bucket, bucket, *game_ids, start, end],
        ).fetchall()
    else:
        rows = conn.execute(
            f"""
            SELECT game_id,
                   timestamp AS t,
                   player_count AS v
              FROM player_counts
             WHERE game_id IN ({placeholders})
               AND timestamp BETWEEN ? AND ?
             ORDER BY game_id, t
            """,
            [*game_ids, start, end],
        ).fetchall()

    for row in rows:
        gid = row["game_id"]
        if gid in data:
            data[gid].append({"t": row["t"], "v": row["v"]})

    return data, downsampled


# ---------------------------------------------------------------------------
# Stats
# ---------------------------------------------------------------------------

def get_db_stats(conn: sqlite3.Connection) -> dict:
    """
    Return basic database statistics:
      - size_bytes: file size on disk
      - total_rows: number of rows in player_counts
      - games_count: number of games (active + inactive)
    """
    # File size — use the path from the connection's database list
    db_file = conn.execute("PRAGMA database_list").fetchone()["file"]
    try:
        size_bytes = os.path.getsize(db_file) if db_file else 0
    except OSError:
        size_bytes = 0

    total_rows = conn.execute("SELECT COUNT(*) FROM player_counts").fetchone()[0]
    games_count = conn.execute("SELECT COUNT(*) FROM games").fetchone()[0]

    return {
        "size_bytes": size_bytes,
        "total_rows": total_rows,
        "games_count": games_count,
    }
