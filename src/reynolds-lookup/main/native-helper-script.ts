// This helper runs inside the Windows PowerShell process already included with Windows.
// It exposes only the window, capture, cursor, and limited input operations the guarded driver needs.
export const REYNOLDS_NATIVE_HELPER_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

public sealed class WindowInfo {
  public long Handle { get; set; }
  public string Title { get; set; }
  public int X { get; set; }
  public int Y { get; set; }
  public int Width { get; set; }
  public int Height { get; set; }
  public int Dpi { get; set; }
}

public static class ReynoldsNative {
  private delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
  [StructLayout(LayoutKind.Sequential)] private struct RECT { public int Left, Top, Right, Bottom; }
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
  [StructLayout(LayoutKind.Sequential)] private struct INPUT { public uint type; public InputUnion U; }
  [StructLayout(LayoutKind.Explicit)] private struct InputUnion { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)] private struct MOUSEINPUT { public int dx, dy; public uint mouseData, dwFlags, time; public UIntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)] private struct KEYBDINPUT { public ushort wVk, wScan; public uint dwFlags, time; public UIntPtr dwExtraInfo; }

  [DllImport("user32.dll")] private static extern bool EnumWindows(EnumWindowsProc callback, IntPtr lParam);
  [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] private static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);
  [DllImport("user32.dll")] private static extern bool GetClientRect(IntPtr hWnd, out RECT rect);
  [DllImport("user32.dll")] private static extern bool ClientToScreen(IntPtr hWnd, ref POINT point);
  [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] private static extern bool BringWindowToTop(IntPtr hWnd);
  [DllImport("user32.dll")] private static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")] private static extern bool ShowWindowAsync(IntPtr hWnd, int command);
  [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr hWnd, IntPtr processId);
  [DllImport("user32.dll")] private static extern bool AttachThreadInput(uint firstThreadId, uint secondThreadId, bool attach);
  [DllImport("kernel32.dll")] private static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] private static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT point);
  [DllImport("user32.dll")] private static extern uint SendInput(uint count, INPUT[] inputs, int size);
  [DllImport("user32.dll")] private static extern uint GetDpiForWindow(IntPtr hWnd);
  [DllImport("user32.dll")] private static extern bool SetProcessDpiAwarenessContext(IntPtr value);

  private const uint INPUT_MOUSE = 0, INPUT_KEYBOARD = 1;
  private const uint MOUSEEVENTF_LEFTDOWN = 0x0002, MOUSEEVENTF_LEFTUP = 0x0004;
  private const uint KEYEVENTF_KEYUP = 0x0002, KEYEVENTF_UNICODE = 0x0004;
  private const ushort VK_CONTROL = 0x11, VK_A = 0x41, VK_F5 = 0x74;
  private const int SW_RESTORE = 9;

  static ReynoldsNative() { try { SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch { } }

  public static WindowInfo[] Windows() {
    var values = new List<WindowInfo>();
    EnumWindows((handle, ignored) => {
      if (!IsWindowVisible(handle)) return true;
      var title = new StringBuilder(1024);
      GetWindowText(handle, title, title.Capacity);
      if (title.Length == 0) return true;
      WindowInfo info = Info(handle);
      if (info != null) values.Add(info);
      return true;
    }, IntPtr.Zero);
    return values.ToArray();
  }

  public static WindowInfo Info(IntPtr handle) {
    RECT rect;
    if (!GetClientRect(handle, out rect)) return null;
    POINT origin = new POINT { X = 0, Y = 0 };
    if (!ClientToScreen(handle, ref origin)) return null;
    var title = new StringBuilder(1024);
    GetWindowText(handle, title, title.Capacity);
    uint dpi = 96;
    try { uint detected = GetDpiForWindow(handle); if (detected > 0) dpi = detected; } catch { }
    return new WindowInfo { Handle = handle.ToInt64(), Title = title.ToString(), X = origin.X, Y = origin.Y, Width = rect.Right - rect.Left, Height = rect.Bottom - rect.Top, Dpi = (int)dpi };
  }

  public static long ActiveHandle() { return GetForegroundWindow().ToInt64(); }
  public static bool Foreground(IntPtr handle) {
    if (handle == IntPtr.Zero) return false;
    if (IsIconic(handle)) ShowWindowAsync(handle, SW_RESTORE);
    IntPtr foreground = GetForegroundWindow();
    uint currentThread = GetCurrentThreadId();
    uint foregroundThread = foreground == IntPtr.Zero ? 0 : GetWindowThreadProcessId(foreground, IntPtr.Zero);
    bool attached = foregroundThread != 0 && foregroundThread != currentThread && AttachThreadInput(currentThread, foregroundThread, true);
    try {
      BringWindowToTop(handle);
      SetForegroundWindow(handle);
      return GetForegroundWindow() == handle;
    } finally {
      if (attached) AttachThreadInput(currentThread, foregroundThread, false);
    }
  }
  public static string Capture(int x, int y, int width, int height) {
    if (width <= 0 || height <= 0 || width > 20000 || height > 20000) throw new ArgumentOutOfRangeException("capture");
    using (var bitmap = new Bitmap(width, height, PixelFormat.Format32bppArgb))
    using (var graphics = Graphics.FromImage(bitmap))
    using (var stream = new MemoryStream()) {
      graphics.CopyFromScreen(x, y, 0, 0, new Size(width, height), CopyPixelOperation.SourceCopy);
      bitmap.Save(stream, ImageFormat.Png);
      return Convert.ToBase64String(stream.ToArray());
    }
  }

  private static INPUT Key(ushort key, uint flags=0, ushort scan=0) { return new INPUT { type=INPUT_KEYBOARD, U=new InputUnion { ki=new KEYBDINPUT { wVk=key, wScan=scan, dwFlags=flags } } }; }
  public static void Click(int x, int y) {
    SetCursorPos(x, y);
    var inputs = new [] {
      new INPUT { type=INPUT_MOUSE, U=new InputUnion { mi=new MOUSEINPUT { dwFlags=MOUSEEVENTF_LEFTDOWN } } },
      new INPUT { type=INPUT_MOUSE, U=new InputUnion { mi=new MOUSEINPUT { dwFlags=MOUSEEVENTF_LEFTUP } } },
    };
    if (SendInput((uint)inputs.Length, inputs, Marshal.SizeOf(typeof(INPUT))) != inputs.Length) throw new InvalidOperationException("Windows did not accept the requested click.");
  }
  public static void SelectAll() {
    var inputs = new [] { Key(VK_CONTROL), Key(VK_A), Key(VK_A, KEYEVENTF_KEYUP), Key(VK_CONTROL, KEYEVENTF_KEYUP) };
    if (SendInput((uint)inputs.Length, inputs, Marshal.SizeOf(typeof(INPUT))) != inputs.Length) throw new InvalidOperationException("Windows did not accept Ctrl+A.");
  }
  public static void TypeText(string value) {
    foreach (char valueChar in value) {
      var inputs = new [] { Key(0, KEYEVENTF_UNICODE, valueChar), Key(0, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP, valueChar) };
      if (SendInput((uint)inputs.Length, inputs, Marshal.SizeOf(typeof(INPUT))) != inputs.Length) throw new InvalidOperationException("Windows did not accept the requested text.");
      // Reynolds can process text-change events asynchronously. A small fixed
      // interval prevents later characters from overtaking its field updates.
      System.Threading.Thread.Sleep(30);
    }
  }
  public static void F5() {
    var inputs = new [] { Key(VK_F5), Key(VK_F5, KEYEVENTF_KEYUP) };
    if (SendInput((uint)inputs.Length, inputs, Marshal.SizeOf(typeof(INPUT))) != inputs.Length) throw new InvalidOperationException("Windows did not accept F5.");
  }
}
'@

