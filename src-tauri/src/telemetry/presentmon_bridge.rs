//! Download the standalone x64 console executable from the official PresentMon 2.6.x release.
//! Place it at `src-tauri/binaries/PresentMon-x86_64-pc-windows-msvc.exe`.

use std::{
    collections::{HashMap, VecDeque},
    sync::{Arc, RwLock},
    time::{Duration, Instant},
};

use crate::contracts::{FpsMetrics, FpsStatus};

#[cfg(windows)]
use {
    super::{capabilities::can_capture_etw, lhm_bridge::KillOnCloseJob},
    std::path::Path,
    tauri::async_runtime::JoinHandle,
    tauri_plugin_shell::{
        ShellExt,
        process::{CommandChild, CommandEvent},
    },
    windows::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowThreadProcessId},
};

const WINDOW: Duration = Duration::from_secs(3);
const STALE: Duration = Duration::from_millis(2500);
const HOLD_WINDOW: Duration = Duration::from_secs(12);

pub type PresentMonSnapshotStore = Arc<RwLock<PresentMonSnapshot>>;

pub struct PresentMonSnapshot {
    pub available: bool,
    pub fps: FpsMetrics,
}

impl Default for PresentMonSnapshot {
    fn default() -> Self {
        Self {
            available: false,
            fps: FpsMetrics::with_status(FpsStatus::MissingBinary),
        }
    }
}

#[cfg(windows)]
pub struct PresentMonCapture(JoinHandle<()>);

#[cfg(windows)]
impl PresentMonCapture {
    pub fn stop(&self) {
        self.0.abort();
    }
}

#[cfg(windows)]
impl Drop for PresentMonCapture {
    fn drop(&mut self) {
        self.stop();
    }
}

#[cfg(windows)]
const CHECK_INTERVAL: Duration = Duration::from_secs(2);
#[cfg(windows)]
const IDLE_TIMEOUT: Duration = Duration::from_secs(20);
#[cfg(windows)]
const SESSION_NAME: &str = "Privastica-PresentMon";

#[cfg(windows)]
pub(crate) fn start(
    app: tauri::AppHandle,
    store: PresentMonSnapshotStore,
    job: Arc<KillOnCloseJob>,
    telemetry: super::Telemetry,
) -> Option<PresentMonCapture> {
    let binary = super::sidecar(&app, "PresentMon")
        .ok()
        .map(|command| Path::new(std::process::Command::from(command).get_program()).to_owned());
    let installed = binary.as_ref().is_some_and(|path| path.is_file());
    let permitted = can_capture_etw();
    let status = match (installed, permitted) {
        (false, _) => FpsStatus::MissingBinary,
        (true, false) => FpsStatus::NoPermission,
        (true, true) => FpsStatus::Idle,
    };
    if let Ok(mut snapshot) = store.write() {
        snapshot.available = installed && permitted;
        snapshot.fps = FpsMetrics::with_status(status);
    }
    let binary = binary.filter(|_| permitted)?;

    Some(PresentMonCapture(tauri::async_runtime::spawn(async move {
        use super::os_metrics::ForegroundGpu;
        let mut gpu = None;
        let mut idle_trigger = None;
        loop {
            let changed = telemetry.shared.fps_changed.notified();
            let Some(always) = telemetry.fps_demand() else {
                gpu = None;
                idle_trigger = None;
                changed.await;
                continue;
            };
            let trigger = if always {
                None
            } else {
                tokio::select! {
                    biased;
                    _ = changed => continue,
                    _ = tokio::time::sleep(CHECK_INTERVAL) => {}
                }
                let own_pid = std::process::id();
                let foreground = foreground_window().filter(|(_, pid)| *pid != own_pid);
                let pid = foreground.map(|(_, pid)| pid);
                let busy = telemetry.gpu_is_busy();
                let app_rendering = foreground.is_some_and(|(window, pid)| {
                    fullscreen(window)
                        || gpu
                            .get_or_insert_with(ForegroundGpu::new)
                            .as_mut()
                            .is_some_and(|gpu| gpu.is_rendering(pid))
                });
                if !busy && !app_rendering {
                    idle_trigger = None;
                    continue;
                }
                let trigger = Some((pid, busy, app_rendering));
                if idle_trigger == trigger {
                    continue;
                }
                trigger
            };
            gpu = None;

            match capture(&app, &binary, &store, &job, &telemetry).await {
                CaptureEnd::Idle => idle_trigger = trigger,
                CaptureEnd::Inactive => idle_trigger = None,
                CaptureEnd::Failed => {
                    // Back off on a missing sidecar or unusable ETW session.
                    tokio::time::sleep(Duration::from_secs(10)).await;
                }
            }
        }
    })))
}

