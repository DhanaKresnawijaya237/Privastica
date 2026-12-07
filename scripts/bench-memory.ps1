param(
  [string]$ExePath = "",
  [int]$SettleSeconds = 10,
  [int]$SoakSeconds = 0,
  [switch]$IncludeOverlay,
  [switch]$SkipTrayReopen,
  [int]$CdpPort = 9229
)

$ErrorActionPreference = "Stop"

$repoRoot = Split-Path -Parent $PSScriptRoot
if (-not $ExePath) {
  $ExePath = Join-Path $repoRoot "target\release\privastica.exe"
}
if (-not (Test-Path $ExePath)) {
  throw "Release executable not found at $ExePath. Run 'pnpm tauri build' (or cargo build --release) first."
}

# Stage release exe + sidecars + vcruntime in an isolated temp folder (mirrors installed layout)
$stageDir = Join-Path $env:TEMP ("privastica-bench-" + [Guid]::NewGuid().ToString("N").Substring(0, 8))
$null = New-Item -ItemType Directory -Path $stageDir -Force
Copy-Item $ExePath (Join-Path $stageDir "privastica.exe") -Force
$binDir = Join-Path $repoRoot "src-tauri\binaries"
Copy-Item (Join-Path $binDir "lhm-bridge-x86_64-pc-windows-msvc.exe") (Join-Path $stageDir "lhm-bridge.exe") -Force
if (Test-Path (Join-Path $binDir "PresentMon-x86_64-pc-windows-msvc.exe")) {
  Copy-Item (Join-Path $binDir "PresentMon-x86_64-pc-windows-msvc.exe") (Join-Path $stageDir "PresentMon.exe") -Force
}
foreach ($dll in @("vcruntime140.dll", "vcruntime140_1.dll")) {
  $srcDll = Join-Path $binDir $dll
  if (Test-Path $srcDll) { Copy-Item $srcDll (Join-Path $stageDir $dll) -Force }
}

Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Text;

public static class BenchWin32 {
  public const uint WM_CLOSE = 0x0010;
  public const uint EVENT_MODIFY_STATE = 0x0002;
  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

  [DllImport("user32.dll")]
  public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);

  [DllImport("user32.dll")]
  public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

  [DllImport("user32.dll")]
  public static extern bool IsWindowVisible(IntPtr hWnd);

  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);

  [DllImport("user32.dll")]
  public static extern bool PostMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);

  [DllImport("user32.dll")]
  public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  public static extern IntPtr OpenEvent(uint dwDesiredAccess, bool bInheritHandle, string lpName);

  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern bool SetEvent(IntPtr hEvent);

  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern bool CloseHandle(IntPtr hObject);

  public static IntPtr FindMainWindow(uint pid) {
    IntPtr found = IntPtr.Zero;
    EnumWindows((hwnd, lParam) => {
      uint wpid;
      GetWindowThreadProcessId(hwnd, out wpid);
      if (wpid == pid && IsWindowVisible(hwnd)) {
        var sb = new StringBuilder(128);
        GetWindowText(hwnd, sb, sb.Capacity);
        if (sb.ToString() == "Privastica") {
          found = hwnd;
          return false;
        }
      }
      return true;
    }, IntPtr.Zero);
    return found;
  }

  public static bool SignalShowEvent(uint pid) {
    IntPtr h = OpenEvent(EVENT_MODIFY_STATE, false, "Local\\PrivasticaShowMain-" + pid);
    if (h == IntPtr.Zero) return false;
    try {
      return SetEvent(h);
    } finally {
      CloseHandle(h);
    }
  }
}
"@

