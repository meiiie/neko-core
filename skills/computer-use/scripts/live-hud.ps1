# Neko Live Floating Desktop Companion HUD (Native Windows 11 WPF + Win32 Interop).
# - Separate interactive HWND from live-guide.ps1 (clickable pill, composer, mode switcher, inline confirm, Stop).
# - Excluded from desktop screen capture via SetWindowDisplayAffinity(WDA_EXCLUDEFROMCAPTURE = 0x11).
# - Global summon hotkey Ctrl+Alt+N activates composer; idle/status updates never steal focus.
# - Native WPF TextBox supports full Vietnamese Telex/VNI + Windows 11 Voice Typing (Win+H) + live ASR partial text.
# - Pure JSON-lines stdin/stdout IPC; exits cleanly on stdin EOF.
# - Pure ASCII source; Vietnamese labels are loaded from live-hud.i18n.txt (UTF-8).
param([string]$sessionId = "live", [string]$initialMode = "guide")

$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)

Add-Type -AssemblyName PresentationFramework,PresentationCore,WindowsBase
# SoftwareOnly avoids D3D9ex/MILCore hangs with AllowsTransparency on headless/RDP/hybrid-GPU displays.
[System.Windows.Media.RenderOptions]::ProcessRenderMode = [System.Windows.Interop.RenderMode]::SoftwareOnly
Add-Type -ReferencedAssemblies PresentationCore,WindowsBase -TypeDefinition @"
using System;
using System.Collections.Concurrent;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Interop;

public static class NekoHudNative {
  [DllImport("user32.dll")] public static extern bool SetWindowDisplayAffinity(IntPtr hwnd, uint affinity);
  [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr hwnd, int index);
  [DllImport("user32.dll")] public static extern int SetWindowLong(IntPtr hwnd, int index, int value);
  [DllImport("user32.dll")] public static extern bool RegisterHotKey(IntPtr hwnd, int id, uint modifiers, uint vk);
  [DllImport("user32.dll")] public static extern bool UnregisterHotKey(IntPtr hwnd, int id);
  public const uint WDA_EXCLUDEFROMCAPTURE = 0x00000011;
  public const int GWL_EXSTYLE = -20;
  public const int WS_EX_TOOLWINDOW = 0x00000080;
  public const uint MOD_ALT = 0x0001;
  public const uint MOD_CONTROL = 0x0002;
  public const uint MOD_NOREPEAT = 0x4000;
  public const uint VK_N = 0x4E;
  public const int WM_HOTKEY = 0x0312;
  public const int HOTKEY_SUMMON_ID = 0x4E4B;
  public static int HotkeyTriggered = 0;

  static IntPtr WndProc(IntPtr hwnd, int msg, IntPtr wParam, IntPtr lParam, ref bool handled) {
    if (msg == WM_HOTKEY && wParam.ToInt32() == HOTKEY_SUMMON_ID) {
      Interlocked.Exchange(ref HotkeyTriggered, 1);
      handled = true;
    }
    return IntPtr.Zero;
  }

