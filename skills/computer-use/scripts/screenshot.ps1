# Capture the physical virtual desktop and emit a small GIF. Why GIF: NVIDIA NIM accepts png/gif/jpeg, and the
# integrate.api gateway counts the image's base64 toward the prompt-token budget, so the file must stay
# small (base64 < ~180 KB or the request overflows). GIF's indexed colour is tiny for UI screenshots and
# needs no JPEG encoder. Prints `scale` so the driver maps real pixels: real = view / scale.
# NOTE: some antivirus flags screen-capture scripts (false positive). If blocked, run the two inline steps
# in SKILL.md ("capture -> Save png" then "resize file -> Save gif") which scan clean.
param([string]$out = "screen.gif", [int]$width = 768)
# DPI: PER-MONITOR-AWARE v2 so the capture is the FULL physical screen (1920x1080, not the virtualized
# 1536x864 at 125%) and the printed `scale` maps view-coords to PHYSICAL real coords -- the same space the
# acting scripts (inject/mouse) click in. Otherwise vision-grounded clicks miss on a scaled display.
try { Add-Type 'using System;using System.Runtime.InteropServices;public class Dpi{[DllImport("user32.dll")]public static extern bool SetProcessDpiAwarenessContext(IntPtr v);}'; [void][Dpi]::SetProcessDpiAwarenessContext([IntPtr](-4)) } catch {}
Add-Type -AssemblyName System.Windows.Forms,System.Drawing
Add-Type -ReferencedAssemblies System.Drawing @"
using System; using System.Drawing; using System.Runtime.InteropServices; using System.Text;
public static class NekoShotMask {
  delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder sb, int max);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  static readonly string[] Sensitive = new string[] { "1password","bitwarden","keepass","keepassxc","dashlane","lastpass","proton pass","protonpass","credentialuibroker","windows security" };
  static bool Match(string v){ if(string.IsNullOrEmpty(v)) return false; string s=v.ToLowerInvariant(); for(int i=0;i<Sensitive.Length;i++) if(s.Contains(Sensitive[i])) return true; return false; }
  public static void Mask(Bitmap bm, int ox, int oy){
    using(var g=Graphics.FromImage(bm)) using(var br=new SolidBrush(Color.Black)){
      EnumWindows((h,l)=>{ try {
        if(!IsWindowVisible(h)||IsIconic(h)) return true;
        var sb=new StringBuilder(256); GetWindowText(h,sb,sb.Capacity);
        uint pid=0; GetWindowThreadProcessId(h,out pid); string pn="";
        if(pid!=0){ try { pn=System.Diagnostics.Process.GetProcessById((int)pid).ProcessName; } catch {} }
        if(!Match(sb.ToString()) && !Match(pn)) return true;
        RECT r; if(!GetWindowRect(h,out r)) return true;
        int x=Math.Max(0,r.L-ox), y=Math.Max(0,r.T-oy), w=Math.Min(bm.Width,r.R-ox)-x, hh=Math.Min(bm.Height,r.B-oy)-y;
        if(w>0 && hh>0) g.FillRectangle(br,x,y,w,hh);
      } catch {} return true; }, IntPtr.Zero);
    }
  }
}
"@
$s=[System.Windows.Forms.SystemInformation]::VirtualScreen
$full=New-Object System.Drawing.Bitmap $s.Width,$s.Height
$g=[System.Drawing.Graphics]::FromImage($full)
try { $g.CopyFromScreen($s.Left,$s.Top,0,0,$full.Size,[System.Drawing.CopyPixelOperation]::SourceCopy) } finally { $g.Dispose() }
[NekoShotMask]::Mask($full,$s.Left,$s.Top)
$h=[int]($s.Height*$width/$s.Width)
$small=New-Object System.Drawing.Bitmap $width,$h
$g=[System.Drawing.Graphics]::FromImage($small)
try { $g.DrawImage($full,0,0,$width,$h) } finally { $g.Dispose() }
$small.Save($out,[System.Drawing.Imaging.ImageFormat]::Gif)
$full.Dispose(); $small.Dispose()
$scale=[Math]::Round($width/$s.Width,4).ToString([Globalization.CultureInfo]::InvariantCulture)
Write-Output ("saved $out  view=${width}x${h}  screen=$($s.Width)x$($s.Height)  origin=$($s.Left),$($s.Top)  scale=$scale  capture=gdi  delta=unavailable(one-shot)")
