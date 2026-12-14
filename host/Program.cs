using System;
using System.Windows.Forms;

namespace SolGlanceHost;

internal static class Program
{
    [STAThread]
    private static void Main()
    {
        try { Native.SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch { }
        try { Native.timeBeginPeriod(1); } catch { }
        Application.SetHighDpiMode(HighDpiMode.PerMonitorV2);
        ApplicationConfiguration.Initialize();
        Application.Run(new WidgetForm());
    }
}
