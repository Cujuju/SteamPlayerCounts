# SteamPlayerCounts

Steam player count monitoring dashboard with live tracking, historical charts, game management, and background data collection.

![Dashboard Screenshot](docs/screenshot.png)

## Features

- **Live player counts** — polls the Steam API synced to the HTTP Expires header (~5 min cadence)
- **Historical charts** — TradingView Lightweight Charts with zoom, pan, crosshair, and time range presets (1H / 6H / 24H / 7D / 30D / All)
- **Viewport H/L tooltip** — persistent high/low overlay for the visible chart range; shows per-point values on hover
- **Dynamic data loading** — prefetches adjacent data as you scroll or zoom the chart
- **Game management** — search Steam, add/remove games, drag-reorder display priority
- **All-time stats** — tracks peak and trough player counts per game
- **Screenshot capture** — press `S` to save the dashboard as a high-resolution PNG (DPR-aware, self-hosted fonts for pixel-perfect rendering)
- **Background operation** — runs as a background process on Windows and Linux
- **Web UI controls** — pause/resume polling, restart, and shut down the server from the dashboard
- **Cyberpunk theme** — dark sci-fi aesthetic with neon accents and scan-line overlay

## Quick Start

### Prerequisites

- Python 3.10+
- Node.js 20.19+ or 22+ (Vite 8 requires Node 20.19+)

### Setup

```bash
# One-command setup (creates venv, installs everything, builds frontend)
python launcher.py setup
```

Or manually:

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
# Interactive launcher menu
python launcher.py

# Or use CLI commands directly
python launcher.py start              # Foreground (logs to console)
python launcher.py start --background # Background (detached process)
python launcher.py stop
python launcher.py status
python launcher.py restart

# Platform-specific shortcuts
start_proxy.bat    # Windows background
./start.sh         # Linux background
```

Open **http://localhost:5665** in your browser.

## Launcher

Running `python launcher.py` with no arguments opens an interactive menu:

| Option | Action | Description |
|--------|--------|-------------|
| **1** | Start (foreground) | Runs the server in the current terminal. Ctrl+C to stop. |
| **2** | Start (background) | Spawns the server as a detached process. |
| **3** | Stop server | Sends a graceful shutdown request via the API. |
| **4** | Server status | Polling state, tracked games, uptime, DB size, failures. |
| **5** | Build frontend | Runs `npm run build` in `frontend/` producing `frontend/dist/`. |
| **6** | View logs | Tails the last 50 lines of `server.log`. |
| **7** | Open dashboard | Opens `http://localhost:5665` in your default browser. |
| **8** | Setup | Creates venv, installs all dependencies, builds frontend. |
| **9** | Watch mode | Live terminal monitor refreshing every 5s with per-game counts. |
| **q** | Quit | Exits the launcher (server keeps running if backgrounded). |

All options are also available as CLI subcommands: `python launcher.py start`, `python launcher.py status`, etc.

## Architecture

```
Python Backend (FastAPI + Uvicorn)
├── API Routes (/api/*)          — games, history, search, server control
├── Static File Server           — serves built SolidJS frontend from frontend/dist/
├── Background Poller            — daemon thread synced to Steam Expires header
└── SQLite Database (WAL mode)   — timestamped player counts + game metadata

SolidJS Frontend (TypeScript + Tailwind v4)
├── Dashboard                    — orchestrates data flow, live countdown
├── GameCard                     — ranked player count cards
├── PlayerChart                  — TradingView Lightweight Charts v5
│   ├── Crosshair tooltip        — current value + H/L on hover
│   ├── Viewport H/L tooltip     — persistent high/low for visible range
│   └── Adjacent data prefetch   — loads data as user scrolls
├── DataTable                    — concurrent players with peak/trough/share
├── GameManagement               — add/remove/reorder tracked games
├── ServerControls               — polling control, restart, shutdown
├── StatusBar                    — live countdown, screenshot, refresh
└── Screenshot (lib/screenshot)  — modern-screenshot with DPR-aware capture
```

## API Reference

### Games

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| `GET` | `/api/games` | No | List tracked games. `?include_inactive=true` for soft-deleted. |
| `POST` | `/api/games` | No | Add game. Body: `{"appid": int, "name": "string"}` |
| `POST` | `/api/games/{id}/reactivate` | No | Reactivate a soft-deleted game. |
| `POST` | `/api/games/reorder` | No | Set display order. Body: `{"game_ids": [3, 1, 2]}` |
| `DELETE` | `/api/games/{id}` | No | Soft-delete a game (data preserved). |

### Data

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| `GET` | `/api/games/current` | No | Latest player count per active game. |
| `GET` | `/api/history` | No | Historical time-series. Query: `game_ids=1,2,3&start=epoch&end=epoch` |
| `GET` | `/api/search?q=term` | No | Search Steam store. Rate limited: 10 req/60s. |

### Server Control

All mutating endpoints require `X-Server-Token` header. The token is generated on startup and available via `GET /api/server/status`.

| Method | Path | Description |
|--------|------|-------------|
| `GET` | `/api/server/status` | Health metrics, poller state, uptime, DB size, next poll time. |
| `POST` | `/api/server/stop-polling` | Pause the background poller. |
| `POST` | `/api/server/start-polling` | Resume the background poller. |
| `POST` | `/api/server/restart-polling` | Stop then start the poller. |
| `POST` | `/api/server/restart` | Full process restart (brief ~1s gap). |
| `POST` | `/api/server/shutdown` | Graceful shutdown. |

