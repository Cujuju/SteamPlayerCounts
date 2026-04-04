"""
Server control routes — status, polling control, and shutdown.

These endpoints allow the web UI to monitor server health, pause/resume
the background poller, and perform a graceful shutdown. All mutating
endpoints require a startup secret token passed via the X-Server-Token header.

Module-level variables (_poller, _server_token, _start_time) are set
by app.py after the application starts up.
"""

import os
import sys
import time
import threading

from fastapi import APIRouter, HTTPException, Header, Depends

from server.database import get_connection, get_all_games, get_db_stats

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
    try:
        active_games = get_all_games(conn, include_inactive=False)
        stats = get_db_stats(conn)
        db_size = stats.get("size_bytes", 0)
    finally:
        conn.close()

    # Compute uptime from start time
    uptime_s = int(time.time() - _start_time) if _start_time else 0

    # Gather poller metrics (with safe defaults if poller isn't set)
    polling = False
    poller_alive = False
    consecutive_failures = 0
    current_poll_interval = 0.0

    next_poll_time = 0

    if _poller is not None:
        poller_alive = _poller.is_alive()
        polling = poller_alive
        consecutive_failures = _poller.consecutive_failures
        current_poll_interval = _poller.current_interval
        next_poll_time = _poller.next_poll_time or 0

    return {
        "polling": polling,
        "poller_alive": poller_alive,
        "uptime_s": uptime_s,
        "games_count": len(active_games),
        "db_size_bytes": db_size,
        "consecutive_failures": consecutive_failures,
        "current_poll_interval": current_poll_interval,
        "next_poll_time": next_poll_time,
    }


@router.get("/status")
def get_status():
    """
    Get server status. No authentication required.

    Returns polling state, uptime, game count, database size,
    poller health metrics, and the server token (for local admin use).
    """
    status = _get_status()
    # Include the token so the frontend ServerControls panel can use it.
    # This is safe because the server only listens on localhost.
    status["token"] = _server_token or ""
    return status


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


@router.post("/restart", dependencies=[Depends(_check_token)])
def restart_server():
    """
    Full process restart — spawn a new server process, then exit.

    The new process inherits the same Python interpreter and module.
    There will be a brief ~1-2 second gap where neither process serves.
    Requires server token.
    """
    import subprocess as sp
    from pathlib import Path

    # Determine the right Python executable for background launch
    python_exe = sys.executable
    project_root = Path(__file__).resolve().parent.parent.parent
    kwargs = {}

    if sys.platform == "win32":
        # Try pythonw.exe for no console window
        pythonw = Path(sys.executable).parent / "pythonw.exe"
        if pythonw.is_file():
            python_exe = str(pythonw)
        DETACHED_PROCESS = 0x00000008
        CREATE_NEW_PROCESS_GROUP = 0x00000200
        CREATE_NO_WINDOW = 0x08000000
        kwargs["creationflags"] = DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW
    else:
        kwargs["start_new_session"] = True

    # Spawn replacement process before dying
    log_path = project_root / "server.log"
    sp.Popen(
        [python_exe, "-m", "server.app"],
        cwd=str(project_root),
        stdin=sp.DEVNULL,
        stdout=open(log_path, "a"),
        stderr=sp.STDOUT,
        **kwargs,
    )

    # Schedule exit after response is sent
    timer = threading.Timer(0.5, lambda: os._exit(0))
    timer.daemon = True
    timer.start()

    return {"status": "restarting"}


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
