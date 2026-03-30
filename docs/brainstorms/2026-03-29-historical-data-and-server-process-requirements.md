---
date: 2026-03-29
topic: historical-data-and-server-process
---

# Historical Data Storage, Graphing & Server Process

## Problem Frame

The SteamPlayerCounts dashboard currently shows only a live snapshot of concurrent player counts for tracked games. There is no historical data, no trend visibility, and no way to run the server unattended. The server requires a visible console window and can only be stopped by closing it.

This upgrade transforms the app from a "glance at it" tool into a persistent monitoring dashboard with historical trends, interactive charts, and proper lifecycle management.

## Requirements

### Data Persistence

- R1. Store every polled player count per game in a SQLite database with timestamp, app ID, and player count.
- R2. Retain data indefinitely — no automatic pruning or rotation.
- R3. Expose historical data via API endpoints with time-range filtering (start/end timestamps).

### Visualization

- R4. Display interactive time-series charts using TradingView Lightweight Charts library.
- R5. Charts support full interactive controls: drag-to-zoom, scroll-to-pan, crosshair with value tooltips.
- R6. Provide time-range preset buttons (1H, 6H, 24H, 7D, 30D, All) alongside interactive zoom/pan.
- R7. Show sparkline trend indicators on each game card for at-a-glance direction.
- R8. One line per tracked game on the main chart, color-coded to match game identity.

### Game Management

- R9. Users can add new games to track from the dashboard UI by searching Steam (by name or app ID).
- R10. Users can remove games from the tracking list via the dashboard UI.
- R11. Adding a game begins data collection immediately; removing stops collection but retains historical data.

### Frontend Rebuild

- R12. Rebuild the frontend as a SolidJS application with TypeScript.
- R13. Use Tailwind CSS for styling.
- R14. Preserve the existing dark cyberpunk/sci-fi visual identity (color palette, typography, glow effects, scan lines).
- R15. The SolidJS app is served by the Python backend (built static assets).

### Server Lifecycle

- R16. The server runs as a background process (no visible console window required) on both Windows and Linux.
- R17. Starting the server is a simple command or script invocation.
- R18. The dashboard UI includes controls to stop and restart the server process.
- R19. The server writes a PID file so it can be managed programmatically.

### Backend

- R20. Keep Python (Bottle or FastAPI) as the backend framework.
- R21. The backend polls Steam API on its own schedule (not triggered by frontend requests), storing results to SQLite.
- R22. The backend serves both the API (JSON) and the built SolidJS frontend assets.

## Success Criteria

- Historical player counts are stored every poll cycle and survive server restarts.
- Charts display stored data with interactive TradingView-style controls and respond to time-range selection.
- Users can add/remove tracked games without editing code or config files.
- The server can be started in the background and stopped/restarted from the web UI.
- Works on both Windows and Linux.

## Scope Boundaries

- **Not in scope:** User accounts, authentication, or multi-user access control.
- **Not in scope:** Deployment to a public server or cloud hosting.
- **Not in scope:** Mobile-specific layout optimizations (responsive is fine, dedicated mobile UI is not).
- **Not in scope:** Notifications or alerts based on player count thresholds.
- **Not in scope:** Data export (CSV, API bulk download).

## Key Decisions

- **SQLite for storage:** Zero-config, file-based, cross-platform. Growth is manageable at this poll rate (~30k rows/week for 3 games).
- **TradingView Lightweight Charts:** Purpose-built for time-series financial data. Free, performant, interactive out of the box.
- **SolidJS + Tailwind frontend:** User preference. Provides reactive UI with fine-grained updates (good for live data) and utility-first styling.
- **Background process (not service):** Cross-platform compatible. Avoids Windows Service / systemd complexity. Web UI provides stop/restart controls.
- **Server-side polling:** Backend collects data on its own schedule independent of whether any browser is open, ensuring continuous data collection.
- **Configurable game list via UI:** Games stored in SQLite config table, not hardcoded. Whitelist updated dynamically.

## Outstanding Questions

### Deferred to Planning

- [Affects R9][Needs research] Steam app search API — which endpoint to use for searching games by name, and whether it requires an API key.
- [Affects R20][Technical] Bottle vs FastAPI — evaluate whether to keep Bottle or migrate to FastAPI for async support and better API ergonomics.
- [Affects R16][Technical] Background process mechanism — platform-specific details for daemonizing on Linux (fork/double-fork or systemd unit) vs Windows (pythonw.exe or subprocess detach).
- [Affects R12][Technical] SolidJS build tooling — Vite is the standard, but confirm integration pattern for serving built assets from Python backend.
- [Affects R21][Technical] Poll scheduling — APScheduler vs simple threading.Timer loop for the background data collector.

## Next Steps

→ `/ce:plan` for structured implementation planning