## Database

SQLite with WAL mode for concurrent reads. Schema version tracked via `PRAGMA user_version`.

### Tables

**games**

| Column | Type | Description |
|--------|------|-------------|
| `id` | INTEGER PK | Internal ID |
| `appid` | INTEGER UNIQUE | Steam application ID |
| `name` | TEXT | Game name |
| `developer` | TEXT | Developer name (fetched from Steam on add) |
| `color` | TEXT | Hex color for chart line (#RRGGBB) |
| `peak_count` | INTEGER | All-time highest player count |
| `trough_count` | INTEGER | All-time lowest player count |
| `sort_order` | INTEGER | User-defined display order |
| `active` | INTEGER | 1 = active, 0 = soft-deleted |
| `created_at` | INTEGER | Unix epoch seconds |

**player_counts**

| Column | Type | Description |
|--------|------|-------------|
| `id` | INTEGER PK | Row ID |
| `game_id` | INTEGER FK | References games(id) |
| `player_count` | INTEGER | Player count (must be > 0) |
| `timestamp` | INTEGER | Unix epoch seconds |

Unique constraint on `(game_id, timestamp)` prevents duplicate entries.

### Migrations

| Version | Description |
|---------|-------------|
| 1 | Initial schema |
| 2 | Reject zero player counts (delete existing, tighten CHECK to > 0) |
| 3 | Add `sort_order` column for user-defined game ordering |
| 4 | Add `trough_count` column for all-time low tracking |

### Storage

Data is stored in `steam_player_counts.db` in the project root (override with `STEAM_DB_PATH` env var). At 3 games polled every ~5 minutes, the database grows at roughly **1 MB/month**.

## Configuration

### Environment Variables

| Variable | Default | Description |
|----------|---------|-------------|
| `STEAM_HOST` | `localhost` | Server bind address |
| `STEAM_PORT` | `5665` | Server port |
| `STEAM_DB_PATH` | `./steam_player_counts.db` | SQLite database path |

### Polling Behavior

The poller syncs to Steam's cache cadence by reading the `Expires` header from the first successful API response each cycle. A 2-second buffer is added after expiry to ensure fresh data.

| Setting | Value | Description |
|---------|-------|-------------|
| Base interval | 300s (5 min) | Used when Expires header unavailable |
| Fallback interval | 60s | Used when no Expires header parsed |
| Backoff threshold | 3 failures | Consecutive failures before exponential backoff |
| Max backoff | 600s (10 min) | Cap on exponential backoff interval |
| HTTP timeout | 10s total, 5s connect | Per-game Steam API request |
| Zero filtering | Enabled | Counts of 0 are treated as errors and skipped |

### Downsampling

When a history query would return more than 5,000 data points, the server applies SQL-level time-bucket averaging. The response includes `"downsampled": true` to indicate averaging was applied.

## Development

Run the backend and frontend dev server simultaneously:

```bash
# Terminal 1: Backend
python -m server.app

# Terminal 2: Frontend (hot reload, proxies /api to backend)
cd frontend
npm run dev
```

The Vite dev server runs on port 3000 and proxies `/api` requests to the Python backend on port 5665.

### Project Structure

```
SteamPlayerCounts/
├── server/
│   ├── app.py              # FastAPI app, lifespan, static serving
│   ├── database.py         # SQLite DAL, schema, migrations
│   ├── poller.py           # Background Steam API poller thread
│   └── routes/
│       ├── current.py      # GET /api/games/current
│       ├── games.py        # Games CRUD + reorder
│       ├── history.py      # GET /api/history (batch + downsampling)
│       ├── search.py       # GET /api/search (Steam store proxy)
│       └── server_control.py  # Status, polling control, restart, shutdown
├── frontend/
│   ├── index.html          # Entry point (self-hosted fonts)
│   ├── public/fonts/       # Rajdhani + Share Tech Mono (woff2)
│   └── src/
│       ├── components/     # SolidJS components
│       ├── lib/
│       │   ├── api.ts      # Typed API client
│       │   ├── screenshot.ts  # Screenshot capture module
│       │   └── utils.ts    # Formatting, time range utilities
│       └── index.css       # Tailwind v4 theme + custom properties
├── launcher.py             # CLI launcher with interactive menu
├── start_proxy.bat         # Windows startup script
├── start.sh                # Linux startup script
├── pyproject.toml          # Python project metadata + dependencies
└── docs/
    └── screenshot.png      # Dashboard screenshot
```

### Tech Stack

| Layer | Technology |
|-------|-----------|
| Backend | Python 3.10+, FastAPI, Uvicorn, httpx |
| Database | SQLite (WAL mode, stdlib sqlite3) |
| Frontend | SolidJS, TypeScript, Tailwind CSS v4, Vite 8 |
| Charts | TradingView Lightweight Charts v5 (@dschz/solid-lightweight-charts) |
| Screenshots | modern-screenshot |
| Fonts | Rajdhani (sans), Share Tech Mono (mono) — self-hosted woff2 |

## Screenshots

Press **S** (when no text input is focused) or click the camera icon to capture the dashboard as a PNG.

- Renders at `devicePixelRatio * 2` for high-resolution output
- Self-hosted fonts ensure pixel-perfect text in the capture
- Scan-line overlay is preserved in screenshots
- Clipboard copy on HTTPS, file download on HTTP
- Margin is added around the content via canvas compositing

## License

This project is licensed under the [GNU Affero General Public License v3.0](LICENSE).
