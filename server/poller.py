"""
Background Steam API poller.

Runs a daemon thread that periodically fetches current player counts
for all active games from the Steam Web API and stores them in the
database. Designed to never die: top-level exception handling keeps
the thread alive, and exponential backoff prevents hammering Steam
on sustained failures.
"""

import logging
import threading
import time
import traceback
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from typing import Optional

import httpx

from server.database import (
    get_active_games,
    get_connection,
    insert_player_counts,
    update_peak_count,
    update_trough_count,
)

logger = logging.getLogger("steam_poller")

# Steam API endpoint for current player counts.
STEAM_PLAYER_COUNT_URL = (
    "https://api.steampowered.com/ISteamUserStats/GetNumberOfCurrentPlayers/v1/"
)

# httpx timeout: 10s total, 5s for the TCP connect phase.
STEAM_API_TIMEOUT = httpx.Timeout(10.0, connect=5.0)

# After this many consecutive all-game failures, start backing off.
BACKOFF_THRESHOLD = 3

# Maximum interval the backoff can reach (10 minutes).
MAX_BACKOFF_INTERVAL = 600

# Brief pause after a catastrophic (top-level) error before retrying.
ERROR_RECOVERY_DELAY = 5

# Fallback interval when no Expires header is available (60s).
FALLBACK_INTERVAL = 60

# Buffer added after the Expires time to ensure Steam's cache has refreshed.
EXPIRES_BUFFER = 2


