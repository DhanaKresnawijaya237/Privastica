use std::{
    fs, io,
    path::{Path, PathBuf},
    sync::Mutex,
};

use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Serialize, Deserialize)]
pub(crate) struct OverlayPosition {
    pub x: i32,
    pub y: i32,
}

#[derive(Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq, Debug)]
#[serde(rename_all = "kebab-case")]
pub(crate) enum Route {
    #[default]
    Overview,
    #[serde(alias = "cpu-gpu")]
    Cpu,
    Gpu,
    Memory,
    Storage,
    NetworkDisplay,
    Sensors,
}

impl Route {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Overview => "overview",
            Self::Cpu => "cpu",
            Self::Gpu => "gpu",
            Self::Memory => "memory",
            Self::Storage => "storage",
            Self::NetworkDisplay => "network-display",
            Self::Sensors => "sensors",
        }
    }
}

#[derive(Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Hash, Debug)]
#[serde(rename_all = "kebab-case")]
pub(crate) enum OverviewRow {
    Processors,
    System,
    Network,
}

const DEFAULT_OVERVIEW_ROWS: [OverviewRow; 3] = [
    OverviewRow::Processors,
    OverviewRow::System,
    OverviewRow::Network,
];

#[derive(Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub(crate) struct Settings {
    pub polling_interval_ms: u64,
    pub last_active_route: Route,
    pub minimize_to_tray_on_close: bool,
    pub launch_on_startup: bool,
    pub auto_elevate: bool,
    pub pinned_sensor_ids: Vec<String>,
    pub always_track_fps: bool,
    pub selected_gpu_id: Option<String>,
    pub overview_row_order: Vec<OverviewRow>,
    pub overlay_enabled: bool,
    pub overlay_position: Option<OverlayPosition>,
    pub overlay_opacity: f64,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            polling_interval_ms: 1000,
            last_active_route: Route::Overview,
            minimize_to_tray_on_close: true,
            launch_on_startup: false,
            auto_elevate: true,
            pinned_sensor_ids: Vec::new(),
            always_track_fps: false,
            selected_gpu_id: None,
            overview_row_order: DEFAULT_OVERVIEW_ROWS.to_vec(),
            overlay_enabled: false,
            overlay_position: None,
            overlay_opacity: 0.9,
        }
    }
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SettingsPatch {
    polling_interval_ms: Option<u64>,
    last_active_route: Option<Route>,
    minimize_to_tray_on_close: Option<bool>,
    launch_on_startup: Option<bool>,
    auto_elevate: Option<bool>,
    pinned_sensor_ids: Option<Vec<String>>,
    always_track_fps: Option<bool>,
    selected_gpu_id: Option<String>,
    overview_row_order: Option<Vec<OverviewRow>>,
    pub overlay_enabled: Option<bool>,
    overlay_opacity: Option<f64>,
}

impl SettingsPatch {
    fn apply(self, settings: &mut Settings) {
        if let Some(value) = self.polling_interval_ms {
            settings.polling_interval_ms = value;
        }
        if let Some(value) = self.last_active_route {
            settings.last_active_route = value;
        }
        if let Some(value) = self.minimize_to_tray_on_close {
            settings.minimize_to_tray_on_close = value;
        }
        if let Some(value) = self.launch_on_startup {
            settings.launch_on_startup = value;
        }
        if let Some(value) = self.auto_elevate {
            settings.auto_elevate = value;
        }
        if let Some(value) = self.pinned_sensor_ids {
            settings.pinned_sensor_ids = value;
        }
        if let Some(value) = self.always_track_fps {
            settings.always_track_fps = value;
        }
        if let Some(value) = self.selected_gpu_id {
            settings.selected_gpu_id = Some(value);
        }
        if let Some(value) = self.overview_row_order {
            settings.overview_row_order = value;
        }
        if let Some(value) = self.overlay_enabled {
            settings.overlay_enabled = value;
        }
        if let Some(value) = self.overlay_opacity {
            settings.overlay_opacity = value;
        }
        settings.normalize();
    }
}

impl Settings {
    fn normalize(&mut self) {
        if !matches!(self.polling_interval_ms, 500 | 1000 | 2000) {
            self.polling_interval_ms = 1000;
        }
        self.overlay_opacity = self.overlay_opacity.clamp(0.0, 1.0);
        let mut seen = std::collections::HashSet::new();
        self.pinned_sensor_ids
            .retain(|id| !id.is_empty() && seen.insert(id.clone()));
        self.pinned_sensor_ids.truncate(4);
        if self
            .selected_gpu_id
            .as_deref()
            .is_some_and(|id| id.trim().is_empty())
        {
            self.selected_gpu_id = None;
        }
        let mut normalized_rows = Vec::with_capacity(DEFAULT_OVERVIEW_ROWS.len());
        for row in self.overview_row_order.drain(..) {
            if !normalized_rows.contains(&row) {
                normalized_rows.push(row);
            }
        }
        for row in DEFAULT_OVERVIEW_ROWS {
            if !normalized_rows.contains(&row) {
                normalized_rows.push(row);
            }
        }
        self.overview_row_order = normalized_rows;
    }
}

pub(crate) struct SettingsStore {
    path: PathBuf,
    data: Mutex<(Settings, bool)>,
}

