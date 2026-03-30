"""
steam_proxy.py — Local proxy for the Steam player count API + static file server.

Usage:
    pip install bottle requests
    python steam_proxy.py

Listens on http://localhost:5665

Routes:
    GET /                        -> serves steam-players.html
    GET /steam-players.html      -> serves steam-players.html
    GET /players/<appid>         -> proxies to Steam API (whitelisted appids only)

Security:
    - Binds to localhost only -- not reachable from other machines
    - /players/ only accepts whitelisted integer appids
    - Only the Steam GetNumberOfCurrentPlayers endpoint is ever called
    - Static files served from an explicit whitelist -- no directory traversal
    - No other outbound requests are made
"""

import os
import requests
from bottle import Bottle, response, abort, static_file, request

app = Bottle()

# -- Steam API -----------------------------------------------------------------

STEAM_URL = (
    "https://api.steampowered.com"
    "/ISteamUserStats/GetNumberOfCurrentPlayers/v1/"
)

# Only these appids will be forwarded to Steam. Add/remove as needed.
ALLOWED_APPIDS = {
    1808500,   # ARC Raiders
    3065800,   # Marathon
    1085660,   # Destiny 2
}

CORS_HEADERS = {
    "Access-Control-Allow-Origin": "http://localhost:5665",
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
}

# -- Static files --------------------------------------------------------------

# Explicit whitelist -- only these filenames can be served.
# No wildcards, no directory traversal possible.
ALLOWED_STATIC = {
    "steam-players.html",
}

STATIC_ROOT = os.path.dirname(os.path.abspath(__file__))


# -- Helpers -------------------------------------------------------------------

def set_cors():
    for k, v in CORS_HEADERS.items():
        response.set_header(k, v)


# -- Routes --------------------------------------------------------------------

@app.route("/", method="GET")
def index():
    return static_file("steam-players.html", root=STATIC_ROOT)


@app.route("/<filename>", method="GET")
def serve_static(filename):
    if filename not in ALLOWED_STATIC:
        abort(404, "Not found")
    return static_file(filename, root=STATIC_ROOT)


@app.route("/players/<appid:int>", method=["GET", "OPTIONS"])
def players(appid):
    set_cors()

    if request.method == "OPTIONS":
        response.status = 204
        return ""

    if appid not in ALLOWED_APPIDS:
        abort(403, "AppID not permitted")

    try:
        r = requests.get(
            STEAM_URL,
            params={"appid": appid},
            timeout=10,
        )
    except requests.exceptions.RequestException as e:
        abort(502, f"Steam request failed: {e}")

    response.content_type = "application/json"
    response.status = r.status_code

    for header in ("Expires", "Cache-Control", "Date", "Age"):
        value = r.headers.get(header)
        if value:
            response.set_header(header, value)

    return r.content


if __name__ == "__main__":
    app.run(host="localhost", port=5665, debug=False, quiet=False)