function Get-DescendantPids([int]$RootPid) {
  $all = Get-CimInstance Win32_Process -Property ProcessId, ParentProcessId, Name, CommandLine
  $byParent = @{}
  $byPid = @{}
  foreach ($p in $all) {
    $id = [int]$p.ProcessId
    $ppid = [int]$p.ParentProcessId
    $byPid[$id] = $p
    if (-not $byParent.ContainsKey($ppid)) { $byParent[$ppid] = New-Object System.Collections.Generic.List[int] }
    $byParent[$ppid].Add($id)
  }
  $visited = New-Object System.Collections.Generic.HashSet[int]
  $queue = New-Object System.Collections.Generic.Queue[int]
  $null = $visited.Add($RootPid)
  $queue.Enqueue($RootPid)
  while ($queue.Count -gt 0) {
    $cur = $queue.Dequeue()
    if ($byParent.ContainsKey($cur)) {
      foreach ($child in $byParent[$cur]) {
        if ($visited.Add($child)) { $queue.Enqueue($child) }
      }
    }
  }
  $rows = @()
  foreach ($pidItem in $visited) {
    try {
      $proc = Get-Process -Id $pidItem -ErrorAction Stop
      $cim = $byPid[$pidItem]
      $cmd = if ($cim -and $cim.CommandLine) { $cim.CommandLine } else { "" }
      $role = ""
      if ($proc.ProcessName -eq "msedgewebview2") {
        if ($cmd -match '--type=([a-zA-Z0-9_-]+)') {
          $role = $Matches[1]
          if ($role -eq "utility" -and $cmd -match '--utility-sub-type=([a-zA-Z0-9_.-]+)') {
            $sub = $Matches[1] -replace '^.*\.', ''
            $role = "utility:$sub"
          }
        } elseif ($cmd -match '--embedded-browser-webview') {
          $role = "browser"
        } else {
          $role = "webview2"
        }
      }
      $rows += [PSCustomObject]@{
        Pid        = $pidItem
        Name       = $proc.ProcessName
        Role       = $role
        PrivateMB  = [math]::Round($proc.PrivateMemorySize64 / 1MB, 2)
        WorkingMB  = [math]::Round($proc.WorkingSet64 / 1MB, 2)
        PrivateB   = [long]$proc.PrivateMemorySize64
        WorkingB   = [long]$proc.WorkingSet64
      }
    } catch {}
  }
  return ($rows | Sort-Object PrivateB -Descending)
}

function Print-MemorySnapshot([string]$Label, [int]$RootPid) {
  $rows = Get-DescendantPids $RootPid
  $totPriv = [math]::Round((($rows | Measure-Object PrivateB -Sum).Sum) / 1MB, 2)
  $totWs   = [math]::Round((($rows | Measure-Object WorkingB -Sum).Sum) / 1MB, 2)
  $wvCount = ($rows | Where-Object { $_.Name -eq "msedgewebview2" }).Count
  [Console]::WriteLine("")
  [Console]::WriteLine("=== $Label (Processes: $($rows.Count), WebView2: $wvCount) ===")
  $tbl = ($rows | Select-Object Pid, Name, Role, PrivateMB, WorkingMB | Format-Table -AutoSize | Out-String).TrimEnd()
  [Console]::WriteLine($tbl)
  [Console]::WriteLine(("TOTAL => Private: {0:N2} MB | WorkingSet: {1:N2} MB" -f $totPriv, $totWs))
  return [PSCustomObject]@{
    Label     = $Label
    Processes = $rows.Count
    WebView2  = $wvCount
    PrivateMB = $totPriv
    WorkingMB = $totWs
  }
}

function Invoke-CdpEval([int]$Port, [string]$Expression, [string]$UrlFilter = "") {
  $nodeScript = @'
const port = process.env.CDP_PORT;
const filter = process.env.CDP_FILTER || "";
const expr = process.env.CDP_EXPR;
const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
const target = list.find(t => t.type === "page" && (!filter ? !t.url.includes("overlay") : t.url.includes(filter)));
if (!target) throw new Error(`CDP target not found on port ${port}`);
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
const out = await new Promise((resolve, reject) => {
  ws.onmessage = (evt) => {
    const m = JSON.parse(evt.data);
    if (m.id === 1) {
      if (m.error) reject(new Error(m.error.message));
      else if (m.result?.exceptionDetails) reject(new Error(m.result.exceptionDetails.exception?.description || m.result.exceptionDetails.text));
      else resolve(m.result?.result?.value);
    }
  };
  ws.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression: expr, awaitPromise: true, returnByValue: true } }));
});
ws.close();
console.log(JSON.stringify(out ?? null));
'@
  $prevPort = $env:CDP_PORT; $prevFilter = $env:CDP_FILTER; $prevExpr = $env:CDP_EXPR
  $env:CDP_PORT = "$Port"; $env:CDP_FILTER = $UrlFilter; $env:CDP_EXPR = $Expression
  try {
    $raw = $nodeScript | node --input-type=module -
    if ($LASTEXITCODE -ne 0) { throw "CDP eval failed: $raw" }
    return ($raw | ConvertFrom-Json)
  } finally {
    $env:CDP_PORT = $prevPort; $env:CDP_FILTER = $prevFilter; $env:CDP_EXPR = $prevExpr
  }
}

function Wait-ForCdp([int]$Port, [int]$TimeoutMs = 15000) {
  $sw = [System.Diagnostics.Stopwatch]::StartNew()
  while ($sw.ElapsedMilliseconds -lt $TimeoutMs) {
    try {
      $list = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/json" -TimeoutSec 2
      $page = $list | Where-Object { $_.type -eq "page" -and $_.url -notlike "*overlay*" } | Select-Object -First 1
      if ($page) { return $sw.ElapsedMilliseconds }
    } catch {}
    Start-Sleep -Milliseconds 100
  }
  throw "Timed out waiting for CDP on port $Port"
}