#[cfg(windows)]
enum CaptureEnd {
    Idle,
    Inactive,
    Failed,
}

#[cfg(windows)]
async fn capture(
    app: &tauri::AppHandle,
    binary: &Path,
    store: &PresentMonSnapshotStore,
    job: &KillOnCloseJob,
    telemetry: &super::Telemetry,
) -> CaptureEnd {
    if telemetry.fps_demand().is_none() {
        return CaptureEnd::Inactive;
    }
    let installed = binary.is_file();
    if let Ok(mut snapshot) = store.write() {
        snapshot.available = installed;
        snapshot.fps = FpsMetrics::with_status(if installed {
            FpsStatus::Idle
        } else {
            FpsStatus::MissingBinary
        });
    }
    if !installed {
        return CaptureEnd::Failed;
    }
    let result = app
        .shell()
        .command(binary)
        .args([
            "--output_stdout",
            "--no_console_stats",
            "--v2_metrics",
            "--qpc_time_ms",
            "--session_name",
            SESSION_NAME,
            "--stop_existing_session",
        ])
        .spawn();
    let (mut events, child) = match result {
        Ok(process) => process,
        Err(error) => {
            eprintln!("Could not start PresentMon: {error}");
            return CaptureEnd::Failed;
        }
    };
    if let Err(error) = job.assign_process(child.pid()) {
        let _ = child.kill();
        stop_etw_session();
        eprintln!("Could not attach PresentMon to its job: {error}");
        return CaptureEnd::Failed;
    }

    let _session = CaptureSession {
        store: store.clone(),
        child: Some(child),
    };
    let mut parser = PresentMonCsv::default();
    let mut tracker = ForegroundFrames::default();
    let mut tick = tokio::time::interval(Duration::from_millis(250));
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    let own_pid = std::process::id();
    let mut last_3d_frame = tokio::time::Instant::now();
    let idle_at = tokio::time::sleep_until(last_3d_frame + IDLE_TIMEOUT);
    let changed = telemetry.shared.fps_changed.notified();
    tokio::pin!(idle_at, changed);
    loop {
        tokio::select! {
            biased;
            _ = &mut changed => {
                if telemetry.fps_demand().is_none() {
                    return CaptureEnd::Inactive;
                }
                changed.set(telemetry.shared.fps_changed.notified());
            }
            _ = &mut idle_at => {
                let deadline = last_3d_frame + IDLE_TIMEOUT;
                let now = tokio::time::Instant::now();
                if now >= deadline {
                    if telemetry.fps_demand() != Some(true) {
                        return CaptureEnd::Idle;
                    }
                    idle_at.as_mut().reset(now + IDLE_TIMEOUT);
                } else {
                    idle_at.as_mut().reset(deadline);
                }
            }
            _ = tick.tick() => {
                let now = Instant::now();
                tracker.set_foreground(foreground_pid().filter(|pid| *pid != own_pid), now);
                if let Ok(mut snapshot) = store.write() {
                    snapshot.fps = tracker.metrics(now);
                }
            }
            event = events.recv() => match event {
                Some(CommandEvent::Stdout(line)) => {
                    if let Some(row) = parser.frame(&line)
                        && row.pid != own_pid && row.is_3d && !is_shell(row.application)
                    {
                        last_3d_frame = tokio::time::Instant::now();
                        tracker.push(row, Instant::now());
                    }
                }
                Some(CommandEvent::Stderr(line)) => {
                    eprintln!("PresentMon: {}", String::from_utf8_lossy(&line).trim_end());
                }
                Some(CommandEvent::Terminated(_) | CommandEvent::Error(_)) | None => {
                    return CaptureEnd::Failed;
                }
                _ => {}
            }
        }
    }
}

#[cfg(windows)]
struct CaptureSession {
    store: PresentMonSnapshotStore,
    child: Option<CommandChild>,
}