  public static void AttachHotkeyHook(IntPtr hwnd) {
    HwndSource source = HwndSource.FromHwnd(hwnd);
    if (source != null) {
      source.AddHook(new HwndSourceHook(WndProc));
    }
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
  brand = "NEKO LIVE"
  status_idle = "Ready"
  status_observing = "Observing..."
  status_streaming = "Thinking..."
  status_executing = "Working..."
  status_verifying = "Verifying..."
  status_awaiting = "Awaiting confirmation"
  status_paused = "Paused"
  status_stopped = "Stopped"
  status_completed = "Done"
  status_failed = "Needs attention"
  mode_guide = "Guide"
  mode_background = "Background"
  mode_dry_run = "Dry-run"
  mode_drive = "Drive"
  placeholder = "Ask Neko, type a task, or press Win+H to speak..."
  btn_stop = "Stop"
  btn_clear = "Clear"
  btn_mic = "Mic"
  btn_mic_on = "Listening"
  btn_send = "Send"
  btn_allow = "Confirm"
  btn_deny = "Deny"
  confirm_title = "Action requires confirmation"
  consent_title = "Share screen with Neko Live"
  hint_footer = "Double-Esc: stop now | Win+H: voice typing | Drag top bar to move"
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

$xaml = @"
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation"
        xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
        Title="Neko Live"
        Width="680"
        SizeToContent="Height"
        WindowStyle="None"
        AllowsTransparency="True"
        Background="Transparent"
        Topmost="True"
        ShowInTaskbar="False"
        ShowActivated="False"
        ResizeMode="NoResize">
  <Window.Resources>
    <Style x:Key="ModeBtn" TargetType="Button">
      <Setter Property="Background" Value="#1E293B"/>
      <Setter Property="Foreground" Value="#94A3B8"/>
      <Setter Property="BorderThickness" Value="0"/>
      <Setter Property="Padding" Value="9,4"/>
      <Setter Property="Margin" Value="2,0"/>
      <Setter Property="FontFamily" Value="Segoe UI"/>
      <Setter Property="FontSize" Value="11.5"/>
      <Setter Property="FontWeight" Value="SemiBold"/>
      <Setter Property="Cursor" Value="Hand"/>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="Button">
            <Border Background="{TemplateBinding Background}" CornerRadius="7" Padding="{TemplateBinding Padding}">
              <ContentPresenter HorizontalAlignment="Center" VerticalAlignment="Center"/>
            </Border>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>
    <Style x:Key="ActionBtn" TargetType="Button">
      <Setter Property="Background" Value="#1E293B"/>
      <Setter Property="Foreground" Value="#E2E8F0"/>
      <Setter Property="BorderThickness" Value="0"/>
      <Setter Property="Padding" Value="10,5"/>
      <Setter Property="FontFamily" Value="Segoe UI"/>
      <Setter Property="FontSize" Value="11.5"/>
      <Setter Property="FontWeight" Value="SemiBold"/>
      <Setter Property="Cursor" Value="Hand"/>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="Button">
            <Border Background="{TemplateBinding Background}" CornerRadius="8" Padding="{TemplateBinding Padding}">
              <ContentPresenter HorizontalAlignment="Center" VerticalAlignment="Center"/>
            </Border>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>
  </Window.Resources>

  <Border Margin="8" Background="#EE0F172A" BorderBrush="#38BDF8" BorderThickness="1.2" CornerRadius="16">
    <StackPanel Margin="12,10,12,10">
      <!-- Top draggable companion pill -->
      <Grid x:Name="DragBar" Background="Transparent">
        <Grid.ColumnDefinitions>
          <ColumnDefinition Width="Auto"/>
          <ColumnDefinition Width="Auto"/>
          <ColumnDefinition Width="*"/>
          <ColumnDefinition Width="Auto"/>
        </Grid.ColumnDefinitions>

        <StackPanel Grid.Column="0" Orientation="Horizontal" VerticalAlignment="Center">
          <Ellipse x:Name="StatusDot" Width="10" Height="10" Fill="#34D399" Margin="2,0,8,0"/>
          <TextBlock x:Name="BrandLabel" Text="NEKO LIVE" Foreground="#38BDF8" FontFamily="Segoe UI" FontSize="12.5" FontWeight="Bold" VerticalAlignment="Center"/>
          <TextBlock x:Name="StatusText" Text="Ready" Foreground="#CBD5E1" FontFamily="Segoe UI" FontSize="11.5" Margin="10,0,0,0" VerticalAlignment="Center"/>
        </StackPanel>

        <StackPanel Grid.Column="2" Orientation="Horizontal" HorizontalAlignment="Center" VerticalAlignment="Center">
          <Button x:Name="BtnGuide" Style="{StaticResource ModeBtn}" Content="Guide"/>
          <Button x:Name="BtnBackground" Style="{StaticResource ModeBtn}" Content="Background"/>
          <Button x:Name="BtnDryRun" Style="{StaticResource ModeBtn}" Content="Dry-run"/>
          <Button x:Name="BtnDrive" Style="{StaticResource ModeBtn}" Content="Drive"/>
        </StackPanel>

        <StackPanel Grid.Column="3" Orientation="Horizontal" VerticalAlignment="Center">
          <Button x:Name="BtnClear" Style="{StaticResource ActionBtn}" Content="Clear" Margin="0,0,5,0" Background="#1E293B" Foreground="#94A3B8"/>
          <Button x:Name="BtnMic" Style="{StaticResource ActionBtn}" Content="Mic" Margin="0,0,5,0" Background="#1E293B" Foreground="#38BDF8"/>
          <Button x:Name="BtnStop" Style="{StaticResource ActionBtn}" Content="Stop" Background="#BE123C" Foreground="#FFF1F2"/>
        </StackPanel>
      </Grid>

      <!-- Live reply / step activity strip -->
      <Border x:Name="ActivityCard" Visibility="Collapsed" Margin="0,9,0,0" Padding="10,8" Background="#AA1E293B" CornerRadius="10" BorderBrush="#293548" BorderThickness="1">
        <StackPanel>
          <TextBlock x:Name="SayText" Text="" Foreground="#F8FAFC" FontFamily="Segoe UI" FontSize="13" TextWrapping="Wrap"/>
          <TextBlock x:Name="StepLog" Text="" Foreground="#94A3B8" FontFamily="Segoe UI" FontSize="11.5" Margin="0,4,0,0" TextWrapping="Wrap"/>
        </StackPanel>
      </Border>

      <!-- Inline Always-Ask confirmation / screen consent strip -->
      <Border x:Name="ConfirmCard" Visibility="Collapsed" Margin="0,9,0,0" Padding="10,9" Background="#451A03" CornerRadius="10" BorderBrush="#F59E0B" BorderThickness="1.2">
        <Grid>
          <Grid.ColumnDefinitions>
            <ColumnDefinition Width="*"/>
            <ColumnDefinition Width="Auto"/>
          </Grid.ColumnDefinitions>
          <StackPanel Grid.Column="0" Margin="0,0,10,0">
            <TextBlock x:Name="ConfirmHeading" Text="Confirmation" Foreground="#FCD34D" FontFamily="Segoe UI" FontSize="12" FontWeight="Bold"/>
            <TextBlock x:Name="ConfirmBody" Text="" Foreground="#FEF3C7" FontFamily="Segoe UI" FontSize="12" Margin="0,3,0,0" TextWrapping="Wrap"/>
          </StackPanel>
          <StackPanel Grid.Column="1" Orientation="Horizontal" VerticalAlignment="Center">
            <Button x:Name="BtnDeny" Style="{StaticResource ActionBtn}" Content="Deny" Background="#334155" Foreground="#E2E8F0" Margin="0,0,6,0"/>
            <Button x:Name="BtnAllow" Style="{StaticResource ActionBtn}" Content="Confirm" Background="#F59E0B" Foreground="#111827"/>
          </StackPanel>
        </Grid>
      </Border>

      <!-- Command input composer -->
      <Border Margin="0,9,0,0" Background="#162033" BorderBrush="#334155" BorderThickness="1" CornerRadius="11" Padding="10,6">
        <Grid>
          <Grid.ColumnDefinitions>
            <ColumnDefinition Width="*"/>
            <ColumnDefinition Width="Auto"/>
          </Grid.ColumnDefinitions>
          <Grid Grid.Column="0">
            <TextBlock x:Name="PlaceholderText" Text="Ask Neko..." Foreground="#64748B" FontFamily="Segoe UI" FontSize="13" VerticalAlignment="Center" IsHitTestVisible="False"/>
            <TextBox x:Name="InputBox" Background="Transparent" Foreground="#F8FAFC" CaretBrush="#38BDF8" BorderThickness="0" FontFamily="Segoe UI" FontSize="13" VerticalContentAlignment="Center" AcceptsReturn="False"/>
          </Grid>
          <Button Grid.Column="1" x:Name="BtnSend" Style="{StaticResource ActionBtn}" Content="Send" Background="#0EA5E9" Foreground="#082F49" Margin="8,0,0,0" Padding="12,5"/>
        </Grid>
      </Border>

      <TextBlock x:Name="FooterHint" Text="" Foreground="#64748B" FontFamily="Segoe UI" FontSize="10.5" Margin="4,6,4,0"/>
    </StackPanel>
  </Border>
</Window>
"@

$reader = [System.Xml.XmlReader]::Create((New-Object System.IO.StringReader $xaml))
$window = [Windows.Markup.XamlReader]::Load($reader)

$dragBar = $window.FindName("DragBar")
$statusDot = $window.FindName("StatusDot")
$brandLabel = $window.FindName("BrandLabel")
$statusText = $window.FindName("StatusText")
$btnGuide = $window.FindName("BtnGuide")
$btnBackground = $window.FindName("BtnBackground")
$btnDryRun = $window.FindName("BtnDryRun")
$btnDrive = $window.FindName("BtnDrive")
$btnClear = $window.FindName("BtnClear")
$btnMic = $window.FindName("BtnMic")
$btnStop = $window.FindName("BtnStop")
$activityCard = $window.FindName("ActivityCard")
$sayText = $window.FindName("SayText")
$stepLog = $window.FindName("StepLog")
$confirmCard = $window.FindName("ConfirmCard")
$confirmHeading = $window.FindName("ConfirmHeading")
$confirmBody = $window.FindName("ConfirmBody")
$btnAllow = $window.FindName("BtnAllow")
$btnDeny = $window.FindName("BtnDeny")
$placeholderText = $window.FindName("PlaceholderText")
$inputBox = $window.FindName("InputBox")
$btnSend = $window.FindName("BtnSend")
$footerHint = $window.FindName("FooterHint")

# Apply UTF-8 i18n labels
$brandLabel.Text = $script:S.brand
$statusText.Text = $script:S.status_idle
$btnGuide.Content = $script:S.mode_guide
$btnBackground.Content = $script:S.mode_background
$btnDryRun.Content = $script:S.mode_dry_run
$btnDrive.Content = $script:S.mode_drive
$btnClear.Content = $script:S.btn_clear
$btnMic.Content = $script:S.btn_mic
$btnStop.Content = $script:S.btn_stop
$btnSend.Content = $script:S.btn_send
$btnAllow.Content = $script:S.btn_allow
$btnDeny.Content = $script:S.btn_deny
$placeholderText.Text = $script:S.placeholder
$footerHint.Text = $script:S.hint_footer

# Position top-center of primary work area
$wa = [System.Windows.SystemParameters]::WorkArea
$window.Left = [Math]::Max($wa.Left + 16, $wa.Left + ($wa.Width - $window.Width) / 2)
$window.Top = $wa.Top + 18

$script:activeMode = $initialMode
$script:pendingKind = ""
$script:pendingRequestId = ""
$script:recentSteps = New-Object 'System.Collections.Generic.List[string]'

$brushConverter = New-Object System.Windows.Media.BrushConverter
function Brush([string]$hex) { return $brushConverter.ConvertFromString($hex) }

function Update-ModeButtons([string]$mode) {
  $script:activeMode = $mode
  $map = @{ "guide" = $btnGuide; "background" = $btnBackground; "dry-run" = $btnDryRun; "drive" = $btnDrive }
  foreach ($k in $map.Keys) {
    $b = $map[$k]
    if ($k -eq $mode) {
      $b.Background = Brush $(if ($k -eq "drive") { "#0284C7" } elseif ($k -eq "guide") { "#059669" } else { "#334155" })
      $b.Foreground = Brush "#F8FAFC"
    } else {
      $b.Background = Brush "#1E293B"
      $b.Foreground = Brush "#94A3B8"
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

$dragBar.Add_MouseLeftButtonDown({ try { $window.DragMove() } catch {} })
$inputBox.Add_TextChanged({
  $placeholderText.Visibility = if ([string]::IsNullOrEmpty($inputBox.Text)) { [System.Windows.Visibility]::Visible } else { [System.Windows.Visibility]::Collapsed }
})
$inputBox.Add_KeyDown({
  param($s, $e)
  if ($e.Key -eq [System.Windows.Input.Key]::Return) {
    $e.Handled = $true
    Submit-Composer
  } elseif ($e.Key -eq [System.Windows.Input.Key]::Escape) {
    $inputBox.Text = ""
  }
})
$btnSend.Add_Click({ Submit-Composer })
$btnGuide.Add_Click({ Emit-HudEvent @{ event = "mode_change"; mode = "guide" } })
$btnBackground.Add_Click({ Emit-HudEvent @{ event = "mode_change"; mode = "background" } })
$btnDryRun.Add_Click({ Emit-HudEvent @{ event = "mode_change"; mode = "dry-run" } })
$btnDrive.Add_Click({ Emit-HudEvent @{ event = "mode_change"; mode = "drive" } })
$btnClear.Add_Click({ Emit-HudEvent @{ event = "clear_guide" } })
$btnMic.Add_Click({ Emit-HudEvent @{ event = "voice_toggle" } })
$btnStop.Add_Click({
  $confirmCard.Visibility = [System.Windows.Visibility]::Collapsed
  $script:pendingKind = ""
  $script:pendingRequestId = ""
  Emit-HudEvent @{ event = "stop" }
})
$btnAllow.Add_Click({
  if ($script:pendingKind -eq "confirm") {
    Emit-HudEvent @{ event = "confirm_reply"; requestId = $script:pendingRequestId; approved = $true }
  } elseif ($script:pendingKind -eq "consent") {
    Emit-HudEvent @{ event = "consent_reply"; requestId = $script:pendingRequestId; approved = $true }
  }
  $confirmCard.Visibility = [System.Windows.Visibility]::Collapsed
  $script:pendingKind = ""
  $script:pendingRequestId = ""
})
$btnDeny.Add_Click({
  if ($script:pendingKind -eq "confirm") {
    Emit-HudEvent @{ event = "confirm_reply"; requestId = $script:pendingRequestId; approved = $false }
  } elseif ($script:pendingKind -eq "consent") {
    Emit-HudEvent @{ event = "consent_reply"; requestId = $script:pendingRequestId; approved = $false }
  }
  $confirmCard.Visibility = [System.Windows.Visibility]::Collapsed
  $script:pendingKind = ""
  $script:pendingRequestId = ""
})

$script:hwnd = [IntPtr]::Zero
$script:timer = New-Object System.Windows.Threading.DispatcherTimer
$script:timer.Interval = [TimeSpan]::FromMilliseconds(30)
$window.Add_SourceInitialized({
  $interop = New-Object System.Windows.Interop.WindowInteropHelper($window)
  $script:hwnd = $interop.Handle
  try {
    [void][NekoHudNative]::SetWindowDisplayAffinity($script:hwnd, [NekoHudNative]::WDA_EXCLUDEFROMCAPTURE)
    $ex = [NekoHudNative]::GetWindowLong($script:hwnd, [NekoHudNative]::GWL_EXSTYLE)
    [void][NekoHudNative]::SetWindowLong($script:hwnd, [NekoHudNative]::GWL_EXSTYLE, ($ex -bor [NekoHudNative]::WS_EX_TOOLWINDOW))
    [void][NekoHudNative]::RegisterHotKey($script:hwnd, [NekoHudNative]::HOTKEY_SUMMON_ID, ([NekoHudNative]::MOD_CONTROL -bor [NekoHudNative]::MOD_ALT -bor [NekoHudNative]::MOD_NOREPEAT), [NekoHudNative]::VK_N)
    [NekoHudNative]::AttachHotkeyHook($script:hwnd)
  } catch {}
  [NekoHudStdinPump]::Start()
  $script:timer.Start()
  Emit-HudEvent @{ event = "ready"; pid = $PID }
})

$script:timer.Add_Tick({
  try {
    if ([NekoHudStdinPump]::Eof) {
      $script:timer.Stop()
      $window.Close()
      return
    }
    if ([System.Threading.Interlocked]::Exchange([ref][NekoHudNative]::HotkeyTriggered, 0) -eq 1) {
      [void]$window.Activate()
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
          $statusText.Text = if ($detail -and $detail.Length -le 48) { $detail } else { $label }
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
          $statusDot.Fill = Brush $dotHex
        }
        "mode" {
          Update-ModeButtons ([string]$msg.mode)
        }
        "say" {
          $sayText.Text = [string]$msg.text
          $activityCard.Visibility = [System.Windows.Visibility]::Visible
        }
        "step" {
          $line = [string]$msg.text
          if ($line) {
            $script:recentSteps.Add($line)
            while ($script:recentSteps.Count -gt 3) { $script:recentSteps.RemoveAt(0) }
            $stepLog.Text = ($script:recentSteps.ToArray() -join "`n")
            $activityCard.Visibility = [System.Windows.Visibility]::Visible
          }
        }
        "partial_transcript" {
          $inputBox.Text = [string]$msg.text
          $inputBox.CaretIndex = $inputBox.Text.Length
        }
        "voice_state" {
          $active = [bool]$msg.active
          $btnMic.Content = if ($active) { $script:S.btn_mic_on } else { $script:S.btn_mic }
          $btnMic.Background = Brush $(if ($active) { "#0369A1" } else { "#1E293B" })
          $btnMic.Foreground = Brush $(if ($active) { "#F0F9FF" } else { "#38BDF8" })
        }
        "confirm_request" {
          $script:pendingKind = "confirm"
          $script:pendingRequestId = [string]$msg.requestId
          $confirmHeading.Text = $script:S.confirm_title
          $confirmBody.Text = ([string]$msg.actionText + "`n" + [string]$msg.reason)
          $confirmCard.Visibility = [System.Windows.Visibility]::Visible
        }
        "consent_request" {
          $script:pendingKind = "consent"
          $script:pendingRequestId = [string]$msg.requestId
          $confirmHeading.Text = $script:S.consent_title
          $confirmBody.Text = [string]$msg.disclosure
          $confirmCard.Visibility = [System.Windows.Visibility]::Visible
        }
        "focus_composer" {
          [void]$window.Activate()
          [void]$inputBox.Focus()
        }
        "exit" {
          $script:timer.Stop()
          $window.Close()
          return
        }
      }
    }
  } catch {}
})

try {
  [void]$window.ShowDialog()
} catch {
  [Console]::Error.WriteLine($_.Exception.ToString())
  [Console]::Error.Flush()
  throw
} finally {
  $script:timer.Stop()
  if ($script:hwnd -ne [IntPtr]::Zero) {
    try { [void][NekoHudNative]::UnregisterHotKey($script:hwnd, [NekoHudNative]::HOTKEY_SUMMON_ID) } catch {}
  }
  Emit-HudEvent @{ event = "closed" }
}
