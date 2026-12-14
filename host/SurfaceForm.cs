using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using System.Windows.Forms;

namespace SolGlanceHost;

internal class SurfaceForm : Form
{
    public const float CardAlpha = 1f;
    private IntPtr _dib, _memDc, _old, _bits;
    private int _dibW, _dibH;
    // A GDI+ bitmap/graphics that draw straight into the DIB section's memory, so an overlay
    // frame (ticker, clock) is drawn in place and only the dirty rectangle is handed to DWM.
    private Bitmap _surf;
    private Graphics _sg;
    private bool _everFlushed;
    private bool _dirtyOk = true;
    private bool _activatedForTyping;

    public SurfaceForm()
    {
        FormBorderStyle = FormBorderStyle.None;
        ShowInTaskbar = false;
        AutoScaleMode = AutoScaleMode.None;
        StartPosition = FormStartPosition.Manual;
        DoubleBuffered = false;
        SetStyle(ControlStyles.Opaque, true);
    }

    protected override bool ShowWithoutActivation => true;
    protected override CreateParams CreateParams
    {
        get
        {
            var cp = base.CreateParams;
            cp.ExStyle |= Native.WS_EX_LAYERED | Native.WS_EX_TOOLWINDOW | Native.WS_EX_NOACTIVATE;
            return cp;
        }
    }

    protected override void OnPaint(PaintEventArgs e) { /* never */ }

    /// <summary>Graphics bound to the on-screen surface. Call EnsureSurface first.</summary>
    protected Graphics SurfaceGraphics => _sg;

    protected void EnsureSurface(int w, int h)
    {
        if (_dib != IntPtr.Zero && _dibW == w && _dibH == h && _sg != null) return;
        FreeDib();
        var bmi = new Native.BITMAPINFOHEADER
        {
            biSize = Marshal.SizeOf<Native.BITMAPINFOHEADER>(),
            biWidth = w, biHeight = -h, biPlanes = 1, biBitCount = 32,
            biCompression = 0
        };
        IntPtr screen = Native.GetDC(IntPtr.Zero);
        _memDc = Native.CreateCompatibleDC(screen);
        _dib = Native.CreateDIBSection(screen, ref bmi, 0, out _bits, IntPtr.Zero, 0);
        Native.ReleaseDC(IntPtr.Zero, screen);
        _old = Native.SelectObject(_memDc, _dib);
        _dibW = w; _dibH = h;
        _surf = new Bitmap(w, h, w * 4, PixelFormat.Format32bppPArgb, _bits);
        _sg = Graphics.FromImage(_surf);
        _sg.InterpolationMode = InterpolationMode.NearestNeighbor;
        _sg.PixelOffsetMode = PixelOffsetMode.Half;
        _sg.SmoothingMode = SmoothingMode.None;
        _everFlushed = false;
    }

    /// <summary>Replace the whole surface with a bitmap of the same size and show it.</summary>
    public void Present(Bitmap bmp)
    {
        EnsureSurface(bmp.Width, bmp.Height);
        CopyToSurface(bmp);
        Flush(null);
    }

    protected void CopyToSurface(Bitmap bmp)
    {
        var g = _sg;
        var mode = g.CompositingMode;
        g.CompositingMode = CompositingMode.SourceCopy;
        var r = new Rectangle(0, 0, bmp.Width, bmp.Height);
        g.DrawImage(bmp, r, 0, 0, bmp.Width, bmp.Height, GraphicsUnit.Pixel);
        g.CompositingMode = mode;
    }

    /// <summary>
    /// Push the surface to the screen. With a rectangle, only that part is reported dirty
    /// (UpdateLayeredWindowIndirect); the first call, or a failure, falls back to a full update.
    /// </summary>
    protected unsafe void Flush(Rectangle? dirty)
    {
        if (_dib == IntPtr.Zero) return;
        if (_sg != null) _sg.Flush(FlushIntention.Sync);
        var blend = new Native.BLENDFUNCTION
        {
            BlendOp = Native.AC_SRC_OVER, BlendFlags = 0,
            SourceConstantAlpha = 255, AlphaFormat = Native.AC_SRC_ALPHA
        };
        if (dirty.HasValue && _dirtyOk && _everFlushed)
        {
            var r = Rectangle.Intersect(dirty.Value, new Rectangle(0, 0, _dibW, _dibH));
            if (r.Width <= 0 || r.Height <= 0) return;
            var src = new Native.POINT(0, 0);
            var dirtySize = new Native.SIZE(_dibW, _dibH);
            var rc = new Native.RECT { left = r.Left, top = r.Top, right = r.Right, bottom = r.Bottom };
            var info = new Native.UPDATELAYEREDWINDOWINFO
            {
                cbSize = (uint)sizeof(Native.UPDATELAYEREDWINDOWINFO),
                hdcDst = IntPtr.Zero,
                pptDst = null,          // keep the window where it is
                psize = &dirtySize,     // explicit size, like another desktop widget
                hdcSrc = _memDc,
                pptSrc = &src,
                crKey = 0,
                pblend = &blend,
                dwFlags = (uint)Native.ULW_ALPHA,
                prcDirty = &rc
            };
            if (Native.UpdateLayeredWindowIndirect(Handle, &info)) return;
            _dirtyOk = false; // not supported here: use full updates from now on
        }

        var dstPt = new Native.POINT(Left, Top);
        var size = new Native.SIZE(_dibW, _dibH);
        var srcPt = new Native.POINT(0, 0);
        IntPtr screenDc = Native.GetDC(IntPtr.Zero);
        Native.UpdateLayeredWindow(Handle, screenDc, ref dstPt, ref size, _memDc, ref srcPt, 0, ref blend, Native.ULW_ALPHA);
        Native.ReleaseDC(IntPtr.Zero, screenDc);
        _everFlushed = true;
    }

    private void FreeDib()
    {
        _sg?.Dispose(); _sg = null;
        _surf?.Dispose(); _surf = null;
        if (_memDc != IntPtr.Zero && _old != IntPtr.Zero) Native.SelectObject(_memDc, _old);
        if (_dib != IntPtr.Zero) Native.DeleteObject(_dib);
        if (_memDc != IntPtr.Zero) Native.DeleteDC(_memDc);
        _dib = _memDc = _old = _bits = IntPtr.Zero;
        _dibW = _dibH = 0;
    }

    protected override void Dispose(bool disposing)
    {
        FreeDib();
        base.Dispose(disposing);
    }

    public void SetActivatedForTyping(bool on)
    {
        if (_activatedForTyping == on) return;
        _activatedForTyping = on;
        var ex = Native.GetWindowLongPtr(Handle, Native.GWL_EXSTYLE).ToInt64();
        if (on) ex &= ~(long)Native.WS_EX_NOACTIVATE;
        else ex |= Native.WS_EX_NOACTIVATE;
        Native.SetWindowLongPtr(Handle, Native.GWL_EXSTYLE, new IntPtr(ex));
    }

    public bool ActivatedForTyping => _activatedForTyping;
}