#[cfg(windows)]
impl Drop for CaptureSession {
    fn drop(&mut self) {
        if let Some(child) = self.child.take() {
            let _ = child.kill();
        }
        stop_etw_session();
        if let Ok(mut snapshot) = self.store.write() {
            snapshot.fps = FpsMetrics::with_status(FpsStatus::Idle);
        }
    }
}

#[cfg(windows)]
fn stop_etw_session() {
    use windows::{Win32::System::Diagnostics::Etw::*, core::w};

    #[repr(C)]
    struct SessionProperties {
        properties: EVENT_TRACE_PROPERTIES,
        session_name: [u16; 1024],
    }
    let mut buffer = SessionProperties {
        properties: EVENT_TRACE_PROPERTIES::default(),
        session_name: [0; 1024],
    };
    buffer.properties.Wnode.BufferSize = size_of::<SessionProperties>() as u32;
    buffer.properties.LoggerNameOffset =
        std::mem::offset_of!(SessionProperties, session_name) as u32;
    // A killed PresentMon process can leave the named ETW session and buffers alive.
    unsafe {
        let result = ControlTraceW(
            CONTROLTRACE_HANDLE::default(),
            w!("Privastica-PresentMon"),
            &mut buffer.properties,
            EVENT_TRACE_CONTROL_STOP,
        );
        use windows::Win32::Foundation::{ERROR_SUCCESS, ERROR_WMI_INSTANCE_NOT_FOUND};
        if !matches!(result, ERROR_SUCCESS | ERROR_WMI_INSTANCE_NOT_FOUND) {
            eprintln!("Could not stop the PresentMon ETW session: {}", result.0);
        }
    }
}

#[cfg(windows)]
fn foreground_pid() -> Option<u32> {
    let window = unsafe { GetForegroundWindow() };
    window_pid(window)
}

#[cfg(windows)]
fn window_pid(window: windows::Win32::Foundation::HWND) -> Option<u32> {
    if window.is_invalid() {
        return None;
    }
    let mut pid = 0;
    unsafe { GetWindowThreadProcessId(window, Some(&mut pid)) };
    (pid != 0).then_some(pid)
}

#[cfg(windows)]
fn foreground_window() -> Option<(windows::Win32::Foundation::HWND, u32)> {
    use windows::{
        Win32::{
            Foundation::CloseHandle,
            System::Threading::{
                OpenProcess, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
                QueryFullProcessImageNameW,
            },
            UI::WindowsAndMessaging::{GetDesktopWindow, GetShellWindow},
        },
        core::PWSTR,
    };
    let window = unsafe { GetForegroundWindow() };
    if window == unsafe { GetDesktopWindow() } || window == unsafe { GetShellWindow() } {
        return None;
    }
    let pid = window_pid(window)?;
    if pid == std::process::id() {
        return None;
    }
    let mut path = [0u16; 1024];
    let mut len = path.len() as u32;
    unsafe {
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let result = QueryFullProcessImageNameW(
            process,
            PROCESS_NAME_WIN32,
            PWSTR(path.as_mut_ptr()),
            &mut len,
        );
        let _ = CloseHandle(process);
        result.ok()?;
    }
    let name = path[..len as usize]
        .rsplit(|unit| *unit == u16::from(b'\\'))
        .next()?;
    let name = String::from_utf16_lossy(name);
    (!is_shell(name.as_bytes())).then_some((window, pid))
}

#[cfg(windows)]
fn fullscreen(window: windows::Win32::Foundation::HWND) -> bool {
    use windows::Win32::{
        Foundation::RECT,
        Graphics::Gdi::{GetMonitorInfoW, MONITOR_DEFAULTTONULL, MONITORINFO, MonitorFromWindow},
        UI::WindowsAndMessaging::{GWL_STYLE, GetWindowLongW, GetWindowRect, WS_CAPTION},
    };
    let mut rect = RECT::default();
    let mut monitor = MONITORINFO {
        cbSize: size_of::<MONITORINFO>() as u32,
        ..Default::default()
    };
    unsafe {
        let style = GetWindowLongW(window, GWL_STYLE) as u32;
        if style & WS_CAPTION.0 == WS_CAPTION.0
            || GetWindowRect(window, &mut rect).is_err()
            || !GetMonitorInfoW(
                MonitorFromWindow(window, MONITOR_DEFAULTTONULL),
                &mut monitor,
            )
            .as_bool()
        {
            return false;
        }
    }
    let full = monitor.rcMonitor;
    rect.left <= full.left
        && rect.top <= full.top
        && rect.right >= full.right
        && rect.bottom >= full.bottom
}

