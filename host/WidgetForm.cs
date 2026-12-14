using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Net.Http;
using System.Runtime.InteropServices;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace SolGlanceHost;

internal static class AppPaths
{
    // SOLGLANCE_STATE_DIR lets a test copy keep its window state and WebView2 profile out of the
    // installed widget's folder. Without it the usual LocalAppData\SolGlance folder is used.
    public static string Root
    {
        get
        {
            var custom = Environment.GetEnvironmentVariable("SOLGLANCE_STATE_DIR");
            if (!string.IsNullOrWhiteSpace(custom)) return custom;
            return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "SolGlance");
        }
    }
}

internal sealed class WidgetForm : SurfaceForm
{
    private static readonly int Port = ResolvePort();
    private static readonly string BaseUrl = "http://127.0.0.1:" + Port;

    private static int ResolvePort()
    {
        foreach (var a in Environment.GetCommandLineArgs())
        {
            if (a.StartsWith("--port=", StringComparison.OrdinalIgnoreCase))
            {
                if (int.TryParse(a.Substring("--port=".Length), out var p) && p >= 1024 && p <= 65535)
                    return p;
                return 47321;
            }
        }
        var env = Environment.GetEnvironmentVariable("SOLGLANCE_PORT");
        if (int.TryParse(env, out var ep) && ep >= 1024 && ep <= 65535)
            return ep;
        return 47321;
    }
    private const int WinW = 700, CardX = 160, CardY = 20, CardW = 470, CollapsedH = 40;
    private int PageH = 860;
    private int WinH = 947;
    private const float RadiusLogical = 22f;

    // Capture cadence. The page is only captured when something in it changed (the page says so
    // with a "dirty" message) or while the user is interacting. The clock and the marquee are NOT
    // part of the capture: they are drawn here, on top of the last captured frame.
    private const int IdleCaptureMs = 1000, HotCaptureMs = 16, DirtyCaptureMs = 60;

    private readonly RenderForm _render;
    private readonly WebView2 _web;
    private readonly System.Windows.Forms.Timer _captureTimer = new() { Interval = IdleCaptureMs };
    private readonly System.Windows.Forms.Timer _pinTimer = new() { Interval = 1000 };
    private readonly System.Windows.Forms.Timer _visTimer = new() { Interval = 1000 };
    // overlay timer: moves the marquee and shows new clock frames. Only runs while there is
    // something to animate and the widget can actually be seen.
    private Thread _tickThread;
    private int _tickPending;
    private int _tickTimerRunning;
    private long _tickPausedAt;
    private long _tickPausedTicks;
    private long _vsyncCount;
    private long _vsyncUsed = -1;
    private double _refreshHz = 60;
    private MethodInvoker _vsyncFrame;
    private Bitmap _tickStrip;
    private Rectangle _tickRect;
    private int _tickStripW;
    private int[] _tickWidths;
    private bool _tickPaused;
    private double _tickDur = 60, _tickOff;
    private int _tickPx = int.MinValue;
    private long _tickLast;
    private readonly SemaphoreSlim _inputQueue = new(1, 1);
    private readonly HttpClient _http = new() { Timeout = TimeSpan.FromSeconds(2) };
    private Process _backend;
    private NotifyIcon _trayIcon;

    // ---- native clock: the page draws it off-screen and hands the pixels over in shared memory ----
    private const int ClockW = 124, ClockH = 140, ClockHdr = 16;
    private CoreWebView2SharedBuffer _clockBuf;
    private Bitmap _clockBmp;                   // wraps the pixels of the shared buffer (straight alpha, BGRA)
    private int _clockSeq;
    private bool _clkActive, _clkHasFrame;
    private Rectangle _clkDest;                 // where on the card (page coordinates)
    private Point _clkSrc;                      // offset inside the 124x140 clock bitmap
    private int _pendKind;                      // 0 none, 1 overlay on, 2 overlay off (waits for a capture that shows it)
    private long _pendTick;
    private Rectangle _pendDest;
    private Point _pendSrc;
    private int _seqAtReq;

    private bool _collapsed;
    private bool _busy;
    private bool _visible = true;               // false while another window covers the widget
    private bool _dirtyPending;
    private byte[] _lastFrame;
    private long _lastFrameHash;
    private DateTime _hotUntil = DateTime.MinValue;
    private DateTime _lastMove = DateTime.MinValue;
    private Point _lastMovePt = new(-1, -1);
    private DateTime _lastClick = DateTime.MinValue;
    private Point _lastClickPt = new(-1, -1);
    private bool _trackingLeave;
    private int _taskbarMsg;
    private string _statePath;
    private bool _ready;

    // debug counters (SOLGLANCE_DEBUG=1 writes them to host.log every 10 s)
    private readonly bool _debug = Environment.GetEnvironmentVariable("SOLGLANCE_DEBUG") == "1";
    private int _nCap, _nCapSkipped, _nTick, _nClock, _nVis;
    private double _capMs;

    public WidgetForm()
    {
        _statePath = Path.Combine(AppPaths.Root, "window.json");
        LoadState();
        var wa0 = Screen.PrimaryScreen.WorkingArea;
        PageH = Math.Max(640, Math.Min(990, wa0.Height - CardY - 10));
        WinH = CardY + PageH + 8;
        PlaceTopRight();

        _render = new RenderForm();
        _web = _render.Web;
        _web.CoreWebView2InitializationCompleted += OnWebInit;
        _web.NavigationStarting += (s, e) =>
        {
            _clkActive = false; _clkHasFrame = false; _pendKind = 0; // a fresh page starts in DOM mode
        };
        _web.NavigationCompleted += (s, e) =>
        {
            MarkHot(); ApplyViewport();
        };

        _captureTimer.Tick += async (s, e) => await CaptureOnce();
        _pinTimer.Tick += (s, e) => { PlaceTopRight(); EnsurePinned(); };
        _visTimer.Tick += (s, e) => VisTick();

        _trayIcon = new NotifyIcon
        {
            Visible = true,
            Text = "SolGlance"
        };
        try { _trayIcon.Icon = Icon.ExtractAssociatedIcon(Environment.ProcessPath); }
        catch { _trayIcon.Icon = SystemIcons.Application; }

        var trayMenu = new ContextMenuStrip();
        var showItem = new ToolStripMenuItem("Show");
        showItem.Click += (s, e) => ShowWidget();
        trayMenu.Items.Add(showItem);
        var exitItem = new ToolStripMenuItem("Exit");
        exitItem.Click += (s, e) => Close();
        trayMenu.Items.Add(exitItem);
        _trayIcon.ContextMenuStrip = trayMenu;
        _trayIcon.DoubleClick += (s, e) => ShowWidget();

        Shown += async (s, e) =>
        {
            PlaceTopRight();
            ApplySize();
            PinToDesktop();
            _taskbarMsg = Native.RegisterWindowMessage("TaskbarCreated");
            _pinTimer.Start();
            _visTimer.Start();
            await StartBackendAsync();
            await _render.InitAsync(_collapsed, PageH);
            _captureTimer.Start();
            LogHost();
            MarkHot();
        };
        FormClosing += (s, e) =>
        {
            SaveState();
            try { _backend?.Kill(true); } catch { }
            StopPortBackend();
            try { _clockBmp?.Dispose(); _clockBuf?.Dispose(); } catch { }
            try { if (_trayIcon != null) { _trayIcon.Visible = false; _trayIcon.Dispose(); } } catch { }
        };
    }

