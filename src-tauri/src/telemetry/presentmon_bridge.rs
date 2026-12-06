//! Download the standalone x64 console executable from the official PresentMon 2.6.x release.
//! Place it at `src-tauri/binaries/PresentMon-x86_64-pc-windows-msvc.exe`.

use std::{
    collections::{HashMap, VecDeque},
    sync::{Arc, RwLock},
    time::{Duration, Instant},
};

use crate::contracts::FpsMetrics;

#[cfg(windows)]
use {
    super::{capabilities::can_capture_etw, lhm_bridge::KillOnCloseJob},
    tauri::async_runtime::JoinHandle,
    tauri_plugin_shell::process::{CommandChild, CommandEvent},
    windows::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowThreadProcessId},
};

const WINDOW: Duration = Duration::from_secs(3);
const STALE: Duration = Duration::from_millis(2500);

pub type PresentMonSnapshotStore = Arc<RwLock<PresentMonSnapshot>>;

pub struct PresentMonSnapshot {
    pub available: bool,
    pub fps: FpsMetrics,
}

impl Default for PresentMonSnapshot {
    fn default() -> Self {
        Self {
            available: false,
            fps: empty_metrics(),
        }
    }
}

fn empty_metrics() -> FpsMetrics {
    FpsMetrics {
        active_process: None,
        current_fps: None,
        one_percent_low_fps: None,
        avg_frame_time_ms: None,
        gpu_busy_ms: None,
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
pub(crate) fn start(
    app: &tauri::AppHandle,
    store: PresentMonSnapshotStore,
    job: &KillOnCloseJob,
) -> Option<PresentMonCapture> {
    if !can_capture_etw() {
        return None;
    }

    let command = super::sidecar(app, "PresentMon").ok()?.args([
        "--output_stdout",
        "--no_console_stats",
        "--v2_metrics",
        "--qpc_time_ms",
        // A killed CLI can leave its ETW session running. Reuse only our own name.
        "--session_name",
        "Privastica-PresentMon",
        "--stop_existing_session",
    ]);
    let (mut events, child) = command.spawn().ok()?;
    if job.assign_process(child.pid()).is_err() {
        let _ = child.kill();
        return None;
    }

    let _ = store.write().map(|mut snapshot| snapshot.available = true);
    let session = CaptureSession {
        store,
        child: Some(child),
    };
    let task = tauri::async_runtime::spawn(async move {
        let session = session;
        let mut parser = PresentMonCsv::default();
        let mut tracker = ForegroundFrames::default();
        let mut tick = tokio::time::interval(Duration::from_millis(250));
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        let own_pid = std::process::id();

        loop {
            tokio::select! {
                biased;
                _ = tick.tick() => {
                    let now = Instant::now();
                    tracker.set_foreground(foreground_pid().filter(|pid| *pid != own_pid), now);
                    let fps = tracker.metrics(now);
                    if let Ok(mut snapshot) = session.store.write() {
                        snapshot.fps = fps;
                    }
                }
                event = events.recv() => match event {
                    Some(CommandEvent::Stdout(line)) => {
                        if let Some(row) = parser.frame(&line) {
                            tracker.push(row, Instant::now());
                        }
                    }
                    Some(CommandEvent::Terminated(_) | CommandEvent::Error(_)) | None => break,
                    _ => {}
                }
            }
        }
    });
    Some(PresentMonCapture(task))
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
        if let Ok(mut snapshot) = self.store.write() {
            *snapshot = PresentMonSnapshot::default();
        }
    }
}

#[cfg(windows)]
fn foreground_pid() -> Option<u32> {
    // Neither call retains the window handle or the output pointer.
    unsafe {
        let hwnd = GetForegroundWindow();
        if hwnd.is_invalid() {
            return None;
        }
        let mut pid = 0;
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        (pid != 0).then_some(pid)
    }
}

#[derive(Default)]
struct PresentMonCsv {
    columns: HashMap<Vec<u8>, usize>,
    width: usize,
    record: csv::ByteRecord,
}

struct FrameRow<'a> {
    pid: u32,
    application: &'a [u8],
    start_ms: f64,
    gpu_busy_ms: Option<f64>,
    displayed: bool,
    swap_chain: u64,
}