fn is_shell(application: &[u8]) -> bool {
    [
        b"explorer.exe".as_slice(),
        b"dwm.exe",
        b"shellexperiencehost.exe",
        b"startmenuexperiencehost.exe",
        b"searchhost.exe",
        b"searchapp.exe",
        b"lockapp.exe",
        b"taskmgr.exe",
        b"msedgewebview2.exe",
    ]
    .iter()
    .any(|name| application.eq_ignore_ascii_case(name))
}

#[derive(Default)]
struct PresentMonCsv {
    columns: Vec<Option<Column>>,
}

#[derive(Clone, Copy)]
#[repr(usize)]
enum Column {
    Pid,
    Application,
    QpcTime,
    CpuStartMs,
    TimeMs,
    CpuStartSec,
    SwapChain,
    GpuBusy,
    LegacyGpuBusy,
    DisplayedTime,
    Runtime,
}

impl Column {
    const COUNT: usize = Self::Runtime as usize + 1;

    fn from_header(name: &[u8]) -> Option<Self> {
        Some(match name {
            b"ProcessID" => Self::Pid,
            b"Application" => Self::Application,
            b"CPUStartQPCTime" => Self::QpcTime,
            b"CPUStartTimeInMs" => Self::CpuStartMs,
            b"TimeInMs" => Self::TimeMs,
            b"CPUStartTime" => Self::CpuStartSec,
            b"SwapChainAddress" => Self::SwapChain,
            b"GPUBusy" => Self::GpuBusy,
            b"MsGPUBusy" => Self::LegacyGpuBusy,
            b"DisplayedTime" => Self::DisplayedTime,
            b"PresentRuntime" | b"Runtime" => Self::Runtime,
            _ => return None,
        })
    }
}

struct FrameRow<'a> {
    pid: u32,
    application: &'a [u8],
    start_ms: f64,
    gpu_busy_ms: Option<f64>,
    displayed: bool,
    swap_chain: u64,
    #[cfg(windows)]
    is_3d: bool,
}

impl PresentMonCsv {
    fn frame<'a>(&mut self, line: &'a [u8]) -> Option<FrameRow<'a>> {
        let line = line.strip_prefix(b"\xef\xbb\xbf").unwrap_or(line);
        let fields = self.row_fields(line);
        let field = |column: Column| fields?[column as usize];
        let pid = field(Column::Pid).and_then(|raw| std::str::from_utf8(raw).ok()?.parse().ok());
        let Some(pid) = pid else {
            if line
                .windows(b"ProcessID".len())
                .any(|bytes| bytes == b"ProcessID")
                && line
                    .windows(b"Application".len())
                    .any(|bytes| bytes == b"Application")
            {
                let mut columns = Vec::new();
                let mut rest = Some(line);
                while let Some(input) = rest {
                    let (field, next) = split_csv_field(input)?;
                    columns.push(Column::from_header(field));
                    rest = next;
                }
                if columns
                    .iter()
                    .any(|column| matches!(column, Some(Column::Pid)))
                    && columns
                        .iter()
                        .any(|column| matches!(column, Some(Column::Application)))
                {
                    self.columns = columns;
                }
            }
            return None;
        };
        let number = |raw: Option<&[u8]>| {
            let value: f64 = std::str::from_utf8(raw?).ok()?.parse().ok()?;
            (value.is_finite() && value >= 0.0).then_some(value)
        };
        let start_ms = number(field(Column::QpcTime))
            .or_else(|| number(field(Column::CpuStartMs)))
            .or_else(|| number(field(Column::TimeMs)))
            // Without --qpc_time_ms, PresentMon 2.6's CPUStartTime is in seconds.
            .or_else(|| number(field(Column::CpuStartSec)).map(|seconds| seconds * 1000.0))?;
        let swap_chain = field(Column::SwapChain)
            .and_then(|value| value.strip_prefix(b"0x"))
            .and_then(|value| u64::from_str_radix(std::str::from_utf8(value).ok()?, 16).ok())
            .unwrap_or(0);
        let gpu_busy_ms = number(field(Column::GpuBusy).or_else(|| field(Column::LegacyGpuBusy)));
        Some(FrameRow {
            pid,
            application: field(Column::Application)?,
            start_ms,
            gpu_busy_ms,
            displayed: number(field(Column::DisplayedTime)).is_some_and(|value| value > 0.0),
            swap_chain,
            #[cfg(windows)]
            is_3d: matches!(field(Column::Runtime), Some(b"DXGI" | b"D3D9"))
                || gpu_busy_ms.is_some_and(|busy| busy > 0.0),
        })
    }

    fn row_fields<'a>(&self, line: &'a [u8]) -> Option<[Option<&'a [u8]>; Column::COUNT]> {
        let mut rest = Some(line);
        let mut fields = [None; Column::COUNT];
        for column in &self.columns {
            let (field, next) = split_csv_field(rest?)?;
            if let Some(column) = column {
                fields[*column as usize] = Some(field);
            }
            rest = next;
        }
        rest.is_none().then_some(fields)
    }
}

