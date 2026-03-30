---
title: "feat: Historical Data Storage, Graphing & Background Server Process"
type: feat
status: active
date: 2026-03-29
origin: docs/brainstorms/2026-03-29-historical-data-and-server-process-requirements.md
---

# feat: Historical Data Storage, Graphing & Background Server Process

## Enhancement Summary

**Deepened on:** 2026-03-29
**Review agents used:** Feasibility, Architecture Strategist, API Contract, Performance Oracle, Security Lens, Reliability, Data Integrity Guardian, Scope Guardian, Context7 (FastAPI/SolidJS/Lightweight Charts)

### Key Improvements from Deepening
1. **Timestamps as INTEGER (epoch seconds)** — not TEXT. Universal consensus across 4 reviewers. Faster range queries, unambiguous timezone handling, and what TradingView Charts expects natively.
2. **SQL-level downsampling** — push aggregation into SQLite's C engine instead of loading 500k+ rows into Python. 10-50x faster for large ranges.
3. **Startup secret token** on `/api/server/*` endpoints — prevents localhost drive-by attacks from browser tabs or extensions.
4. **Batch history endpoint** — eliminates N HTTP round trips when charting N games simultaneously.
5. **LTTB algorithm** (not time-bucket averaging) — preserves visual peaks and valleys that matter for player count data.
6. **Data access layer** — centralize all SQL in `server/database.py`, not scattered across route handlers.
7. **Scope reductions** — dropped GetAppList fallback and "show removed games" toggle from V1.

### New Risks Discovered
- Unauthenticated shutdown endpoint callable by any local process (including rogue browser tabs)
- Poller thread can die silently with no recovery mechanism
- PID file race condition on Windows (aggressive PID reuse)
- No schema migration strategy for a database designed for indefinite retention

---

## Overview

Transform the SteamPlayerCounts dashboard from a stateless live-only viewer into a persistent monitoring application with historical data storage, interactive TradingView charts, dynamic game management, and cross-platform background server operation.

The existing codebase is minimal (~113-line Bottle server, ~657-line single HTML file, Windows batch launcher) with zero infrastructure for storage, background polling, or dynamic game management. This is effectively a ground-up rebuild of every layer except the Steam API call pattern.

## Problem Statement

(see origin: `docs/brainstorms/2026-03-29-historical-data-and-server-process-requirements.md`)

The dashboard currently shows only a live snapshot. There is no history, no trends, and no way to run the server unattended. The server requires a visible console window and tracks only 3 hardcoded games.

## Proposed Solution

Migrate to FastAPI, add SQLite storage with server-side polling, rebuild the frontend as a SolidJS + Tailwind SPA with TradingView Lightweight Charts, and implement cross-platform background process management with web UI controls.

### Key Technical Decisions

