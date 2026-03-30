#!/usr/bin/env python3
"""
SteamPlayerCounts Dev Control — start, stop, and manage the server.

Usage:
    python dev.py              # interactive menu (default)
    python dev.py start        # start server (foreground)
    python dev.py start -b     # start server (background)
    python dev.py stop         # stop server
    python dev.py restart      # restart server
    python dev.py status       # print current status
    python dev.py build        # build the SolidJS frontend
    python dev.py logs         # tail the server log
"""

import argparse
import json
import os
import signal
import subprocess
import sys
import time
from pathlib import Path

# ── Paths ───────────────────────────────────────────────────────────────────

ROOT = Path(__file__).resolve().parent
VENV_PYTHON = ROOT / "steam_proxy_env" / ("Scripts" if sys.platform == "win32" else "bin") / "python.exe"
VENV_PYTHONW = ROOT / "steam_proxy_env" / "Scripts" / "pythonw.exe"  # Windows only
FRONTEND_DIR = ROOT / "frontend"
PID_FILE = ROOT / "server.pid"
TOKEN_FILE = ROOT / "server.token"
LOG_FILE = ROOT / "server.log"
DB_FILE = ROOT / "steam_player_counts.db"

HOST = "localhost"
PORT = 5665
BASE_URL = f"http://{HOST}:{PORT}"

# ── ANSI colors ─────────────────────────────────────────────────────────────

GREEN = "\033[32m"
YELLOW = "\033[33m"
CYAN = "\033[36m"
RED = "\033[31m"
DIM = "\033[2m"
BOLD = "\033[1m"
RESET = "\033[0m"


def _enable_ansi():
    """Enable ANSI escape codes on Windows 10+."""
    if sys.platform == "win32":
        try:
            import ctypes
            kernel32 = ctypes.windll.kernel32
            kernel32.SetConsoleMode(kernel32.GetStdHandle(-11), 7)
        except Exception:
            pass


# ── HTTP helpers (stdlib only — no httpx/requests dependency) ────────────────

def _http_get(path, timeout=3):
    """GET request to the local server. Returns parsed JSON or None."""
    import urllib.request
    try:
        url = f"{BASE_URL}{path}"
        req = urllib.request.Request(url)
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return json.loads(resp.read().decode())
    except Exception:
        return None


def _http_post(path, token=None, timeout=3):
    """POST request to the local server. Returns parsed JSON or None."""
    import urllib.request
    try:
        url = f"{BASE_URL}{path}"
        req = urllib.request.Request(url, data=b"", method="POST")
        if token:
            req.add_header("X-Server-Token", token)
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return json.loads(resp.read().decode())
    except Exception:
        return None


# ── Process helpers ──────────────────────────────────────────────────────────

def _read_pid():
    """Read PID from file. Returns int if process is alive, else None."""
    try:
        pid = int(PID_FILE.read_text().strip())
        # Check if process exists
        if sys.platform == "win32":
            # Use tasklist to check — avoids psutil dependency
            r = subprocess.run(
                ["tasklist", "/FI", f"PID eq {pid}", "/NH"],
                capture_output=True, text=True
            )
            if str(pid) in r.stdout:
                return pid
        else:
            os.kill(pid, 0)  # Signal 0 = existence check
            return pid
    except (FileNotFoundError, ValueError, OSError, ProcessLookupError):
        pass
    return None


def _read_token():
    """Read the server auth token from file."""
    try:
        return TOKEN_FILE.read_text().strip()
    except FileNotFoundError:
        return None


def _kill_pid(pid):
    """Kill a process by PID."""
    try:
        if sys.platform == "win32":
            subprocess.run(
                ["taskkill", "/F", "/T", "/PID", str(pid)],
                capture_output=True
            )
        else:
            os.kill(pid, signal.SIGTERM)
            # Wait briefly for graceful exit
            for _ in range(20):
                time.sleep(0.25)
                try:
                    os.kill(pid, 0)
                except ProcessLookupError:
                    return
            # Force kill if still alive
            os.kill(pid, signal.SIGKILL)
    except (ProcessLookupError, OSError):
        pass


def _cleanup_stale():
    """Remove stale PID/token files if the process is dead."""
    if PID_FILE.exists() and not _read_pid():
        PID_FILE.unlink(missing_ok=True)
        TOKEN_FILE.unlink(missing_ok=True)