    private void OnWebInit(object sender, CoreWebView2InitializationCompletedEventArgs e)
    {
        if (!e.IsSuccess) return;
        var core = _web.CoreWebView2;
        core.WebMessageReceived += OnWebMessage;
        core.NewWindowRequested += OnNewWindowRequested;
        core.Navigate(BaseUrl + "/?shell=layer");
        _ready = true;
    }

    // "Show to customer" opens customer.html in its own borderless window. Nothing else the
    // page might open is ours to host, so those keep WebView2's default handling.
    private void OnNewWindowRequested(object sender, CoreWebView2NewWindowRequestedEventArgs e)
    {
        try
        {
            if (!e.Uri.StartsWith(BaseUrl + "/customer.html")) return;
            e.Handled = true;
            new CustomerWindow(e.Uri).Show();
        }
        catch (Exception ex)
        {
            File.AppendAllText(Path.Combine(AppPaths.Root, "host.log"), "customer fail " + ex.GetType().Name + " " + ex.Message + Environment.NewLine);
            e.Handled = false;
        }
    }

    private void OnWebMessage(object sender, CoreWebView2WebMessageReceivedEventArgs e)
    {
        try
        {
            using var doc = JsonDocument.Parse(e.WebMessageAsJson);
            var root = doc.RootElement;
            if (!root.TryGetProperty("type", out var t)) return;
            var type = t.GetString();
            if (type == "clock") return; // legacy "keep capturing fast for the clock": no longer needed
            if (type == "ticker") { LoadTicker(root); return; }
            if (type == "clockBridge") { LogEvent("clockBridge"); PostClockBuffer(); return; }
            if (type == "clockOverlay") { OnClockOverlay(root); return; }
            if (type == "dirty") { OnDirty(); return; }
            if (type == "openExternal")
            {
                // Only the local card page: the WebView2 process has no browser extensions,
                // so a wallet has to be connected in the user's own browser.
                var url = root.TryGetProperty("url", out var u) ? (u.GetString() ?? "") : "";
                if (url.StartsWith("http://127.0.0.1:") || url.StartsWith("http://localhost:"))
                {
                    try { Process.Start(new ProcessStartInfo(url) { UseShellExecute = true }); }
                    catch { }
                }
                return;
            }
            if (type == "collapsed" && root.TryGetProperty("value", out var v))
            {
                bool collapsed = v.GetBoolean();
                bool changed = collapsed != _collapsed;
                _collapsed = collapsed;
                ApplySize();
                SaveState();
                MarkHot();
                // Every applyChrome() repeats this message; clearing the clock on each
                // repeat left Home without its clock a few seconds after launch.
                if (changed)
                {
                    _clkActive = false; _clkHasFrame = false; _pendKind = 0;
                    _tickPx = int.MinValue;
                }
                UpdateOverlayTimer();
            }
        }
        catch { }
    }

    private void PlaceTopRight()
    {
        var wa = Screen.PrimaryScreen.WorkingArea;
        var p = new Point(wa.Right - WinW, wa.Top);
        if (Left != p.X || Top != p.Y) Location = p;
        if (Width != WinW || Height != WinH) Size = new Size(WinW, WinH);
    }

    private void LogHost()
    {
        try
        {
            var dir = AppPaths.Root;
            Directory.CreateDirectory(dir);
            var wa = Screen.PrimaryScreen.WorkingArea;
            var line = $"loaded {Width}x{Height} at {Left},{Top} wa={wa} dpi={Native.GetDpiForWindow(Handle)} collapsed={_collapsed}";
            File.AppendAllText(Path.Combine(dir, "host.log"), line + Environment.NewLine);
        }
        catch { }
    }

    private void Dbg(string s)
    {
        if (!_debug) return;
        try
        {
            var dir = AppPaths.Root;
            Directory.CreateDirectory(dir);
            File.AppendAllText(Path.Combine(dir, "host.log"), "dbg " + s + Environment.NewLine);
        }
        catch { }
    }

    // Clock handshake events are rare and worth seeing in a release log.
    private void LogEvent(string s)
    {
        try
        {
            var dir = AppPaths.Root;
            Directory.CreateDirectory(dir);
            File.AppendAllText(Path.Combine(dir, "host.log"), s + Environment.NewLine);
        }
        catch { }
    }

    private void ApplySize()
    {
        _render.ClientSize = new Size(CardW, _collapsed ? CollapsedH : PageH);
        ApplyViewport();
        MarkHot();
    }

    private async void ApplyViewport()
    {
        if (!_ready) return;
        await _inputQueue.WaitAsync();
        try
        {
            var json = "{\"width\":470,\"height\":" + (_collapsed ? 40 : PageH) +
                       ",\"deviceScaleFactor\":1" +
                       ",\"mobile\":false}";
            await _web.CoreWebView2.CallDevToolsProtocolMethodAsync("Emulation.setDeviceMetricsOverride", json);
        }
        catch { }
        finally { _inputQueue.Release(); }
    }

    private void MarkHot() => _hotUntil = DateTime.UtcNow.AddMilliseconds(1500);
    private bool HotNow() => DateTime.UtcNow < _hotUntil;
    private static long TicksToMs(long ticks) => (long)(ticks * 1000.0 / Stopwatch.Frequency);

    // ---------------------------------------------------------------- page capture

