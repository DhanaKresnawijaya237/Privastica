# Privastica

Privastica is a local Windows system monitor with hardware sensors, frame-rate monitoring, and a drive-space treemap.

## Screenshots

**Overview with live Windows telemetry**

![Privastica Overview showing live CPU, GPU, memory, storage, display, and network readings](docs/screenshots/overview.png)

**Storage treemap with sample data**

![Privastica Storage view showing a treemap, drive usage, and a folder inspector](docs/screenshots/storage.png)

## Features

- Live CPU, GPU, memory, network, display, and hardware sensor views. Pin up to four sensors to Overview.
- Drive-space treemap with Standard Walk scanning and raw NTFS MFT scanning when run as administrator.
- Settings for the polling interval, Windows startup, and tray behavior. The app remembers the last view and pinned sensors.
- A Windows tray icon with live stats, a polling pause control, and Quit. Closing the main window hides it to the tray by default.
- A draggable, always-on-top Mini-Overlay with CPU, GPU, RAM, and network readings. FPS appears during active capture. Position and opacity persist between sessions.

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