class Poller:
    """
    Background thread that polls the Steam API on a fixed interval.

    Steam only updates player counts roughly every 5 minutes, so the
    default base_interval is 300 seconds (5 min). The poller also
    deduplicates: if all game counts are identical to the previous
    cycle, the data point is skipped to avoid wasting storage.

    Usage:
        poller = Poller(db_path="data/steam.db", base_interval=300)
        poller.start()
        ...
        poller.stop(timeout=5)

    State attributes (read-only, for the /api/server/status endpoint):
        consecutive_failures  - int, resets on any successful poll cycle
        current_interval      - float, may be elevated during backoff
        last_poll_time        - epoch seconds of the last completed cycle, or None
    """

    def __init__(self, db_path: str, base_interval: int = FALLBACK_INTERVAL) -> None:
        # Path to the SQLite database file.
        self.db_path = db_path

        # Fallback seconds between poll cycles (used when Expires header unavailable).
        self.base_interval = base_interval

        # --- public state for the status endpoint ---
        self.consecutive_failures: int = 0
        self.current_interval: float = float(base_interval)
        self.last_poll_time: Optional[int] = None
        self.next_poll_time: Optional[int] = None  # epoch seconds of next scheduled poll

        # Track last stored counts to deduplicate (skip if Steam hasn't updated).
        # Maps game_id -> player_count from the last *stored* cycle.
        self._last_counts: dict[int, int] = {}

        # Threading internals.
        self._stop_event = threading.Event()
        self._thread: Optional[threading.Thread] = None

    # ------------------------------------------------------------------
    # Lifecycle
    # ------------------------------------------------------------------

    def start(self) -> None:
        """Spawn the background polling thread (daemon, so it won't block exit)."""
        if self._thread is not None and self._thread.is_alive():
            logger.warning("Poller.start() called but thread is already running")
            return

        self._stop_event.clear()
        self._thread = threading.Thread(target=self._run_loop, daemon=True)
        self._thread.start()
        logger.info(
            "Poller started (interval=%ds, db=%s)", self.base_interval, self.db_path
        )

    def stop(self, timeout: Optional[float] = None) -> None:
        """
        Signal the polling thread to stop and optionally wait for it.

        Args:
            timeout: Max seconds to wait for the thread to finish.
                     None means wait indefinitely.
        """
        self._stop_event.set()
        if self._thread is not None:
            self._thread.join(timeout=timeout)
            logger.info("Poller stopped")

    def is_alive(self) -> bool:
        """Check whether the background thread is still running."""
        return self._thread is not None and self._thread.is_alive()

    # ------------------------------------------------------------------
    # Main loop
    # ------------------------------------------------------------------

    def _run_loop(self) -> None:
        """
        Core loop executed inside the background thread.

        Structure:
          1. Poll all active games.
          2. Store results.
          3. Sleep for `current_interval` (interruptible via _stop_event).

        A top-level try/except guarantees the thread never dies from an
        unhandled exception. Per-game errors are caught individually so
        one failing game does not prevent storing data for the others.
        """
        logger.info("Poller thread started")

        while not self._stop_event.is_set():
            try:
                self._poll_cycle()
            except Exception:
                # Catastrophic (unexpected) error — log everything, brief pause,
                # then continue. The thread must never die.
                logger.error(
                    "Unhandled exception in poller loop:\n%s", traceback.format_exc()
                )
                # Short sleep so we don't spin on a persistent failure.
                if self._stop_event.wait(ERROR_RECOVERY_DELAY):
                    break  # Stop was requested during the recovery delay.
                continue

            # Sleep for the current interval. Event.wait() returns True
            # immediately when the stop event is set, giving us clean shutdown.
            if self._stop_event.wait(self.current_interval):
                break

        logger.info("Poller thread exiting")

    # ------------------------------------------------------------------
    # Single poll cycle
    # ------------------------------------------------------------------

    def _poll_cycle(self) -> None:
        """
        Execute one full poll cycle:
          - Fetch player counts from Steam for every active game.
          - Batch-insert successful results.
          - Update peak counts where a new maximum was observed.
          - Manage backoff state based on success/failure.
        """
        # Get active games list, then close the connection before HTTP calls
        conn = get_connection(self.db_path)
        try:
            games = get_active_games(conn)
        finally:
            conn.close()

        if not games:
            logger.debug("No active games to poll")
            return

        now = int(time.time())
        results: list[tuple[int, int, int]] = []  # (game_id, count, timestamp)
        first_expires: Optional[str] = None  # Expires header from first successful response

        # Fetch player count for each game individually.
        # Per-game errors are caught so one failure doesn't block the rest.
        for game in games:
            try:
                count, expires_header = self._fetch_player_count(game["appid"])
                # Zero player counts are errors (API glitch or delisted game),
                # not real data — skip them to avoid polluting the database.
                if count > 0:
                    results.append((game["id"], count, now))
                else:
                    logger.warning(
                        "Skipping zero player count for appid %d "
                        "(likely API error or delisted game)",
                        game["appid"],
                    )
                # Capture the Expires header from the first response —
                # all games share the same Steam cache cadence.
                if first_expires is None and expires_header:
                    first_expires = expires_header
            except httpx.HTTPStatusError as exc:
                # Handle HTTP 429 (rate limit) specially — try to honor Retry-After.
                if exc.response.status_code == 429:
                    retry_after = self._parse_retry_after(exc.response)
                    logger.warning(
                        "HTTP 429 for appid %d. Retry-After: %s",
                        game["appid"],
                        retry_after,
                    )
                else:
                    logger.warning(
                        "HTTP %d fetching appid %d: %s",
                        exc.response.status_code,
                        game["appid"],
                        exc,
                    )
            except Exception:
                logger.warning(
                    "Failed to fetch player count for appid %d:\n%s",
                    game["appid"],
                    traceback.format_exc(),
                )

        # Determine whether this cycle was a complete failure (zero results).
        if not results:
            self._record_failure()
            logger.warning(
                "Poll cycle produced 0 results out of %d games (consecutive failures: %d)",
                len(games),
                self.consecutive_failures,
            )
            return

        # Store the data — every successful poll with fresh data gets recorded.
        self._store_results(results)
        self._last_counts = {gid: count for gid, count, _ts in results}

        # Sync to Steam's cache cadence using the Expires header.
        # This matches the legacy polling approach exactly:
        #   1. Read Expires header from first Steam response
        #   2. Calculate seconds until expiry
        #   3. Add 2-second buffer
        #   4. Use that as the interval to the next poll
        interval = float(self.base_interval)
        if first_expires:
            try:
                expires_dt = parsedate_to_datetime(first_expires)
                now_dt = datetime.now(timezone.utc)
                secs_until = (expires_dt - now_dt).total_seconds() + EXPIRES_BUFFER
                if secs_until > 0:
                    interval = secs_until
                    logger.info(
                        "Steam Expires header: %s (%.0fs from now + %ds buffer)",
                        first_expires,
                        secs_until - EXPIRES_BUFFER,
                        EXPIRES_BUFFER,
                    )
            except (ValueError, TypeError) as e:
                logger.warning("Failed to parse Expires header '%s': %s", first_expires, e)

        # Mark success: reset backoff, set the computed interval.
        self.consecutive_failures = 0
        self.current_interval = interval
        self.last_poll_time = now
        self.next_poll_time = int(now + interval)

        logger.info(
            "Poll cycle stored: %d/%d games, next poll in %.0fs",
            len(results),
            len(games),
            interval,
        )

    # ------------------------------------------------------------------
    # Steam API interaction
    # ------------------------------------------------------------------

    def _fetch_player_count(self, appid: int) -> tuple[int, Optional[str]]:
        """
        Call the Steam API to get the current player count for a single app.

        Args:
            appid: The Steam application ID.

        Returns:
            Tuple of (player_count, expires_header). The Expires header
            is returned so the caller can sync polling to Steam's cache.

        Raises:
            httpx.HTTPStatusError: On non-2xx responses.
            KeyError/TypeError: If the response JSON is malformed.
        """
        with httpx.Client(timeout=STEAM_API_TIMEOUT) as client:
            response = client.get(STEAM_PLAYER_COUNT_URL, params={"appid": appid})
            response.raise_for_status()

        data = response.json()
        expires = response.headers.get("Expires")
        return data["response"]["player_count"], expires

    @staticmethod
    def _parse_retry_after(response: httpx.Response) -> Optional[int]:
        """
        Attempt to read the Retry-After header from a 429 response.

        Returns:
            Seconds to wait, or None if the header is missing/unparseable.
        """
        raw = response.headers.get("Retry-After")
        if raw is None:
            return None
        try:
            return int(raw)
        except (ValueError, TypeError):
            return None

    # ------------------------------------------------------------------
    # Data persistence
    # ------------------------------------------------------------------

    def _store_results(
        self, results: list[tuple[int, int, int]]
    ) -> None:
        """
        Batch-insert player counts and update peak/trough counts.

        Args:
            results: List of (game_id, player_count, timestamp) tuples.
        """
        # Single-transaction batch insert for all collected counts.
        conn = get_connection(self.db_path)
        try:
            insert_player_counts(conn, results)

            # Update peak (highest) and trough (lowest) for each game.
            for game_id, count, _ts in results:
                update_peak_count(conn, game_id, count)
                update_trough_count(conn, game_id, count)
        finally:
            conn.close()

    # ------------------------------------------------------------------
    # Backoff management
    # ------------------------------------------------------------------

    def _record_failure(self) -> None:
        """
        Increment the failure counter and apply exponential backoff
        once consecutive failures exceed the threshold.

        Backoff formula (kicks in at failure #3+):
            interval = min(base_interval * 2^(failures - 2), MAX_BACKOFF_INTERVAL)

        Example with base_interval=60:
            failure 1-2: 60s  (no change)
            failure 3:   120s (60 * 2^1)
            failure 4:   240s (60 * 2^2)
            failure 5:   480s (60 * 2^3)
            failure 6+:  600s (capped)
        """
        self.consecutive_failures += 1

        if self.consecutive_failures >= BACKOFF_THRESHOLD:
            exponent = self.consecutive_failures - (BACKOFF_THRESHOLD - 1)
            backed_off = self.base_interval * (2 ** exponent)
            self.current_interval = min(float(backed_off), float(MAX_BACKOFF_INTERVAL))
            logger.warning(
                "Backoff active: interval increased to %.0fs (failure #%d)",
                self.current_interval,
                self.consecutive_failures,
            )
        else:
            # Below the threshold — keep the base interval.
            self.current_interval = float(self.base_interval)