    private async Task CaptureOnce()
    {
        if (!_ready || _busy || !_visible) return;
        _busy = true;
        _dirtyPending = false;
        long started = Stopwatch.GetTimestamp();
        try
        {
            using var ms = new MemoryStream();
            await _web.CoreWebView2.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png, ms);
            var bytes = ms.ToArray();
            long h = bytes.Length;
            for (int i = 0; i < bytes.Length; i += 97) h = h * 31 + bytes[i];
            _nCap++;
            _capMs += TicksToMs(Stopwatch.GetTimestamp() - started);

            // While a tab/clock transition is pending, skip presenting any capture that started
            // before the message arrived, and settle atomically on the first capture that starts after it.
            if (_pendKind != 0 && started < _pendTick) return;
            bool settles = _pendKind != 0 && started >= _pendTick;
            if (!settles && _lastFrame != null && h == _lastFrameHash && bytes.Length == _lastFrame.Length)
            {
                _nCapSkipped++;
                return;
            }
            _lastFrame = bytes; _lastFrameHash = h;

            using var src = new Bitmap(new MemoryStream(bytes));
            Compose(src);
            if (settles) ApplyPending();
            BlitBase();
        }
        catch { }
        finally
        {
            _busy = false;
            _captureTimer.Interval = HotNow() ? HotCaptureMs : (_dirtyPending ? DirtyCaptureMs : IdleCaptureMs);
        }
    }

    /// <summary>The page changed: take one more frame soon, instead of waiting for the idle one.</summary>
    private void OnDirty()
    {
        if (!_visible) return;
        _dirtyPending = true;
        if (_busy || HotNow() || _captureTimer.Interval <= DirtyCaptureMs) return;
        _captureTimer.Stop();
        _captureTimer.Interval = DirtyCaptureMs;
        _captureTimer.Start();
    }

    private void KickCapture()
    {
        var until = DateTime.UtcNow.AddMilliseconds(500);
        if (until > _hotUntil) _hotUntil = until;
        if (_busy) return;
        _captureTimer.Stop();
        _captureTimer.Interval = DirtyCaptureMs;
        _captureTimer.Start();
    }

    /// <summary>Show the freshly composed page frame, then put the marquee and the clock back on top of it.</summary>
    private void BlitBase()
    {
        if (_composeOut == null) return;
        EnsureSurface(WinW, WinH);
        CopyToSurface(_composeOut);
        if (!_collapsed)
        {
            if (_tickStrip != null) DrawTicker();
            if (_clkActive && _clkHasFrame && _clockBmp != null) DrawClock();
        }
        Flush(null);
    }

    // ---------------------------------------------------------------- marquee

    private void LoadTicker(JsonElement root)
    {
        try
        {
            if (!root.TryGetProperty("png", out var png)) return;
            var data = png.GetString() ?? "";
            var comma = data.IndexOf(',');
            if (comma < 0) return;
            var bytes = Convert.FromBase64String(data.Substring(comma + 1));
            // keep the strip premultiplied so drawing it every frame needs no conversion
            Bitmap next;
            using (var decoded = new Bitmap(new MemoryStream(bytes)))
            {
                next = new Bitmap(decoded.Width, decoded.Height, PixelFormat.Format32bppPArgb);
                using var g = Graphics.FromImage(next);
                g.CompositingMode = CompositingMode.SourceCopy;
                g.DrawImage(decoded, new Rectangle(0, 0, decoded.Width, decoded.Height), 0, 0, decoded.Width, decoded.Height, GraphicsUnit.Pixel);
            }
            _tickStrip?.Dispose();
            _tickStrip = next;
            _tickRect = new Rectangle(root.GetProperty("x").GetInt32(), root.GetProperty("y").GetInt32(),
                                      root.GetProperty("w").GetInt32(), root.GetProperty("h").GetInt32());
            _tickStripW = Math.Max(1, root.GetProperty("strip").GetInt32());
            if (root.TryGetProperty("widths", out var widths) && widths.ValueKind == System.Text.Json.JsonValueKind.Array)
            {
                var list = new List<int>();
                foreach (var w in widths.EnumerateArray()) list.Add(w.GetInt32());
                _tickWidths = list.ToArray();
            }
            _tickDur = Math.Max(1, root.GetProperty("dur").GetDouble());
            _tickOff = 0;
            _tickLast = 0;
            _tickPx = int.MinValue;
            _tickPausedAt = 0;
            _tickPausedTicks = 0;
            File.AppendAllText(Path.Combine(AppPaths.Root, "host.log"),
                $"ticker {next.Width}x{next.Height} rect={_tickRect} strip={_tickStripW} dur={_tickDur:0}" + Environment.NewLine);
            UpdateOverlayTimer();
            if (_composeOut != null && _visible && !_collapsed) { EnsureSurface(WinW, WinH); Flush(DrawTicker()); }
        }
        catch { }
    }

    private Rectangle DrawTicker()
    {
        var g = SurfaceGraphics;
        var dest = new Rectangle(CardX + _tickRect.X, CardY + _tickRect.Y, _tickRect.Width, _tickRect.Height);
        // put the page's own pixels back under the strip, then lay the strip over them
        g.CompositingMode = CompositingMode.SourceCopy;
        g.DrawImage(_composeOut, dest, dest.X, dest.Y, dest.Width, dest.Height, GraphicsUnit.Pixel);
        g.CompositingMode = CompositingMode.SourceOver;
        int px = (int)Math.Round(_tickOff);
        int dy = dest.Y + (dest.Height - _tickStrip.Height) / 2;
        g.SetClip(dest, CombineMode.Replace);
        for (int x = -px; x < dest.Width; x += _tickStripW)
            g.DrawImage(_tickStrip, new Rectangle(dest.X + x, dy, _tickStrip.Width, _tickStrip.Height),
                        0, 0, _tickStrip.Width, _tickStrip.Height, GraphicsUnit.Pixel);
        g.ResetClip();
        _tickPx = px;
        return dest;
    }

    private bool TickerHit(int cx, int cy)
    {
        if (_tickStrip == null || _collapsed) return false;
        return cx >= _tickRect.X && cx < _tickRect.X + _tickRect.Width &&
               cy >= _tickRect.Y && cy < _tickRect.Y + _tickRect.Height;
    }

    private void TickerClick(int cx, int cy)
    {
        if (_tickWidths == null || _tickWidths.Length == 0 || _tickStripW <= 0) return;
        int total = 0;
        foreach (var w in _tickWidths) total += w;
        if (total <= 0) total = _tickStripW;
        int pos = (int)((cx - _tickRect.X + _tickOff) % total);
        if (pos < 0) pos += total;
        int acc = 0;
        for (int i = 0; i < _tickWidths.Length; i++)
        {
            acc += _tickWidths[i];
            if (pos < acc)
            {
                PostToPage("{\"type\":\"tickerClick\",\"index\":" + i + "}");
                return;
            }
        }
    }

    // ---------------------------------------------------------------- clock overlay

    private int ReadClockSeq() => _clockBuf == null ? 0 : Marshal.ReadInt32(_clockBuf.Buffer);

    private void PostClockBuffer()
    {
        if (!_ready) return;
        try
        {
            var core = _web.CoreWebView2;
            if (_clockBuf == null)
            {
                _clockBuf = core.Environment.CreateSharedBuffer((ulong)(ClockHdr + ClockW * ClockH * 4));
                _clockBmp = new Bitmap(ClockW, ClockH, ClockW * 4, PixelFormat.Format32bppArgb, _clockBuf.Buffer + ClockHdr);
            }
            core.PostSharedBufferToScript(_clockBuf, CoreWebView2SharedBufferAccess.ReadWrite, "{}");
            LogEvent("clock buffer posted");
        }
        catch (Exception ex) { LogEvent("clock buffer failed: " + ex.Message); }
    }

    private void OnClockOverlay(JsonElement root)
    {
        bool on = root.TryGetProperty("on", out var o) && o.GetBoolean();
        _pendTick = Stopwatch.GetTimestamp();
        if (on)
        {
            int x = root.GetProperty("x").GetInt32(), y = root.GetProperty("y").GetInt32();
            int w = root.GetProperty("w").GetInt32(), h = root.GetProperty("h").GetInt32();
            int sx = Math.Max(0, root.GetProperty("sx").GetInt32()), sy = Math.Max(0, root.GetProperty("sy").GetInt32());
            w = Math.Min(w, ClockW - sx); h = Math.Min(h, ClockH - sy);
            if (w <= 0 || h <= 0) { _pendKind = 2; }
            else
            {
                _pendDest = new Rectangle(x, y, w, h);
                _pendSrc = new Point(sx, sy);
                _seqAtReq = ReadClockSeq();
                _pendKind = 1;
                // Draw it on the Home capture this message kicks, not on the stale
                // frame that still shows the tab we just left: the capture that
                // settles this request composes the clock into the same blit.
            }
        }
        else
        {
            _pendKind = 2;
            // Wait for the next tab capture to settle so the old Home frame and its clock
            // swap out atomically with the new tab (no blank-clock blink on Home).
        }
        LogEvent("clockOverlay " + (on ? "on " + _pendDest : "off"));
        KickCapture();
    }

    /// <summary>Called when a capture that postdates the page's change has been composed.</summary>
    private void ApplyPending()
    {
        if (_pendKind == 1)
        {
            _clkDest = _pendDest; _clkSrc = _pendSrc; _clkActive = true;
            int seq = ReadClockSeq();
            _clkHasFrame = seq != 0;
            _clockSeq = seq;
        }
        else if (_pendKind == 2)
        {
            _clkActive = false; _clkHasFrame = false;
        }
        _pendKind = 0;
        UpdateOverlayTimer();
    }

    private Rectangle DrawClock()
    {
        var g = SurfaceGraphics;
        var dest = new Rectangle(CardX + _clkDest.X, CardY + _clkDest.Y, _clkDest.Width, _clkDest.Height);
        g.CompositingMode = CompositingMode.SourceCopy;
        g.DrawImage(_composeOut, dest, dest.X, dest.Y, dest.Width, dest.Height, GraphicsUnit.Pixel);
        g.CompositingMode = CompositingMode.SourceOver;
        g.DrawImage(_clockBmp, dest, _clkSrc.X, _clkSrc.Y, dest.Width, dest.Height, GraphicsUnit.Pixel);
        return dest;
    }

    // ---------------------------------------------------------------- overlay timer

    private void OnOverlayTimer(object state)
    {
        if (System.Threading.Interlocked.Exchange(ref _tickPending, 1) != 0) return;
        try
        {
            BeginInvoke((Action)(() =>
            {
                System.Threading.Interlocked.Exchange(ref _tickPending, 0);
                OverlayTick();
            }));
        }
        catch
        {
            System.Threading.Interlocked.Exchange(ref _tickPending, 0);
        }
    }

    private void UpdateOverlayTimer()
    {
        bool need = _visible && !_collapsed && (_tickStrip != null || _clkActive);
        if (need)
        {
            if (System.Threading.Interlocked.Exchange(ref _tickTimerRunning, 1) == 0)
            {
                _tickLast = 0;
                _tickPausedAt = 0;
                _tickPausedTicks = 0;
                _vsyncUsed = -1;
                _vsyncFrame = delegate
                {
                    try
                    {
                        if (_tickTimerRunning != 0) OverlayTick();
                    }
                    catch
                    {
                    }
                    finally
                    {
                        System.Threading.Interlocked.Exchange(ref _tickPending, 0);
                    }
                };
                try
                {
                    IntPtr sdc = Native.GetDC(IntPtr.Zero);
                    int hz = Native.GetDeviceCaps(sdc, 116);
                    Native.ReleaseDC(IntPtr.Zero, sdc);
                    if (hz >= 30 && hz <= 360) _refreshHz = hz;
                }
                catch
                {
                }
                _tickThread = new Thread(() =>
                {
                    while (_tickTimerRunning != 0 && !IsDisposed)
                    {
                        if (Native.DwmFlush() != 0) Thread.Sleep(16);
                        long vc = System.Threading.Interlocked.Increment(ref _vsyncCount);
                        int every = _refreshHz > 90 ? (int)Math.Round(_refreshHz / 60.0) : 1;
                        if (vc % every != 0) continue;
                        if (System.Threading.Interlocked.CompareExchange(ref _tickPending, 1, 0) == 0)
                        {
                            try
                            {
                                BeginInvoke(_vsyncFrame);
                            }
                            catch
                            {
                                System.Threading.Interlocked.Exchange(ref _tickPending, 0);
                                break;
                            }
                        }
                    }
                });
                _tickThread.IsBackground = true;
                _tickThread.Priority = ThreadPriority.AboveNormal;
                _tickThread.Start();
            }
        }
        else
        {
            if (System.Threading.Interlocked.Exchange(ref _tickTimerRunning, 0) != 0)
            {
                _tickThread = null;
            }
        }
    }

    private void OverlayTick()
    {
        if (_composeOut == null || _collapsed || !_visible) return;
        _nTick++;
        if (_tickStrip != null)
        {
            var now = Stopwatch.GetTimestamp();
            if (_tickLast == 0) _tickLast = now;
            if (_tickPaused)
            {
                if (_tickPausedAt == 0) _tickPausedAt = now;
            }
            else
            {
                if (_tickPausedAt != 0)
                {
                    _tickPausedTicks += now - _tickPausedAt;
                    _tickPausedAt = 0;
                }
                long c = System.Threading.Interlocked.Read(ref _vsyncCount);
                if (_vsyncUsed < 0) _vsyncUsed = c;
                long d = Math.Min(8, c - _vsyncUsed);
                _vsyncUsed = c;
                double elapsed = d / _refreshHz;
                if (elapsed < 0) elapsed = 0;
                _tickOff += (_tickStripW / _tickDur) * elapsed;
                while (_tickOff >= _tickStripW) _tickOff -= _tickStripW;
                // the marquee moves ~25 px/s: it only needs a new frame when a whole pixel has passed
                if ((int)Math.Round(_tickOff) != _tickPx) Flush(DrawTicker());
            }
        }
        if (_clkActive && _pendKind != 2 && _clockBmp != null)
        {
            int seq = ReadClockSeq();
            if (seq != 0 && seq != _clockSeq)
            {
                _clockSeq = seq; _clkHasFrame = true;
                _nClock++;
                Flush(DrawClock());
            }
        }
    }

    // ---------------------------------------------------------------- is the widget visible at all?

    private void VisTick()
    {
        try
        {
            if (_pendKind != 0 && _composeOut != null && TicksToMs(Stopwatch.GetTimestamp() - _pendTick) > 2500)
            {
                ApplyPending(); // no capture settled it in time: do not leave the overlay half-switched
                BlitBase();
            }
            bool v = ComputeVisible();
            if (v != _visible)
            {
                _visible = v;
                PostToPage("{\"type\":\"visible\",\"value\":" + (v ? "true" : "false") + "}");
                Dbg("visible=" + v);
                if (v)
                {
                    MarkHot();
                    _lastFrame = null;           // repaint from scratch
                    _tickPx = int.MinValue;
                    _captureTimer.Interval = HotCaptureMs;
                }
                UpdateOverlayTimer();
            }
            if (_debug && ++_nVis % 10 == 0)
            {
                Dbg($"10s: captures={_nCap} (skipped {_nCapSkipped}, avg {(_nCap > 0 ? _capMs / _nCap : 0):0.0} ms) overlayTicks={_nTick} clockFrames={_nClock} visible={_visible} clk={_clkActive}");
                _nCap = _nCapSkipped = _nTick = _nClock = 0; _capMs = 0;
            }
        }
        catch { }
    }

    /// <summary>
    /// The widget sits on the desktop, under every window. When something else covers all of it
    /// (a maximised app, a game, the lock screen) nobody can see it, so nothing needs drawing.
    /// </summary>
    private bool ComputeVisible()
    {
        if (!IsHandleCreated) return true;
        int h = _collapsed ? CollapsedH : PageH;
        var pts = _collapsed
            ? new[] { new Point(CardW / 2, h / 2) }
            : new[] { new Point(40, 40), new Point(CardW - 40, 40), new Point(CardW / 2, h / 2),
                      new Point(40, h - 40), new Point(CardW - 40, h - 40) };
        var sb = new System.Text.StringBuilder(64);
        foreach (var p in pts)
        {
            var hit = Native.WindowFromPoint(new Native.POINT(Left + CardX + p.X, Top + CardY + p.Y));
            if (hit == IntPtr.Zero) continue;
            var root = Native.GetAncestor(hit, Native.GA_ROOT);
            if (root == IntPtr.Zero) root = hit;
            if (root == Handle) return true;
            sb.Clear();
            Native.GetClassName(root, sb, 64);
            var cls = sb.ToString();
            if (cls == "Progman" || cls == "WorkerW" || cls == "SHELLDLL_DefView") return true;
        }
        return false;
    }

    private void PasteClipboard()
    {
        string text = null;
        try { if (Clipboard.ContainsText()) text = Clipboard.GetText(); } catch { }
        if (string.IsNullOrEmpty(text)) return;
        PostToPage(JsonSerializer.Serialize(new Dictionary<string, object> { ["type"] = "clipboardText", ["text"] = text }));
    }

    private void PostToPage(string json)
    {
        if (!_ready) return;
        try { _web.CoreWebView2.PostWebMessageAsJson(json); } catch { }
    }

    private Bitmap _composeOut;
    private Bitmap _composeTmp;
    private GraphicsPath _composePath;
    private int _composeH;

    private Bitmap Compose(Bitmap src)
    {
        int h = _collapsed ? CollapsedH : PageH;
        if (_composeOut == null || _composeH != h)
        {
            _composeOut?.Dispose();
            _composeTmp?.Dispose();
            _composePath?.Dispose();
            _composeOut = new Bitmap(WinW, WinH, PixelFormat.Format32bppPArgb);
            _composeTmp = new Bitmap(CardW, h, PixelFormat.Format32bppPArgb);
            _composePath = RoundedPath(new RectangleF(CardX + 0.5f, CardY + 0.5f, CardW - 1f, h - 1f), RadiusLogical);
            _composeH = h;
        }
        using var g = Graphics.FromImage(_composeOut);
        g.SmoothingMode = SmoothingMode.AntiAlias;
        g.PixelOffsetMode = PixelOffsetMode.HighQuality;
        g.CompositingMode = CompositingMode.SourceOver;
        g.Clear(Color.Transparent);

        using (var tg = Graphics.FromImage(_composeTmp))
        {
            tg.CompositingMode = CompositingMode.SourceCopy;
            tg.DrawImage(src, new Rectangle(0, 0, CardW, h), 0, 0, src.Width, src.Height, GraphicsUnit.Pixel);
        }

        var clip = g.Clip;
        g.SetClip(_composePath, CombineMode.Replace);
        g.DrawImage(_composeTmp, CardX, CardY);
        g.Clip = clip;
        using (var pen = new Pen(Color.FromArgb(28, 29, 36, 48), 1f))
            g.DrawPath(pen, _composePath);
        return _composeOut;
    }

    private static GraphicsPath RoundedPath(RectangleF r, float rad)
    {
        var p = new GraphicsPath();
        float d = rad * 2;
        p.AddArc(r.X, r.Y, d, d, 180, 90);
        p.AddArc(r.Right - d, r.Y, d, d, 270, 90);
        p.AddArc(r.Right - d, r.Bottom - d, d, d, 0, 90);
        p.AddArc(r.X, r.Bottom - d, d, d, 90, 90);
        p.CloseFigure();
        return p;
    }

    // ---- input forwarding ----
    protected override void WndProc(ref Message m)
    {
        if (_taskbarMsg != 0 && m.Msg == _taskbarMsg) { PinToDesktop(); }
        switch (m.Msg)
        {
            case Native.WM_MOUSEMOVE:
                OnMouseMove(m);
                break;
            case Native.WM_LBUTTONDOWN:
                OnButton(m, "left", true);
                break;
            case Native.WM_LBUTTONUP:
                OnButton(m, "left", false);
                break;
            case Native.WM_RBUTTONDOWN:
                OnButton(m, "right", true);
                break;
            case Native.WM_RBUTTONUP:
                OnButton(m, "right", false);
                break;
            case Native.WM_MOUSEWHEEL:
                OnWheel(m);
                break;
            case Native.WM_MOUSELEAVE:
                _trackingLeave = false;
                _tickPaused = false;
                SendMouse("mouseMoved", -1, -1, "none", 0);
                break;
            case Native.WM_CAPTURECHANGED:
                SendMouse("mouseReleased", _lastMovePt.X, _lastMovePt.Y, "left", 1);
                break;
            case Native.WM_KEYDOWN:
                if (Native.Low32(m.WParam) == 0x56 && (Native.GetKeyState(0x11) & 0x8000) != 0) { PasteClipboard(); break; }
                SendKey("rawKeyDown", Native.Low32(m.WParam), null);
                break;
            case Native.WM_KEYUP:
                SendKey("keyUp", Native.Low32(m.WParam), null);
                break;
            case Native.WM_CHAR:
                SendChar((char)Native.Low32(m.WParam));
                break;
            case Native.WM_DPICHANGED:
            case Native.WM_DISPLAYCHANGE:
            case Native.WM_SETTINGCHANGE:
                PlaceTopRight();
                break;
            case Native.WM_SYSCOMMAND:
                if ((Native.Low32(m.WParam) & 0xFFF0) == Native.SC_MOVE) return;
                break;
        }
        base.WndProc(ref m);
    }

    private bool InCard(int x, int y)
    {
        int cx = x - CardX, cy = y - CardY;
        return cx >= 0 && cx < CardW && cy >= 0 && cy < (_collapsed ? CollapsedH : PageH);
    }

    private void OnMouseMove(Message m)
    {
        if (!_trackingLeave)
        {
            var t = new Native.TRACKMOUSEEVENT { cbSize = Marshal.SizeOf<Native.TRACKMOUSEEVENT>(), dwFlags = Native.TME_LEAVE, hwndTrack = Handle };
            Native.TrackMouseEvent(ref t);
            _trackingLeave = true;
        }
        int x = Native.Lo(m.LParam), y = Native.Hi(m.LParam);
        if (!InCard(x, y)) return;
        int cx = x - CardX, cy = y - CardY;
        _tickPaused = TickerHit(cx, cy);
        if (cx == _lastMovePt.X && cy == _lastMovePt.Y) return;
        if ((DateTime.UtcNow - _lastMove).TotalMilliseconds < 16) return;
        _lastMove = DateTime.UtcNow; _lastMovePt = new Point(cx, cy);
        SendMouse("mouseMoved", cx, cy, "none", 0);
    }

    private void OnButton(Message m, string button, bool down)
    {
        int x = Native.Lo(m.LParam), y = Native.Hi(m.LParam);
        if (down && !InCard(x, y)) return;
        int cx = x - CardX, cy = y - CardY;
        int clickCount = 1;
        if (down)
        {
            var now = DateTime.UtcNow;
            if ((now - _lastClick).TotalMilliseconds < SystemInformation.DoubleClickTime &&
                Math.Abs(cx - _lastClickPt.X) < 4 && Math.Abs(cy - _lastClickPt.Y) < 4)
                clickCount = 2;
            _lastClick = now; _lastClickPt = new Point(cx, cy);
            if (button == "left" && TickerHit(cx, cy)) { TickerClick(cx, cy); return; }
            if (!ActivatedForTyping)
            {
                SetActivatedForTyping(true);
                Activate();
                Native.SetForegroundWindow(Handle);
            }
        }
        SendMouse(down ? "mousePressed" : "mouseReleased", cx, cy, button, clickCount);
    }

    private void OnWheel(Message m)
    {
        int delta = Native.Hi(m.WParam);
        var pt = Cursor.Position;
        var client = PointToClient(pt);
        if (!InCard(client.X, client.Y)) return;
        SendWheel(client.X - CardX, client.Y - CardY, -delta);
    }

    protected override void OnDeactivate(EventArgs e)
    {
        base.OnDeactivate(e);
        if (ActivatedForTyping)
        {
            SetActivatedForTyping(false);
            PinToDesktop();
        }
    }

    protected override bool IsInputKey(Keys keyData) => true;
    protected override bool ProcessDialogKey(Keys keyData) => false;

    private void SendMouse(string type, double x, double y, string button, int clickCount)
    {
        MarkHot();
        var obj = new Dictionary<string, object>
        {
            ["type"] = type, ["x"] = x, ["y"] = y, ["button"] = button, ["clickCount"] = clickCount
        };
        Dispatch("Input.dispatchMouseEvent", obj);
    }

    private void SendWheel(double x, double y, int deltaY)
    {
        MarkHot();
        var obj = new Dictionary<string, object>
        {
            ["type"] = "mouseWheel", ["x"] = x, ["y"] = y, ["deltaX"] = 0, ["deltaY"] = deltaY
        };
        Dispatch("Input.dispatchMouseEvent", obj);
    }

    // CDP modifier bits: Alt=1, Ctrl=2, Meta=4, Shift=8. Without them the page sees a
    // plain "a" for Ctrl+A, so a focused field never selects its text.
    private static int KeyModifiers()
    {
        int mods = 0;
        if ((Native.GetKeyState(0x12) & 0x8000) != 0) mods |= 1;
        if ((Native.GetKeyState(0x11) & 0x8000) != 0) mods |= 2;
        if ((Native.GetKeyState(0x5B) & 0x8000) != 0) mods |= 4;
        if ((Native.GetKeyState(0x10) & 0x8000) != 0) mods |= 8;
        return mods;
    }

    private void SendKey(string type, int vk, string key)
    {
        MarkHot();
        var obj = new Dictionary<string, object>
        {
            ["type"] = type, ["windowsVirtualKeyCode"] = vk, ["nativeVirtualKeyCode"] = vk
        };
        int mods = KeyModifiers();
        if (mods != 0) obj["modifiers"] = mods;
        if (key != null) obj["key"] = key;
        Dispatch("Input.dispatchKeyEvent", obj);
    }

    private void SendChar(char c)
    {
        MarkHot();
        var obj = new Dictionary<string, object> { ["type"] = "char", ["text"] = c.ToString() };
        Dispatch("Input.dispatchKeyEvent", obj);
    }

    private async void Dispatch(string method, object args)
    {
        if (!_ready) return;
        var json = JsonSerializer.Serialize(args);
        await _inputQueue.WaitAsync();
        try { await _web.CoreWebView2.CallDevToolsProtocolMethodAsync(method, json); }
        catch { }
        finally { _inputQueue.Release(); }
    }

    // ---- pinning ----
    private void PinToDesktop()
    {
        if (ActivatedForTyping) return;
        var progman = Native.FindWindow("Progman", null);
        if (progman == IntPtr.Zero) return;
        Native.SetWindowLongPtr(Handle, Native.GWLP_HWNDPARENT, progman);
        Native.SetWindowPos(Handle, Native.HWND_BOTTOM, 0, 0, 0, 0,
            Native.SWP_NOMOVE | Native.SWP_NOSIZE | Native.SWP_NOACTIVATE);
    }

    private void EnsurePinned()
    {
        if (ActivatedForTyping) return;
        var progman = Native.FindWindow("Progman", null);
        if (progman == IntPtr.Zero) return;
        if (Native.GetWindow(Handle, Native.GW_OWNER) != progman || !Native.IsWindowVisible(Handle))
        {
            Native.ShowWindow(Handle, Native.SW_SHOWNOACTIVATE);
            PinToDesktop();
        }
    }

    // ---- state ----
    private void LoadState()
    {
        try
        {
            if (!File.Exists(_statePath)) return;
            using var doc = JsonDocument.Parse(File.ReadAllText(_statePath));
            var r = doc.RootElement;
            _collapsed = r.TryGetProperty("collapsed", out var ce) && ce.GetBoolean();
        }
        catch { }
    }

    private void SaveState()
    {
        try
        {
            Directory.CreateDirectory(Path.GetDirectoryName(_statePath));
            var json = JsonSerializer.Serialize(new { collapsed = _collapsed });
            File.WriteAllText(_statePath, json);
        }
        catch { }
    }

    private void ShowWidget()
    {
        Native.ShowWindow(Handle, Native.SW_SHOWNOACTIVATE);
        PinToDesktop();
    }

    private void StopPortBackend()
    {
        if (_backend != null) return;
        try
        {
            var psi = new ProcessStartInfo
            {
                FileName = "netstat",
                Arguments = "-ano -p tcp",
                CreateNoWindow = true,
                UseShellExecute = false,
                RedirectStandardOutput = true
            };
            using var p = Process.Start(psi);
            if (p == null) return;
            string output = p.StandardOutput.ReadToEnd();
            p.WaitForExit();
            foreach (var line in output.Split(new[] { '\r', '\n' }, StringSplitOptions.RemoveEmptyEntries))
            {
                if (!line.Contains("LISTENING")) continue;
                var parts = line.Split(new[] { ' ', '\t' }, StringSplitOptions.RemoveEmptyEntries);
                if (parts.Length < 2) continue;
                string localAddress = parts[1];
                if (localAddress != "127.0.0.1:" + Port && localAddress != "0.0.0.0:" + Port) continue;
                if (!int.TryParse(parts[parts.Length - 1], out var pid)) continue;
                try
                {
                    var proc = Process.GetProcessById(pid);
                    if (proc.ProcessName.StartsWith("python", StringComparison.OrdinalIgnoreCase))
                        proc.Kill(true);
                }
                catch { }
            }
        }
        catch { }
    }

    // ---- backend ----
    private async Task StartBackendAsync()
    {
        try
        {
            var r = await _http.GetAsync(BaseUrl + "/api/health");
            if (r.IsSuccessStatusCode) return;
        }
        catch { }

        string appPy = FindAppPy();
        if (appPy == null) return;
        string dir = Path.GetDirectoryName(appPy);
        var (exe, args) = FindPython();
        if (exe == null) return;

        var psi = new ProcessStartInfo
        {
            FileName = exe,
            Arguments = args + " app.py --serve",
            WorkingDirectory = dir,
            CreateNoWindow = true,
            UseShellExecute = false
        };
        var envFile = Path.Combine(dir, ".env");
        var desktopEnv = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), "Desktop", "SolGlance", ".env");
        if (!File.Exists(envFile) && File.Exists(desktopEnv))
            psi.Environment["SOLGLANCE_ENV_FILE"] = desktopEnv;
        psi.Environment["SOLGLANCE_PORT"] = Port.ToString();

        try { _backend = Process.Start(psi); } catch { return; }

        var sw = Stopwatch.StartNew();
        while (sw.Elapsed < TimeSpan.FromSeconds(10))
        {
            try
            {
                var r = await _http.GetAsync(BaseUrl + "/api/health");
                if (r.IsSuccessStatusCode) return;
            }
            catch { }
            await Task.Delay(300);
        }
    }

    private static string FindAppPy()
    {
        var candidates = new List<string>
        {
            Path.Combine(AppContext.BaseDirectory, "app.py"),
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "SolGlance", "app.py"),
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), "Desktop", "SolGlance", "app.py")
        };
        foreach (var c in candidates) if (File.Exists(c)) return c;
        return null;
    }

    private static (string, string) FindPython()
    {
        foreach (var name in new[] { "pythonw.exe", "python.exe" })
        {
            var p = FindOnPath(name);
            if (p != null) return (p, "");
        }
        var lad = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        foreach (var v in new[] { "Python313", "Python312", "Python311" })
        {
            var p = Path.Combine(lad, "Programs", "Python", v, "pythonw.exe");
            if (File.Exists(p)) return (p, "");
        }
        var py = FindOnPath("py.exe");
        if (py != null) return (py, "-3");
        return (null, null);
    }

    private static string FindOnPath(string name)
    {
        var path = Environment.GetEnvironmentVariable("PATH") ?? "";
        foreach (var dir in path.Split(';'))
        {
            if (string.IsNullOrWhiteSpace(dir)) continue;
            try
            {
                var p = Path.Combine(dir.Trim(), name);
                if (File.Exists(p)) return p;
            }
            catch { }
        }
        return null;
    }
}

