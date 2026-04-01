# SteamPlayerCounts

Steam player count monitoring dashboard with historical data, interactive charts, and background data collection.

## Features

- **Live player counts** — polls the Steam API synced to the Expires header (~5 min cadence)
- **Historical data** — stores every data point in SQLite for indefinite retention
- **Interactive charts** — TradingView Lightweight Charts with zoom, pan, crosshair, and time range presets (1H / 6H / 24H / 7D / 30D / All)
- **Game management** — search Steam and add/remove games from the dashboard
- **Background operation** — runs as a background process on Windows and Linux
- **Web UI controls** — pause/resume polling and shut down the server from the dashboard
- **Cyberpunk theme** — dark sci-fi aesthetic with neon accents and scan-line effects

## Quick Start

### Prerequisites

- Python 3.10+
- Node.js 20.19+ or 22+ (for building the frontend — Vite 8 requires Node 20.19+)

### Setup

```bash
# Create and activate virtual environment
python -m venv steam_proxy_env

# Windows
steam_proxy_env\Scripts\activate.bat

# Linux/macOS
source steam_proxy_env/bin/activate

# Install Python dependencies
pip install fastapi "uvicorn[standard]" httpx

# Build the frontend
cd frontend
npm install
npm run build
cd ..
```

### Run

```bash
# Foreground (see logs in console)
python -m server.app

# Background (Windows)
start_proxy.bat

# Background (Linux)
./start.sh

# Or use the launcher directly
python launcher.py start
python launcher.py status
python launcher.py stop
python launcher.py restart
```

Open **http://localhost:5665** in your browser.

## Launcher Menu

Running `python launcher.py` with no arguments opens an interactive menu:

| Option | Action | Description |
|--------|--------|-------------|
| **1** | Start/Restart (foreground) | Runs the server in the current terminal. Logs stream to stdout. Ctrl+C to stop. |
| **2** | Start/Restart (background) | Spawns the server as a detached process (no terminal window). |
| **3** | Stop server | Sends a shutdown request to the running server via the API. |
| **4** | Server status | Shows polling state, tracked game count, uptime, DB size, and consecutive failures. |
| **5** | Build frontend | Runs `npm run build` in `frontend/` to produce the production SPA in `frontend/dist/`. |
| **6** | View logs | Tails the last 50 lines of `server.log`. |
| **7** | Open dashboard | Opens `http://localhost:5665` in your default browser. |
| **8** | Setup | Creates the Python venv, installs backend and frontend dependencies, and builds the frontend. Run this first on a fresh clone. |
| **9** | Watch mode | Live terminal monitor that refreshes every 5 seconds showing per-game player counts, poller health, and DB size. Ctrl+C to exit back to the menu. |
| **q** | Quit | Exits the launcher (does not stop the server if running in background). |

All options are also available as CLI subcommands (e.g. `python launcher.py start`, `python launcher.py status`).

## Architecture

```
Python Backend (FastAPI on localhost:5665)
├── API Routes (/api/*)     — games, history, search, server control
├── Static Files (dist/*)   — built SolidJS frontend
└── Background Poller       — Thread+Event, synced to Steam Expires header

SQLite Database (WAL mode)
├── games                   — tracked games with soft-delete
└── player_counts           — timestamped player counts (epoch seconds)

SolidJS Frontend (TypeScript + Tailwind)
├── Dashboard               — game cards, data table, live counts
├── PlayerChart             — TradingView Lightweight Charts v5
├── GameSearch              — Steam store search + add/remove
└── ServerControls          — polling status, pause/resume, shutdown
```

## API Endpoints

| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/games` | List tracked games |
| POST | `/api/games` | Add a game by appid |
| DELETE | `/api/games/{id}` | Soft-remove a game |
| GET | `/api/games/current` | Latest player counts |
| GET | `/api/history` | Historical data (batch, with downsampling) |
| GET | `/api/search?q=term` | Search Steam for games |
| GET | `/api/server/status` | Server health and poller status |

## Development

Run the backend and frontend dev server simultaneously:

```bash
# Terminal 1: Backend
python -m server.app

# Terminal 2: Frontend (with hot reload, proxies /api to backend)
cd frontend
npm run dev
```

The Vite dev server runs on port 3000 and proxies `/api` requests to the Python backend on port 5665.

## Data Storage

Player counts are stored in `steam_player_counts.db` (SQLite) in the project root. Override with the `STEAM_DB_PATH` environment variable.

Data is retained indefinitely. At 3 games polled every ~5 minutes (synced to Steam's cache), the database grows at roughly 1 MB/month.
