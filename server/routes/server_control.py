"""
Server control routes — status, polling control, and shutdown.

These endpoints allow the web UI to monitor server health, pause/resume
the background poller, and perform a graceful shutdown. All mutating
endpoints require a startup secret token passed via the X-Server-Token header.

Module-level variables (_poller, _server_token, _start_time) are set
by app.py after the application starts up.
"""

import os
import time
import threading

from fastapi import APIRouter, HTTPException, Header, Depends

from server.database import get_connection

router = APIRouter(prefix="/api/server")

# Module-level state — set by app.py after startup
_poller = None       # Reference to the Poller instance
_server_token = None  # Startup secret token for auth
_start_time = None    # Epoch timestamp of server start


def set_poller(poller):
    """Called by app.py to inject the poller instance."""
    global _poller
    _poller = poller


def set_server_token(token: str):
    """Called by app.py to inject the startup secret token."""
    global _server_token
    _server_token = token


def set_start_time(t: float):
    """Called by app.py to record the server start time."""
    global _start_time
    _start_time = t


def _check_token(x_server_token: str = Header(...)):
    """
    FastAPI dependency that validates the X-Server-Token header.

    Raises 403 if the token is missing or doesn't match the
    server's startup token. Used by all mutating endpoints.
    """
    if _server_token is None or x_server_token != _server_token:
        raise HTTPException(status_code=403, detail="Invalid or missing server token")


def _get_status() -> dict:
    """
    Build the server status response dict.

    Gathers metrics from the poller and database to give
    a comprehensive view of server health.
    """
    conn = get_connection()
    from server.database import get_all_games, get_db_stats

    active_games = get_all_games(conn, include_inactive=False)
    stats = get_db_stats(conn)
    db_size = stats.get("size_bytes", 0)

    # Compute uptime from start time
    uptime_s = int(time.time() - _start_time) if _start_time else 0

    # Gather poller metrics (with safe defaults if poller isn't set)
    polling = False
    poller_alive = False
    consecutive_failures = 0
    current_poll_interval = 0.0

    if _poller is not None:
        polling = _poller.is_alive()
        poller_alive = _poller.is_alive()
        consecutive_failures = _poller.consecutive_failures
        current_poll_interval = _poller.current_interval

    return {
        "polling": polling,
        "poller_alive": poller_alive,
        "uptime_s": uptime_s,
        "games_count": len(active_games),
        "db_size_bytes": db_size,
        "consecutive_failures": consecutive_failures,
        "current_poll_interval": current_poll_interval,
    }


@router.get("/status")
def get_status():
    """
    Get server status. No authentication required.

    Returns polling state, uptime, game count, database size,
    and poller health metrics.
    """
    return _get_status()


@router.post("/stop-polling", dependencies=[Depends(_check_token)])
def stop_polling():
    """Stop the background poller. Requires server token."""
    if _poller is None:
        raise HTTPException(status_code=500, detail="Poller not initialized")
    _poller.stop()
    return _get_status()


@router.post("/start-polling", dependencies=[Depends(_check_token)])
def start_polling():
    """Start the background poller. Requires server token."""
    if _poller is None:
        raise HTTPException(status_code=500, detail="Poller not initialized")
    _poller.start()
    return _get_status()


@router.post("/restart-polling", dependencies=[Depends(_check_token)])
def restart_polling():
    """Restart the background poller (stop then start). Requires server token."""
    if _poller is None:
        raise HTTPException(status_code=500, detail="Poller not initialized")
    _poller.stop()
    _poller.start()
    return _get_status()


@router.post("/shutdown", dependencies=[Depends(_check_token)])
def shutdown_server():
    """
    Initiate a graceful server shutdown.

    Schedules os._exit(0) on a 0.5-second timer to allow the
    HTTP response to be sent before the process exits.
    Requires server token.
    """
    # Schedule exit on a background timer so the response can be sent first
    timer = threading.Timer(0.5, lambda: os._exit(0))
    timer.daemon = True
    timer.start()

    return {"status": "shutting_down"}