| Decision | Choice | Rationale |
|---|---|---|
| Web framework | **FastAPI** (migrate from Bottle) | Lifespan context manager for structured startup/shutdown of the poller; built-in StaticFiles for SPA serving; low migration cost from ~80-line Bottle app (see origin: Key Decisions, R20) |
| Storage | **SQLite** with WAL mode | Zero-config, file-based, cross-platform. ~30k rows/week for 3 games is trivial (see origin: Key Decisions) |
| Timestamp format | **INTEGER (Unix epoch seconds)** | Faster range queries than TEXT, unambiguous timezone, smaller on disk, natively compatible with TradingView Charts. Convert to ISO at API boundary only. |
| Scheduler | **Thread + Event pattern** | Zero-dependency, robust for single recurring task. ~15 lines, handles errors, stops cleanly. APScheduler 3.x is an alternative if pause/resume from UI is desired later |
| Frontend | **SolidJS + TypeScript + Tailwind CSS** | User preference. Fine-grained reactivity is ideal for live-updating data (see origin: Key Decisions, R12-R13) |
| Charts | **TradingView Lightweight Charts v5.x** via `@dschz/solid-lightweight-charts` | Purpose-built time-series library with SolidJS wrapper available. v5 uses `chart.addSeries(LineSeries, opts)` API (not v4's `addLineSeries()`). (see origin: Key Decisions, R4) |
| Steam game search | **Store search API only** (`store.steampowered.com/api/storesearch/?term=X`) | Fast, returns relevant results with appid, no key needed. Undocumented but used by Steam's own frontend. GetAppList fallback deferred — adds a second code path for marginal benefit. (see origin: Outstanding Questions, R9) |
| Downsampling | **LTTB (Largest-Triangle-Three-Buckets)** with SQL pre-aggregation | LTTB preserves visual peaks/valleys (important for player count spikes). SQL-level time-bucketing as first pass reduces rows transferred from SQLite to Python by 100x. |
| Background process | **pythonw.exe** on Windows, **nohup/setsid** on Linux, Python launcher script | PID file for management; HTTP endpoints for stop/restart avoids cross-platform signal headaches (see origin: Key Decisions, R16) |
| Graceful shutdown | **HTTP endpoint** with **startup secret token** | Works identically on Windows and Linux; avoids Windows signal limitations; token prevents drive-by localhost requests. Aligns with R18. |

### Design Decisions Resolving SpecFlow Gaps

**"Stop server" from web UI paradox (R18):** "Stop" from the dashboard halts only the data-collection poller, not the HTTP server itself. The web UI remains accessible. A separate "Shutdown" action (also in the UI, with confirmation) performs a full process exit. "Restart" restarts the polling thread and re-reads config. Full process stop/start is also available via CLI using the PID file.

**Data aggregation for large time ranges (R3, R6):** Two-pass downsampling: (1) SQL-level time-bucket grouping reduces rows in SQLite's C engine, (2) LTTB in Python refines to target point count (~5,000). Short ranges (1H, 6H) return raw data. This prevents both memory exhaustion and browser freezes.

**Color assignment for dynamic games (R8, R9):** A fixed palette of 10 cyberpunk-appropriate colors (extending the existing orange/cyan/purple). Games are assigned colors sequentially on creation. Color is stored in the games table. User color selection is out of scope for V1.

**Poll interval (R21):** Default 60 seconds, matching Steam's typical cache cadence. Defined as a server-side constant. Not user-configurable in V1.

**Error handling during background polling (R21):** On Steam API failure: log the error, skip that cycle, leave a gap in the data. Apply exponential backoff on consecutive failures (60s → 120s → 240s, capped at 600s, reset on success). If HTTP 429, respect `Retry-After` header. Charts render gaps as discontinuities (no interpolation). The poller thread has a top-level `try/except Exception` to prevent silent thread death.

**Removed games' historical data (R10, R11):** Removing a game soft-deletes it (sets `active=false`). Historical data is retained. Removed games do not appear on the main dashboard. Re-adding a previously tracked game reactivates the existing record and resumes collection with full historical continuity. *(V1 simplification: no "show removed games" toggle — deferred as it adds UI complexity for a feature no requirement asks for.)*

**Live data flow after architecture change (R21):** The frontend polls a `/api/games/current` endpoint every ~60 seconds (matching the backend poll interval to avoid redundant identical responses). This endpoint returns the most recent stored data point per active game plus the timestamp. The frontend displays a "last updated X seconds ago" indicator.

**All-Time Peak values:** The existing hardcoded peak values are dropped. The system tracks the maximum observed player count from its own collected data. Peak is updated atomically: `UPDATE games SET peak_count = MAX(peak_count, ?) WHERE id = ?`.

**POST /api/games data source:** The frontend sends `{appid, name}` in the POST body (from search results). The backend fetches developer info from `store.steampowered.com/api/appdetails?appids=X` during game creation. The `developer` field is nullable for cases where appdetails is unavailable.

## Technical Approach

### Architecture

```
┌─────────────────────────────────────────────────┐
│                  Python Backend                  │
│                   (FastAPI)                       │
│                                                   │
│  ┌──────────┐  ┌──────────┐  ┌───────────────┐  │
│  │ API      │  │ Static   │  │ Poller        │  │
│  │ Routes   │  │ Files    │  │ (Thread+Event)│  │
│  │ /api/*   │  │ dist/*   │  │ polls Steam   │  │
│  └────┬─────┘  └────┬─────┘  │ every 60s     │  │
│       │              │        └───────┬───────┘  │
│       │              │                │           │
│       └──────┬───────┼────────────────┘           │
│              │       │                             │
│       ┌──────┴───────┴───────┐                     │
│       │  Data Access Layer   │                     │
│       │  (server/database.py)│                     │
│       └──────────┬───────────┘                     │
│              ┌───┴───────────┐                     │
│              │    SQLite     │                     │
│              │  (WAL mode)   │                     │
│              └───────────────┘                     │
└─────────────────────────────────────────────────┘
         ▲                        │
         │ HTTP                   │ HTTPS
         │                        ▼
┌────────┴────────┐     ┌─────────────────┐
│  SolidJS SPA    │     │  Steam Web API  │
│  (Browser)      │     │  (Valve)        │
└─────────────────┘     └─────────────────┘
```

### Database Schema

```mermaid
erDiagram
    games {
        INTEGER id PK
        INTEGER appid UK "Steam App ID, NOT NULL"
        TEXT name "Game name, NOT NULL"
        TEXT developer "Developer name, nullable"
        TEXT color "Hex color code, NOT NULL"
        INTEGER peak_count "Max observed players, NOT NULL DEFAULT 0, CHECK >= 0"
        INTEGER active "Soft-delete flag, NOT NULL DEFAULT 1"
        INTEGER created_at "Unix epoch seconds, NOT NULL"
    }
    player_counts {
        INTEGER id PK
        INTEGER game_id FK "References games.id, NOT NULL, ON DELETE RESTRICT"
        INTEGER player_count "Concurrent players, NOT NULL, CHECK >= 0"
        INTEGER timestamp "Unix epoch seconds, NOT NULL"
    }
    games ||--o{ player_counts : "has many"
```

**Constraints:**
- `UNIQUE(game_id, timestamp)` on `player_counts` — prevents duplicate data points from retry bugs
- `UNIQUE(appid)` on `games` — prevents duplicate game tracking
- `NOT NULL` on all columns except `games.developer`
- `CHECK(player_count >= 0)` and `CHECK(peak_count >= 0)`
- `FOREIGN KEY (game_id) REFERENCES games(id) ON DELETE RESTRICT`

**Indexes:**
- `player_counts(game_id, timestamp)` UNIQUE — primary query pattern for time-range history
- `games(appid)` UNIQUE — lookup by Steam app ID

**SQLite PRAGMAs (set on every connection):**
```sql
PRAGMA journal_mode = WAL;          -- concurrent readers + single writer
PRAGMA synchronous = NORMAL;        -- safe with WAL, much faster than FULL
PRAGMA busy_timeout = 5000;         -- wait 5s on lock contention instead of failing
PRAGMA cache_size = -8000;          -- 8 MB page cache
PRAGMA foreign_keys = ON;           -- enforce FK constraints (off by default!)
PRAGMA temp_store = MEMORY;
```

**Schema versioning:** Use `PRAGMA user_version` to track schema version. Check on startup, apply pending migrations sequentially. Simple `[(1, create_tables), (2, add_column_x)]` pattern — no heavy tooling.

### Data Access Layer

All SQL is centralized in `server/database.py`. Route handlers and the poller call named functions, never construct SQL directly:

- `get_active_games() -> list[Game]`
- `get_all_games(include_inactive: bool) -> list[Game]`
- `add_game(appid, name, developer, color) -> Game`
- `deactivate_game(game_id) -> None`
- `reactivate_game(game_id) -> Game`
- `insert_player_counts(records: list[tuple[game_id, count, timestamp]]) -> None` (batch insert in single transaction)
- `update_peak_count(game_id, count) -> None` (atomic: `MAX(peak_count, ?)`)
- `get_latest_counts() -> list[CountRecord]`
- `get_history(game_id, start, end, max_points) -> HistoryResponse` (handles downsampling internally)
- `get_db_stats() -> DbStats` (size, row count)

### API Contract

**Error response shape (all endpoints):** `{detail: string}` (FastAPI's default HTTPException format).

**Specific error codes:**
- `409 Conflict` — duplicate appid on `POST /api/games`
- `404 Not Found` — unknown game_id on history/delete
- `400 Bad Request` — invalid/missing query params
- `502 Bad Gateway` — Steam API unavailable during game add
- `503 Service Unavailable` — poller not running (for current counts)

| Method | Path | Purpose | Request | Response |
|--------|------|---------|---------|----------|
| GET | `/api/games` | List tracked games | `?include_inactive=bool` | `[{id, appid, name, developer, color, peak_count, active, created_at}]` |
| POST | `/api/games` | Add game to track | `{appid, name}` | `{id, appid, name, developer, color, peak_count, active, created_at}` |
| POST | `/api/games/{id}/reactivate` | Re-add a removed game | — | `{id, appid, name, ...full game object}` |
| DELETE | `/api/games/{id}` | Soft-remove game | — | `200 {id, appid, name, ...full game object with active=false}` |
| GET | `/api/games/current` | Latest counts for all active games | — | `[{game_id, player_count, timestamp}]` |
| GET | `/api/history` | Historical data (batch) | `?game_ids=1,2,3&start=epoch&end=epoch` | `{data: {game_id: [{t, v}]}, downsampled: bool}` |
| GET | `/api/search?q=term` | Search Steam for games | `?q=string` (max 100 chars) | `[{appid, name, price?, platforms?}]` |
| POST | `/api/server/stop-polling` | Stop data collection | `X-Server-Token: <token>` | `{status: "stopped", polling: false, ...status fields}` |
| POST | `/api/server/start-polling` | Start data collection | `X-Server-Token: <token>` | `{status: "polling", polling: true, ...status fields}` |
| POST | `/api/server/restart-polling` | Restart the poller | `X-Server-Token: <token>` | `{status: "polling", polling: true, ...status fields}` |
| POST | `/api/server/shutdown` | Full process shutdown | `X-Server-Token: <token>` | `{status: "shutting_down"}` (exits after response sent) |
| GET | `/api/server/status` | Server status | — | `{polling: bool, poller_alive: bool, uptime_s, games_count, db_size_bytes, consecutive_failures, current_poll_interval}` |

**Key contract details:**
- All timestamps in request params and response bodies are **Unix epoch seconds** (integers)
- History endpoint returns `{t: epoch, v: count}` for compact payloads (TradingView's native format)
- Server control endpoints return the same shape as `/api/server/status` for consistency
- Server control endpoints require `X-Server-Token` header (generated at startup, written to `server.token` file)
- Shutdown endpoint schedules exit on a 0.5s timer after sending response to ensure the client receives it
- All server control endpoints are idempotent (stop-polling when already stopped returns current status, no error)
- History endpoint: omitted `start` defaults to earliest data, omitted `end` defaults to now. Response sorted ascending by timestamp. Empty range returns `{data: {}, downsampled: false}`.

### Implementation Phases

#### Phase 1: Backend Foundation

Migrate from Bottle to FastAPI, add SQLite storage, implement server-side polling.

**Tasks:**
- [ ] Create `pyproject.toml` with dependencies: `fastapi`, `uvicorn[standard]`, `httpx`
- [ ] Create `server/__init__.py`
- [ ] Create `server/app.py` — FastAPI application with `@asynccontextmanager` lifespan (start poller before yield, cancel after yield). Use `uvicorn.Server(config)` programmatic API for shutdown control.
- [ ] Create `server/database.py` — data access layer:
  - Connection factory with all PRAGMAs (WAL, synchronous=NORMAL, busy_timeout=5000, foreign_keys=ON, cache_size=-8000, temp_store=MEMORY)
  - Schema versioning via `PRAGMA user_version`
  - All query functions (see Data Access Layer section above)
  - Schema creation with all NOT NULL, CHECK, UNIQUE, and FK constraints
  - `INSERT OR IGNORE` for duplicate-safe writes
- [ ] Create `server/poller.py` — Thread+Event polling class:
  - Top-level `try/except Exception` in the run loop (log traceback, sleep briefly, continue — never let the thread die)
  - `timeout=(5, 10)` on all `httpx` requests to Steam API
  - Exponential backoff on consecutive failures (60s → 120s → 240s, cap 600s, reset on success)
  - Respect `Retry-After` header on HTTP 429
  - Wrap each complete poll cycle in a single SQLite transaction
  - Expose `is_alive()`, `consecutive_failures`, `current_interval` for status endpoint
- [ ] Create `server/routes/games.py` — game management endpoints:
  - `POST /api/games` accepts `{appid, name}`, fetches developer via `appdetails` API, assigns color from palette
  - Handles re-adding a soft-deleted game: detects existing appid with `active=0`, reactivates it
  - `POST /api/games/{id}/reactivate` for explicit re-activation
  - `DELETE /api/games/{id}` returns full game object with `active=false`
- [ ] Create `server/routes/history.py` — batch history endpoint:
  - Accepts `?game_ids=1,2,3&start=epoch&end=epoch`
  - SQL-level time-bucket pre-aggregation for large ranges:
    ```sql
    SELECT (timestamp / :bucket) * :bucket AS t, CAST(AVG(player_count) AS INTEGER) AS v
    FROM player_counts WHERE game_id = ? AND timestamp BETWEEN ? AND ?
    GROUP BY t ORDER BY t
    ```
  - LTTB in Python on the pre-aggregated result for final visual refinement
  - Response includes `downsampled: bool` flag
- [ ] Create `server/routes/search.py` — Steam game search proxy:
  - Input: `?q=string`, max 100 characters, stripped of special chars
  - `timeout=(3, 8)` on outbound request
  - Rate limit: simple in-memory token bucket (10 requests/minute)
  - Parameterized URL construction (never string concatenation)
- [ ] Create `server/routes/server_control.py` — polling control and shutdown:
  - All mutating endpoints require `X-Server-Token` header
  - Token generated at startup, written to `server.token` file alongside PID file
  - Shutdown schedules `os._exit(0)` on `threading.Timer(0.5, ...)` after sending response
  - All endpoints return same shape as `/api/server/status`
  - `/api/server/status` checks `poller.thread.is_alive()` for accurate health reporting
- [ ] Create `server/routes/current.py` — latest player counts endpoint
- [ ] Add CORS middleware: allow `localhost` origins for dev flexibility
- [ ] Seed database with existing 3 games using `INSERT OR IGNORE` (idempotent)
- [ ] Add `*.db`, `*.db-wal`, `*.db-shm`, `server.log`, `server.pid`, `server.token` to `.gitignore`
- [ ] Verify: API endpoints return correct JSON, poller stores data, history queries work with time ranges

**Success criteria:** Server starts, polls Steam every 60s, stores data to SQLite, all API endpoints functional. No frontend yet.

#### Phase 2: SolidJS Frontend Setup

Scaffold the SolidJS project, establish the build pipeline, and implement the core dashboard layout.

**Tasks:**
- [ ] Initialize SolidJS project with Vite in `frontend/` directory
- [ ] Install dependencies: `solid-js`, `@solidjs/router`, `lightweight-charts`, `@dschz/solid-lightweight-charts`, `tailwindcss`
- [ ] Configure `vite.config.ts`:
  - `vite-plugin-solid` plugin
  - Proxy `/api` to `http://localhost:5665` during dev
  - Build output to `dist/`
- [ ] Configure Tailwind with the existing cyberpunk design tokens (CSS custom properties from current HTML)
- [ ] Create `frontend/src/App.tsx` — main layout with SolidJS Router
- [ ] Create `frontend/src/components/Header.tsx` — title, live badge, status bar (port from existing HTML)
- [ ] Create `frontend/src/components/GameCard.tsx` — dynamic game card with player count, rank, bar chart, sparkline placeholder
- [ ] Create `frontend/src/components/DataTable.tsx` — sortable table with dynamic game rows
- [ ] Create `frontend/src/components/Footer.tsx` — attribution and status info
- [ ] Create `frontend/src/lib/api.ts` — typed API client:
  - Typed request/response interfaces for every endpoint
  - Consistent error handling: distinguish network-unreachable (server down), HTTP errors (4xx/5xx), and empty-data states
  - Use `createResource` with `refetch()` + `setInterval` + `onCleanup` for polling
  - Use `data.latest` to avoid UI flicker during refresh
- [ ] Create `frontend/src/styles/` — global styles, scan-line overlay, glow effects, Google Fonts import
- [ ] Add `SPAStaticFiles` subclass to FastAPI (falls back to `index.html` on 404):
  ```python
  class SPAStaticFiles(StaticFiles):
      async def get_response(self, path, scope):
          try:
              return await super().get_response(path, scope)
          except HTTPException as ex:
              if ex.status_code == 404:
                  return await super().get_response("index.html", scope)
              raise
  ```
  Mount API routes under `/api` first, then `SPAStaticFiles` at `/` last.
- [ ] Verify: `npm run dev` shows the dashboard, API calls proxy correctly to Python backend, `npm run build` + FastAPI serves the built app

**Success criteria:** Dashboard renders with live data from the API, matching the existing visual identity. Cards update dynamically based on the game list from the database.

#### Phase 3: Charts & Historical Visualization

Integrate TradingView Lightweight Charts v5 and sparklines.

**Tasks:**
- [ ] Create `frontend/src/components/PlayerChart.tsx` — main time-series chart using `@dschz/solid-lightweight-charts`:
  - Use `<TimeChart>` with `<TimeChart.Series type="Line" ...>` per game (v5 API)
  - Color-coded per game from the game's `color` field
  - Crosshair with value tooltips (built-in)
  - Drag-to-zoom, scroll-to-pan (built-in)
  - Use `series.update(point)` for real-time appends (not `setData()` on every refresh)
  - Use `chart.timeScale().setVisibleRange({from, to})` for time range presets
- [ ] Create `frontend/src/components/TimeRangeSelector.tsx` — preset buttons (1H, 6H, 24H, 7D, 30D, All)
  - Clicking a preset fetches batch history from `/api/history?game_ids=...&start=...&end=...`
  - Use `createResource` with the time range as the reactive source signal
  - "All" omits `start` param (backend defaults to earliest data)
- [ ] Create `frontend/src/components/Sparkline.tsx` — small inline trend chart for game cards
  - Uses last 1 hour of data
  - Minimal: just a line, no axes, no labels
  - Color matches the game's assigned color
- [ ] Wire chart data fetching: on mount load 24H default, on preset click re-fetch
- [ ] Verify: chart renders with real historical data, zoom/pan work, sparklines show trends, downsampling activates on 30D+ ranges

**Success criteria:** Interactive chart displays historical data with all TradingView controls. Sparklines visible on game cards. Large time ranges load without browser freezes.

#### Phase 4: Game Management UI

Add the ability to search, add, and remove games from the dashboard.

**Tasks:**
- [ ] Create `frontend/src/components/GameSearch.tsx` — search modal/panel
  - Text input with debounced search (300ms)
  - Results list showing game name, appid, platforms
  - "Add" button per result that calls `POST /api/games`
  - Handles "already tracked" state (409 response)
  - Treat all Steam-sourced strings as untrusted text content (no innerHTML)
- [ ] Create `frontend/src/components/GameManagement.tsx` — management panel
  - Lists all tracked games (active)
  - "Remove" button per game (trash icon, calls `DELETE /api/games/{id}`)
  - "Re-add" button for inactive games (calls `POST /api/games/{id}/reactivate`)
- [ ] Implement color assignment logic in `server/routes/games.py` — assign from a 10-color palette on creation
- [ ] Update chart and cards to reactively add/remove game lines when the game list changes
  - Use `createStore` + `reconcile` for fine-grained reactivity on the game list
- [ ] Verify: search finds games on Steam, adding a game starts collection immediately, removing hides from dashboard but data persists, re-adding resumes with history

**Success criteria:** Users can search Steam, add/remove games, and the dashboard updates dynamically without page reload.

#### Phase 5: Server Lifecycle & Background Process

Implement cross-platform background operation and web UI server controls.

**Tasks:**
- [ ] Create `launcher.py` — cross-platform entry point
  - `python launcher.py start` — starts server as background process
  - `python launcher.py stop` — attempts HTTP shutdown (3s timeout), validates PID belongs to expected process before fallback kill
  - `python launcher.py status` — checks PID file existence + HTTP health check to `/api/server/status` (2s timeout)
  - `python launcher.py restart` — stop (wait for process exit with timeout) then start. Never start new process until old one exits.
  - Windows: uses `pythonw.exe` + `DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP` (detect `pythonw.exe` availability, fall back to `python.exe` + `CREATE_NO_WINDOW`)
  - Linux: uses `start_new_session=True`
  - Reads `server.token` file to authenticate stop/shutdown requests
- [ ] PID file management **in `server/app.py` only** (sole owner):
  - Write PID file on startup (to user-private directory, not project root)
  - Remove PID file on clean shutdown
  - Write startup nonce to PID file alongside PID to detect PID reuse on Windows
  - Check if port is already in use on startup — fail fast with clear error
- [ ] Generate `server.token` (random hex, 32 bytes) on startup, write alongside PID file
- [ ] Add signal handlers in `server/app.py` — `SIGTERM` (Linux), `SIGBREAK` (Windows) trigger graceful shutdown
- [ ] Create `frontend/src/components/ServerControls.tsx` — server management panel in the dashboard
  - Status indicator (polling active/stopped, poller health, uptime, DB size, consecutive failures)
  - "Pause Collection" / "Resume Collection" buttons
  - "Shutdown Server" button with confirmation dialog
  - Read server token from a non-API source (injected into served HTML or a `/api/server/token` endpoint served only to same-origin)
- [ ] Wire server control buttons to `POST /api/server/*` endpoints with token header
- [ ] Create `start.sh` (Linux) and update `start_proxy.bat` (Windows) as convenience wrappers around `launcher.py`
- [ ] Logging: use `logging.handlers.RotatingFileHandler` (10MB, 3 backups) instead of raw stdout redirect
- [ ] Verify: `launcher.py start` runs server invisibly, `launcher.py stop` stops it, web UI pause/resume works, shutdown from web UI exits the process

**Success criteria:** Server runs as background process on both Windows and Linux. Web UI can pause/resume polling and shut down the server. PID file enables CLI management.

#### Phase 6: Polish & Integration Testing

Final integration, edge cases, and cleanup.

**Tasks:**
- [ ] End-to-end test: fresh start → add games → collect data for 5 minutes → verify chart, sparklines, cards all show data
- [ ] Test large dataset behavior: seed 30 days of mock data, verify downsampling and chart performance
- [ ] Test game lifecycle: add → collect → remove → verify data retained → re-add → verify continuity
- [ ] Test server lifecycle: start background → verify polling → pause from UI → verify stopped → resume → shutdown from UI → verify process exits
- [ ] Test cross-platform: verify `launcher.py start/stop/status` on both Windows and Linux
- [ ] Test error handling:
  - Kill Steam API (invalid URL) → verify poller logs errors, applies backoff, continues → restore → verify data collection resumes with gap in chart
  - Inject poller thread crash → verify `/api/server/status` reports `poller_alive: false` → verify `start-polling` can restart it
  - Test duplicate game add (409), invalid game_id (404), malformed search query (400)
  - Test SQLite write contention: accelerated poller (1s) + concurrent history reads for 30s → verify no SQLITE_BUSY errors
- [ ] Test launcher restart race: `launcher.py restart` 5 times rapidly → verify exactly one server running each time
- [ ] Test downsampling boundary: seed exactly 5,000 points → verify raw data returned; seed 5,001 → verify downsampled
- [ ] Contract tests: verify response shapes match documented API contract (Pydantic response models provide this implicitly)
- [ ] Screenshot functionality: port the html2canvas screenshot feature to the SolidJS app (or defer to a later release)
- [ ] Update `README.md` with setup instructions, usage, and architecture overview
- [ ] Clean up: remove old `steam-players.html`, old `steam_proxy.py`, update `.gitignore` for Node artifacts, database files, log files

**Success criteria:** All flows from the requirements document work end-to-end. No regressions from the existing functionality (live counts, ranking, share bars). Both platforms supported.

## System-Wide Impact

**Interaction graph:** HTTP request → FastAPI route handler → data access layer → SQLite → JSON response. Background poller thread → Steam API HTTP request → data access layer → SQLite insert. These share the SQLite database via WAL mode but no in-memory state.

**Error propagation:** Steam API errors in the poller are caught, logged, and trigger backoff — they do not affect the HTTP server. SQLite errors in route handlers return 500 with `{detail: string}`. The poller and the web server can fail independently. The status endpoint accurately reports poller health via `thread.is_alive()` and `consecutive_failures`.

**State lifecycle risks:**
- SQLite write contention between poller and API: mitigated by WAL mode + `busy_timeout=5000ms`. Both the poller thread and API handler thread are writers (poller inserts counts, API inserts/updates games).
- PID file stale on crash: `launcher.py status` validates PID + HTTP health check. PID file includes startup nonce to detect PID reuse on Windows.
- Poll cycle atomicity: entire cycle wrapped in single transaction — all games at one timestamp commit together or not at all.

**API surface parity:** The existing `GET /players/<appid>` endpoint is replaced by `GET /api/games/current`. The existing static file serving is replaced by SPAStaticFiles. No backward compatibility needed (single user, local app).

## Acceptance Criteria

### Functional Requirements

- [ ] Player counts stored every poll cycle, survive server restarts (R1, R2)
- [ ] Historical data API with time-range filtering (R3)
- [ ] Interactive TradingView chart with zoom, pan, crosshair, tooltips (R4, R5)
- [ ] Time-range preset buttons: 1H, 6H, 24H, 7D, 30D, All (R6)
- [ ] Sparkline trends on game cards (R7)
- [ ] Multi-line chart, one color-coded line per game (R8)
- [ ] Add games via Steam search (by name or appid) from the UI (R9)
- [ ] Remove games from tracking via the UI (R10)
- [ ] Adding starts collection immediately; removing retains data (R11)
- [ ] SolidJS + TypeScript frontend (R12)
- [ ] Tailwind CSS styling (R13)
- [ ] Cyberpunk/sci-fi visual identity preserved (R14)
- [ ] Frontend served by Python backend (R15)
- [ ] Background process on Windows and Linux (R16)
- [ ] Simple start command (R17)
- [ ] Web UI controls for polling and shutdown (R18)
- [ ] PID file management (R19)
- [ ] FastAPI backend (R20)
- [ ] Server-side polling independent of frontend (R21)
- [ ] Backend serves API + frontend assets (R22)

### Non-Functional Requirements

- [ ] Chart renders smoothly with 30 days of data (downsampling active)
- [ ] Server starts in under 3 seconds
- [ ] SQLite database handles 1M+ rows without query degradation (indexed)
- [ ] Works on Python 3.10+ and Node.js 18+

## Dependencies & Prerequisites

- Python 3.10+ with `pip` (project has Python 3.13.7 via existing venv)
- Node.js 18+ with `npm` (for building the SolidJS frontend)
- No external services required (Steam API is public, no key needed for player counts)
- No API key needed for game search (using public store search endpoint)

## Scope Boundaries

(see origin: `docs/brainstorms/2026-03-29-historical-data-and-server-process-requirements.md` — Scope Boundaries)

- **Not in scope:** User accounts, authentication, multi-user access
- **Not in scope:** Public deployment or cloud hosting
- **Not in scope:** Dedicated mobile UI
- **Not in scope:** Notifications or alerts
- **Not in scope:** Data export (CSV, bulk download)
- **Not in scope:** User-configurable poll intervals
- **Not in scope:** User-selectable game colors
- **Not in scope:** GetAppList fallback for search (V1 uses store search only)
- **Not in scope:** "Show removed games" chart toggle (data retained, UI deferred)

## Risk Analysis & Mitigation

| Risk | Likelihood | Impact | Mitigation |
|------|-----------|--------|------------|
| Steam store search API breaks (undocumented) | Medium | Medium | Add GetAppList fallback in V2. Users can always add by appid directly. |
| Unauthenticated localhost endpoint called by malicious local process | Low | High | Startup secret token required on all `/api/server/*` endpoints |
| Poller thread dies silently | Medium | High | Top-level try/except, `is_alive()` health check, status endpoint reports `poller_alive` |
| SQLite write contention | Low | Low | WAL mode + `busy_timeout=5000ms`; both writers documented |
| `pythonw.exe` not available | Low | High | Detect at startup, fall back to `python.exe` with `CREATE_NO_WINDOW` flag |
| TradingView Lightweight Charts SolidJS wrapper has bugs | Low | Medium | Can use the base `lightweight-charts` library directly with SolidJS refs |
| Large database slows queries over time | Low | Medium | INTEGER timestamps, composite index, SQL-level pre-aggregation, LTTB downsampling |
| PID reuse on Windows causes wrong process kill | Low | High | Startup nonce in PID file + HTTP health check before escalating to process kill |
| SQLite corruption on crash/power loss | Low | High | WAL mode minimizes risk. Document `PRAGMA integrity_check` for recovery. |

## Scalability Projections

| Scenario | Games | Duration | Rows | DB Size (est.) |
|----------|-------|----------|------|----------------|
| V1 launch | 3 | 1 month | ~130k | ~5 MB |
| Moderate use | 10 | 6 months | ~2.6M | ~100 MB |
| Heavy use | 20 | 1 year | ~10.5M | ~400 MB |
| Long-term | 20 | 3 years | ~31.5M | ~1.2 GB |

At ~40 bytes/row with INTEGER timestamps and composite index, SQLite handles this comfortably. All projections assume 60-second poll intervals with the composite index fully utilized.

## Sources & References

### Origin

- **Origin document:** [docs/brainstorms/2026-03-29-historical-data-and-server-process-requirements.md](docs/brainstorms/2026-03-29-historical-data-and-server-process-requirements.md) — Key decisions carried forward: SQLite for storage, TradingView Lightweight Charts, SolidJS + Tailwind frontend, background process (not service), server-side polling, configurable game list via UI

### External References

- [FastAPI Lifespan Events](https://fastapi.tiangolo.com/advanced/events/) — `@asynccontextmanager` pattern for startup/shutdown
- [FastAPI Static Files / SPA pattern](https://fastapi.tiangolo.com/tutorial/static-files/) — `StaticFiles(html=True)` + SPAStaticFiles subclass
- [TradingView Lightweight Charts v5 docs](https://tradingview.github.io/lightweight-charts/docs) — `chart.addSeries(LineSeries, opts)` API, `timeScale().setVisibleRange()`
- [solid-lightweight-charts](https://github.com/dsnchz/solid-lightweight-charts) v0.4.0 — `<TimeChart>`, `<TimeChart.Series>` components
- [SolidJS createResource](https://docs.solidjs.com/) — `createResource(source, fetcher)`, `data.latest` for stale-while-revalidate
- [Steam Store Search API](https://wiki.teamfortress.com/wiki/User:RJackson/StorefrontAPI) (undocumented)
- [ISteamApps/GetAppList](https://partner.steamgames.com/doc/webapi/ISteamApps)
- [Vite dev server proxy](https://vite.dev/config/server-options)
- [LTTB downsampling algorithm](https://skemman.is/bitstream/1946/15343/3/SS_MSthesis.pdf)

### Internal References

- `steam_proxy.py` — existing Bottle server (migration source, note `timeout=10` on requests)
- `steam-players.html` — existing frontend (design reference for cyberpunk theme, CSS custom properties on lines 11-28)
- `start_proxy.bat` — existing Windows launcher (to be updated)