internal sealed class CustomerWindow : Form
{
    public CustomerWindow(string url)
    {
        Text = "SolGlance · Request";
        FormBorderStyle = FormBorderStyle.None;
        AutoScaleMode = AutoScaleMode.None;
        StartPosition = FormStartPosition.Manual;
        ShowInTaskbar = true;
        BackColor = Color.FromArgb(7, 11, 22);
        var target = Screen.AllScreens.Length > 1 ? Screen.AllScreens[1] : Screen.PrimaryScreen;
        var area = target.WorkingArea;
        Width = Math.Min(520, area.Width - 40);
        Height = Math.Min(840, area.Height - 40);
        Location = new Point(area.X + (area.Width - Width) / 2, area.Y + (area.Height - Height) / 2);
        Web = new WebView2 { Dock = DockStyle.Fill, DefaultBackgroundColor = Color.FromArgb(255, 7, 11, 22) };
        Controls.Add(Web);
        Load += async (s, e) =>
        {
            try
            {
                // A user-data folder can back only one WebView2 environment, and the widget
                // already owns wv2. The customer window keeps its own profile next to it.
                var udf = Path.Combine(AppPaths.Root, "wv2-customer");
                var env = await CoreWebView2Environment.CreateAsync(null, udf);
                await Web.EnsureCoreWebView2Async(env);
                Web.CoreWebView2.Settings.AreDefaultContextMenusEnabled = false;
                Web.CoreWebView2.WindowCloseRequested += (s2, e2) => Close();
                Web.CoreWebView2.NavigationCompleted += async (s3, e3) => FitToPage();
                Web.CoreWebView2.Navigate(url);
            }
            catch (Exception ex)
            {
                File.AppendAllText(Path.Combine(AppPaths.Root, "host.log"), "customer init fail " + ex.GetType().Name + " " + ex.Message + Environment.NewLine);
                Close();
            }
        };
    }

