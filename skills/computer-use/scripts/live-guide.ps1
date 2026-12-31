# Neko Live Click-Through Guide Canvas + Flying Agent Cursor + Global Input Monitor.
# - Separate HWND from live-hud.ps1: 100% click-through (WS_EX_LAYERED|TRANSPARENT|TOOLWINDOW|NOACTIVATE).
# - Per-Monitor V2 DPI aware, VirtualScreen multi-monitor safe (including negative origins).
# - Excluded from desktop screen capture via SetWindowDisplayAffinity(WDA_EXCLUDEFROMCAPTURE = 0x11).
# - Ultra-thin WH_KEYBOARD_LL (Double-Esc excluding auto-repeat in ALL modes) + WH_MOUSE_LL (takeover in Drive).
# - Pure JSON-lines stdin/stdout IPC; exits automatically on stdin EOF (zero orphan processes).
# - Pure ASCII source; Vietnamese UI labels are loaded from live-guide.i18n.txt (UTF-8).
param([string]$sessionId = "live")

$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)

Add-Type -ReferencedAssemblies System.Windows.Forms,System.Drawing -TypeDefinition @"
using System;
using System.Collections.Concurrent;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

public class NekoLiveGuideForm : Form {
  [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr value);
  [DllImport("user32.dll")] public static extern bool SetWindowDisplayAffinity(IntPtr hwnd, uint affinity);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  public const uint WDA_EXCLUDEFROMCAPTURE = 0x00000011;
  public static readonly IntPtr HWND_TOPMOST = new IntPtr(-1);
  public const uint SWP_NOACTIVATE = 0x0010;
  public const uint SWP_NOMOVE = 0x0002;
  public const uint SWP_NOSIZE = 0x0001;
  public const int SW_SHOWNOACTIVATE = 4;

  public NekoLiveGuideForm() {
    this.SetStyle(ControlStyles.OptimizedDoubleBuffer | ControlStyles.AllPaintingInWmPaint | ControlStyles.UserPaint, true);
    this.UpdateStyles();
  }

  protected override void OnPaintBackground(PaintEventArgs e) {}

  protected override CreateParams CreateParams {
    get {
      CreateParams cp = base.CreateParams;
      // WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE
      cp.ExStyle |= 0x00080000 | 0x00000020 | 0x00000080 | 0x08000000;
      return cp;
    }
  }

  protected override bool ShowWithoutActivation { get { return true; } }

  public void ApplyCaptureExclusion() {
    try { SetWindowDisplayAffinity(this.Handle, WDA_EXCLUDEFROMCAPTURE); } catch {}
    try { ShowWindow(this.Handle, SW_SHOWNOACTIVATE); } catch {}
    try { SetWindowPos(this.Handle, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE); } catch {}
  }
}

public static class NekoLiveInputMonitor {
  public delegate IntPtr HookProc(int nCode, IntPtr wParam, IntPtr lParam);
  [DllImport("user32.dll")] static extern IntPtr SetWindowsHookEx(int idHook, HookProc lpfn, IntPtr hMod, uint dwThreadId);
  [DllImport("user32.dll")] static extern bool UnhookWindowsHookEx(IntPtr hhk);
  [DllImport("user32.dll")] static extern IntPtr CallNextHookEx(IntPtr hhk, int nCode, IntPtr wParam, IntPtr lParam);
  [DllImport("kernel32.dll")] static extern IntPtr GetModuleHandle(string lpModuleName);

  [StructLayout(LayoutKind.Sequential)]
  public struct MSLLHOOKSTRUCT {
    public int x; public int y; public uint mouseData; public uint flags; public uint time; public UIntPtr extra;
  }

  [StructLayout(LayoutKind.Sequential)]
  public struct KBDLLHOOKSTRUCT {
    public uint vkCode; public uint scanCode; public uint flags; public uint time; public UIntPtr extra;
  }

  public const uint NEKO_EVENT_TAG = 0x4E454B4Fu;
  static readonly UIntPtr NEKO_EXTRA = new UIntPtr(NEKO_EVENT_TAG);

  static IntPtr _mouseHook = IntPtr.Zero;
  static IntPtr _keyHook = IntPtr.Zero;
  static HookProc _mouseCb;
  static HookProc _keyCb;
  static bool _escHeld = false;
  static long _lastEscPressMs = 0;
  static int _anchorX = int.MinValue;
  static int _anchorY = int.MinValue;

