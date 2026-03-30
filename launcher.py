"""
Cross-platform launcher for the SteamPlayerCounts server.

Manages the server as a background process with start/stop/status/restart
subcommands. Communicates with the running server via its HTTP API and
uses PID/token files for process lifecycle management.

Usage:
    python launcher.py start     # Start server in background
    python launcher.py stop      # Stop the server
    python launcher.py status    # Check if server is running
    python launcher.py restart   # Stop then start
"""

import argparse
import json
import os
import signal
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

# ---------------------------------------------------------------------------
# Configuration — must match server/app.py
# ---------------------------------------------------------------------------

HOST = "localhost"
PORT = 5665
BASE_URL = f"http://{HOST}:{PORT}"

# Project root is wherever this launcher script lives
PROJECT_ROOT = Path(__file__).resolve().parent

PID_FILE = PROJECT_ROOT / "server.pid"
TOKEN_FILE = PROJECT_ROOT / "server.token"
LOG_FILE = PROJECT_ROOT / "server.log"

# The server module to run (invoked via python -m server.app)
SERVER_MODULE = "server.app"

# Timeouts (seconds)
START_TIMEOUT = 5
STOP_TIMEOUT = 5
HTTP_TIMEOUT = 2

IS_WINDOWS = sys.platform == "win32"


# ---------------------------------------------------------------------------
# Utility helpers
# ---------------------------------------------------------------------------

def read_pid() -> int | None:
    """Read the PID from the PID file. Returns None if file is missing or invalid."""
    try:
        text = PID_FILE.read_text(encoding="utf-8").strip()
        return int(text)
    except (FileNotFoundError, ValueError):
        return None


def read_token() -> str | None:
    """Read the server token from the token file. Returns None if missing."""
    try:
        return TOKEN_FILE.read_text(encoding="utf-8").strip()
    except FileNotFoundError:
        return None


def is_process_alive(pid: int) -> bool:
    """Check whether a process with the given PID is still running."""
    if IS_WINDOWS:
        # Use tasklist to probe for the PID; exit code 0 means it exists
        try:
            result = subprocess.run(
                ["tasklist", "/FI", f"PID eq {pid}", "/NH"],
                capture_output=True, text=True, timeout=5,
            )
            return str(pid) in result.stdout
        except (subprocess.SubprocessError, OSError):
            return False
    else:
        # On Linux/macOS, signal 0 checks existence without killing
        try:
            os.kill(pid, 0)
            return True
        except OSError:
            return False


def http_get(path: str, timeout: float = HTTP_TIMEOUT) -> dict | None:
    """
    Perform a GET request against the server API.
    Returns the parsed JSON body, or None on any failure.
    """
    url = f"{BASE_URL}{path}"
    try:
        req = urllib.request.Request(url, method="GET")
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except (urllib.error.URLError, OSError, json.JSONDecodeError, ValueError):
        return None


def http_post(path: str, token: str, timeout: float = 3) -> dict | None:
    """
    Perform a POST request against the server API with the auth token.
    Returns the parsed JSON body, or None on any failure.
    """
    url = f"{BASE_URL}{path}"
    try:
        req = urllib.request.Request(url, method="POST", data=b"")
        req.add_header("X-Server-Token", token)
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except (urllib.error.URLError, OSError, json.JSONDecodeError, ValueError):
        return None


def cleanup_stale_files():
    """Remove PID and token files if they exist."""
    for f in (PID_FILE, TOKEN_FILE):
        try:
            f.unlink(missing_ok=True)
        except OSError:
            pass


def format_uptime(seconds: int) -> str:
    """Format an uptime in seconds as a human-readable string."""
    hours, remainder = divmod(seconds, 3600)
    minutes, secs = divmod(remainder, 60)
    if hours > 0:
        return f"{hours}h {minutes}m {secs}s"
    elif minutes > 0:
        return f"{minutes}m {secs}s"
    return f"{secs}s"


def kill_process(pid: int):
    """Force-kill a process by PID. Platform-aware."""
    if IS_WINDOWS:
        try:
            subprocess.run(
                ["taskkill", "/F", "/PID", str(pid)],
                capture_output=True, timeout=10,
            )
        except (subprocess.SubprocessError, OSError):
            pass
    else:
        try:
            os.kill(pid, signal.SIGTERM)
        except OSError:
            pass


# ---------------------------------------------------------------------------
# Subcommands
# ---------------------------------------------------------------------------

def cmd_start() -> int:
    """
    Start the server as a detached background process.

    On Windows, uses pythonw.exe (or python.exe with CREATE_NO_WINDOW) so
    no console window lingers. On Linux, uses start_new_session=True.
    Waits up to START_TIMEOUT seconds for the server to become responsive.
    """
    # Check if the server is already running
    pid = read_pid()
    if pid is not None and is_process_alive(pid):
        print(f"Server is already running (PID {pid}).")
        return 0

    # Clean up stale PID/token files from a previous crashed run
    cleanup_stale_files()

    # Open the log file in append mode for stdout/stderr redirection
    log_fh = open(LOG_FILE, "a", encoding="utf-8")

    # Build the command: python -m server.app
    cmd = [sys.executable, "-m", SERVER_MODULE]

    # Platform-specific process creation for true background detachment
    kwargs = {
        "stdout": log_fh,
        "stderr": log_fh,
        "cwd": str(PROJECT_ROOT),
    }

    if IS_WINDOWS:
        # Try pythonw.exe first (no console window at all)
        pythonw = Path(sys.executable).parent / "pythonw.exe"
        if pythonw.is_file():
            cmd[0] = str(pythonw)
            creation_flags = (
                subprocess.DETACHED_PROCESS
                | subprocess.CREATE_NEW_PROCESS_GROUP
            )
        else:
            # Fall back to python.exe with CREATE_NO_WINDOW
            creation_flags = (
                subprocess.CREATE_NO_WINDOW
                | subprocess.CREATE_NEW_PROCESS_GROUP
            )
        kwargs["creationflags"] = creation_flags
    else:
        # Linux/macOS: detach by starting a new session
        kwargs["start_new_session"] = True

    # Launch the server process
    try:
        proc = subprocess.Popen(cmd, **kwargs)
    except OSError as exc:
        print(f"ERROR: Failed to start server: {exc}")
        log_fh.close()
        return 1

    print(f"Starting server (PID {proc.pid})...")

    # Wait for the server to become responsive (health check)
    deadline = time.monotonic() + START_TIMEOUT
    while time.monotonic() < deadline:
        status = http_get("/api/server/status")
        if status is not None:
            print(f"Server is running on http://{HOST}:{PORT}")
            return 0
        time.sleep(0.5)

    # Timed out — check if the process died
    if proc.poll() is not None:
        print(f"ERROR: Server process exited immediately (code {proc.returncode}).")
        print(f"       Check {LOG_FILE} for details.")
        cleanup_stale_files()
        return 1

    # Process is alive but not responding yet — still report success
    print(f"Server process started (PID {proc.pid}) but not yet responding.")
    print(f"Check {LOG_FILE} for startup progress.")
    return 0