    public WebView2 Web { get; }

    // Aim for a 520 CSS-pixel viewport. The device ratio can be reported late, so measure the
    // resulting innerWidth and correct once, instead of trusting the first number.
    private async void FitToPage()
    {
        try
        {
            for (var attempt = 0; attempt < 3; attempt++)
            {
                var raw = await Web.CoreWebView2.ExecuteScriptAsync("window.devicePixelRatio || 1");
                if (!double.TryParse(raw.Trim('"'), System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out var ratio) || ratio <= 0)
                    ratio = 1;
                var innerRaw = await Web.CoreWebView2.ExecuteScriptAsync("window.innerWidth || 0");
                double.TryParse(innerRaw.Trim('"'), System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out var inner);
                var area = Screen.FromControl(this).WorkingArea;
                var target = attempt == 0 || inner <= 0 ? 520 * ratio : Width * (520.0 / inner);
                var width = Math.Min((int)Math.Round(target), area.Width - 20);
                var height = Math.Min((int)Math.Round(width * 840.0 / 520.0), area.Height - 20);
                var x = area.X + (area.Width - width) / 2;
                var y = area.Y + (area.Height - height) / 2;
                Native.SetWindowPos(Handle, IntPtr.Zero, x, y, width, height, 0x0004 | 0x0010);
                await Task.Delay(180);
                var check = await Web.CoreWebView2.ExecuteScriptAsync("window.innerWidth || 0");
                double.TryParse(check.Trim('"'), System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out var now);
                if (now >= 500) return;
            }
        }
        catch
        {
            /* keep the current size */
        }
    }

