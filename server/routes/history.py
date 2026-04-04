"""
History routes — batch retrieval of historical player count data.

Provides a single batch endpoint that returns time-series data for
one or more games, with optional time range filtering. The database
layer handles downsampling via time-bucket averaging when the result
set is large.
"""

from fastapi import APIRouter, HTTPException, Query

from server.database import get_connection, get_history

router = APIRouter(prefix="/api")


@router.get("/history")
def get_history_endpoint(
    game_ids: str = Query(..., description="Comma-separated game IDs"),
    start: int | None = Query(None, description="Start epoch (inclusive)"),
    end: int | None = Query(None, description="End epoch (inclusive)"),
):
    """
    Batch history endpoint.

    Returns time-series player count data for the requested games.
    The response includes a `downsampled` flag indicating whether
    time-bucket averaging was applied to reduce the point count.

    Query params:
      - game_ids: comma-separated list of integer game IDs (required)
      - start: Unix epoch seconds lower bound (optional)
      - end: Unix epoch seconds upper bound (optional)
    """
    # Parse and validate game_ids
    try:
        game_ids_list = [int(gid.strip()) for gid in game_ids.split(",") if gid.strip()]
    except ValueError:
        raise HTTPException(status_code=400, detail="game_ids must be comma-separated integers")

    if not game_ids_list:
        raise HTTPException(status_code=400, detail="At least one game_id is required")

    conn = get_connection()
    try:
        # Validate all game IDs exist in a single query (avoids N+1)
        placeholders = ",".join(["?"] * len(game_ids_list))
        rows = conn.execute(
            f"SELECT id FROM games WHERE id IN ({placeholders})",
            game_ids_list,
        ).fetchall()
        found_ids = {row["id"] for row in rows}
        missing = set(game_ids_list) - found_ids
        if missing:
            raise HTTPException(status_code=404, detail=f"Games not found: {sorted(missing)}")

        # Fetch history with server-side downsampling
        data, downsampled = get_history(
            conn,
            game_ids=game_ids_list,
            start=start,
            end=end,
            max_points=5000,
        )

        # data keys are ints — convert to strings for JSON
        return {
            "data": {str(gid): points for gid, points in data.items()},
            "downsampled": downsampled,
        }
    finally:
        conn.close()