function Measure-ReopenLive([int]$Port) {
  $nodeScript = @'
const port = process.env.CDP_PORT;
const t0 = Date.now();
let target = null;
while (Date.now() - t0 < 15000) {
  try {
    const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
    target = list.find(t => t.type === "page" && !t.url.includes("overlay"));
    if (target?.webSocketDebuggerUrl) break;
  } catch {}
  await new Promise(r => setTimeout(r, 25));
}
if (!target) throw new Error("Timed out waiting for reopened CDP target");
const cdpReadyMs = Date.now() - t0;
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
let id = 0;
const pending = new Map();
const consoleErrors = [];
const exceptions = [];
ws.onmessage = (evt) => {
  const m = JSON.parse(evt.data);
  if (m.id && pending.has(m.id)) {
    const { resolve, reject } = pending.get(m.id);
    pending.delete(m.id);
    if (m.error) reject(new Error(m.error.message));
    else resolve(m.result);
  } else if (m.method === "Runtime.exceptionThrown") {
    exceptions.push(m.params.exceptionDetails?.text || "exception");
  } else if (m.method === "Runtime.consoleAPICalled" && m.params.type === "error") {
    consoleErrors.push(m.params.args.map(a => a.value ?? a.description).join(" "));
  }
};
const send = (method, params = {}) => new Promise((resolve, reject) => {
  const mid = ++id;
  pending.set(mid, { resolve, reject });
  ws.send(JSON.stringify({ id: mid, method, params }));
});
await send("Runtime.enable");
let state = null;
while (Date.now() - t0 < 10000) {
  const r = await send("Runtime.evaluate", {
    expression: `(() => {
      const title = document.querySelector('.page-title')?.textContent?.trim() ?? null;
      const cpu = document.querySelector('.metric-primary')?.textContent?.trim() ?? null;
      const gpuCard = [...document.querySelectorAll('.content .card')].find(c => c.querySelector('.card-title')?.textContent?.trim() === 'Graphics');
      const gpu = gpuCard?.querySelector('.card-hw')?.textContent?.trim() ?? null;
      return { ready: Boolean(cpu && /\\d/.test(cpu)), title, cpu, gpu };
    })()`,
    returnByValue: true,
  });
  state = r.result?.value;
  if (state?.ready) break;
  await new Promise(r => setTimeout(r, 25));
}
const totalMs = Date.now() - t0;
ws.close();
console.log(JSON.stringify({ cdpReadyMs, totalMs, state, consoleErrors, exceptions }));
'@
  $prevPort = $env:CDP_PORT
  $env:CDP_PORT = "$Port"
  try {
    $raw = $nodeScript | node --input-type=module -
    if ($LASTEXITCODE -ne 0) { throw "Measure-ReopenLive failed: $raw" }
    return ($raw | ConvertFrom-Json)
  } finally {
    $env:CDP_PORT = $prevPort
  }
}

function Run-JsHeapSoak([int]$Port, [int]$Seconds) {
  $nodeScript = @'
const port = process.env.CDP_PORT;
const seconds = Number(process.env.SOAK_SECONDS || "60");
const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
const target = list.find(t => t.type === "page" && !t.url.includes("overlay"));
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
let id = 0;
const pending = new Map();
ws.onmessage = (evt) => {
  const m = JSON.parse(evt.data);
  if (m.id && pending.has(m.id)) {
    const { resolve, reject } = pending.get(m.id);
    pending.delete(m.id);
    if (m.error) reject(new Error(m.error.message));
    else resolve(m.result);
  }
};
const send = (method, params = {}) => new Promise((resolve, reject) => {
  const mid = ++id;
  pending.set(mid, { resolve, reject });
  ws.send(JSON.stringify({ id: mid, method, params }));
});
await send("Performance.enable");
await send("HeapProfiler.enable");
const readHeap = async () => {
  await send("HeapProfiler.collectGarbage");
  const m = await send("Performance.getMetrics");
  const used = m.metrics.find(x => x.name === "JSHeapUsedSize")?.value ?? 0;
  const total = m.metrics.find(x => x.name === "JSHeapTotalSize")?.value ?? 0;
  return { usedMB: Math.round((used / 1048576) * 100) / 100, totalMB: Math.round((total / 1048576) * 100) / 100 };
};
const startHeap = await readHeap();
await new Promise(r => setTimeout(r, seconds * 1000));
const endHeap = await readHeap();
ws.close();
console.log(JSON.stringify({ seconds, startHeap, endHeap, deltaUsedMB: Math.round((endHeap.usedMB - startHeap.usedMB) * 100) / 100 }));
'@
  $prevPort = $env:CDP_PORT; $prevSoak = $env:SOAK_SECONDS
  $env:CDP_PORT = "$Port"; $env:SOAK_SECONDS = "$Seconds"
  try {
    $raw = $nodeScript | node --input-type=module -
    if ($LASTEXITCODE -ne 0) { throw "JS heap soak failed: $raw" }
    return ($raw | ConvertFrom-Json)
  } finally {
    $env:CDP_PORT = $prevPort; $env:SOAK_SECONDS = $prevSoak
  }
}