impl SettingsStore {
    pub fn load(path: PathBuf, startup_enabled: Option<bool>) -> Self {
        let mut settings: Settings = match fs::read(&path) {
            Ok(bytes) => serde_json::from_slice(&bytes).unwrap_or_else(|error| {
                eprintln!("Could not read Privastica settings: {error}");
                Settings::default()
            }),
            Err(error) => {
                if error.kind() != io::ErrorKind::NotFound {
                    eprintln!("Could not open Privastica settings: {error}");
                }
                Settings::default()
            }
        };
        if let Some(enabled) = startup_enabled {
            settings.launch_on_startup = enabled;
        }
        settings.normalize();
        Self {
            path,
            data: Mutex::new((settings, false)),
        }
    }

    pub fn get(&self) -> Settings {
        self.data.lock().unwrap().0.clone()
    }

    pub fn update(
        &self,
        patch: SettingsPatch,
        apply_startup: impl Fn(bool) -> Result<(), String>,
    ) -> Result<Settings, String> {
        let mut data = self.data.lock().unwrap();
        let mut next = data.0.clone();
        patch.apply(&mut next);
        let startup_changed = next.launch_on_startup != data.0.launch_on_startup;
        if startup_changed {
            apply_startup(next.launch_on_startup)?;
        }
        if let Err(error) = write_settings(&self.path, &next) {
            if startup_changed {
                let _ = apply_startup(data.0.launch_on_startup);
            }
            return Err(format!("Could not save Privastica settings: {error}"));
        }
        *data = (next.clone(), false);
        Ok(next)
    }

    pub fn record_position(&self, position: OverlayPosition) -> bool {
        let mut data = self.data.lock().unwrap();
        data.0.overlay_position = Some(position);
        !std::mem::replace(&mut data.1, true)
    }

    pub fn flush_position(&self) {
        let mut data = self.data.lock().unwrap();
        if data.1 {
            data.1 = false;
            if let Err(error) = write_settings(&self.path, &data.0) {
                eprintln!("Could not save the overlay position: {error}");
            }
        }
    }
}

fn write_settings(path: &Path, settings: &Settings) -> io::Result<()> {
    use std::io::Write;

    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir)?;
    }
    let temp = path.with_extension(format!("{}.tmp", std::process::id()));
    let mut file = fs::File::create(&temp)?;
    file.write_all(&serde_json::to_vec_pretty(settings)?)?;
    file.sync_all()?;
    drop(file);
    fs::rename(temp, path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn overlay_opacity_allows_zero_and_clamps_out_of_range_values() {
        for (opacity, expected) in [(0.0, 0.0), (-0.1, 0.0), (0.25, 0.25), (1.1, 1.0)] {
            let mut settings = Settings::default();
            SettingsPatch {
                overlay_opacity: Some(opacity),
                ..Default::default()
            }
            .apply(&mut settings);
            let saved = serde_json::to_vec(&settings).unwrap();
            let mut restored: Settings = serde_json::from_slice(&saved).unwrap();
            restored.normalize();
            assert_eq!(restored.overlay_opacity, expected);
        }
    }

    #[test]
    fn legacy_cpu_gpu_route_migrates_to_cpu() {
        let restored: Settings =
            serde_json::from_str(r#"{"lastActiveRoute":"cpu-gpu"}"#).unwrap();
        assert_eq!(restored.last_active_route, Route::Cpu);
        assert_eq!(restored.last_active_route.as_str(), "cpu");
        assert_eq!(Route::Gpu.as_str(), "gpu");
    }

    #[test]
    fn overview_row_order_deduplicates_and_fills_missing_rows() {
        let mut settings = Settings::default();
        SettingsPatch {
            overview_row_order: Some(vec![OverviewRow::Network, OverviewRow::Network]),
            ..Default::default()
        }
        .apply(&mut settings);
        assert_eq!(
            settings.overview_row_order,
            vec![OverviewRow::Network, OverviewRow::Processors, OverviewRow::System]
        );
    }

    #[test]
    fn selected_gpu_id_persists_and_clears_blank() {
        let mut settings = Settings::default();
        SettingsPatch {
            selected_gpu_id: Some("/gpu-nvidia/0".into()),
            ..Default::default()
        }
        .apply(&mut settings);
        assert_eq!(settings.selected_gpu_id.as_deref(), Some("/gpu-nvidia/0"));

        SettingsPatch {
            selected_gpu_id: Some("   ".into()),
            ..Default::default()
        }
        .apply(&mut settings);
        assert_eq!(settings.selected_gpu_id, None);
    }

    #[test]
    fn auto_elevate_defaults_true_and_persists_opt_out() {
        assert!(Settings::default().auto_elevate);

        let legacy: Settings = serde_json::from_str("{}").unwrap();
        assert!(legacy.auto_elevate);

        let dir = std::env::temp_dir().join(format!(
            "privastica-settings-test-{}",
            std::process::id()
        ));
        let path = dir.join("settings.json");
        let _ = fs::remove_dir_all(&dir);

        let store = SettingsStore::load(path.clone(), None);
        assert!(store.get().auto_elevate);

        let updated = store
            .update(
                SettingsPatch {
                    auto_elevate: Some(false),
                    ..Default::default()
                },
                |_| Ok(()),
            )
            .unwrap();
        assert!(!updated.auto_elevate);

        let reloaded = SettingsStore::load(path, None);
        assert!(!reloaded.get().auto_elevate);

        let _ = fs::remove_dir_all(&dir);
    }
}