function Write-Reply($id, $ok, $result, $errorMessage) {
  [Console]::Out.WriteLine((@{ id=$id; ok=$ok; result=$result; error=$errorMessage } | ConvertTo-Json -Compress -Depth 8))
  [Console]::Out.Flush()
}

function Get-AutomationElements($handle) {
  try {
    Add-Type -AssemblyName UIAutomationClient -ErrorAction Stop
    Add-Type -AssemblyName UIAutomationTypes -ErrorAction Stop
    $root = [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]([Int64]$handle))
    if ($null -eq $root) { return @() }
    $items = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
    $values = New-Object System.Collections.Generic.List[object]
    $maximum = [Math]::Min($items.Count, 2500)
    for ($index = 0; $index -lt $maximum; $index++) {
      try {
        $item = $items.Item($index)
        $bounds = $item.Current.BoundingRectangle
        if ($bounds.IsEmpty -or [double]::IsNaN($bounds.X) -or [double]::IsInfinity($bounds.X)) { continue }
        $values.Add(@{
          name = [string]$item.Current.Name
          automationId = [string]$item.Current.AutomationId
          controlType = [string]$item.Current.ControlType.ProgrammaticName
          className = [string]$item.Current.ClassName
          enabled = [bool]$item.Current.IsEnabled
          keyboardFocusable = [bool]$item.Current.IsKeyboardFocusable
          x = [int][Math]::Round($bounds.X)
          y = [int][Math]::Round($bounds.Y)
          width = [int][Math]::Round($bounds.Width)
          height = [int][Math]::Round($bounds.Height)
        })
      } catch { continue }
    }
    return @($values)
  } catch {
    # Some remote/canvas Reynolds surfaces do not expose UI Automation. The main
    # process then falls back to conservative local visual-anchor discovery.
    return @()
  }
}

