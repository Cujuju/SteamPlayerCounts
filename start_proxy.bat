@echo off
setlocal

:: Convenience wrapper to start the SteamPlayerCounts server via launcher.py.
:: Activates the virtual environment and delegates to the launcher.

set VENV_DIR=steam_proxy_env

:: Activate virtual environment if it exists
if exist "%VENV_DIR%\Scripts\activate.bat" (
    call "%VENV_DIR%\Scripts\activate.bat"
) else (
    echo WARNING: Virtual environment not found at %VENV_DIR%.
    echo          Using system Python. Run setup first if dependencies are missing.
)

:: Start the server in the background via the launcher
python launcher.py start

pause
