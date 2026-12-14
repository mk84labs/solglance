# SolGlance Windows host

`SolGlanceHost.exe` is a .NET 8 WinForms + WebView2 host that renders the web UI
offscreen and draws it as a layered window on the desktop.

## How it works

- A hidden WebView2 renders `/?shell=layer` at the card's size.
- Each frame is captured as PNG (`CapturePreviewAsync`), converted to
  premultiplied ARGB and handed to `UpdateLayeredWindow` on a `WS_EX_LAYERED`
  window.
- Pixels outside the rounded card have alpha 0, so the wallpaper shows through
  and clicks pass through to the desktop.
- Mouse, wheel and keyboard input are forwarded to the page with
  `Input.dispatchMouseEvent` / `Input.dispatchKeyEvent`.
- The clock and the price ticker are drawn natively, and only their dirty
  rectangles are recomposited; the page is captured when its content changes.
- The host starts the local Python server (`python app.py --serve`) on
  `127.0.0.1:47321` (or `--port=`), waits for `/api/health`, then navigates.
- **Show to customer** opens `customer.html` in a second, borderless WebView2
  window, centred on the second monitor when one is present.

## Build

```
dotnet build -c Release
```

Or publish a single-file host for the installer:

```
dotnet publish host/SolGlanceHost.csproj -c Release -r win-x64 --self-contained false -p:PublishSingleFile=true -p:IncludeNativeLibrariesForSelfExtract=true
```

Requires the .NET 8 SDK to build and the WebView2 Runtime on the target
machine. See `../setup/README.md` for the Inno Setup packaging steps.

## Licensing

- The host code in this folder is part of SolGlance and is MIT licensed; see
  `../LICENSE`.
- It embeds Microsoft Edge WebView2, distributed under the Microsoft WebView2
  Runtime license.