function Get-AutomationValueAt($x, $y) {
  try {
    Add-Type -AssemblyName UIAutomationClient -ErrorAction Stop
    Add-Type -AssemblyName UIAutomationTypes -ErrorAction Stop
    $point = New-Object System.Windows.Point([double]$x, [double]$y)
    $item = [System.Windows.Automation.AutomationElement]::FromPoint($point)
    for ($depth = 0; $depth -lt 6 -and $null -ne $item; $depth++) {
      try {
        $candidate = $item.GetCurrentPropertyValue([System.Windows.Automation.ValuePattern]::ValueProperty, $true)
        if ($candidate -ne [System.Windows.Automation.AutomationElement]::NotSupported) {
          return @{ value = [string]$candidate; supported = $true }
        }
      } catch { }
      $item = [System.Windows.Automation.TreeWalker]::RawViewWalker.GetParent($item)
    }
  } catch { }
  # Remote/canvas Reynolds clients may not publish a ValuePattern. The main
  # process keeps exact OCR verification as the safe fallback in that case.
  return @{ value = $null; supported = $false }
}

while (($line = [Console]::In.ReadLine()) -ne $null) {
  if ([string]::IsNullOrWhiteSpace($line)) { continue }
  try {
    $request = $line | ConvertFrom-Json
    $result = switch ($request.command) {
      'windows' { @( [ReynoldsNative]::Windows() ) }
      'window' { [ReynoldsNative]::Info([IntPtr]([Int64]$request.handle)) }
      'active' { @{ handle = [ReynoldsNative]::ActiveHandle() } }
      'foreground' { @{ changed = [ReynoldsNative]::Foreground([IntPtr]([Int64]$request.handle)) } }
      'cursor' { $point = New-Object ReynoldsNative+POINT; [void][ReynoldsNative]::GetCursorPos([ref]$point); @{ x=$point.X; y=$point.Y } }
      'capture' { @{ png = [ReynoldsNative]::Capture([int]$request.x, [int]$request.y, [int]$request.width, [int]$request.height) } }
      'automation' { @( Get-AutomationElements ([Int64]$request.handle) ) }
      'automationValue' { Get-AutomationValueAt ([int]$request.x) ([int]$request.y) }
      'click' { [ReynoldsNative]::Click([int]$request.x, [int]$request.y); @{ sent=$true } }
      'selectAll' { [ReynoldsNative]::SelectAll(); @{ sent=$true } }
      'typeText' { [ReynoldsNative]::TypeText([string]$request.text); @{ sent=$true } }
      'f5' { [ReynoldsNative]::F5(); @{ sent=$true } }
      'shutdown' { @{ stopped=$true } }
      default { throw "Unsupported native helper command." }
    }
    Write-Reply $request.id $true $result $null
    if ($request.command -eq 'shutdown') { break }
  } catch { Write-Reply $request.id $false $null $_.Exception.Message }
}
`;