def cmd_stop() -> int:
    """
    Stop a running server.

    First attempts a graceful HTTP shutdown via the /api/server/shutdown
    endpoint. If that fails, falls back to a process kill.
    """
    pid = read_pid()
    if pid is None:
        print("Server is not running (no PID file).")
        return 0

    # If the process is already dead, just clean up
    if not is_process_alive(pid):
        print("Server is not running (stale PID file, cleaning up).")
        cleanup_stale_files()
        return 0

    # 1. Try graceful HTTP shutdown using the server token
    token = read_token()
    if token:
        print(f"Sending shutdown request to server (PID {pid})...")
        resp = http_post("/api/server/shutdown", token, timeout=3)
        if resp is not None:
            # Wait for the process to exit
            deadline = time.monotonic() + STOP_TIMEOUT
            while time.monotonic() < deadline:
                if not is_process_alive(pid):
                    print("Server stopped gracefully.")
                    cleanup_stale_files()
                    return 0
                time.sleep(0.5)
            print("Graceful shutdown timed out, forcing kill...")
    else:
        print("No token file found, skipping graceful shutdown...")

    # 2. Fall back to process kill
    print(f"Killing server process (PID {pid})...")
    kill_process(pid)

    # Wait briefly for the process to die after kill
    deadline = time.monotonic() + 3
    while time.monotonic() < deadline:
        if not is_process_alive(pid):
            break
        time.sleep(0.5)

    if is_process_alive(pid):
        print(f"WARNING: Process {pid} may still be running.")
        return 1

    print("Server stopped.")
    cleanup_stale_files()
    return 0


def cmd_status() -> int:
    """
    Check whether the server is running.

    Verifies both the PID file and HTTP health check to report
    an accurate status including uptime and polling state.
    """
    pid = read_pid()

    # No PID file — server is not running
    if pid is None:
        print("Server is stopped (no PID file).")
        return 1

    # PID file exists but process is dead — stale
    if not is_process_alive(pid):
        print("Server is stopped (stale PID file, cleaning up).")
        cleanup_stale_files()
        return 1

    # Process is alive — try HTTP health check for extra detail
    status = http_get("/api/server/status")
    if status is not None:
        uptime = format_uptime(status.get("uptime_s", 0))
        polling = "active" if status.get("polling") else "paused"
        games = status.get("games_count", "?")
        print(f"Server is running (PID {pid})")
        print(f"  Uptime:  {uptime}")
        print(f"  Polling: {polling}")
        print(f"  Games:   {games}")
        return 0

    # Process alive but HTTP not responding — degraded state
    print(f"Server process is alive (PID {pid}) but not responding to HTTP.")
    print(f"Check {LOG_FILE} for details.")
    return 1


def cmd_restart() -> int:
    """
    Restart the server by stopping the old instance and starting a new one.

    Waits for the old process to fully exit before launching a replacement
    so there are never two instances bound to the same port.
    """
    pid = read_pid()

    # If server is running, stop it first
    if pid is not None and is_process_alive(pid):
        print("Stopping current server...")
        rc = cmd_stop()
        if rc != 0:
            print("ERROR: Failed to stop the current server.")
            return 1

        # Extra safety: wait until the process is confirmed dead
        deadline = time.monotonic() + STOP_TIMEOUT
        while time.monotonic() < deadline:
            if not is_process_alive(pid):
                break
            time.sleep(0.5)

        if is_process_alive(pid):
            print("ERROR: Old server process refused to die.")
            return 1
    else:
        print("Server is not currently running.")

    # Start a fresh instance
    print("Starting server...")
    return cmd_start()


# ---------------------------------------------------------------------------
# CLI entry point
# ---------------------------------------------------------------------------

def main():
    parser = argparse.ArgumentParser(
        description="Manage the SteamPlayerCounts server as a background process.",
    )
    subparsers = parser.add_subparsers(dest="command", required=True)

    subparsers.add_parser("start", help="Start the server in the background")
    subparsers.add_parser("stop", help="Stop the running server")
    subparsers.add_parser("status", help="Check server status")
    subparsers.add_parser("restart", help="Restart the server")

    args = parser.parse_args()

    # Dispatch to the appropriate subcommand
    dispatch = {
        "start": cmd_start,
        "stop": cmd_stop,
        "status": cmd_status,
        "restart": cmd_restart,
    }

    handler = dispatch[args.command]
    sys.exit(handler())


if __name__ == "__main__":
    main()
