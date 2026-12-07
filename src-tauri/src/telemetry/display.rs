use crate::contracts::DisplayInfo;

#[cfg(windows)]
use windows::Win32::{
    Devices::Display::*,
    Foundation::{ERROR_INSUFFICIENT_BUFFER, ERROR_SUCCESS, LUID},
};

#[cfg(windows)]
pub(super) fn active_displays() -> Vec<DisplayInfo> {
    for _ in 0..3 {
        let (mut path_count, mut mode_count) = (0, 0);
        let result = unsafe {
            GetDisplayConfigBufferSizes(QDC_ONLY_ACTIVE_PATHS, &mut path_count, &mut mode_count)
        };
        if result != ERROR_SUCCESS {
            break;
        }

        let mut paths = vec![DISPLAYCONFIG_PATH_INFO::default(); path_count as usize];
        let mut modes = vec![DISPLAYCONFIG_MODE_INFO::default(); mode_count as usize];
        let result = unsafe {
            QueryDisplayConfig(
                QDC_ONLY_ACTIVE_PATHS,
                &mut path_count,
                paths.as_mut_ptr(),
                &mut mode_count,
                modes.as_mut_ptr(),
                None,
            )
        };
        if result == ERROR_INSUFFICIENT_BUFFER {
            continue;
        }
        if result != ERROR_SUCCESS {
            break;
        }
        paths.truncate(path_count as usize);
        modes.truncate(mode_count as usize);
        return paths
            .into_iter()
            .map(|path| display_info(path, &modes))
            .collect();
    }
    Vec::new()
}

#[cfg(not(windows))]
pub(super) fn active_displays() -> Vec<DisplayInfo> {
    Vec::new()
}

#[cfg(windows)]
fn display_info(path: DISPLAYCONFIG_PATH_INFO, modes: &[DISPLAYCONFIG_MODE_INFO]) -> DisplayInfo {
    let source = path.sourceInfo;
    let target = path.targetInfo;
    // Without QDC_VIRTUAL_MODE_AWARE, these unions contain full mode indexes.
    let source_mode = modes
        .get(unsafe { source.Anonymous.modeInfoIdx } as usize)
        .filter(|mode| mode.infoType == DISPLAYCONFIG_MODE_INFO_TYPE_SOURCE)
        .map(|mode| unsafe { mode.Anonymous.sourceMode });
    let target_signal = modes
        .get(unsafe { target.Anonymous.modeInfoIdx } as usize)
        .filter(|mode| mode.infoType == DISPLAYCONFIG_MODE_INFO_TYPE_TARGET)
        .map(|mode| unsafe { mode.Anonymous.targetMode.targetVideoSignalInfo })
        .unwrap_or_default();

    let mut target_name = DISPLAYCONFIG_TARGET_DEVICE_NAME {
        header: device_header::<DISPLAYCONFIG_TARGET_DEVICE_NAME>(
            DISPLAYCONFIG_DEVICE_INFO_GET_TARGET_NAME,
            target.adapterId,
            target.id,
        ),
        ..Default::default()
    };
    let (mut id, mut name) = (String::new(), String::new());
    if unsafe { DisplayConfigGetDeviceInfo((&raw mut target_name).cast()) } == 0 {
        id = super::wide_string(&target_name.monitorDevicePath);
        name = super::wide_string(&target_name.monitorFriendlyDeviceName);
    }
    if id.is_empty() {
        id = format!(
            "display-{:08x}-{:08x}-{}",
            target.adapterId.HighPart, target.adapterId.LowPart, target.id
        );
    }
    if name.is_empty() {
        let mut source_name = DISPLAYCONFIG_SOURCE_DEVICE_NAME {
            header: device_header::<DISPLAYCONFIG_SOURCE_DEVICE_NAME>(
                DISPLAYCONFIG_DEVICE_INFO_GET_SOURCE_NAME,
                source.adapterId,
                source.id,
            ),
            ..Default::default()
        };
        let source = if unsafe { DisplayConfigGetDeviceInfo((&raw mut source_name).cast()) } == 0 {
            super::wide_string(&source_name.viewGdiDeviceName)
        } else {
            String::new()
        };
        name = fallback_display_name(&source);
    }

    let (width, height, is_primary) = source_mode.map_or(
        (
            target_signal.activeSize.cx,
            target_signal.activeSize.cy,
            false,
        ),
        |mode| {
            (
                mode.width,
                mode.height,
                mode.position.x == 0 && mode.position.y == 0,
            )
        },
    );
    let refresh = if target.refreshRate.Denominator == 0 || target.refreshRate.Numerator == 0 {
        target_signal.vSyncFreq
    } else {
        target.refreshRate
    };
    let (hdr_enabled, bits_per_color) = advanced_color(target.adapterId, target.id);

    DisplayInfo {
        id,
        name,
        width,
        height,
        refresh_rate_hz: rounded_refresh_hz(refresh.Numerator, refresh.Denominator),
        hdr_enabled,
        bits_per_color,
        is_primary,
    }
}

