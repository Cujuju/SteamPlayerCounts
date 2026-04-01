#!/usr/bin/env python3
"""
SteamPlayerCounts Launcher — setup, start, stop, and manage the server.

Usage:
    python launcher.py              # interactive menu (default)
    python launcher.py setup        # create venv + install all deps + build frontend
    python launcher.py start        # start server (foreground)
    python launcher.py start -b     # start server (background)
    python launcher.py stop         # stop server
    python launcher.py restart      # restart server
    python launcher.py status       # print current status
    python launcher.py build        # build the SolidJS frontend
    python launcher.py logs         # tail the server log
    python launcher.py watch        # live monitor with player counts
"""

import argparse
import json
import os
import signal
import subprocess
import sys
import time
from pathlib import Path

# -- Paths -------------------------------------------------------------------

ROOT = Path(__file__).resolve().parent
VENV_DIR = ROOT / "steam_proxy_env"
VENV_BIN = VENV_DIR / ("Scripts" if sys.platform == "win32" else "bin")
VENV_PYTHON = VENV_BIN / ("python.exe" if sys.platform == "win32" else "python")
VENV_PYTHONW = VENV_DIR / "Scripts" / "pythonw.exe"  # Windows only
VENV_PIP = VENV_BIN / ("pip.exe" if sys.platform == "win32" else "pip")
FRONTEND_DIR = ROOT / "frontend"
PID_FILE = ROOT / "server.pid"
TOKEN_FILE = ROOT / "server.token"
LOG_FILE = ROOT / "server.log"
DB_FILE = ROOT / "steam_player_counts.db"

HOST = "localhost"
PORT = 5665
BASE_URL = f"http://{HOST}:{PORT}"

# Python packages required by the backend (must match pyproject.toml)
REQUIRED_PACKAGES = ["fastapi", "uvicorn", "httpx"]

# -- ANSI colors -------------------------------------------------------------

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


# -- HTTP helpers (stdlib only — no httpx/requests dependency) ----------------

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


# -- Process helpers ----------------------------------------------------------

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


# -- Setup & dependency management -------------------------------------------

def _venv_exists():
    """Check if the virtual environment exists and has a working Python."""
    return VENV_PYTHON.exists()


def _pip_has_package(package_name):
    """Check if a package is installed in the venv (quick import test)."""
    try:
        r = subprocess.run(
            [str(VENV_PYTHON), "-c", f"import {package_name}"],
            capture_output=True, timeout=10
        )
        return r.returncode == 0
    except Exception:
        return False


def _check_python_deps():
    """Return list of missing Python packages."""
    return [pkg for pkg in REQUIRED_PACKAGES if not _pip_has_package(pkg)]


def _check_frontend_deps():
    """Check if frontend node_modules and dist exist."""
    has_modules = (FRONTEND_DIR / "node_modules").exists()
    has_dist = (FRONTEND_DIR / "dist" / "index.html").exists()
    return has_modules, has_dist


def cmd_setup(skip_frontend=False):
    """
    Full setup: create venv, install Python deps, install npm deps, build frontend.
    Idempotent — skips steps that are already done.
    """
    ok = True

    # Step 1: Create virtual environment
    if _venv_exists():
        print(f"  {DIM}Venv exists at {VENV_DIR.name}/{RESET}")
    else:
        print(f"  Creating virtual environment...")
        r = subprocess.run(
            [sys.executable, "-m", "venv", str(VENV_DIR)],
            capture_output=True, text=True
        )
        if r.returncode != 0:
            print(f"  {RED}Failed to create venv:{RESET} {r.stderr.strip()}")
            return False
        print(f"  {GREEN}Venv created{RESET} at {VENV_DIR.name}/")

    # Step 2: Install Python dependencies
    missing = _check_python_deps()
    if missing:
        print(f"  Installing Python deps: {', '.join(missing)}...")
        r = subprocess.run(
            [str(VENV_PYTHON), "-m", "pip", "install", "--quiet",
             "fastapi", "uvicorn[standard]", "httpx"],
            capture_output=True, text=True
        )
        if r.returncode != 0:
            print(f"  {RED}pip install failed:{RESET} {r.stderr.strip()}")
            ok = False
        else:
            # Verify
            still_missing = _check_python_deps()
            if still_missing:
                print(f"  {RED}Still missing after install:{RESET} {', '.join(still_missing)}")
                ok = False
            else:
                print(f"  {GREEN}Python deps installed{RESET}")
    else:
        print(f"  {DIM}Python deps already installed{RESET}")

    # Step 3: Frontend (npm install + build)
    if skip_frontend:
        print(f"  {DIM}Skipping frontend (--skip-frontend){RESET}")
    elif not FRONTEND_DIR.exists():
        print(f"  {YELLOW}Frontend directory not found{RESET} — skipping")
    else:
        has_modules, has_dist = _check_frontend_deps()

        _shell = sys.platform == "win32"

        if not has_modules:
            print(f"  Installing frontend dependencies...")
            r = subprocess.run(
                ["npm", "install"], cwd=str(FRONTEND_DIR),
                capture_output=True, text=True, shell=_shell
            )
            if r.returncode != 0:
                out = (r.stderr or r.stdout or "").strip()[:400]
                print(f"  {RED}npm install failed:{RESET} {out}")
                ok = False
            else:
                print(f"  {GREEN}Frontend deps installed{RESET}")
        else:
            print(f"  {DIM}Frontend deps already installed{RESET}")

        if not has_dist:
            print(f"  Building frontend...")
            r = subprocess.run(
                ["npm", "run", "build"], cwd=str(FRONTEND_DIR),
                capture_output=True, text=True, shell=_shell
            )
            if r.returncode != 0:
                out = (r.stderr or r.stdout or "").strip()[:400]
                print(f"  {RED}Frontend build failed:{RESET} {out}")
                ok = False
            else:
                dist = FRONTEND_DIR / "dist"
                total = sum(f.stat().st_size for f in dist.rglob("*") if f.is_file())
                print(f"  {GREEN}Frontend built{RESET} ({total / 1024:.0f} KB)")
        else:
            print(f"  {DIM}Frontend already built{RESET}")

    if ok:
        print(f"\n  {GREEN}Setup complete.{RESET} Run {CYAN}python dev.py start{RESET} to launch.")
    return ok


