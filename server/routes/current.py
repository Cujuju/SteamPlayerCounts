"""
Current player count routes — latest snapshot for all active games.

Provides a single endpoint that returns the most recent player count
data point for every active game, used by the frontend's live display.
"""

from fastapi import APIRouter

from server.database import get_connection

router = APIRouter(prefix="/api/games")


@router.get("/current")
def get_current_counts():
    """
    Get the latest player count for all active games.

    Returns a list of {game_id, player_count, timestamp} dicts,
    one per active game. The frontend polls this endpoint to
    refresh the live player count display.
    """
    conn = get_connection()
    from server.database import get_latest_counts

    counts = get_latest_counts(conn)
    return counts
