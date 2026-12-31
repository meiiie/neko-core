# Neko Live Floating Desktop Companion HUD (Native Windows Win32/WinForms + GDI+ AntiAlias).
# - Separate interactive HWND from live-guide.ps1 (clickable pill, composer, mode switcher, inline confirm, Stop).
# - Uses WinForms + GDI+ (same zero-hang stack as live-guide.ps1) to avoid .NET 4.8 WPF MILCore/FontCache stalls
#   on headless VMs, RDP sessions, and hybrid-GPU displays, while giving native Win32 IME + Win+H voice typing.
# - Excluded from desktop screen capture via SetWindowDisplayAffinity(WDA_EXCLUDEFROMCAPTURE = 0x11).
# - Global summon hotkey Ctrl+Alt+N handled in compiled C# WndProc (zero PowerShell re-entrancy).
# - Pure JSON-lines stdin/stdout IPC; exits cleanly on stdin EOF.
# - Pure ASCII source; Vietnamese labels are loaded from live-hud.i18n.txt (UTF-8).
param([string]$sessionId = "live", [string]$initialMode = "guide")

$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)

Add-Type -ReferencedAssemblies System.Windows.Forms,System.Drawing -TypeDefinition @"
using System;
using System.Collections.Concurrent;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

public class NekoLiveHudForm : Form {
  [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr value);
  [DllImport("user32.dll")] public static extern bool SetWindowDisplayAffinity(IntPtr hwnd, uint affinity);
  [DllImport("user32.dll")] public static extern bool RegisterHotKey(IntPtr hwnd, int id, uint modifiers, uint vk);
  [DllImport("user32.dll")] public static extern bool UnregisterHotKey(IntPtr hwnd, int id);
  [DllImport("user32.dll")] public static extern bool ReleaseCapture();
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern IntPtr SendMessage(IntPtr hWnd, int msg, IntPtr wParam, IntPtr lParam);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr SendMessage(IntPtr hWnd, int msg, IntPtr wParam, string lParam);

  public const uint WDA_EXCLUDEFROMCAPTURE = 0x00000011;
  public const uint MOD_ALT = 0x0001;
  public const uint MOD_CONTROL = 0x0002;
  public const uint MOD_NOREPEAT = 0x4000;
  public const uint VK_N = 0x4E;
  public const int WM_HOTKEY = 0x0312;
  public const int WM_NCLBUTTONDOWN = 0x00A1;
  public const int HTCAPTION = 0x02;
  public const int EM_SETCUEBANNER = 0x1501;
  public const int HOTKEY_SUMMON_ID = 0x4E4B;
  public const int SW_SHOWNOACTIVATE = 4;

  public static int HotkeyTriggered = 0;

  public NekoLiveHudForm() {
    this.SetStyle(ControlStyles.OptimizedDoubleBuffer | ControlStyles.AllPaintingInWmPaint | ControlStyles.ResizeRedraw, true);
    this.UpdateStyles();
  }

  protected override CreateParams CreateParams {
    get {
      CreateParams cp = base.CreateParams;
      // WS_EX_TOOLWINDOW keeps the companion pill out of Alt-Tab and taskbar clutter.
      cp.ExStyle |= 0x00000080;
      return cp;
    }
  }

  protected override bool ShowWithoutActivation { get { return true; } }

  protected override void WndProc(ref Message m) {
    if (m.Msg == WM_HOTKEY && m.WParam.ToInt32() == HOTKEY_SUMMON_ID) {
      Interlocked.Exchange(ref HotkeyTriggered, 1);
      return;
    }
    base.WndProc(ref m);
  }

  public void ApplyRoundedRegion(int radius) {
    if (this.Width <= 4 || this.Height <= 4) return;
    int d = Math.Max(2, radius * 2);
    using (GraphicsPath path = new GraphicsPath()) {
      path.AddArc(0, 0, d, d, 180, 90);
      path.AddArc(this.Width - d, 0, d, d, 270, 90);
      path.AddArc(this.Width - d, this.Height - d, d, d, 0, 90);
      path.AddArc(0, this.Height - d, d, d, 90, 90);
      path.CloseFigure();
      Region old = this.Region;
      this.Region = new Region(path);
      if (old != null) old.Dispose();
    }
  }

