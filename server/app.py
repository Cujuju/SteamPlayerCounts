"""
FastAPI application entry point for SteamPlayerCounts.

Wires together the database, background poller, API routes, and SPA
static file serving. Uses the lifespan context manager for structured
startup/shutdown of the poller thread.

Usage:
    python -m server.app            # direct
    uvicorn server.app:app          # via uvicorn
"""

import logging
import os
import secrets
import time
from contextlib import asynccontextmanager
from pathlib import Path

import uvicorn
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from starlette.exceptions import HTTPException as StarletteHTTPException

from server.database import DB_PATH, init_db
from server.poller import Poller
from server.routes import games, history, search, current, server_control

# ---------------------------------------------------------------------------
# Logging configuration
# ---------------------------------------------------------------------------

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
    datefmt="%Y-%m-%d %H:%M:%S",
)
logger = logging.getLogger("steam_server")

# ---------------------------------------------------------------------------
# Constants
# ---------------------------------------------------------------------------

HOST = os.environ.get("STEAM_HOST", "localhost")
PORT = int(os.environ.get("STEAM_PORT", "5665"))

# Path to the frontend build output (created by Vite in Phase 2)
FRONTEND_DIST = Path(__file__).resolve().parent.parent / "frontend" / "dist"

# PID and token file locations (same directory as the database)
PID_FILE = Path(DB_PATH).parent / "server.pid"
TOKEN_FILE = Path(DB_PATH).parent / "server.token"


# ---------------------------------------------------------------------------
# SPA Static Files — serves index.html as fallback for client-side routing
# ---------------------------------------------------------------------------

class SPAStaticFiles(StaticFiles):
    """
    Static file handler that falls back to index.html for unknown paths.
    This enables SolidJS client-side routing to work correctly — any
    path that doesn't match a real file gets the SPA shell.
    """

    async def get_response(self, path: str, scope):
        try:
            return await super().get_response(path, scope)
        except StarletteHTTPException as ex:
            if ex.status_code == 404:
                # Fall back to index.html for SPA routing
                return await super().get_response("index.html", scope)
            raise


# ---------------------------------------------------------------------------
# Lifespan — structured startup and shutdown
# ---------------------------------------------------------------------------

@asynccontextmanager
async def lifespan(app: FastAPI):
    """
    FastAPI lifespan context manager.

    Before yield: initialise DB, start poller, write PID/token files.
    After yield: stop poller, clean up PID/token files.
    """
    logger.info("Starting SteamPlayerCounts server...")

    # 1. Initialise database (create tables, run migrations, seed defaults)
    init_db()
    logger.info("Database initialised at %s", DB_PATH)

    # 2. Generate a startup secret token for server control endpoints
    token = secrets.token_hex(32)
    TOKEN_FILE.write_text(token, encoding="utf-8")
    logger.info("Server token written to %s", TOKEN_FILE)

    # 3. Write PID file
    PID_FILE.write_text(str(os.getpid()), encoding="utf-8")
    logger.info("PID %d written to %s", os.getpid(), PID_FILE)

    # 4. Start the background poller
    poller = Poller(db_path=DB_PATH, base_interval=300)
    poller.start()
    logger.info("Background poller started (interval=%ds)", poller.base_interval)

    # 5. Inject poller and token into the server_control routes
    server_control.set_poller(poller)
    server_control.set_server_token(token)
    server_control.set_start_time(time.time())

    yield  # Application is running

    # --- Shutdown ---
    logger.info("Shutting down...")

    # Stop the poller thread gracefully
    poller.stop(timeout=15)
    logger.info("Poller stopped")

    # Clean up PID and token files
    try:
        PID_FILE.unlink(missing_ok=True)
        TOKEN_FILE.unlink(missing_ok=True)
    except OSError:
        pass

    logger.info("Shutdown complete")


# ---------------------------------------------------------------------------
# FastAPI application
# ---------------------------------------------------------------------------

app = FastAPI(
    title="SteamPlayerCounts",
    description="Steam player count monitoring with historical data and charts",
    version="1.0.0",
    lifespan=lifespan,
)

# CORS middleware — allow localhost origins for dev flexibility
app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:5665",
        "http://localhost:3000",   # Vite dev server
        "http://127.0.0.1:5665",
        "http://127.0.0.1:3000",
    ],
    allow_methods=["GET", "POST", "DELETE", "OPTIONS"],
    allow_headers=["Content-Type", "X-Server-Token"],
)

# ---------------------------------------------------------------------------
# Register API routes (order matters — API routes before static mount)
# ---------------------------------------------------------------------------

app.include_router(games.router)
app.include_router(history.router)
app.include_router(search.router)
app.include_router(current.router)
app.include_router(server_control.router)


# ---------------------------------------------------------------------------
# Mount SPA frontend (last — acts as catch-all fallback)
# ---------------------------------------------------------------------------

if FRONTEND_DIST.is_dir():
    app.mount("/", SPAStaticFiles(directory=str(FRONTEND_DIST), html=True), name="spa")
    logger.info("Serving frontend from %s", FRONTEND_DIST)
else:
    logger.warning(
        "Frontend dist directory not found at %s — "
        "API-only mode (run 'npm run build' in frontend/)",
        FRONTEND_DIST,
    )


# ---------------------------------------------------------------------------
# Entry point
# ---------------------------------------------------------------------------

def main():
    """Run the server via uvicorn programmatic API."""
    uvicorn.run(
        "server.app:app",
        host=HOST,
        port=PORT,
        log_level="info",
    )


if __name__ == "__main__":
    main()
