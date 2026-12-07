# Privastica

Privastica is a local Windows system monitor with hardware sensors, frame-rate monitoring, and a drive-space treemap.

## Screenshots

**Overview with live Windows telemetry, GPU switcher, and reorderable rows**

![Privastica Overview showing live CPU, GPU, memory, storage, display, and pinned sensor readings](docs/screenshots/overview.png)

**Storage treemap workspace with Bloat Radar, collapsible filters, and saved scan cache**

![Privastica Storage view showing a treemap, Bloat Radar, drive usage, and folder inspector](docs/screenshots/storage.png)

**Hardware Sensors & Signed Drivers with collapsible groups and per-column sorting**

![Privastica Sensors view showing collapsible hardware groups, live sparklines, and sortable columns](docs/screenshots/sensors.png)

## Features

- Dedicated **Overview**, **CPU**, **GPU**, **Memory**, **Storage**, **Network & Display**, and **Sensors** views. Switch between integrated and discrete GPUs (persisted across Overview, GPU view, tray tooltip, and Mini-Overlay), reorder Overview rows, and pin up to four sensors.
- **Storage workspace** with Standard Walk scanning, instant raw NTFS `$MFT` scanning + USN journal fast sync when elevated, Bloat Radar presets, exact-area resizable treemap tiles, a collapsible Filters latch, and persistent on-disk scan caches (auto-restored on reopen while idle RAM indexes evict after 2 minutes).
- **Sensors & Drivers** with collapsible hardware groups, live sparklines, per-column sorting (`Sensor`, `Current`, `Min`, `Max`, `Unit`), and a searchable Signed Drivers inventory.
- **Low-memory tray mode:** Closing the main window destroys the main WebView2 (~42 MB idle RAM) and restores it cleanly in under a second. Mini-Overlay shares the same WebView2 environment and persists position and opacity (down to 0% fully transparent).
- **Automatic elevation (opt-out):** Requests Administrator permission on startup by default for instant MFT scans, full sensors, and FPS capture, with a one-click opt-out in Settings.

## Architecture

Tauri runs one Rust telemetry loop and streams frames to the React dashboard over an IPC channel. The tray uses the same frames, and the Mini-Overlay receives a compact event only while its window is visible. Settings live in `settings.json` under Tauri's application configuration directory.

LibreHardwareMonitor and PresentMon run as sidecars in a shared Windows Job Object. Quitting Privastica closes both processes. Storage scan results stay in Rust, and the dashboard requests the branches it displays.

## Prerequisites

- Windows x64 with Microsoft Edge WebView2. Tauri's NSIS installer can bootstrap WebView2 when needed.
- [PawnIO](https://pawnio.eu/) enables additional sensors. To install it for your machine, run `winget install -e --id namazso.PawnIO` in Windows Terminal. Privastica can re-check its status from the hardware access banner.
- [PresentMon 2.6.x](https://github.com/GameTechDev/PresentMon/releases) is bundled in the installer. For a source checkout, stage the official x64 console executable as `src-tauri/binaries/PresentMon-x86_64-pc-windows-msvc.exe`. FPS capture requires an administrator token or membership in Performance Log Users.
- For development, install Rust with the MSVC toolchain, Visual Studio C++ Build Tools, Node.js, pnpm, and the .NET 8 SDK.

## Development commands

Run these commands from the repository root in PowerShell.

```powershell
pnpm install
.\sidecars\lhm-bridge\build.ps1
pnpm tauri dev
```

For the mock dashboard, start a separate Vite session with `$env:VITE_USE_MOCK='true'` and run `pnpm dev`.

```powershell
cargo test --manifest-path src-tauri/Cargo.toml
pnpm tsc --noEmit
pnpm build
```

## Building the installer

Build the LibreHardwareMonitor sidecar and stage PresentMon as described above. Use a live build with `$env:VITE_USE_MOCK='false'` and run `pnpm tauri build`. The build stages the required x64 Visual C++ Redistributable DLLs from Visual Studio for app-local installation. The x64 NSIS installer is written to `target/release/bundle/nsis/`.

## Installing from Releases

Download the latest `Privastica_*_x64-setup.exe` from [GitHub Releases](https://github.com/DhanaKresnawijaya237/Privastica/releases). Because the installer is not yet Authenticode-signed, Windows SmartScreen may show a warning on first run (**More info → Run anyway**).

## License & Third-Party Notices

Privastica is licensed under the [MIT License](LICENSE).

Release builds bundle the following third-party components:
- **[LibreHardwareMonitor](https://github.com/LibreHardwareMonitor/LibreHardwareMonitor)** — Mozilla Public License 2.0 (MPL-2.0). Source modifications for PawnIO-only RAM SPD access are provided in [`sidecars/lhm-bridge/ramspd-pawnio.patch`](sidecars/lhm-bridge/ramspd-pawnio.patch).
- **[Intel PresentMon](https://github.com/GameTechDev/PresentMon)** — MIT License.
- **[PawnIO](https://pawnio.eu/)** (optional, installed separately) — used for elevated hardware sensor access without `WinRing0`.