impl PresentMonCsv {
    fn frame(&mut self, line: &[u8]) -> Option<FrameRow<'_>> {
        let mut reader = csv::ReaderBuilder::new()
            .has_headers(false)
            .buffer_capacity(line.len().max(1))
            .trim(csv::Trim::All)
            .from_reader(line);
        if !reader.read_byte_record(&mut self.record).ok()? {
            return None;
        }

        if self.record.iter().any(|field| field == b"ProcessID")
            && self.record.iter().any(|field| field == b"Application")
        {
            // Map every column, including optional CPU/GPU time and frame type metadata.
            self.columns = self
                .record
                .iter()
                .enumerate()
                .map(|(index, field)| (field.to_vec(), index))
                .collect();
            self.width = self.record.len();
            return None;
        }
        if self.record.len() != self.width {
            return None;
        }

        let field = |name: &[u8]| self.record.get(*self.columns.get(name)?);
        let number = |value: Option<&[u8]>| {
            let value: f64 = std::str::from_utf8(value?).ok()?.parse().ok()?;
            (value.is_finite() && value >= 0.0).then_some(value)
        };
        let application = field(b"Application")?;
        let pid = std::str::from_utf8(field(b"ProcessID")?)
            .ok()?
            .parse()
            .ok()?;
        let start_ms = number(field(b"CPUStartQPCTime"))
            .or_else(|| number(field(b"CPUStartTimeInMs")))
            .or_else(|| number(field(b"TimeInMs")))
            // Without --qpc_time_ms, PresentMon 2.6's CPUStartTime is in seconds.
            .or_else(|| number(field(b"CPUStartTime")).map(|seconds| seconds * 1000.0))?;
        let swap_chain = field(b"SwapChainAddress")
            .and_then(|value| value.strip_prefix(b"0x"))
            .and_then(|value| u64::from_str_radix(std::str::from_utf8(value).ok()?, 16).ok())
            .unwrap_or(0);
        Some(FrameRow {
            pid,
            application,
            start_ms,
            gpu_busy_ms: number(field(b"GPUBusy").or_else(|| field(b"MsGPUBusy"))),
            displayed: number(field(b"DisplayedTime")).is_some_and(|value| value > 0.0),
            swap_chain,
        })
    }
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
}

impl ProcessFrames {
    fn new(pid: u32, application: &[u8]) -> Self {
        let application = String::from_utf8_lossy(application).into_owned();
        let shell = [
            "explorer.exe",
            "dwm.exe",
            "shellexperiencehost.exe",
            "startmenuexperiencehost.exe",
            "searchhost.exe",
        ]
        .iter()
        .any(|name| application.eq_ignore_ascii_case(name));
        Self {
            pid,
            application,
            shell,
            chains: HashMap::new(),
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

        let mut deltas: Vec<_> = samples.iter().map(|sample| sample.delta_ms).collect();
        let avg_frame_time_ms = deltas.iter().sum::<f64>() / deltas.len() as f64;
        deltas.sort_unstable_by(|a, b| b.total_cmp(a));
        let tail_len = deltas.len().div_ceil(100);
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
        })
    }
}

#[derive(Default)]
struct ForegroundFrames {
    foreground: Option<u32>,
    current: Option<ProcessFrames>,
    held: Option<(ProcessFrames, Instant)>,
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
            .is_some_and(|(process, until)| now < *until && Some(process.pid) == pid)
        {
            self.current = self.held.take().map(|(process, _)| process);
        }
        if let Some(mut previous) = previous
            && !previous.shell
            && previous.metrics(now).is_some()
        {
            self.held = Some((previous, now + WINDOW));
        }
    }

    fn push(&mut self, row: FrameRow<'_>, now: Instant) {
        if Some(row.pid) == self.foreground {
            self.current
                .get_or_insert_with(|| ProcessFrames::new(row.pid, row.application))
                .push(row, now);
        } else if let Some((process, until)) = &mut self.held
            && process.pid == row.pid
            && now < *until
        {
            process.push(row, now);
        }
    }

    fn metrics(&mut self, now: Instant) -> FpsMetrics {
        if self.held.as_ref().is_some_and(|(_, until)| now >= *until) {
            self.held = None;
        }
        let current = match self.current.as_mut() {
            Some(process) => {
                let fps = process.metrics(now);
                if !process.shell
                    && let Some(fps) = fps
                {
                    return fps;
                }
                fps
            }
            None => None,
        };
        self.held
            .as_mut()
            .and_then(|(process, _)| process.metrics(now))
            .or(current)
            .unwrap_or_else(empty_metrics)
    }
}
