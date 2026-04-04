"""
Game management routes — CRUD operations for tracked Steam games.

Handles listing, adding, reactivating, and soft-deleting games.
Color assignment uses a fixed cyberpunk palette, cycling through
colors not currently in use by active games.
"""

import httpx
from fastapi import APIRouter, HTTPException, Query, Depends

from server.database import get_connection

router = APIRouter(prefix="/api/games")

# 10-color cyberpunk palette for game chart lines
COLOR_PALETTE = [
    "#ff6d00",  # orange
    "#00e5ff",  # cyan
    "#b388ff",  # lavender
    "#39ff14",  # neon green
    "#ff1744",  # red
    "#ffea00",  # yellow
    "#00e676",  # green
    "#f50057",  # pink
    "#651fff",  # deep purple
    "#00b0ff",  # light blue
]


def _pick_color(active_games: list[dict]) -> str:
    """Pick the first palette color not used by any active game, or cycle."""
    used_colors = {g["color"] for g in active_games if g.get("color")}
    for color in COLOR_PALETTE:
        if color not in used_colors:
            return color
    # All colors in use — cycle based on count of active games
    return COLOR_PALETTE[len(active_games) % len(COLOR_PALETTE)]


def _fetch_developer(appid: int) -> str | None:
    """Fetch developer name from Steam's appdetails API. Returns None on failure."""
    try:
        resp = httpx.get(
            f"https://store.steampowered.com/api/appdetails?appids={appid}",
            timeout=5.0,
        )
        resp.raise_for_status()
        data = resp.json()
        app_data = data.get(str(appid), {})
        if app_data.get("success"):
            # Developer is a list; take the first entry
            developers = app_data.get("data", {}).get("developers", [])
            return developers[0] if developers else None
    except Exception:
        # Network error, timeout, or unexpected response shape
        pass
    return None


@router.get("")
def list_games(include_inactive: bool = False):
    """
    List all tracked games.

    By default only active games are returned. Pass include_inactive=true
    to also include soft-deleted games.
    """
    conn = get_connection()
    from server.database import get_all_games

    games = get_all_games(conn, include_inactive=include_inactive)
    return games


@router.post("")
def add_game(body: dict):
    """
    Add a new game to track by Steam appid.

    Body: {appid: int, name: str}

    If the appid was previously soft-deleted, it is reactivated instead
    of creating a duplicate. Returns 409 if the appid is already active.
    """
    appid = body.get("appid")
    name = body.get("name")
    if appid is None or name is None:
        raise HTTPException(status_code=400, detail="appid and name are required")

    conn = get_connection()
    from server.database import (
        get_game_by_appid,
        reactivate_game,
        get_all_games,
        add_game as db_add_game,
    )

    # Check if appid already exists (active or inactive).
    # get_game_by_appid searches all games regardless of active status.
    existing = get_game_by_appid(conn, appid)
    if existing:
        if existing["active"]:
            raise HTTPException(status_code=409, detail="Game already tracked")
        # Reactivate the soft-deleted game
        game = reactivate_game(conn, existing["id"])
        return game

    # Fetch developer info from Steam (best-effort)
    developer = _fetch_developer(appid)

    # Assign a color from the palette
    active_games = get_all_games(conn, include_inactive=False)
    color = _pick_color(active_games)

    # Insert into database
    game = db_add_game(conn, appid=appid, name=name, developer=developer, color=color)
    return game


@router.post("/{game_id}/reactivate")
def reactivate_game_endpoint(game_id: int):
    """Reactivate a soft-deleted game. Returns 404 if the game doesn't exist."""
    conn = get_connection()
    from server.database import reactivate_game

    game = reactivate_game(conn, game_id)
    if game is None:
        raise HTTPException(status_code=404, detail="Game not found")
    return game


@router.post("/reorder")
def reorder_games_endpoint(body: dict):
    """
    Set the display order for tracked games.

    Body: {game_ids: [3, 1, 2]}
    Each game ID's position in the array becomes its sort_order.
    """
    game_ids = body.get("game_ids")
    if not game_ids or not isinstance(game_ids, list):
        raise HTTPException(status_code=400, detail="game_ids array is required")

    conn = get_connection()
    from server.database import reorder_games, get_active_games

    reorder_games(conn, game_ids)
    # Return the updated active games list
    return get_active_games(conn)


@router.delete("/{game_id}")
def delete_game(game_id: int):
    """
    Soft-delete a game (sets active=false).

    Historical data is preserved. The game can be reactivated later.
    Returns 404 if the game doesn't exist.
    """
    conn = get_connection()
    from server.database import deactivate_game

    game = deactivate_game(conn, game_id)
    if game is None:
        raise HTTPException(status_code=404, detail="Game not found")
    return game
