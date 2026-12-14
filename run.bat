@echo off
cd /d "%~dp0"
where py >nul 2>&1 && (
  py -3 app.py %*
  goto :eof
)
python app.py %*