  public static volatile bool DriveArmed = false;
  public static int DoubleEscTriggered = 0;
  public static int TakeoverTriggered = 0;

  public static void ArmDrive(bool armed) {
    DriveArmed = armed;
    _anchorX = int.MinValue;
    _anchorY = int.MinValue;
    Interlocked.Exchange(ref TakeoverTriggered, 0);
  }

  static IntPtr MouseCallback(int nCode, IntPtr wParam, IntPtr lParam) {
    if (nCode >= 0 && DriveArmed) {
      MSLLHOOKSTRUCT info = (MSLLHOOKSTRUCT)Marshal.PtrToStructure(lParam, typeof(MSLLHOOKSTRUCT));
      bool isNeko = info.extra == NEKO_EXTRA;
      if (!isNeko) {
        int msg = wParam.ToInt32();
        if (msg == 0x0201 || msg == 0x0204 || msg == 0x020A) { // LBUTTONDOWN, RBUTTONDOWN, WHEEL
          Interlocked.Exchange(ref TakeoverTriggered, 1);
        } else if (msg == 0x0200) { // MOUSEMOVE beyond crisp 24px threshold
          if (_anchorX == int.MinValue) { _anchorX = info.x; _anchorY = info.y; }
          else {
            int dx = info.x - _anchorX;
            int dy = info.y - _anchorY;
            if ((dx * dx + dy * dy) > (24 * 24)) {
              Interlocked.Exchange(ref TakeoverTriggered, 1);
            }
          }
        }
      }
    }
    return CallNextHookEx(_mouseHook, nCode, wParam, lParam);
  }

  static IntPtr KeyCallback(int nCode, IntPtr wParam, IntPtr lParam) {
    if (nCode >= 0) {
      int msg = wParam.ToInt32();
      KBDLLHOOKSTRUCT info = (KBDLLHOOKSTRUCT)Marshal.PtrToStructure(lParam, typeof(KBDLLHOOKSTRUCT));
      bool isNeko = info.extra == NEKO_EXTRA;
      if (!isNeko && info.vkCode == 0x1B) { // VK_ESCAPE
        if (msg == 0x0100 || msg == 0x0104) { // KEYDOWN / SYSKEYDOWN
          if (!_escHeld) {
            _escHeld = true;
            long now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            if (_lastEscPressMs > 0 && (now - _lastEscPressMs) <= 1000) {
              Interlocked.Exchange(ref DoubleEscTriggered, 1);
              _lastEscPressMs = 0;
            } else {
              _lastEscPressMs = now;
            }
          }
        } else if (msg == 0x0101 || msg == 0x0105) { // KEYUP / SYSKEYUP
          _escHeld = false;
        }
      }
    }
    return CallNextHookEx(_keyHook, nCode, wParam, lParam);
  }

  public static void Install() {
    IntPtr mod = GetModuleHandle(null);
    _mouseCb = MouseCallback;
    _keyCb = KeyCallback;
    _mouseHook = SetWindowsHookEx(14, _mouseCb, mod, 0);
    _keyHook = SetWindowsHookEx(13, _keyCb, mod, 0);
  }

  public static void Remove() {
    if (_mouseHook != IntPtr.Zero) { UnhookWindowsHookEx(_mouseHook); _mouseHook = IntPtr.Zero; }
    if (_keyHook != IntPtr.Zero) { UnhookWindowsHookEx(_keyHook); _keyHook = IntPtr.Zero; }
  }
}

public static class NekoGuideStdinPump {
  public static readonly ConcurrentQueue<string> Queue = new ConcurrentQueue<string>();
  public static volatile bool Eof = false;

  public static void Start() {
    Thread t = new Thread(() => {
      try {
        string line;
        while ((line = Console.In.ReadLine()) != null) {
          if (line.Length > 0 && line.Length <= 65536) Queue.Enqueue(line);
        }
      } catch {}
      Eof = true;
    });
    t.IsBackground = true;
    t.Start();
  }
}
"@

try { [void][NekoLiveGuideForm]::SetProcessDpiAwarenessContext([IntPtr](-4)) } catch {}