def _wait_for_server(timeout=8):
    """Poll the server health endpoint until it responds or timeout."""
    for _ in range(timeout * 4):
        status = _http_get("/api/server/status", timeout=1)
        if status:
            return True
        time.sleep(0.25)
    return False


def _python():
    """Return the path to the venv Python interpreter."""
    if VENV_PYTHON.exists():
        return str(VENV_PYTHON)
    return sys.executable


# ── Commands ────────────────────────────────────────────────────────────────

def cmd_start(background=False):
    """Start the server."""
    _cleanup_stale()
    pid = _read_pid()
    if pid:
        print(f"  {YELLOW}Server already running{RESET} (pid {pid})")
        return True

    if background:
        print(f"  Starting server in background...")

        # Choose the right Python for detached mode
        python_exe = _python()
        kwargs = {
            "stdin": subprocess.DEVNULL,
            "stdout": open(LOG_FILE, "a"),
            "stderr": subprocess.STDOUT,
        }

        if sys.platform == "win32":
            # Try pythonw.exe first (no console window)
            if VENV_PYTHONW.exists():
                python_exe = str(VENV_PYTHONW)
            DETACHED_PROCESS = 0x00000008
            CREATE_NEW_PROCESS_GROUP = 0x00000200
            CREATE_NO_WINDOW = 0x08000000
            kwargs["creationflags"] = DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW
        else:
            kwargs["start_new_session"] = True

        proc = subprocess.Popen(
            [python_exe, "-m", "server.app"],
            cwd=str(ROOT),
            **kwargs
        )

        # Wait for the server to be ready
        if _wait_for_server():
            pid = _read_pid() or proc.pid
            print(f"  {GREEN}Server started{RESET} (pid {pid})")
            print(f"  {CYAN}{BASE_URL}{RESET}")
            return True
        else:
            print(f"  {RED}Server failed to start.{RESET} Check {LOG_FILE.name}")
            return False
    else:
        # Foreground mode — just exec the server
        print(f"  Starting server in foreground...")
        print(f"  {CYAN}{BASE_URL}{RESET}")
        print(f"  {DIM}Press Ctrl+C to stop{RESET}\n")
        try:
            subprocess.run(
                [_python(), "-m", "server.app"],
                cwd=str(ROOT)
            )
        except KeyboardInterrupt:
            print(f"\n  {YELLOW}Server stopped.{RESET}")
        return True


def cmd_stop():
    """Stop the server."""
    _cleanup_stale()
    pid = _read_pid()
    if not pid:
        print(f"  {DIM}Server not running.{RESET}")
        return True

    # Try graceful HTTP shutdown first
    token = _read_token()
    if token:
        print(f"  Sending shutdown request...")
        result = _http_post("/api/server/shutdown", token=token, timeout=3)
        if result:
            # Wait for process to exit
            for _ in range(20):
                time.sleep(0.25)
                if not _read_pid():
                    break

    # Check if it stopped
    if _read_pid():
        print(f"  Graceful shutdown failed, killing pid {pid}...")
        _kill_pid(pid)

    # Cleanup
    PID_FILE.unlink(missing_ok=True)
    TOKEN_FILE.unlink(missing_ok=True)
    print(f"  {GREEN}Server stopped.{RESET}")
    return True


def cmd_restart(background=True):
    """Restart the server."""
    was_running = _read_pid() is not None
    if was_running:
        cmd_stop()
        time.sleep(1)
    return cmd_start(background=background)