def _ensure_setup():
    """
    Quick pre-flight check before starting the server.
    Returns True if everything is ready, False otherwise.
    Auto-runs setup if dependencies are missing.
    """
    # Must have a venv
    if not _venv_exists():
        print(f"  {YELLOW}No virtual environment found. Running setup...{RESET}\n")
        return cmd_setup()

    # Must have Python deps
    missing = _check_python_deps()
    if missing:
        print(f"  {YELLOW}Missing Python packages: {', '.join(missing)}. Installing...{RESET}")
        r = subprocess.run(
            [str(VENV_PYTHON), "-m", "pip", "install", "--quiet",
             "fastapi", "uvicorn[standard]", "httpx"],
            capture_output=True, text=True
        )
        if r.returncode != 0:
            print(f"  {RED}pip install failed.{RESET} Run {CYAN}python dev.py setup{RESET} manually.")
            return False
        print(f"  {GREEN}Installed.{RESET}")

    return True


# -- Commands ----------------------------------------------------------------

def cmd_start(background=False):
    """Start the server."""
    # Auto-check dependencies before starting
    if not _ensure_setup():
        return False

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

    _shell = sys.platform == "win32"

    # Check if node_modules exists
    if not (FRONTEND_DIR / "node_modules").exists():
        print(f"  Installing frontend dependencies...")
        r = subprocess.run(["npm", "install"], cwd=str(FRONTEND_DIR), shell=_shell)
        if r.returncode != 0:
            print(f"  {RED}npm install failed.{RESET}")
            return False

    print(f"  Building frontend...")
    r = subprocess.run(["npm", "run", "build"], cwd=str(FRONTEND_DIR), shell=_shell)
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
    print(f"  {DIM}-- {LOG_FILE.name} (last {len(tail)} lines) --{RESET}\n")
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


def cmd_logs_follow():
    """Tail the server log continuously (like tail -f). Ctrl+C to stop."""
    if not LOG_FILE.exists():
        print(f"  {DIM}No log file found. Waiting...{RESET}")
        # Wait for log file to appear (server is starting)
        for _ in range(10):
            time.sleep(1)
            if LOG_FILE.exists():
                break
        else:
            print(f"  {RED}Log file never appeared.{RESET}")
            return

    with open(LOG_FILE, "r", encoding="utf-8", errors="replace") as f:
        # Seek to end
        f.seek(0, 2)
        while True:
            line = f.readline()
            if line:
                line = line.rstrip()
                if "[ERROR]" in line or "ERROR" in line:
                    print(f"  {RED}{line}{RESET}")
                elif "[WARNING]" in line or "WARNING" in line:
                    print(f"  {YELLOW}{line}{RESET}")
                else:
                    print(f"  {line}")
            else:
                time.sleep(0.3)


# -- Interactive menu --------------------------------------------------------

def _clear():
    os.system("cls" if sys.platform == "win32" else "clear")