function Emit-Event([hashtable]$payload) {
  $payload["sessionId"] = $sessionId
  $script:outSeq++
  $payload["seq"] = $script:outSeq
  try {
    [Console]::Out.WriteLine(($payload | ConvertTo-Json -Compress -Depth 4))
    [Console]::Out.Flush()
  } catch {}
}

$script:outSeq = 0
$script:S = @{
  active_window = "Neko watching:"
  private_window = "Pinned app:"
  drive_badge = "Neko driving - Esc x2 to stop"
  guide_badge = "Neko guiding"
  paused_badge = "Paused - you are in control"
  cursor_label = "Neko"
}
$i18nPath = Join-Path $PSScriptRoot 'live-guide.i18n.txt'
if (Test-Path $i18nPath) {
  try {
    foreach ($ln in (Get-Content $i18nPath -Encoding UTF8)) {
      if ($ln -notmatch '^\s*#' -and $ln -match '^\s*([a-z_]+)\s*=(.*)$') {
        $script:S[$matches[1]] = $matches[2].TrimEnd("`r", "`n")
      }
    }
  } catch {}
}

$vs = [System.Windows.Forms.SystemInformation]::VirtualScreen
$script:originX = [int]$vs.Left
$script:originY = [int]$vs.Top

$keyColor = [System.Drawing.Color]::FromArgb(255, 1, 2, 3)
$cyan = [System.Drawing.Color]::FromArgb(255, 56, 189, 248)
$emerald = [System.Drawing.Color]::FromArgb(255, 52, 211, 153)
$amber = [System.Drawing.Color]::FromArgb(255, 251, 191, 36)
$rose = [System.Drawing.Color]::FromArgb(255, 251, 113, 133)
$glassBg = [System.Drawing.Color]::FromArgb(238, 15, 23, 42)

$form = New-Object NekoLiveGuideForm
$form.FormBorderStyle = 'None'
$form.TopMost = $true
$form.ShowInTaskbar = $false
$form.StartPosition = 'Manual'
$form.Bounds = $vs
$form.BackColor = $keyColor
$form.TransparencyKey = $keyColor

$script:annotations = New-Object 'System.Collections.Generic.List[object]'
$script:winRect = $null
$script:winTitle = ""
$script:privateScope = $false
$script:driveActive = $false
$script:paused = $false
$script:cursorVisible = $false
$script:cx = [double]($vs.Width / 2)
$script:cy = [double]($vs.Height / 2)
$script:sx = $script:cx; $script:sy = $script:cy
$script:cpx = $script:cx; $script:cpy = $script:cy
$script:tx = $script:cx; $script:ty = $script:cy
$script:flying = $false; $script:ft = 1.0; $script:cursorScale = 1.0
$script:cursorLabel = $script:S.cursor_label
$script:cursorLastAt = [DateTime]::UtcNow.AddSeconds(-30)
$script:pulseT = 2.0; $script:pulseX = 0.0; $script:pulseY = 0.0

$script:fontTitle = New-Object System.Drawing.Font("Segoe UI", 10.5, [System.Drawing.FontStyle]::Bold)
$script:fontBadge = New-Object System.Drawing.Font("Segoe UI", 9.5, [System.Drawing.FontStyle]::Bold)
$script:fontStep = New-Object System.Drawing.Font("Segoe UI", 9, [System.Drawing.FontStyle]::Bold)

function New-RoundPath([single]$x, [single]$y, [single]$w, [single]$h, [single]$r) {
  $rad = [Math]::Min($r, [Math]::Min($w / 2.0, $h / 2.0))
  $d = [Math]::Max(2.0, $rad * 2.0)
  $p = New-Object System.Drawing.Drawing2D.GraphicsPath
  $p.AddArc($x, $y, $d, $d, 180, 90)
  $p.AddArc($x + $w - $d, $y, $d, $d, 270, 90)
  $p.AddArc($x + $w - $d, $y + $h - $d, $d, $d, 0, 90)
  $p.AddArc($x, $y + $h - $d, $d, $d, 90, 90)
  $p.CloseFigure()
  return $p
}