def cmd_status():
    """Print server status."""
    _cleanup_stale()
    pid = _read_pid()

    if not pid:
        print(f"  {RED}*{RESET} Server is {RED}stopped{RESET}")
        if DB_FILE.exists():
            size_mb = DB_FILE.stat().st_size / (1024 * 1024)
            print(f"  {DIM}Database: {size_mb:.1f} MB{RESET}")
        return

    # Try to get detailed status from the API
    status = _http_get("/api/server/status")
    if status:
        polling = status.get("polling", False)
        alive = status.get("poller_alive", False)
        uptime = status.get("uptime_s", 0)
        games = status.get("games_count", 0)
        db_size = status.get("db_size_bytes", 0)
        failures = status.get("consecutive_failures", 0)
        interval = status.get("current_poll_interval", 60)

        # Format uptime
        hours, remainder = divmod(uptime, 3600)
        minutes, seconds = divmod(remainder, 60)
        if hours > 0:
            uptime_str = f"{hours}h {minutes}m"
        elif minutes > 0:
            uptime_str = f"{minutes}m {seconds}s"
        else:
            uptime_str = f"{seconds}s"

        # Format DB size
        if db_size > 1024 * 1024:
            size_str = f"{db_size / (1024 * 1024):.1f} MB"
        elif db_size > 1024:
            size_str = f"{db_size / 1024:.0f} KB"
        else:
            size_str = f"{db_size} B"

        # Status indicator
        if polling and alive:
            print(f"  {GREEN}*{RESET} Server is {GREEN}running{RESET} (pid {pid})")
            print(f"    Poller:   {GREEN}active{RESET} (interval {interval:.0f}s)")
        elif alive:
            print(f"  {YELLOW}*{RESET} Server is {GREEN}running{RESET} (pid {pid})")
            print(f"    Poller:   {YELLOW}paused{RESET}")
        else:
            print(f"  {RED}*{RESET} Server is {GREEN}running{RESET} (pid {pid})")
            print(f"    Poller:   {RED}dead{RESET}")

        print(f"    Uptime:   {uptime_str}")
        print(f"    Games:    {games} tracked")
        print(f"    Database: {size_str}")
        if failures > 0:
            print(f"    Failures: {RED}{failures} consecutive{RESET}")
        print(f"    URL:      {CYAN}{BASE_URL}{RESET}")
    else:
        print(f"  {YELLOW}*{RESET} Server process exists (pid {pid}) but not responding")


def cmd_build():
    """Build the SolidJS frontend."""
    if not FRONTEND_DIR.exists():
        print(f"  {RED}Frontend directory not found at {FRONTEND_DIR}{RESET}")
        return False

    # Check if node_modules exists
    if not (FRONTEND_DIR / "node_modules").exists():
        print(f"  Installing frontend dependencies...")
        r = subprocess.run(["npm", "install"], cwd=str(FRONTEND_DIR), shell=True)
        if r.returncode != 0:
            print(f"  {RED}npm install failed.{RESET}")
            return False

    print(f"  Building frontend...")
    r = subprocess.run(["npm", "run", "build"], cwd=str(FRONTEND_DIR), shell=True)
    if r.returncode == 0:
        # Show build output size
        dist = FRONTEND_DIR / "dist"
        if dist.exists():
            total = sum(f.stat().st_size for f in dist.rglob("*") if f.is_file())
            print(f"  {GREEN}Build complete{RESET} ({total / 1024:.0f} KB)")
            return True
    else:
        print(f"  {RED}Build failed.{RESET}")
        return False


def cmd_logs(lines=50):
    """Tail the server log."""
    if not LOG_FILE.exists():
        print(f"  {DIM}No log file found.{RESET}")
        return

    # Read last N lines
    with open(LOG_FILE, "r", encoding="utf-8", errors="replace") as f:
        all_lines = f.readlines()

    tail = all_lines[-lines:] if len(all_lines) > lines else all_lines
    print(f"  {DIM}── {LOG_FILE.name} (last {len(tail)} lines) ──{RESET}\n")
    for line in tail:
        # Colorize log levels
        line = line.rstrip()
        if "[ERROR]" in line or "ERROR" in line:
            print(f"  {RED}{line}{RESET}")
        elif "[WARNING]" in line or "WARNING" in line:
            print(f"  {YELLOW}{line}{RESET}")
        elif "[INFO]" in line:
            print(f"  {line}")
        else:
            print(f"  {DIM}{line}{RESET}")


# ── Interactive menu ────────────────────────────────────────────────────────

def _clear():
    os.system("cls" if sys.platform == "win32" else "clear")


