namespace MAERSLauncher
{
    using System;
    using System.Runtime.InteropServices;
    using System.Threading;

    // Edge/Chrome app 窗口会从网页小图标生成窗口图标。直接载入匹配 DPI 的 ICO 原始帧，
    // 并在浏览器刷新 favicon 或窗口切换显示器后重新应用。
    internal sealed class DesktopWindowIcon : IDisposable
    {
        private const uint WM_GETICON = 0x007F;
        private const uint WM_SETICON = 0x0080;
        private const uint IMAGE_ICON = 1;
        private const uint LR_LOADFROMFILE = 0x0010;
        private const uint SMTO_ABORTIFHUNG = 0x0002;
        private const int ICON_SMALL = 0;
        private const int ICON_BIG = 1;
        private const int SM_CXICON = 11;
        private const int SM_CYICON = 12;
        private const int SM_CXSMICON = 49;
        private const int SM_CYSMICON = 50;

        private struct IconSlot
        {
            public IntPtr Handle;
            public int Width;
            public int Height;
        }

        private readonly IntPtr window;
        private readonly uint processId;
        private readonly string iconPath;
        private readonly Mutex monitorMutex;
        private IconSlot smallIcon;
        private IconSlot largeIcon;

        internal bool OwnsMonitor { get; private set; }

        [DllImport("user32.dll")]
        private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);

        [DllImport("user32.dll")]
        private static extern uint GetDpiForWindow(IntPtr hWnd);

        [DllImport("user32.dll")]
        private static extern int GetSystemMetricsForDpi(int index, uint dpi);

        [DllImport("user32.dll")]
        private static extern int GetSystemMetrics(int index);

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        private static extern IntPtr LoadImage(IntPtr instance, string name, uint type, int width, int height, uint flags);

        [DllImport("user32.dll")]
        private static extern bool DestroyIcon(IntPtr icon);

        [DllImport("user32.dll")]
        private static extern IntPtr SendMessageTimeout(IntPtr hWnd, uint message, IntPtr wParam, IntPtr lParam,
            uint flags, uint timeout, out IntPtr result);

        internal DesktopWindowIcon(IntPtr window, string iconPath)
        {
            this.window = window;
            this.iconPath = iconPath;
            GetWindowThreadProcessId(window, out processId);

            // 重复双击启动器时，让同一个进程继续维护当前窗口的图标。
            monitorMutex = new Mutex(false, @"Local\MAERS.QLS.WindowIcon." + processId + "." + window.ToInt64());
            try { OwnsMonitor = monitorMutex.WaitOne(0); }
            catch (AbandonedMutexException) { OwnsMonitor = true; }
        }

        internal bool IsAlive
        {
            get
            {
                uint currentProcess;
                return GetWindowThreadProcessId(window, out currentProcess) != 0 && currentProcess == processId;
            }
        }

        internal void Refresh()
        {
            if (!OwnsMonitor || string.IsNullOrEmpty(iconPath)) return;

            uint dpi = 0;
            try { dpi = GetDpiForWindow(window); }
            catch (EntryPointNotFoundException) { }

            RefreshIcon(ref smallIcon, ICON_SMALL, GetMetric(SM_CXSMICON, dpi), GetMetric(SM_CYSMICON, dpi), dpi);
            RefreshIcon(ref largeIcon, ICON_BIG, GetMetric(SM_CXICON, dpi), GetMetric(SM_CYICON, dpi), dpi);
        }

        private static int GetMetric(int index, uint dpi)
        {
            if (dpi > 0)
            {
                try { return GetSystemMetricsForDpi(index, dpi); }
                catch (EntryPointNotFoundException) { }
            }
            return GetSystemMetrics(index);
        }

        private void RefreshIcon(ref IconSlot slot, int kind, int width, int height, uint dpi)
        {
            IntPtr current;
            if (slot.Handle != IntPtr.Zero && slot.Width == width && slot.Height == height)
            {
                if (SendIconMessage(WM_GETICON, kind, (IntPtr)dpi, out current) && current != slot.Handle)
                    SendIconMessage(WM_SETICON, kind, slot.Handle, out current);
                return;
            }

            IntPtr replacement = LoadImage(IntPtr.Zero, iconPath, IMAGE_ICON, width, height, LR_LOADFROMFILE);
            if (replacement == IntPtr.Zero) return;
            if (!SendIconMessage(WM_SETICON, kind, replacement, out current))
            {
                DestroyIcon(replacement);
                return;
            }

            if (slot.Handle != IntPtr.Zero) DestroyIcon(slot.Handle);
            slot.Handle = replacement;
            slot.Width = width;
            slot.Height = height;
        }

        private bool SendIconMessage(uint message, int kind, IntPtr value, out IntPtr result)
        {
            return SendMessageTimeout(window, message, (IntPtr)kind, value, SMTO_ABORTIFHUNG, 250, out result) != IntPtr.Zero;
        }

        public void Dispose()
        {
            // 仅释放自行载入的 HICON。正常退出时对应窗口已经销毁。
            if (smallIcon.Handle != IntPtr.Zero) DestroyIcon(smallIcon.Handle);
            if (largeIcon.Handle != IntPtr.Zero) DestroyIcon(largeIcon.Handle);
            if (OwnsMonitor) monitorMutex.ReleaseMutex();
            monitorMutex.Dispose();
        }
    }
}
