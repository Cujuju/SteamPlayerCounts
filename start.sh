#!/usr/bin/env bash
# Convenience wrapper to start the SteamPlayerCounts server on Linux.
# Activates the virtual environment and delegates to launcher.py.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
VENV_DIR="$SCRIPT_DIR/steam_proxy_env"

# Activate virtual environment if it exists
if [ -f "$VENV_DIR/bin/activate" ]; then
    source "$VENV_DIR/bin/activate"
else
    echo "WARNING: Virtual environment not found at $VENV_DIR."
    echo "         Using system Python. Run setup first if dependencies are missing."
fi

# Start the server in the background via the launcher
python "$SCRIPT_DIR/launcher.py" start