def _menu_header():
    """Print the menu header with status."""
    _clear()
    print()
    print(f"  {BOLD}{CYAN}SteamPlayerCounts{RESET} {DIM}Dev Control{RESET}")
    print(f"  {DIM}{'─' * 45}{RESET}")

    # Inline status
    pid = _read_pid()
    if pid:
        status = _http_get("/api/server/status", timeout=1)
        if status:
            polling = status.get("polling", False)
            games = status.get("games_count", 0)
            uptime = status.get("uptime_s", 0)
            mins = uptime // 60
            poll_str = f"{GREEN}polling{RESET}" if polling else f"{YELLOW}paused{RESET}"
            print(f"  Server: {GREEN}running{RESET} (pid {pid}) · {poll_str} · {games} games · {mins}m uptime")
        else:
            print(f"  Server: {YELLOW}running{RESET} (pid {pid}) · {DIM}not responding{RESET}")
    else:
        print(f"  Server: {RED}stopped{RESET}")
    print(f"  {DIM}{'─' * 45}{RESET}")


def menu():
    """Interactive control menu."""
    while True:
        _menu_header()
        pid = _read_pid()

        # Dynamic labels based on state
        start_label = "Restart" if pid else "Start"

        print()
        print(f"  {BOLD}1{RESET}) {start_label} server (foreground)")
        print(f"  {BOLD}2{RESET}) {start_label} server (background)")
        print(f"  {BOLD}3{RESET}) Stop server")
        print(f"  {BOLD}4{RESET}) Server status")
        print(f"  {BOLD}5{RESET}) Build frontend")
        print(f"  {BOLD}6{RESET}) View logs")
        print(f"  {BOLD}7{RESET}) Open dashboard")
        print()
        print(f"  {BOLD}q{RESET}) Quit")
        print()

        try:
            choice = input(f"  {DIM}Choice:{RESET} ").strip().lower()
        except (KeyboardInterrupt, EOFError):
            print()
            break

        print()

        if choice == "1":
            if pid:
                cmd_stop()
                time.sleep(1)
            cmd_start(background=False)
            # Foreground blocks, so redraw menu when it exits
            continue

        elif choice == "2":
            if pid:
                cmd_restart(background=True)
            else:
                cmd_start(background=True)

        elif choice == "3":
            cmd_stop()

        elif choice == "4":
            cmd_status()

        elif choice == "5":
            cmd_build()

        elif choice == "6":
            cmd_logs()

        elif choice == "7":
            import webbrowser
            if pid:
                webbrowser.open(BASE_URL)
                print(f"  {GREEN}Opened {BASE_URL}{RESET}")
            else:
                print(f"  {RED}Server not running.{RESET} Start it first.")

        elif choice in ("q", "quit", "exit"):
            print(f"  {DIM}Bye.{RESET}")
            break

        else:
            print(f"  {DIM}Unknown option.{RESET}")

        # Pause before redrawing
        if choice != "1":  # Foreground mode handles its own flow
            print()
            input(f"  {DIM}Press Enter to continue...{RESET}")


# ── Entry point ─────────────────────────────────────────────────────────────

def main():
    _enable_ansi()
    _cleanup_stale()

    parser = argparse.ArgumentParser(
        description="SteamPlayerCounts Dev Control",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog="Run without arguments for the interactive menu.",
    )
    sub = parser.add_subparsers(dest="command")

    # start
    p_start = sub.add_parser("start", help="Start the server")
    p_start.add_argument("-b", "--background", action="store_true",
                         help="Run in background (detached)")

    # stop
    sub.add_parser("stop", help="Stop the server")

    # restart
    p_restart = sub.add_parser("restart", help="Restart the server")
    p_restart.add_argument("-f", "--foreground", action="store_true",
                           help="Restart in foreground mode")

    # status
    sub.add_parser("status", help="Show server status")

    # build
    sub.add_parser("build", help="Build the SolidJS frontend")

    # logs
    p_logs = sub.add_parser("logs", help="View server logs")
    p_logs.add_argument("-n", "--lines", type=int, default=50,
                        help="Number of lines to show (default: 50)")

    args = parser.parse_args()

    if args.command == "start":
        cmd_start(background=args.background)
    elif args.command == "stop":
        cmd_stop()
    elif args.command == "restart":
        cmd_restart(background=not args.foreground)
    elif args.command == "status":
        cmd_status()
    elif args.command == "build":
        cmd_build()
    elif args.command == "logs":
        cmd_logs(lines=args.lines)
    elif args.command is None:
        # No subcommand — interactive menu
        menu()
    else:
        parser.print_help()


if __name__ == "__main__":
    main()