#[cfg(any(windows, test))]
fn fallback_display_name(source: &str) -> String {
    if let Some(device) = source.strip_prefix(r"\\.\") {
        if let Some(index) = device
            .to_ascii_uppercase()
            .strip_prefix("DISPLAY")
            .and_then(|index| index.parse::<u32>().ok())
        {
            return format!("Display {index}");
        }
    } else if !source.is_empty() {
        return source.to_owned();
    }
    "Primary Display".into()
}

#[cfg(windows)]
fn device_header<T>(
    kind: DISPLAYCONFIG_DEVICE_INFO_TYPE,
    adapter: LUID,
    id: u32,
) -> DISPLAYCONFIG_DEVICE_INFO_HEADER {
    DISPLAYCONFIG_DEVICE_INFO_HEADER {
        r#type: kind,
        size: size_of::<T>() as u32,
        adapterId: adapter,
        id,
    }
}

#[cfg(windows)]
fn advanced_color(adapter: LUID, id: u32) -> (bool, u8) {
    // windows-rs 0.62 omits the Win11 packet that distinguishes HDR and wide color.
    #[repr(C)]
    #[derive(Default)]
    struct AdvancedColorInfo2 {
        header: DISPLAYCONFIG_DEVICE_INFO_HEADER,
        flags: u32,
        color_encoding: i32,
        bits_per_color_channel: u32,
        active_color_mode: i32,
    }
    const GET_ADVANCED_COLOR_INFO_2: DISPLAYCONFIG_DEVICE_INFO_TYPE =
        DISPLAYCONFIG_DEVICE_INFO_TYPE(15);
    const ADVANCED_COLOR_MODE_HDR: i32 = 2;

    let mut info = AdvancedColorInfo2 {
        header: device_header::<AdvancedColorInfo2>(GET_ADVANCED_COLOR_INFO_2, adapter, id),
        ..Default::default()
    };
    if unsafe { DisplayConfigGetDeviceInfo((&raw mut info).cast()) } == 0 {
        return (
            info.active_color_mode == ADVANCED_COLOR_MODE_HDR,
            info.bits_per_color_channel.try_into().unwrap_or(0),
        );
    }

    let mut legacy = DISPLAYCONFIG_GET_ADVANCED_COLOR_INFO {
        header: device_header::<DISPLAYCONFIG_GET_ADVANCED_COLOR_INFO>(
            DISPLAYCONFIG_DEVICE_INFO_GET_ADVANCED_COLOR_INFO,
            adapter,
            id,
        ),
        ..Default::default()
    };
    if unsafe { DisplayConfigGetDeviceInfo((&raw mut legacy).cast()) } != 0 {
        return (false, 0);
    }
    let flags = unsafe { legacy.Anonymous.value };
    let advanced_color_enabled = flags & (1 << 1) != 0;
    let wide_color_enforced = flags & (1 << 2) != 0;
    (
        advanced_color_enabled && !wide_color_enforced,
        legacy.bitsPerColorChannel.try_into().unwrap_or(0),
    )
}

#[cfg(any(windows, test))]
fn rounded_refresh_hz(numerator: u32, denominator: u32) -> f64 {
    if denominator == 0 {
        return 0.0;
    }
    (f64::from(numerator) / f64::from(denominator) * 100.0).round() / 100.0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn turns_raw_gdi_paths_into_friendly_labels() {
        assert_eq!(fallback_display_name(r"\\.\DISPLAY1"), "Display 1");
        assert_eq!(fallback_display_name(r"\\.\display12"), "Display 12");
        assert_eq!(fallback_display_name(r"\\.\DISPLAY"), "Primary Display");
        assert_eq!(fallback_display_name(""), "Primary Display");
        assert_eq!(
            fallback_display_name("External Monitor"),
            "External Monitor"
        );
    }

    #[test]
    fn rounds_fractional_refresh_without_truncating() {
        assert_eq!(rounded_refresh_hz(60_000, 1001), 59.94);
        assert_eq!(rounded_refresh_hz(144_000, 1000), 144.0);
        assert_eq!(rounded_refresh_hz(144_000, 0), 0.0);
    }
}