    // WinForms scales form rectangles with the monitor DPI, so the physical window would not
    // match the page's CSS size. Size and centre it here, in physical pixels.
    protected override void OnShown(EventArgs e)
    {
        base.OnShown(e);
        var dpi = (int)Native.GetDpiForWindow(Handle);
        var scale = dpi > 0 ? dpi / 96.0 : 1.0;
        var area = Screen.FromControl(this).WorkingArea;
        var width = Math.Min((int)Math.Round(520 * scale), area.Width - 20);
        var height = Math.Min((int)Math.Round(840 * scale), area.Height - 20);
        var x = area.X + (area.Width - width) / 2;
        var y = area.Y + (area.Height - height) / 2;
        Native.SetWindowPos(Handle, IntPtr.Zero, x, y, width, height, 0x0004 | 0x0010);
    }
}

internal sealed class RenderForm : Form
{
    public WebView2 Web { get; }

    public RenderForm()
    {
        FormBorderStyle = FormBorderStyle.None;
        ShowInTaskbar = false;
        AutoScaleMode = AutoScaleMode.None;
        StartPosition = FormStartPosition.Manual;
        Location = new Point(-32000, -32000);
        Web = new WebView2 { Dock = DockStyle.Fill, DefaultBackgroundColor = Color.Transparent };
        Controls.Add(Web);
    }

