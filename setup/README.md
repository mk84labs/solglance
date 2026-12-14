# SolGlance installer

Per-user install to `%LOCALAPPDATA%\SolGlance`. No admin required.

## Build

1. Publish the host:

   ```
   dotnet publish host/SolGlanceHost.csproj -c Release -r win-x64 --self-contained false -p:PublishSingleFile=true -p:IncludeNativeLibrariesForSelfExtract=true
   ```

2. Copy the published exe into the payload folder:

   ```
   mkdir setup\payload
   copy host\bin\Release\net8.0-windows\win-x64\publish\SolGlanceHost.exe setup\payload\
   ```

3. Compile the installer with Inno Setup 6:

   ```
   iscc setup\solglance.iss
   ```

   Output: `setup\out\SolGlance-Setup.exe`.

## Notes

- **Autostart defaults OFF.** The `autostart` task is unchecked; when selected
  it creates a shortcut in `{userstartup}`. The desktop icon task is also
  unchecked by default.
- The installer copies `app.py`, `run.bat`, `requirements.txt`, `web\*`, and
  `solglance\*.py`. It **excludes** `.env`, `cache\`, `__pycache__\`, `.git`,
  `host\bin`, `host\obj`.
- The installer does **not** create or copy a `.env`. If `{app}` has no `.env`,
  the host passes only the path `%USERPROFILE%\Desktop\SolGlance\.env` to Python
  via `SOLGLANCE_ENV_FILE`; `solglance/config.py` reads it in place. The key is never copied.
- Requires WebView2 Runtime and Python 3.11+ on the target machine.