def _format_uptime_short(seconds):
    """Format uptime compactly for the status header."""
    hours, remainder = divmod(seconds, 3600)
    minutes, secs = divmod(remainder, 60)
    if hours > 0:
        return f"{hours}h{minutes}m"
    elif minutes > 0:
        return f"{minutes}m{secs}s"
    return f"{secs}s"


def _get_server_info():
    """Fetch server status. Returns (pid, status_dict) or (None, None)."""
    pid = _read_pid()
    if not pid:
        return None, None
    status = _http_get("/api/server/status", timeout=1)
    return pid, status


def _draw_menu():
    """Draw the full interactive menu screen with a box border."""
    _clear()
    pid, status = _get_server_info()

    W = 54  # inner width

    # Build status line content (without ANSI for length calc)
    if pid and status:
        polling = status.get("polling", False)
        games = status.get("games_count", 0)
        uptime = _format_uptime_short(status.get("uptime_s", 0))
        poll_str = f"{GREEN}polling{RESET}" if polling else f"{YELLOW}paused{RESET}"
        status_line = f"  Server: {GREEN}running{RESET} (pid {pid}) {DIM}|{RESET} {poll_str} {DIM}|{RESET} {games} games {DIM}|{RESET} {uptime}"
    elif pid:
        status_line = f"  Server: {YELLOW}running{RESET} (pid {pid}) {DIM}| not responding{RESET}"
    else:
        status_line = f"  Server: {RED}stopped{RESET}"

    start_label = "Restart" if pid else "Start"

    # Box drawing (ASCII-safe for Windows terminals)
    H, V = "=", "|"

    def row(text=""):
        print(f"  {DIM}{V}{RESET} {text}")

    print()
    print(f"  {DIM}+{H * (W + 2)}+{RESET}")
    row(f"{BOLD}{CYAN}SteamPlayerCounts{RESET} {DIM}Launcher{RESET}")
    print(f"  {DIM}+{H * (W + 2)}+{RESET}")
    row(status_line)
    print(f"  {DIM}+{H * (W + 2)}+{RESET}")
    row()
    row(f" {BOLD}1{RESET})  {start_label} server (foreground)")
    row(f" {BOLD}2{RESET})  {start_label} server (background)")
    row(f" {BOLD}3{RESET})  Stop server")
    row(f" {BOLD}4{RESET})  Server status")
    row(f" {BOLD}5{RESET})  Build frontend")
    row(f" {BOLD}6{RESET})  View logs")
    row(f" {BOLD}7{RESET})  Open dashboard")
    row(f" {BOLD}8{RESET})  Setup (venv + deps + build)")
    row(f" {BOLD}9{RESET})  Watch mode (live monitor)")
    row()
    row(f" {BOLD}q{RESET})  Quit")
    row()
    print(f"  {DIM}+{H * (W + 2)}+{RESET}")
    print()


def cmd_watch():
    """
    Live monitor view — refreshes status in-place every 5 seconds.
    Shows per-game player counts, poller health, and DB size.
    Press Ctrl+C to return to the menu.
    """
    print(f"\n  {DIM}Entering watch mode (Ctrl+C to exit)...{RESET}\n")

    try:
        while True:
            _clear()
            pid, status = _get_server_info()

            print()
            print(f"  {BOLD}{CYAN}SteamPlayerCounts{RESET} {DIM}Live Monitor{RESET}")
            print(f"  {DIM}{'-' * 50}{RESET}")

            if not pid:
                print(f"  Server: {RED}stopped{RESET}")
                print(f"\n  {DIM}Waiting for server to start...{RESET}")
            elif not status:
                print(f"  Server: {YELLOW}pid {pid}{RESET} {DIM}| not responding{RESET}")
            else:
                polling = status.get("polling", False)
                alive = status.get("poller_alive", False)
                uptime = _format_uptime_short(status.get("uptime_s", 0))
                games = status.get("games_count", 0)
                db_size = status.get("db_size_bytes", 0)
                failures = status.get("consecutive_failures", 0)
                interval = status.get("current_poll_interval", 60)

                # Format DB size
                if db_size > 1024 * 1024:
                    size_str = f"{db_size / (1024 * 1024):.1f} MB"
                elif db_size > 1024:
                    size_str = f"{db_size / 1024:.0f} KB"
                else:
                    size_str = f"{db_size} B"

                # Server line
                if polling and alive:
                    poll_str = f"{GREEN}polling{RESET} ({interval:.0f}s)"
                elif alive:
                    poll_str = f"{YELLOW}paused{RESET}"
                else:
                    poll_str = f"{RED}dead{RESET}"

                print(f"  Server:   {GREEN}running{RESET} (pid {pid})")
                print(f"  Poller:   {poll_str}")
                print(f"  Uptime:   {uptime}")
                print(f"  Database: {size_str}")
                if failures > 0:
                    print(f"  Failures: {RED}{failures} consecutive{RESET}")

                print(f"  {DIM}{'-' * 50}{RESET}")

                # Fetch current player counts for the live view
                counts = _http_get("/api/games/current", timeout=2)
                if counts and len(counts) > 0:
                    # Sort by player count descending
                    counts.sort(key=lambda c: c.get("player_count", 0), reverse=True)
                    total = sum(c.get("player_count", 0) for c in counts)

                    print(f"\n  {DIM}{'GAME':<22} {'PLAYERS':>10} {'SHARE':>8}{RESET}")
                    print(f"  {DIM}{'-' * 42}{RESET}")
                    for c in counts:
                        name = c.get("name", "?")[:20]
                        count = c.get("player_count", 0)
                        pct = f"{count / total * 100:.0f}%" if total > 0 else "0%"
                        print(f"  {name:<22} {formatNumber(count):>10} {pct:>8}")
                    print(f"  {DIM}{'-' * 42}{RESET}")
                    print(f"  {'Total':<22} {formatNumber(total):>10}")
                else:
                    print(f"\n  {DIM}No game data available{RESET}")

            print(f"\n  {DIM}Refreshing every 5s | Ctrl+C to exit{RESET}")
            time.sleep(5)

    except KeyboardInterrupt:
        print(f"\n\n  {DIM}Exiting watch mode.{RESET}")