function New-CursorPath([double]$ax, [double]$ay, [double]$sc) {
  $rad = [Math]::PI * -38.0 / 180.0
  $ca = [Math]::Cos($rad); $sa = [Math]::Sin($rad)
  $base = @(@(0.0, 0.0), @(-8.0, 23.0), @(0.0, 15.0), @(8.0, 23.0))
  $pts = New-Object 'System.Collections.Generic.List[System.Drawing.PointF]'
  foreach ($pt in $base) {
    $px = $pt[0] * $sc; $py = $pt[1] * $sc
    $rx = $px * $ca - $py * $sa; $ry = $px * $sa + $py * $ca
    $pts.Add((New-Object System.Drawing.PointF([single]($ax + $rx), [single]($ay + $ry))))
  }
  $gp = New-Object System.Drawing.Drawing2D.GraphicsPath
  $gp.AddPolygon($pts.ToArray())
  return $gp
}

$form.Add_Paint({
  param($sender, $e)
  $g = $e.Graphics
  $g.Clear($keyColor)
  $g.SmoothingMode = 'AntiAlias'
  $g.TextRenderingHint = 'ClearTypeGridFit'
  $now = [DateTime]::UtcNow

  # 1. Active target window frame
  if ($script:winRect) {
    $r = $script:winRect
    $lx = [Math]::Max(3, [int]($r.x - $script:originX))
    $ly = [Math]::Max(3, [int]($r.y - $script:originY))
    $lw = [Math]::Min($form.Width - $lx - 3, [int]$r.width)
    $lh = [Math]::Min($form.Height - $ly - 3, [int]$r.height)
    if ($lw -gt 40 -and $lh -gt 40) {
      $frameCol = if ($script:paused) { $rose } elseif ($script:driveActive) { $cyan } else { $emerald }
      $fp = New-RoundPath $lx $ly $lw $lh 12
      $glowPen = New-Object System.Drawing.Pen ([System.Drawing.Color]::FromArgb(46, $frameCol.R, $frameCol.G, $frameCol.B)), 7
      $corePen = New-Object System.Drawing.Pen ([System.Drawing.Color]::FromArgb(215, $frameCol.R, $frameCol.G, $frameCol.B)), 2.5
      $g.DrawPath($glowPen, $fp)
      $g.DrawPath($corePen, $fp)
      $glowPen.Dispose(); $corePen.Dispose(); $fp.Dispose()

      if ($script:winTitle) {
        $prefix = if ($script:privateScope) { $script:S.private_window } else { $script:S.active_window }
        $badge = if ($script:paused) { $script:S.paused_badge } else { ($prefix + " " + $script:winTitle) }
        if ($badge.Length -gt 72) { $badge = $badge.Substring(0, 71) + "..." }
        $sz = $g.MeasureString($badge, $script:fontBadge)
        $bx = [single]([Math]::Min($lx + 10, [Math]::Max(8, $form.Width - $sz.Width - 36)))
        $by = [single]([Math]::Max(8, $ly + 8))
        $bp = New-RoundPath $bx $by ($sz.Width + 24) ($sz.Height + 10) 8
        $bgBr = New-Object System.Drawing.SolidBrush $glassBg
        $txBr = New-Object System.Drawing.SolidBrush $frameCol
        $g.FillPath($bgBr, $bp)
        $g.FillEllipse($txBr, $bx + 9, $by + ($sz.Height / 2) + 1, 7, 7)
        $g.DrawString($badge, $script:fontBadge, $txBr, $bx + 20, $by + 5)
        $bgBr.Dispose(); $txBr.Dispose(); $bp.Dispose()
      }
    }
  }

  # 2. Guide highlight boxes & directional arrows (auto-fade after 18s)
  for ($i = $script:annotations.Count - 1; $i -ge 0; $i--) {
    $a = $script:annotations[$i]
    $ageSec = ($now - $a.createdAt).TotalSeconds
    if ($ageSec -gt 18.0) { $script:annotations.RemoveAt($i); continue }
    $fade = if ($ageSec -gt 15.0) { [Math]::Max(0.0, (18.0 - $ageSec) / 3.0) } else { 1.0 }
    $alphaCore = [int](235 * $fade)
    $alphaGlow = [int](65 * $fade)
    $alphaFill = [int](28 * $fade)
    $accent = if ($a.kind -eq 'arrow') { $amber } else { $cyan }

    if ($a.kind -eq 'highlight') {
      $hx = [single]($a.x - $script:originX)
      $hy = [single]($a.y - $script:originY)
      $hw = [single]([Math]::Max(12, $a.width))
      $hh = [single]([Math]::Max(12, $a.height))
      $hp = New-RoundPath $hx $hy $hw $hh 8
      $fillBr = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb($alphaFill, $accent.R, $accent.G, $accent.B))
      $glowPen = New-Object System.Drawing.Pen ([System.Drawing.Color]::FromArgb($alphaGlow, $accent.R, $accent.G, $accent.B)), 8
      $corePen = New-Object System.Drawing.Pen ([System.Drawing.Color]::FromArgb($alphaCore, $accent.R, $accent.G, $accent.B)), 2.5
      $g.FillPath($fillBr, $hp)
      $g.DrawPath($glowPen, $hp)
      $g.DrawPath($corePen, $hp)
      $fillBr.Dispose(); $glowPen.Dispose(); $corePen.Dispose(); $hp.Dispose()

      if ($a.stepNumber -gt 0) {
        $badgeBr = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb($alphaCore, $accent.R, $accent.G, $accent.B))
        $darkBr = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb($alphaCore, 7, 17, 25))
        $g.FillEllipse($badgeBr, [single]($hx - 10), [single]($hy - 10), 22, 22)
        $g.DrawString([string]$a.stepNumber, $script:fontStep, $darkBr, [single]($hx - 4), [single]($hy - 7))
        $badgeBr.Dispose(); $darkBr.Dispose()
      }
      if ($a.label) {
        $lsz = $g.MeasureString($a.label, $script:fontTitle)
        $lx = [single]([Math]::Max(8, [Math]::Min($hx, $form.Width - $lsz.Width - 24)))
        $ly = [single](if ($hy -gt $lsz.Height + 18) { $hy - $lsz.Height - 14 } else { $hy + $hh + 8 })
        $lp = New-RoundPath $lx $ly ($lsz.Width + 18) ($lsz.Height + 8) 7
        $bgBr = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb([int](236 * $fade), 15, 23, 42))
        $brPen = New-Object System.Drawing.Pen ([System.Drawing.Color]::FromArgb($alphaCore, $accent.R, $accent.G, $accent.B)), 1.4
        $txBr = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb($alphaCore, 241, 245, 249))
        $g.FillPath($bgBr, $lp)
        $g.DrawPath($brPen, $lp)
        $g.DrawString($a.label, $script:fontTitle, $txBr, $lx + 9, $ly + 4)
        $bgBr.Dispose(); $brPen.Dispose(); $txBr.Dispose(); $lp.Dispose()
      }
    } elseif ($a.kind -eq 'arrow') {
      $x1 = [single]($a.x1 - $script:originX); $y1 = [single]($a.y1 - $script:originY)
      $x2 = [single]($a.x2 - $script:originX); $y2 = [single]($a.y2 - $script:originY)
      $glowPen = New-Object System.Drawing.Pen ([System.Drawing.Color]::FromArgb($alphaGlow, $accent.R, $accent.G, $accent.B)), 8
      $glowPen.StartCap = 'Round'; $glowPen.EndCap = 'Round'
      $g.DrawLine($glowPen, $x1, $y1, $x2, $y2)
      $glowPen.Dispose()

      $linePen = New-Object System.Drawing.Pen ([System.Drawing.Color]::FromArgb($alphaCore, $accent.R, $accent.G, $accent.B)), 3.2
      $cap = New-Object System.Drawing.Drawing2D.AdjustableArrowCap(6, 7, $true)
      $linePen.CustomEndCap = $cap
      $g.DrawLine($linePen, $x1, $y1, $x2, $y2)
      $cap.Dispose(); $linePen.Dispose()

      if ($a.label) {
        $lsz = $g.MeasureString($a.label, $script:fontTitle)
        $mx = [single]([Math]::Max(8, [Math]::Min(($x1 + $x2) / 2 - $lsz.Width / 2, $form.Width - $lsz.Width - 24)))
        $my = [single]([Math]::Max(8, ($y1 + $y2) / 2 - $lsz.Height - 10))
        $lp = New-RoundPath $mx $my ($lsz.Width + 18) ($lsz.Height + 8) 7
        $bgBr = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb([int](236 * $fade), 15, 23, 42))
        $txBr = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb($alphaCore, 254, 243, 199))
        $g.FillPath($bgBr, $lp)
        $g.DrawString($a.label, $script:fontTitle, $txBr, $mx + 9, $my + 4)
        $bgBr.Dispose(); $txBr.Dispose(); $lp.Dispose()
      }
    }
  }

  # 3. Click-pulse ripple
  if ($script:pulseT -lt 1.0) {
    $ease = 1.0 - [Math]::Pow(1.0 - $script:pulseT, 2)
    $rr = 8.0 + $ease * 34.0
    $a1 = [int]((1.0 - $script:pulseT) * 185)
    $p1 = New-Object System.Drawing.Pen ([System.Drawing.Color]::FromArgb($a1, $cyan.R, $cyan.G, $cyan.B)), 3
    $g.DrawEllipse($p1, [single]($script:pulseX - $rr), [single]($script:pulseY - $rr), [single]($rr * 2), [single]($rr * 2))
    $p1.Dispose()
  }

  # 4. Flying independent agent cursor (auto-hides after 6s idle)
  if ($script:cursorVisible -and (($now - $script:cursorLastAt).TotalSeconds -lt 6.0)) {
    $cp = New-CursorPath $script:cx $script:cy $script:cursorScale
    $glow = New-Object System.Drawing.Pen ([System.Drawing.Color]::FromArgb(72, $cyan.R, $cyan.G, $cyan.B)), 5.5
    $glow.LineJoin = [System.Drawing.Drawing2D.LineJoin]::Round
    $g.DrawPath($glow, $cp)
    $glow.Dispose()
    $fill = New-Object System.Drawing.SolidBrush $cyan
    $g.FillPath($fill, $cp)
    $fill.Dispose()
    $wp = New-Object System.Drawing.Pen ([System.Drawing.Color]::FromArgb(245, 255, 255, 255)), 1.4
    $wp.LineJoin = [System.Drawing.Drawing2D.LineJoin]::Round
    $g.DrawPath($wp, $cp)
    $wp.Dispose(); $cp.Dispose()

    $ls = $g.MeasureString($script:cursorLabel, $script:fontBadge)
    $clx = [single]([Math]::Min([int]$script:cx + 18, $form.Width - [int]$ls.Width - 26))
    $cly = [single]([Math]::Min([int]$script:cy + 16, $form.Height - [int]$ls.Height - 16))
    $clp = New-RoundPath $clx $cly ($ls.Width + 16) ($ls.Height + 8) 7
    $bgBr = New-Object System.Drawing.SolidBrush $glassBg
    $txBr = New-Object System.Drawing.SolidBrush $cyan
    $g.FillPath($bgBr, $clp)
    $g.DrawString($script:cursorLabel, $script:fontBadge, $txBr, $clx + 8, $cly + 4)
    $bgBr.Dispose(); $txBr.Dispose(); $clp.Dispose()
  }
})