$benchAppData = Join-Path $stageDir "appdata"
$null = New-Item -ItemType Directory -Path $benchAppData -Force

$psi = New-Object System.Diagnostics.ProcessStartInfo
$psi.FileName = Join-Path $stageDir "privastica.exe"
$psi.WorkingDirectory = $stageDir
$psi.UseShellExecute = $false
$psi.EnvironmentVariables["WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS"] = "--remote-debugging-port=$CdpPort"
$psi.EnvironmentVariables["WEBVIEW2_USER_DATA_FOLDER"] = (Join-Path $stageDir "wv2")
$psi.EnvironmentVariables["PRIVASTICA_NO_AUTO_ELEVATE"] = "1"
$psi.EnvironmentVariables["APPDATA"] = $benchAppData
$psi.EnvironmentVariables["LOCALAPPDATA"] = $benchAppData

$proc = [System.Diagnostics.Process]::Start($psi)
$results = @()

try {
  $null = Wait-ForCdp $CdpPort 20000
  Start-Sleep -Seconds 2
  # Ensure we are on Overview for consistent Active Overview measurement
  $null = Invoke-CdpEval $CdpPort "(() => { const btn = [...document.querySelectorAll('.nav-btn')].find(b => b.textContent.includes('Overview') || b.getAttribute('title')?.includes('Overview')); btn?.click(); return true; })()"
  Start-Sleep -Seconds $SettleSeconds

  # Verify live telemetry on Active Overview
  $activeCheck = Invoke-CdpEval $CdpPort @"
(() => {
  const gpus = [...document.querySelectorAll('.content .card')].find(c => c.querySelector('.card-title')?.textContent?.trim() === 'Graphics');
  return {
    title: document.querySelector('.page-title')?.textContent?.trim(),
    gpuSubtitle: gpus?.querySelector('.card-hw')?.textContent?.trim() ?? null,
    cpuVal: document.querySelector('.metric-primary')?.textContent?.trim() ?? null,
  };
})()
"@
  Write-Output ("Active Telemetry Check => " + ($activeCheck | ConvertTo-Json -Compress))
  $results += Print-MemorySnapshot "1. Active Overview (${SettleSeconds}s settled)" $proc.Id

  # 2. Close main window to tray
  $hwnd = [BenchWin32]::FindMainWindow([uint32]$proc.Id)
  if ($hwnd -eq [IntPtr]::Zero) { throw "Could not find visible Privastica main window" }
  $null = [BenchWin32]::PostMessage($hwnd, [BenchWin32]::WM_CLOSE, [IntPtr]::Zero, [IntPtr]::Zero)
  Start-Sleep -Seconds $SettleSeconds
  $results += Print-MemorySnapshot "2. Minimized to Tray (${SettleSeconds}s settled)" $proc.Id

  if (-not $SkipTrayReopen) {
    # 3. Reopen main window from tray & measure exact latency without per-poll node spawn overhead
    $signaled = [BenchWin32]::SignalShowEvent([uint32]$proc.Id)
    if (-not $signaled) {
      $null = [BenchWin32]::ShowWindow($hwnd, 5)
    }
    $reopen = Measure-ReopenLive $CdpPort
    Write-Output ("Reopen Latency => cdpReady: {0} ms | liveTelemetry: {1} ms | route: {2} | gpu: {3} | errors: {4} | exceptions: {5}" -f `
      $reopen.cdpReadyMs, $reopen.totalMs, $reopen.state.title, $reopen.state.gpu, $reopen.consoleErrors.Count, $reopen.exceptions.Count)
    Start-Sleep -Seconds $SettleSeconds
    $results += Print-MemorySnapshot "3. Reopened Active (${SettleSeconds}s settled)" $proc.Id

    # 4. Overlay On
    $null = Invoke-CdpEval $CdpPort "(async () => { const { invoke } = window.__TAURI_INTERNALS__; await invoke('update_settings', { patch: { overlayEnabled: true } }); return true; })()"
    Start-Sleep -Seconds 5
    $results += Print-MemorySnapshot "4. Overlay On (5s settled)" $proc.Id

    # 5. Overlay Off
    $null = Invoke-CdpEval $CdpPort "(async () => { const { invoke } = window.__TAURI_INTERNALS__; await invoke('update_settings', { patch: { overlayEnabled: false } }); return true; })()"
    Start-Sleep -Seconds 5
    $results += Print-MemorySnapshot "5. Overlay Off (5s settled)" $proc.Id

    if ($SoakSeconds -gt 0) {
      $soak = Run-JsHeapSoak $CdpPort $SoakSeconds
      Write-Output ("JS Heap Soak (${SoakSeconds}s @ 1Hz) => start: {0} MB -> end: {1} MB (delta: {2} MB)" -f $soak.startHeap.usedMB, $soak.endHeap.usedMB, $soak.deltaUsedMB)
    }

    # Verify separated CPU and GPU pages + all hardware sensors on Sensors page, then restore Overview
    $null = Invoke-CdpEval $CdpPort "(() => { const btn = [...document.querySelectorAll('.nav-btn')].find(b => b.textContent.trim() === 'CPU' || b.getAttribute('title') === 'CPU'); btn?.click(); return true; })()"
    Start-Sleep -Seconds 2
    $cpuCheck = Invoke-CdpEval $CdpPort "(() => ({ title: document.querySelector('.page-title')?.textContent?.trim(), cpuModel: document.querySelector('.card-hw')?.textContent?.trim() ?? null, cores: document.querySelectorAll('[aria-label=\"Per-core CPU utilization\"] li').length }))()"
    Write-Output ("CPU Page Check => " + ($cpuCheck | ConvertTo-Json -Compress))

    $null = Invoke-CdpEval $CdpPort "(() => { const btn = [...document.querySelectorAll('.nav-btn')].find(b => b.textContent.trim() === 'GPU' || b.getAttribute('title') === 'GPU'); btn?.click(); return true; })()"
    Start-Sleep -Seconds 2
    $gpuCheck = Invoke-CdpEval $CdpPort "(() => ({ title: document.querySelector('.page-title')?.textContent?.trim(), activeGpu: document.querySelector('.card-hw')?.textContent?.trim() ?? null, adapters: [...document.querySelectorAll('[aria-label=\"Graphics adapter\"] button')].map(b => b.textContent.trim()) }))()"
    Write-Output ("GPU Page Check => " + ($gpuCheck | ConvertTo-Json -Compress))

    $null = Invoke-CdpEval $CdpPort "(() => { const btn = [...document.querySelectorAll('.nav-btn')].find(b => b.textContent.includes('Sensors')); btn?.click(); return true; })()"
    Start-Sleep -Seconds 2
    $sensorsCheck = Invoke-CdpEval $CdpPort "(() => ({ title: document.querySelector('.page-title')?.textContent?.trim(), rowCount: Number(document.querySelector('[role=\"table\"][aria-label=\"Hardware sensors\"]')?.getAttribute('aria-rowcount') || 0), footer: document.querySelector('.card-foot')?.textContent?.trim() ?? null }))()"
    Write-Output ("Sensors Check => " + ($sensorsCheck | ConvertTo-Json -Compress))

    $null = Invoke-CdpEval $CdpPort "(() => { const btn = [...document.querySelectorAll('.nav-btn')].find(b => b.textContent.includes('Overview')); btn?.click(); return true; })()"
    Start-Sleep -Milliseconds 500
  }

  Write-Output ""
  Write-Output "=== SUMMARY ==="
  $results | Select-Object Label, Processes, WebView2, PrivateMB, WorkingMB | Format-Table -AutoSize | Out-String | Write-Output
} finally {
  if ($proc -and -not $proc.HasExited) {
    try {
      $null = Invoke-CdpEval $CdpPort "(async () => { const { invoke } = window.__TAURI_INTERNALS__; })()"
    } catch {}
    Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue
  }
  Start-Sleep -Milliseconds 600
  # Verify zero orphans in our staged directory
  $orphans = Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($stageDir, [StringComparison]::OrdinalIgnoreCase) }
  if ($orphans) {
    Write-Output "WARNING: Cleaning orphan benchmark processes: $(($orphans | Select-Object -ExpandProperty Name) -join ', ')"
    $orphans | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
  }
  Start-Sleep -Milliseconds 300
  Remove-Item -Recurse -Force -ErrorAction SilentlyContinue $stageDir
}