  public void BeginDrag() {
    ReleaseCapture();
    SendMessage(this.Handle, WM_NCLBUTTONDOWN, (IntPtr)HTCAPTION, IntPtr.Zero);
  }

  public static void SetPlaceholder(TextBox box, string text) {
    try { SendMessage(box.Handle, EM_SETCUEBANNER, (IntPtr)1, text); } catch {}
  }
}

public static class NekoHudStdinPump {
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

try { [void][NekoLiveHudForm]::SetProcessDpiAwarenessContext([IntPtr](-4)) } catch {}

$script:outSeq = 0
function Emit-HudEvent([hashtable]$payload) {
  $payload["sessionId"] = $sessionId
  $script:outSeq++
  $payload["seq"] = $script:outSeq
  try {
    [Console]::Out.WriteLine(($payload | ConvertTo-Json -Compress -Depth 4))
    [Console]::Out.Flush()
  } catch {}
}

$script:S = @{
  brand = "NEKO"
  status_idle = "Ready"
  status_observing = "Observing..."
  status_streaming = "Thinking..."
  status_executing = "Working..."
  status_verifying = "Verifying..."
  status_awaiting = "Confirm?"
  status_paused = "Paused"
  status_stopped = "Stopped"
  status_completed = "Done"
  status_failed = "Attention"
  mode_guide = "Guide"
  mode_background = "Bg"
  mode_dry_run = "Dry"
  mode_drive = "Drive"
  placeholder = "Ask Neko, run instant commands, or press Win+H to speak..."
  btn_stop = "Stop"
  btn_clear = "Clear"
  btn_pin = "Pin"
  btn_pinned = "Pinned"
  btn_mic = "Mic"
  btn_mic_on = "Live"
  btn_send = "Send"
  btn_allow = "Confirm"
  btn_deny = "Deny"
  confirm_title = "Action requires confirmation"
  consent_title = "Share screen with Neko Live"
  hint_footer = "Esc x2: stop | Ctrl+Alt+N: summon | Win+H: voice"
}
$i18nPath = Join-Path $PSScriptRoot 'live-hud.i18n.txt'
if (Test-Path $i18nPath) {
  try {
    foreach ($ln in (Get-Content $i18nPath -Encoding UTF8)) {
      if ($ln -notmatch '^\s*#' -and $ln -match '^\s*([a-z_]+)\s*=(.*)$') {
        $script:S[$matches[1]] = $matches[2].TrimEnd("`r", "`n")
      }
    }
  } catch {}
}

function HexColor([string]$hex) { return [System.Drawing.ColorTranslator]::FromHtml($hex) }

$cBg = HexColor "#0F172A"
$cCard = HexColor "#1E293B"
$cInput = HexColor "#162033"
$cCyan = HexColor "#38BDF8"
$cEmerald = HexColor "#34D399"
$cText = HexColor "#F8FAFC"
$cMuted = HexColor "#94A3B8"
$cDim = HexColor "#64748B"
$cConfirmBg = HexColor "#451A03"
$cAmber = HexColor "#F59E0B"
$cAmberText = HexColor "#FEF3C7"
$cStopBg = HexColor "#BE123C"
$cSendBg = HexColor "#0EA5E9"
$cSendFg = HexColor "#082F49"

$fBrand = New-Object System.Drawing.Font("Segoe UI", 9.5, [System.Drawing.FontStyle]::Bold)
$fUi = New-Object System.Drawing.Font("Segoe UI", 9.0, [System.Drawing.FontStyle]::Regular)
$fUiBold = New-Object System.Drawing.Font("Segoe UI", 8.5, [System.Drawing.FontStyle]::Bold)
$fInput = New-Object System.Drawing.Font("Segoe UI", 10.0, [System.Drawing.FontStyle]::Regular)
$fSmall = New-Object System.Drawing.Font("Segoe UI", 8.0, [System.Drawing.FontStyle]::Regular)

$hudWidth = 580
$pad = 12
$innerW = $hudWidth - ($pad * 2)

$form = New-Object NekoLiveHudForm
$form.Text = "Neko Live"
$form.FormBorderStyle = 'None'
$form.TopMost = $true
$form.ShowInTaskbar = $false
$form.StartPosition = 'Manual'
$form.BackColor = $cBg
$form.Opacity = 0.96
$form.Width = $hudWidth
$form.Height = 100

$wa = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
$locX = [int][Math]::Max($wa.Left + 12, $wa.Left + [int](($wa.Width - $hudWidth) / 2))
$locY = [int]($wa.Top + 14)
$form.Location = New-Object System.Drawing.Point($locX, $locY)

$script:dotColor = $cEmerald
$form.Add_Paint({
  param($s, $e)
  $g = $e.Graphics
  $g.SmoothingMode = 'AntiAlias'
  $pen = New-Object System.Drawing.Pen $cCyan, 1.5
  $g.DrawRectangle($pen, 1, 1, $form.Width - 3, $form.Height - 3)
  $pen.Dispose()
  $dotBr = New-Object System.Drawing.SolidBrush $script:dotColor
  $g.FillEllipse($dotBr, $pad, 17, 9, 9)
  $dotBr.Dispose()
})

function New-FlatBtn([string]$text, [int]$x, [int]$y, [int]$w, [int]$h, $bg, $fg) {
  $b = New-Object System.Windows.Forms.Button
  $b.Text = $text
  $b.Location = New-Object System.Drawing.Point($x, $y)
  $b.Size = New-Object System.Drawing.Size($w, $h)
  $b.FlatStyle = 'Flat'
  $b.FlatAppearance.BorderSize = 0
  $b.BackColor = $bg
  $b.ForeColor = $fg
  $b.Font = $fUiBold
  $b.Cursor = [System.Windows.Forms.Cursors]::Hand
  $b.TabStop = $false
  return $b
}

# Compact Skydive/Freefall top pill bar (580px, symmetric 12px padding)
$lblBrand = New-Object System.Windows.Forms.Label
$lblBrand.Text = $script:S.brand
$lblBrand.ForeColor = $cCyan
$lblBrand.BackColor = $cBg
$lblBrand.Font = $fBrand
$lblBrand.AutoSize = $true
$lblBrand.Location = New-Object System.Drawing.Point(24, 13)

$lblStatus = New-Object System.Windows.Forms.Label
$lblStatus.Text = $script:S.status_idle
$lblStatus.ForeColor = $cMuted
$lblStatus.BackColor = $cBg
$lblStatus.Font = $fSmall
$lblStatus.AutoSize = $false
$lblStatus.Size = New-Object System.Drawing.Size(92, 18)
$lblStatus.Location = New-Object System.Drawing.Point(70, 14)

$btnGuide = New-FlatBtn $script:S.mode_guide 166 10 48 24 $cCard $cMuted
$btnBackground = New-FlatBtn $script:S.mode_background 217 10 40 24 $cCard $cMuted
$btnDryRun = New-FlatBtn $script:S.mode_dry_run 260 10 38 24 $cCard $cMuted
$btnDrive = New-FlatBtn $script:S.mode_drive 301 10 46 24 $cCard $cMuted

$btnPin = New-FlatBtn $script:S.btn_pin 355 10 48 24 $cCard $cMuted
$btnClear = New-FlatBtn $script:S.btn_clear 406 10 46 24 $cCard $cMuted
$btnMic = New-FlatBtn $script:S.btn_mic 455 10 54 24 $cCard $cCyan
$btnStop = New-FlatBtn $script:S.btn_stop 512 10 56 24 $cStopBg $cText

# Drag top bar anywhere on the form background or brand/status labels
$dragHandler = { $form.BeginDrag() }
$form.Add_MouseDown($dragHandler)
$lblBrand.Add_MouseDown($dragHandler)
$lblStatus.Add_MouseDown($dragHandler)

# Pinned-app scope strip (visible only when a Private App is pinned)
$lblPinned = New-Object System.Windows.Forms.Label
$lblPinned.ForeColor = $cEmerald
$lblPinned.BackColor = $cCard
$lblPinned.Font = $fSmall
$lblPinned.Visible = $false
$lblPinned.Size = New-Object System.Drawing.Size($innerW, 20)
$lblPinned.Padding = New-Object System.Windows.Forms.Padding(8, 2, 8, 2)

# Activity card (collapsible)
$activityPanel = New-Object System.Windows.Forms.Panel
$activityPanel.BackColor = $cCard
$activityPanel.Visible = $false
$activityPanel.Width = $innerW
$activityPanel.Height = 60

$lblSay = New-Object System.Windows.Forms.Label
$lblSay.ForeColor = $cText
$lblSay.BackColor = $cCard
$lblSay.Font = $fUi
$lblSay.Location = New-Object System.Drawing.Point(10, 6)
$lblSay.Size = New-Object System.Drawing.Size(($innerW - 20), 22)

$lblSteps = New-Object System.Windows.Forms.Label
$lblSteps.ForeColor = $cMuted
$lblSteps.BackColor = $cCard
$lblSteps.Font = $fSmall
$lblSteps.Location = New-Object System.Drawing.Point(10, 28)
$lblSteps.Size = New-Object System.Drawing.Size(($innerW - 20), 28)
$activityPanel.Controls.AddRange(@($lblSay, $lblSteps))

# Inline Confirm / Consent card (collapsible)
$confirmPanel = New-Object System.Windows.Forms.Panel
$confirmPanel.BackColor = $cConfirmBg
$confirmPanel.Visible = $false
$confirmPanel.Width = $innerW
$confirmPanel.Height = 64

$lblConfirmTitle = New-Object System.Windows.Forms.Label
$lblConfirmTitle.ForeColor = $cAmber
$lblConfirmTitle.BackColor = $cConfirmBg
$lblConfirmTitle.Font = $fUiBold
$lblConfirmTitle.Location = New-Object System.Drawing.Point(10, 6)
$lblConfirmTitle.Size = New-Object System.Drawing.Size(($innerW - 170), 18)

$lblConfirmBody = New-Object System.Windows.Forms.Label
$lblConfirmBody.ForeColor = $cAmberText
$lblConfirmBody.BackColor = $cConfirmBg
$lblConfirmBody.Font = $fSmall
$lblConfirmBody.Location = New-Object System.Drawing.Point(10, 24)
$lblConfirmBody.Size = New-Object System.Drawing.Size(($innerW - 170), 36)

$btnDeny = New-FlatBtn $script:S.btn_deny ($innerW - 154) 18 68 28 (HexColor "#334155") $cText
$btnAllow = New-FlatBtn $script:S.btn_allow ($innerW - 80) 18 72 28 $cAmber (HexColor "#111827")
$confirmPanel.Controls.AddRange(@($lblConfirmTitle, $lblConfirmBody, $btnDeny, $btnAllow))

# Composer input panel
$composerPanel = New-Object System.Windows.Forms.Panel
$composerPanel.BackColor = $cInput
$composerPanel.Width = $innerW
$composerPanel.Height = 34

$inputBox = New-Object System.Windows.Forms.TextBox
$inputBox.BackColor = $cInput
$inputBox.ForeColor = $cText
$inputBox.BorderStyle = 'None'
$inputBox.Font = $fInput
$inputBox.Location = New-Object System.Drawing.Point(10, 7)
$inputBox.Size = New-Object System.Drawing.Size(($innerW - 80), 20)

$btnSend = New-FlatBtn $script:S.btn_send ($innerW - 66) 3 62 28 $cSendBg $cSendFg
$composerPanel.Controls.AddRange(@($inputBox, $btnSend))

# Footer hint + timing telemetry
$lblFooter = New-Object System.Windows.Forms.Label
$lblFooter.Text = $script:S.hint_footer
$lblFooter.ForeColor = $cDim
$lblFooter.BackColor = $cBg
$lblFooter.Font = $fSmall
$lblFooter.Size = New-Object System.Drawing.Size($innerW, 16)

$form.Controls.AddRange(@(
  $lblBrand, $lblStatus, $btnGuide, $btnBackground, $btnDryRun, $btnDrive,
  $btnPin, $btnClear, $btnMic, $btnStop, $lblPinned, $activityPanel, $confirmPanel, $composerPanel, $lblFooter
))

function Clamp-HudToMonitor {
  try {
    $scr = [System.Windows.Forms.Screen]::FromHandle($form.Handle)
    $area = $scr.WorkingArea
    $nx = [int][Math]::Max($area.Left + 6, [Math]::Min($form.Left, $area.Right - $form.Width - 6))
    $ny = [int][Math]::Max($area.Top + 6, [Math]::Min($form.Top, $area.Bottom - $form.Height - 6))
    if ($nx -ne $form.Left -or $ny -ne $form.Top) {
      $form.Location = New-Object System.Drawing.Point($nx, $ny)
    }
  } catch {}
}

function Update-HudLayout {
  $y = 42
  if ($lblPinned.Visible) {
    $lblPinned.Location = New-Object System.Drawing.Point($pad, $y)
    $y += $lblPinned.Height + 6
  }
  if ($activityPanel.Visible) {
    $activityPanel.Location = New-Object System.Drawing.Point($pad, $y)
    $y += $activityPanel.Height + 6
  }
  if ($confirmPanel.Visible) {
    $confirmPanel.Location = New-Object System.Drawing.Point($pad, $y)
    $y += $confirmPanel.Height + 6
  }
  $composerPanel.Location = New-Object System.Drawing.Point($pad, $y)
  $y += $composerPanel.Height + 5
  $lblFooter.Location = New-Object System.Drawing.Point($pad, $y)
  $y += 19
  $form.Height = $y
  $form.ApplyRoundedRegion(14)
  Clamp-HudToMonitor
  try { [void][NekoLiveHudForm]::SetWindowDisplayAffinity($form.Handle, [NekoLiveHudForm]::WDA_EXCLUDEFROMCAPTURE) } catch {}
}
Update-HudLayout

$script:activeMode = $initialMode
$script:pendingKind = ""
$script:pendingRequestId = ""
$script:recentSteps = New-Object 'System.Collections.Generic.List[string]'

function Update-ModeButtons([string]$mode) {
  $script:activeMode = $mode
  $map = @{ "guide" = $btnGuide; "background" = $btnBackground; "dry-run" = $btnDryRun; "drive" = $btnDrive }
  foreach ($k in $map.Keys) {
    $b = $map[$k]
    if ($k -eq $mode) {
      $b.BackColor = HexColor $(if ($k -eq "drive") { "#0284C7" } elseif ($k -eq "guide") { "#059669" } else { "#334155" })
      $b.ForeColor = $cText
    } else {
      $b.BackColor = $cCard
      $b.ForeColor = $cMuted
    }
  }
}
Update-ModeButtons $initialMode

function Submit-Composer {
  $text = $inputBox.Text.Trim()
  if (-not $text) { return }
  $inputBox.Text = ""
  Emit-HudEvent @{ event = "submit"; text = $text }
}

$inputBox.Add_KeyDown({
  param($s, $e)
  if ($e.KeyCode -eq [System.Windows.Forms.Keys]::Return) {
    $e.SuppressKeyPress = $true
    Submit-Composer
  } elseif ($e.KeyCode -eq [System.Windows.Forms.Keys]::Escape) {
    $e.SuppressKeyPress = $true
    $inputBox.Text = ""
  }
})
$btnSend.Add_Click({ Submit-Composer })
$btnGuide.Add_Click({ Emit-HudEvent @{ event = "mode_change"; mode = "guide" } })
$btnBackground.Add_Click({ Emit-HudEvent @{ event = "mode_change"; mode = "background" } })
$btnDryRun.Add_Click({ Emit-HudEvent @{ event = "mode_change"; mode = "dry-run" } })
$btnDrive.Add_Click({ Emit-HudEvent @{ event = "mode_change"; mode = "drive" } })
$btnPin.Add_Click({ Emit-HudEvent @{ event = "pin_toggle" } })
$btnClear.Add_Click({ Emit-HudEvent @{ event = "clear_guide" } })
$btnMic.Add_Click({ Emit-HudEvent @{ event = "voice_toggle" } })
$btnStop.Add_Click({
  $confirmPanel.Visible = $false
  $script:pendingKind = ""
  $script:pendingRequestId = ""
  Update-HudLayout
  Emit-HudEvent @{ event = "stop" }
})
$btnAllow.Add_Click({
  if ($script:pendingKind -eq "confirm") {
    Emit-HudEvent @{ event = "confirm_reply"; requestId = $script:pendingRequestId; approved = $true }
  } elseif ($script:pendingKind -eq "consent") {
    Emit-HudEvent @{ event = "consent_reply"; requestId = $script:pendingRequestId; approved = $true }
  }
  $confirmPanel.Visible = $false
  $script:pendingKind = ""
  $script:pendingRequestId = ""
  Update-HudLayout
})
$btnDeny.Add_Click({
  if ($script:pendingKind -eq "confirm") {
    Emit-HudEvent @{ event = "confirm_reply"; requestId = $script:pendingRequestId; approved = $false }
  } elseif ($script:pendingKind -eq "consent") {
    Emit-HudEvent @{ event = "consent_reply"; requestId = $script:pendingRequestId; approved = $false }
  }
  $confirmPanel.Visible = $false
  $script:pendingKind = ""
  $script:pendingRequestId = ""
  Update-HudLayout
})

$script:timer = New-Object System.Windows.Forms.Timer
$script:timer.Interval = 30
$script:timer.Add_Tick({
  try {
    if ([NekoHudStdinPump]::Eof) {
      $script:timer.Stop()
      $form.Close()
      return
    }
    if ([System.Threading.Interlocked]::Exchange([ref][NekoLiveHudForm]::HotkeyTriggered, 0) -eq 1) {
      $form.Activate()
      [void]$inputBox.Focus()
    }
    $raw = $null
    while ([NekoHudStdinPump]::Queue.TryDequeue([ref]$raw)) {
      $msg = $null
      try { $msg = $raw | ConvertFrom-Json } catch { continue }
      switch ([string]$msg.type) {
        "ping" { Emit-HudEvent @{ event = "pong" } }
        "state" {
          $st = [string]$msg.state
          $detail = [string]$msg.detail
          $label = switch ($st) {
            "observing" { $script:S.status_observing }
            "streaming" { $script:S.status_streaming }
            "executing" { $script:S.status_executing }
            "verifying" { $script:S.status_verifying }
            "awaiting-approval" { $script:S.status_awaiting }
            "paused" { $script:S.status_paused }
            "stopped" { $script:S.status_stopped }
            "completed" { $script:S.status_completed }
            "failed" { $script:S.status_failed }
            default { $script:S.status_idle }
          }
          $lblStatus.Text = if ($detail -and $detail.Length -le 26) { $detail } else { $label }
          $dotHex = switch ($st) {
            "observing" { "#38BDF8" }
            "streaming" { "#38BDF8" }
            "executing" { "#22D3EE" }
            "verifying" { "#22D3EE" }
            "awaiting-approval" { "#FBBF24" }
            "paused" { "#FB7185" }
            "stopped" { "#FB7185" }
            "failed" { "#F43F5E" }
            default { "#34D399" }
          }
          $script:dotColor = HexColor $dotHex
          $form.Invalidate()
        }
        "mode" { Update-ModeButtons ([string]$msg.mode) }
        "say" {
          $lblSay.Text = [string]$msg.text
          $activityPanel.Visible = $true
          Update-HudLayout
        }
        "step" {
          $line = [string]$msg.text
          if ($line) {
            $script:recentSteps.Add($line)
            while ($script:recentSteps.Count -gt 2) { $script:recentSteps.RemoveAt(0) }
            $lblSteps.Text = ($script:recentSteps.ToArray() -join "`n")
            $activityPanel.Visible = $true
            Update-HudLayout
          }
        }
        "partial_transcript" {
          $inputBox.Text = [string]$msg.text
          $inputBox.SelectionStart = $inputBox.Text.Length
        }
        "pin_state" {
          $title = [string]$msg.title
          if ($title) {
            $lblPinned.Text = ($script:S.btn_pinned + ": " + $title)
            $lblPinned.Visible = $true
            $btnPin.Text = $script:S.btn_pinned
            $btnPin.BackColor = HexColor "#065F46"
            $btnPin.ForeColor = $cText
          } else {
            $lblPinned.Text = ""
            $lblPinned.Visible = $false
            $btnPin.Text = $script:S.btn_pin
            $btnPin.BackColor = $cCard
            $btnPin.ForeColor = $cMuted
          }
          Update-HudLayout
        }
        "timing" {
          $summary = [string]$msg.summary
          if ($summary) {
            $lblFooter.Text = ($summary + " | " + $script:S.hint_footer)
          }
        }
        "voice_state" {
          $active = [bool]$msg.active
          $btnMic.Text = if ($active) { $script:S.btn_mic_on } else { $script:S.btn_mic }
          $btnMic.BackColor = HexColor $(if ($active) { "#0369A1" } else { "#1E293B" })
          $btnMic.ForeColor = HexColor $(if ($active) { "#F0F9FF" } else { "#38BDF8" })
        }
        "confirm_request" {
          $script:pendingKind = "confirm"
          $script:pendingRequestId = [string]$msg.requestId
          $lblConfirmTitle.Text = $script:S.confirm_title
          $lblConfirmBody.Text = ([string]$msg.actionText + " - " + [string]$msg.reason)
          $confirmPanel.Visible = $true
          Update-HudLayout
        }
        "consent_request" {
          $script:pendingKind = "consent"
          $script:pendingRequestId = [string]$msg.requestId
          $lblConfirmTitle.Text = $script:S.consent_title
          $lblConfirmBody.Text = [string]$msg.disclosure
          $confirmPanel.Visible = $true
          Update-HudLayout
        }
        "focus_composer" {
          $form.Activate()
          [void]$inputBox.Focus()
        }
        "exit" {
          $script:timer.Stop()
          $form.Close()
          return
        }
      }
    }
  } catch {}
})

# Use Load (not Shown) + explicit SW_SHOWNOACTIVATE: windowsHide=true passes STARTF_USESHOWWINDOW=SW_HIDE,
# which can suppress Form.Shown on consoleless Windows hosts while Form.Load always fires on Handle creation.
$script:readySent = $false
$form.Add_Load({
  if ($script:readySent) { return }
  $script:readySent = $true
  try {
    [void][NekoLiveHudForm]::SetWindowDisplayAffinity($form.Handle, [NekoLiveHudForm]::WDA_EXCLUDEFROMCAPTURE)
    [void][NekoLiveHudForm]::RegisterHotKey($form.Handle, [NekoLiveHudForm]::HOTKEY_SUMMON_ID, ([NekoLiveHudForm]::MOD_CONTROL -bor [NekoLiveHudForm]::MOD_ALT -bor [NekoLiveHudForm]::MOD_NOREPEAT), [NekoLiveHudForm]::VK_N)
    [NekoLiveHudForm]::SetPlaceholder($inputBox, $script:S.placeholder)
    [void][NekoLiveHudForm]::ShowWindow($form.Handle, [NekoLiveHudForm]::SW_SHOWNOACTIVATE)
  } catch {}
  $form.ApplyRoundedRegion(14)
  [NekoHudStdinPump]::Start()
  $script:timer.Start()
  Emit-HudEvent @{ event = "ready"; pid = $PID }
})

try {
  [System.Windows.Forms.Application]::Run($form)
} finally {
  $script:timer.Stop()
  try { [void][NekoLiveHudForm]::UnregisterHotKey($form.Handle, [NekoLiveHudForm]::HOTKEY_SUMMON_ID) } catch {}
  $fBrand.Dispose(); $fUi.Dispose(); $fUiBold.Dispose(); $fInput.Dispose(); $fSmall.Dispose()
  Emit-HudEvent @{ event = "closed" }
}
