# SteamPlayerCounts

Steam player count monitoring dashboard with historical data, interactive charts, and background data collection.

## Features

- **Live player counts** — polls the Steam API every 60 seconds for tracked games
- **Historical data** — stores every data point in SQLite for indefinite retention
- **Interactive charts** — TradingView Lightweight Charts with zoom, pan, crosshair, and time range presets (1H / 6H / 24H / 7D / 30D / All)
- **Game management** — search Steam and add/remove games from the dashboard
- **Background operation** — runs as a background process on Windows and Linux
- **Web UI controls** — pause/resume polling and shut down the server from the dashboard
- **Cyberpunk theme** — dark sci-fi aesthetic with neon accents and scan-line effects

## Quick Start

### Prerequisites

- Python 3.10+
- Node.js 18+ (for building the frontend)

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

## Architecture

```
Python Backend (FastAPI on localhost:5665)
├── API Routes (/api/*)     — games, history, search, server control
├── Static Files (dist/*)   — built SolidJS frontend
└── Background Poller       — Thread+Event, polls Steam every 60s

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

Data is retained indefinitely. At 3 games polled every 60 seconds, the database grows at roughly 5 MB/month.