fn split_csv_field(input: &[u8]) -> Option<(&[u8], Option<&[u8]>)> {
    let input = input.trim_ascii_start();
    if let Some(quoted) = input.strip_prefix(b"\"") {
        let mut start = 0;
        while let Some(offset) = quoted[start..].iter().position(|&byte| byte == b'"') {
            let end = start + offset;
            let after = &quoted[end + 1..];
            if after.starts_with(b"\"") {
                start = end + 2;
                continue;
            }
            let after = after.trim_ascii_start();
            return if after.is_empty() {
                Some((quoted[..end].trim_ascii(), None))
            } else {
                Some((quoted[..end].trim_ascii(), Some(after.strip_prefix(b",")?)))
            };
        }
        return None;
    }
    Some(match input.iter().position(|&byte| byte == b',') {
        Some(end) => (input[..end].trim_ascii_end(), Some(&input[end + 1..])),
        None => (input.trim_ascii_end(), None),
    })
}

struct FrameSample {
    start_ms: f64,
    received: Instant,
    delta_ms: f64,
    gpu_busy_ms: Option<f64>,
    displayed: bool,
}

#[derive(Default)]
struct SwapChainFrames {
    last_frame: Option<(f64, Instant)>,
    samples: VecDeque<FrameSample>,
}

impl SwapChainFrames {
    fn push(&mut self, row: FrameRow<'_>, now: Instant) {
        let previous = self.last_frame;
        if previous.is_some_and(|(start, _)| row.start_ms <= start) {
            return;
        }
        self.last_frame = Some((row.start_ms, now));
        if let Some((start, received)) = previous {
            let delta_ms = row.start_ms - start;
            if now.duration_since(received) > STALE {
                self.samples.clear();
            } else if delta_ms <= 1000.0 {
                self.samples.push_back(FrameSample {
                    start_ms: row.start_ms,
                    received: now,
                    delta_ms,
                    gpu_busy_ms: row.gpu_busy_ms,
                    displayed: row.displayed,
                });
            }
        }

        while self.samples.front().is_some_and(|sample| {
            now.duration_since(sample.received) > WINDOW
                || row.start_ms - sample.start_ms > WINDOW.as_secs_f64() * 1000.0
        }) {
            self.samples.pop_front();
        }
    }

    fn samples(&mut self, now: Instant) -> Option<&VecDeque<FrameSample>> {
        let (_, last_received) = self.last_frame?;
        if now.duration_since(last_received) > STALE {
            return None;
        }
        while self
            .samples
            .front()
            .is_some_and(|sample| now.duration_since(sample.received) > WINDOW)
        {
            self.samples.pop_front();
        }
        (!self.samples.is_empty()).then_some(&self.samples)
    }
}

struct ProcessFrames {
    pid: u32,
    application: String,
    shell: bool,
    chains: HashMap<u64, SwapChainFrames>,
    deltas: Vec<f64>,
}

impl ProcessFrames {
    fn new(pid: u32, application: &[u8]) -> Self {
        let shell = is_shell(application);
        let mut application = String::from_utf8_lossy(application).into_owned();
        if application.contains("\"\"") {
            application = application.replace("\"\"", "\"");
        }
        Self {
            pid,
            application,
            shell,
            chains: HashMap::new(),
            deltas: Vec::new(),
        }
    }

    fn push(&mut self, row: FrameRow<'_>, now: Instant) {
        self.chains
            .entry(row.swap_chain)
            .or_default()
            .push(row, now);
    }