def formatNumber(n):
    """Format a number with thousand separators for the watch display."""
    return f"{n:,}"


def menu():
    """Interactive control menu — redraws immediately after each action."""
    while True:
        _draw_menu()

        try:
            choice = input(f"  {DIM}Choice:{RESET} ").strip().lower()
        except (KeyboardInterrupt, EOFError):
            print()
            break

        print()
        pid = _read_pid()

        if choice == "1":
            if pid:
                cmd_stop()
                time.sleep(1)
            cmd_start(background=True)
            time.sleep(1)
            # Attach to logs — Ctrl+C returns to menu (server keeps running)
            print(f"  {DIM}Tailing logs... Ctrl+C to return to menu{RESET}\n")
            try:
                cmd_logs_follow()
            except KeyboardInterrupt:
                print(f"\n  {DIM}Detached from logs. Server still running.{RESET}")
                time.sleep(0.5)
            continue

        elif choice == "2":
            if pid:
                cmd_restart(background=True)
            else:
                cmd_start(background=True)
            # No pause — menu redraws immediately with updated status
            time.sleep(1)
            continue

        elif choice == "3":
            cmd_stop()
            time.sleep(0.5)
            continue

        elif choice == "4":
            cmd_status()
            print()
            input(f"  {DIM}Press Enter to continue...{RESET}")

        elif choice == "5":
            cmd_build()
            print()
            input(f"  {DIM}Press Enter to continue...{RESET}")

        elif choice == "6":
            cmd_logs()
            print()
            input(f"  {DIM}Press Enter to continue...{RESET}")

        elif choice == "7":
            import webbrowser
            if pid:
                webbrowser.open(BASE_URL)
            else:
                print(f"  {RED}Server not running.{RESET} Start it first.")
                print()
                input(f"  {DIM}Press Enter to continue...{RESET}")
            continue

        elif choice == "8":
            cmd_setup()
            print()
            input(f"  {DIM}Press Enter to continue...{RESET}")

        elif choice == "9":
            cmd_watch()
            # After exiting watch mode, redraw menu
            continue

        elif choice in ("q", "quit", "exit"):
            print(f"  {DIM}Bye.{RESET}")
            break

        else:
            continue


# -- Entry point -------------------------------------------------------------

def main():
    _enable_ansi()
    _cleanup_stale()

    parser = argparse.ArgumentParser(
        description="SteamPlayerCounts Launcher",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog="Run without arguments for the interactive menu.",
    )
    sub = parser.add_subparsers(dest="command")

    # setup
    p_setup = sub.add_parser("setup", help="Create venv, install deps, build frontend")
    p_setup.add_argument("--skip-frontend", action="store_true",
                         help="Skip npm install and build")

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

    # watch
    sub.add_parser("watch", help="Live monitor with player counts (Ctrl+C to exit)")

    args = parser.parse_args()

    if args.command == "setup":
        cmd_setup(skip_frontend=args.skip_frontend)
    elif args.command == "start":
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
    elif args.command == "watch":
        cmd_watch()
    elif args.command is None:
        # No subcommand — interactive menu
        menu()
    else:
        parser.print_help()


if __name__ == "__main__":
    main()