# Use Load (not Shown): windowsHide=true sets STARTF_USESHOWWINDOW=SW_HIDE on consoleless parents,
# which can suppress Form.Shown on headless Windows runners while Form.Load always fires on Handle creation.
$script:readySent = $false
$form.Add_Load({
  if ($script:readySent) { return }
  $script:readySent = $true
  $form.ApplyCaptureExclusion()
  [NekoLiveInputMonitor]::Install()
  [NekoGuideStdinPump]::Start()
  $timer.Start()
  Emit-Event @{ event = "ready"; pid = $PID; originX = $script:originX; originY = $script:originY; width = $form.Width; height = $form.Height }
})

$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 16
$timer.Add_Tick({
  try {
    if ([NekoGuideStdinPump]::Eof) {
      $timer.Stop()
      $form.Close()
      return
    }
    if ([System.Threading.Interlocked]::Exchange([ref][NekoLiveInputMonitor]::DoubleEscTriggered, 0) -eq 1) {
      $script:paused = $true
      [NekoLiveInputMonitor]::ArmDrive($false)
      Emit-Event @{ event = "interrupt"; reason = "double_esc" }
    }
    if ([System.Threading.Interlocked]::Exchange([ref][NekoLiveInputMonitor]::TakeoverTriggered, 0) -eq 1) {
      $script:paused = $true
      [NekoLiveInputMonitor]::ArmDrive($false)
      Emit-Event @{ event = "interrupt"; reason = "takeover" }
    }

    $raw = $null
    $dirty = $false
    while ([NekoGuideStdinPump]::Queue.TryDequeue([ref]$raw)) {
      $msg = $null
      try { $msg = $raw | ConvertFrom-Json } catch { continue }
      $type = [string]$msg.type
      switch ($type) {
        "ping" { Emit-Event @{ event = "pong" } }
        "clear" {
          $script:annotations.Clear()
          $dirty = $true
        }
        "highlight" {
          $script:annotations.Add([pscustomobject]@{
            kind = "highlight"
            x = [int]$msg.x; y = [int]$msg.y
            width = [int]$msg.width; height = [int]$msg.height
            label = [string]$msg.label
            stepNumber = [int]$msg.stepNumber
            createdAt = [DateTime]::UtcNow
          })
          $dirty = $true
        }
        "arrow" {
          $script:annotations.Add([pscustomobject]@{
            kind = "arrow"
            x1 = [int]$msg.x1; y1 = [int]$msg.y1
            x2 = [int]$msg.x2; y2 = [int]$msg.y2
            label = [string]$msg.label
            stepNumber = [int]$msg.stepNumber
            createdAt = [DateTime]::UtcNow
          })
          $dirty = $true
        }
        "window" {
          $script:winTitle = [string]$msg.title
          $script:privateScope = [bool]$msg.privateScope
          if ($null -ne $msg.rect) { $script:winRect = $msg.rect } else { $script:winRect = $null }
          $dirty = $true
        }
        "drive" {
          $script:driveActive = [bool]$msg.active
          if ($script:driveActive) { $script:paused = $false }
          [NekoLiveInputMonitor]::ArmDrive($script:driveActive)
          $dirty = $true
        }
        "cursor" {
          $tx = [double]([int]$msg.x - $script:originX)
          $ty = [double]([int]$msg.y - $script:originY)
          $script:cursorLabel = if ($msg.label) { [string]$msg.label } else { $script:S.cursor_label }
          $script:cursorVisible = $true
          $script:cursorLastAt = [DateTime]::UtcNow
          $dx = $tx - $script:cx; $dy = $ty - $script:cy
          $dist = [Math]::Sqrt($dx * $dx + $dy * $dy)
          $script:sx = $script:cx; $script:sy = $script:cy
          $script:tx = $tx; $script:ty = $ty
          $arc = [Math]::Min($dist * 0.22, 85.0)
          $script:cpx = ($script:sx + $tx) / 2.0
          $script:cpy = (($script:sy + $ty) / 2.0) - $arc
          $script:flying = $true; $script:ft = 0.0
          if ([bool]$msg.pulse) { $script:pulseT = 0.0; $script:pulseX = $tx; $script:pulseY = $ty }
          $dirty = $true
        }
        "exit" {
          $timer.Stop()
          $form.Close()
          return
        }
      }
    }

    if ($script:flying) {
      $script:ft = [Math]::Min(1.0, $script:ft + 0.08)
      $t = $script:ft
      $te = if ($t -lt 0.5) { 2.0 * $t * $t } else { 1.0 - [Math]::Pow(-2.0 * $t + 2.0, 2) / 2.0 }
      $om = 1.0 - $te
      $script:cx = $om * $om * $script:sx + 2.0 * $om * $te * $script:cpx + $te * $te * $script:tx
      $script:cy = $om * $om * $script:sy + 2.0 * $om * $te * $script:cpy + $te * $te * $script:ty
      $script:cursorScale = 1.0 + 0.25 * [Math]::Sin($te * [Math]::PI)
      if ($script:ft -ge 1.0) { $script:flying = $false; $script:cursorScale = 1.0 }
      $dirty = $true
    }
    if ($script:pulseT -lt 1.0) {
      $script:pulseT += 0.055
      $dirty = $true
    }
    if ($script:annotations.Count -gt 0 -or $script:cursorVisible) { $dirty = $true }
    if ($dirty) { $form.Invalidate() }
  } catch {}
})

try {
  [System.Windows.Forms.Application]::Run($form)
} finally {
  $timer.Stop()
  [NekoLiveInputMonitor]::Remove()
  $script:fontTitle.Dispose(); $script:fontBadge.Dispose(); $script:fontStep.Dispose()
  Emit-Event @{ event = "closed" }
}
