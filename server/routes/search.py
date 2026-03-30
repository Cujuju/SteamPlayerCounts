"""
Search routes — proxy Steam store search for game discovery.

Provides a search endpoint that queries Steam's store search API
and returns simplified results. Includes a simple in-memory rate
limiter to avoid hammering the Steam API.
"""

import re
import time
from collections import deque

import httpx
from fastapi import APIRouter, HTTPException, Query

router = APIRouter(prefix="/api")

# Simple in-memory rate limiter: track timestamps of recent requests
_request_timestamps: deque[float] = deque()
_RATE_LIMIT = 10  # max requests
_RATE_WINDOW = 60  # per 60 seconds


def _check_rate_limit():
    """
    Enforce a simple sliding-window rate limit.

    Raises 429 if the limit is exceeded within the time window.
    """
    now = time.time()
    # Purge timestamps older than the window
    while _request_timestamps and _request_timestamps[0] < now - _RATE_WINDOW:
        _request_timestamps.popleft()
    if len(_request_timestamps) >= _RATE_LIMIT:
        raise HTTPException(status_code=429, detail="Rate limit exceeded. Try again shortly.")
    _request_timestamps.append(now)


@router.get("/search")
def search_games(q: str = Query(..., max_length=100, description="Search query")):
    """
    Search Steam for games matching the query string.

    Strips special characters from the query, enforces a rate limit,
    then proxies the request to Steam's store search API. Returns a
    simplified list of results with appid, name, price, and platforms.
    """
    # Strip special characters (keep alphanumeric, spaces, hyphens)
    cleaned = re.sub(r"[^\w\s\-]", "", q).strip()
    if not cleaned:
        raise HTTPException(status_code=400, detail="Query is empty after sanitization")

    # Enforce rate limit before making external request
    _check_rate_limit()

    # Query Steam's store search API
    try:
        resp = httpx.get(
            "https://store.steampowered.com/api/storesearch/",
            params={"term": cleaned, "l": "english", "cc": "US"},
            timeout=8.0,
        )
        resp.raise_for_status()
        data = resp.json()
    except httpx.HTTPStatusError:
        raise HTTPException(status_code=502, detail="Steam API returned an error")
    except httpx.RequestError:
        raise HTTPException(status_code=502, detail="Failed to reach Steam API")
    except Exception:
        raise HTTPException(status_code=502, detail="Unexpected error querying Steam API")

    # Parse and simplify the response items
    items = data.get("items", [])
    results = []
    for item in items:
        results.append({
            "appid": item.get("id"),
            "name": item.get("name"),
            "price": item.get("price"),        # may be None for free games
            "platforms": item.get("platforms"),  # may be None
        })

    return results