    protected override CreateParams CreateParams
    {
        get
        {
            var cp = base.CreateParams;
            cp.ExStyle |= Native.WS_EX_TOOLWINDOW | Native.WS_EX_NOACTIVATE;
            return cp;
        }
    }

    public async Task InitAsync(bool collapsed, int pageH)
    {
        ClientSize = new Size(470, collapsed ? 40 : pageH);
        var udf = Path.Combine(AppPaths.Root, "wv2");
        Directory.CreateDirectory(udf);
        // The clock and the marquee are drawn natively, so the page only has to paint when its
        // content changes. Leaving vsync on keeps the offscreen compositor idle instead of
        // redrawing flat out; SOLGLANCE_UNTHROTTLED=1 restores the old behaviour if a capture
        // ever comes back stale.
        var flags = "--disable-features=CalculateNativeWinOcclusion --force-device-scale-factor=1 --disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows";
        if (Environment.GetEnvironmentVariable("SOLGLANCE_UNTHROTTLED") == "1")
            flags += " --disable-frame-rate-limit --disable-gpu-vsync";
        var opts = new CoreWebView2EnvironmentOptions(flags);
        var env = await CoreWebView2Environment.CreateAsync(null, udf, opts);
        await Web.EnsureCoreWebView2Async(env);
        Show();
    }
}