    fn metrics(&mut self, now: Instant) -> Option<FpsMetrics> {
        self.chains.retain(|_, chain| {
            chain
                .last_frame
                .is_some_and(|(_, received)| now.duration_since(received) <= STALE)
        });
        // Mixing swap chains measures the interval between unrelated presents.
        let (_, samples) = self
            .chains
            .iter_mut()
            .filter_map(|(&id, chain)| Some((id, chain.samples(now)?)))
            .max_by_key(|(id, samples)| {
                (
                    samples.iter().filter(|sample| sample.displayed).count(),
                    samples.len(),
                    std::cmp::Reverse(*id),
                )
            })?;

        let deltas = &mut self.deltas;
        deltas.clear();
        deltas.extend(samples.iter().map(|sample| sample.delta_ms));
        let avg_frame_time_ms = deltas.iter().sum::<f64>() / deltas.len() as f64;
        let tail_len = deltas.len().div_ceil(100);
        deltas.select_nth_unstable_by(tail_len - 1, |a, b| b.total_cmp(a));
        let slowest_frame_time_ms = deltas[..tail_len].iter().sum::<f64>() / tail_len as f64;
        let (gpu_total, gpu_count) = samples
            .iter()
            .filter_map(|sample| sample.gpu_busy_ms)
            .fold((0.0, 0), |(sum, count), busy| (sum + busy, count + 1));

        Some(FpsMetrics {
            active_process: Some(self.application.clone()),
            current_fps: Some(1000.0 / avg_frame_time_ms),
            one_percent_low_fps: Some(1000.0 / slowest_frame_time_ms),
            avg_frame_time_ms: Some(avg_frame_time_ms),
            gpu_busy_ms: (gpu_count > 0).then(|| gpu_total / gpu_count as f64),
            status: Some(FpsStatus::Active),
        })
    }
}

#[derive(Default)]
struct ForegroundFrames {
    foreground: Option<u32>,
    current: Option<ProcessFrames>,
    held: Option<(ProcessFrames, Instant, FpsMetrics)>,
}

impl ForegroundFrames {
    fn set_foreground(&mut self, pid: Option<u32>, now: Instant) {
        if self.foreground == pid {
            return;
        }
        self.foreground = pid;
        let previous = self.current.take();
        if self
            .held
            .as_ref()
            .is_some_and(|(process, until, _)| now < *until && Some(process.pid) == pid)
        {
            self.current = self.held.take().map(|(process, _, _)| process);
        }
        if let Some(mut previous) = previous
            && !previous.shell
            && let Some(fps) = previous.metrics(now)
        {
            self.held = Some((previous, now + HOLD_WINDOW, fps));
        }
    }

    fn push(&mut self, row: FrameRow<'_>, now: Instant) {
        if Some(row.pid) == self.foreground {
            self.current
                .get_or_insert_with(|| ProcessFrames::new(row.pid, row.application))
                .push(row, now);
        } else if let Some((process, until, _)) = &mut self.held
            && process.pid == row.pid
            && now < *until
        {
            process.push(row, now);
        }
    }

    fn metrics(&mut self, now: Instant) -> FpsMetrics {
        if self
            .held
            .as_ref()
            .is_some_and(|(_, until, _)| now >= *until)
        {
            self.held = None;
        }
        if let Some(process) = &mut self.current
            && !process.shell
            && let Some(fps) = process.metrics(now)
        {
            return fps;
        }
        if let Some((process, _, held_fps)) = &mut self.held {
            if let Some(fps) = process.metrics(now) {
                *held_fps = fps;
            }
            return held_fps.clone();
        }
        FpsMetrics::with_status(FpsStatus::Idle)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn feed(csv: &str, tracker: &mut ForegroundFrames, now: Instant) {
        let mut parser = PresentMonCsv::default();
        for line in csv.lines() {
            if let Some(frame) = parser.frame(line.as_bytes()) {
                tracker.push(frame, now);
            }
        }
    }

    #[test]
    fn parses_reordered_v26_columns_and_missing_values() {
        let now = Instant::now();
        let mut tracker = ForegroundFrames::default();
        tracker.set_foreground(Some(42), now);
        feed(
            "\u{feff}GPUBusy,ProcessID,SwapChainAddress,Application,DisplayedTime,CPUStartQPCTime,CPUBusy,GPUTime\r\n\
             5,42,0x01,game.exe,10,1000,3,6\r\n\
             99,88,0x01,other.exe,10,1005,3,6\r\n\
             NA,42,0x01,game.exe,NA,1010,NA,\r\n\
             7,42,0x01,game.exe,20,1030,,NA\r\n\
             9,42,0x01,game.exe,10,NA,3,8\r\n\
             ,42,0x01,game.exe,10,1040,3,9\r\n\
             NaN,42,0x01,game.exe,10,1050,3,9\r\n\
             99,42,0x01,game.exe,10,1045,3,9\r\n\
             99,42,0x01,game.exe,10,2100,3,9",
            &mut tracker,
            now,
        );
        let fps = tracker.metrics(now);
        assert_eq!(fps.active_process.as_deref(), Some("game.exe"));
        assert_eq!(fps.avg_frame_time_ms, Some(12.5));
        assert_eq!(fps.current_fps, Some(80.0));
        assert_eq!(fps.one_percent_low_fps, Some(50.0));
        assert_eq!(fps.gpu_busy_ms, Some(7.0));
        assert!(
            tracker
                .metrics(now + STALE + Duration::from_millis(1))
                .current_fps
                .is_none()
        );
    }

    #[test]
    fn accepts_millisecond_and_second_timestamp_headers() {
        for (header, timestamp) in [
            ("CPUStartQPCTime", "25"),
            ("CPUStartTimeInMs", "25"),
            ("TimeInMs", "25"),
            ("CPUStartTime", "0.025"),
        ] {
            let mut parser = PresentMonCsv::default();
            let header = format!("Application,ProcessID,{header},MsGPUBusy");
            assert!(parser.frame(header.as_bytes()).is_none());
            let row = format!("game.exe,42,{timestamp},5");
            let frame = parser.frame(row.as_bytes()).unwrap();
            assert_eq!(frame.start_ms, 25.0);
        }
    }

    #[test]
    fn one_percent_low_averages_the_slowest_frames() {
        let now = Instant::now();
        let mut tracker = ForegroundFrames::default();
        tracker.set_foreground(Some(42), now);
        let mut csv = String::from(
            "Application,CPUStartTime,MsGPUBusy,FrameType,ProcessID\ngame.exe,0,NA,Application,42\n",
        );
        let mut start_ms = 0;
        for delta in [10; 198].into_iter().chain([20, 40]) {
            start_ms += delta;
            csv.push_str(&format!(
                "game.exe,{} ,,Application,42\n",
                f64::from(start_ms) / 1000.0
            ));
        }
        feed(&csv, &mut tracker, now);
        let fps = tracker.metrics(now);
        assert_eq!(fps.avg_frame_time_ms, Some(10.2));
        assert_eq!(fps.one_percent_low_fps, Some(1000.0 / 30.0));
        assert_eq!(fps.gpu_busy_ms, None);
    }

    #[test]
    fn holds_the_last_game_sample_for_twelve_seconds_after_focus_changes() {
        let now = Instant::now();
        let mut tracker = ForegroundFrames::default();
        tracker.set_foreground(Some(42), now);
        feed(
            "Application,ProcessID,CPUStartQPCTime,SwapChainAddress,DisplayedTime\n\
             game.exe,42,1000,0x1,10\n\
             game.exe,42,1003,0x2,NA\n\
             game.exe,42,1010,0x1,10\n\
             game.exe,42,1013,0x2,NA\n\
             game.exe,42,1020,0x1,10",
            &mut tracker,
            now,
        );
        assert_eq!(tracker.metrics(now).current_fps, Some(100.0));

        let focus_change = now + Duration::from_millis(250);
        tracker.set_foreground(Some(18), focus_change);
        feed(
            "Application,ProcessID,CPUStartQPCTime\n\
             explorer.exe,18,1030\n\
             explorer.exe,18,1060",
            &mut tracker,
            focus_change,
        );
        assert_eq!(
            tracker.metrics(focus_change).active_process.as_deref(),
            Some("game.exe")
        );

        let end = focus_change + Duration::from_secs(12);
        let held = tracker.metrics(end - Duration::from_millis(1));
        assert_eq!(held.current_fps, Some(100.0));
        assert_eq!(held.status, Some(FpsStatus::Active));
        let expired = tracker.metrics(end);
        assert_eq!(expired.current_fps, None);
        assert_eq!(expired.status, Some(FpsStatus::Idle));
    }
}
