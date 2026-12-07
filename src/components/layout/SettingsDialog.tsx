import { useEffect, useRef, useState } from "react";
import type { SettingsPatch } from "../../contracts/settings";
import { useMock } from "../../services/ipc";
import { useUiStore, type PollingInterval } from "../../stores/uiStore";

export function SettingsDialog({ onClose }: { onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const savedTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const opacityTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const interval = useUiStore((state) => state.pollingIntervalMs);
  const minimize = useUiStore((state) => state.minimizeToTrayOnClose);
  const startup = useUiStore((state) => state.launchOnStartup);
  const autoElevate = useUiStore((state) => state.autoElevate ?? true);
  const alwaysTrackFps = useUiStore((state) => state.alwaysTrackFps ?? false);
  const overlay = useUiStore((state) => state.overlayEnabled);
  const opacity = useUiStore((state) => state.overlayOpacity);
  const saveSettings = useUiStore((state) => state.saveSettings);

  const [localOpacity, setLocalOpacity] = useState(opacity);
  const [savedIndicator, setSavedIndicator] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    setLocalOpacity(opacity);
  }, [opacity]);

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => {
      clearTimeout(savedTimer.current);
      clearTimeout(opacityTimer.current);
      element?.close();
    };
  }, []);

  function applyPatch(patch: SettingsPatch) {
    setError("");
    void saveSettings(patch).then(
      () => {
        setSavedIndicator(true);
        clearTimeout(savedTimer.current);
        savedTimer.current = setTimeout(() => setSavedIndicator(false), 1800);
      },
      (reason: unknown) => {
        setError(String(reason));
      },
    );
  }

  function handleOpacityChange(next: number) {
    setLocalOpacity(next);
    clearTimeout(opacityTimer.current);
    opacityTimer.current = setTimeout(() => {
      applyPatch({ overlayOpacity: next });
    }, 150);
  }

  return (
    <dialog
      className="modal settings-dialog"
      ref={dialog}
      aria-labelledby="settings-title"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        if (event.target !== event.currentTarget) return;
        const { top, right, bottom, left } = event.currentTarget.getBoundingClientRect();
        if (event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom) {
          onClose();
        }
      }}
    >
      <div className="settings-header">
        <h2 id="settings-title">Settings</h2>
        {savedIndicator && (
          <span className="settings-saved" role="status" aria-live="polite">
            Saved
          </span>
        )}
      </div>

      <fieldset>
        <label className="settings-row">
          <span>Polling interval</span>
          <select
            className="num"
            value={interval}
            onChange={(event) => applyPatch({ pollingIntervalMs: Number(event.target.value) as PollingInterval })}
          >
            <option value={500}>500 ms</option>
            <option value={1000}>1 second</option>
            <option value={2000}>2 seconds</option>
          </select>
        </label>

        <label className="settings-row">
          <span>Always track FPS</span>
          <input
            type="checkbox"
            checked={alwaysTrackFps}
            onChange={(event) => applyPatch({ alwaysTrackFps: event.target.checked })}
          />
        </label>

        <label className="settings-row">
          <span>Minimize to tray on close</span>
          <input
            type="checkbox"
            checked={minimize}
            disabled={useMock}
            onChange={(event) => applyPatch({ minimizeToTrayOnClose: event.target.checked })}
          />
        </label>

        <label className="settings-row">
          <span>Launch on startup</span>
          <input
            type="checkbox"
            checked={startup}
            disabled={useMock}
            onChange={(event) => applyPatch({ launchOnStartup: event.target.checked })}
          />
        </label>

        <label className="settings-row items-start">
          <span className="flex flex-col gap-0.5 pr-3">
            <span>Request Administrator permission on startup</span>
            <span className="text-[11px] font-normal text-muted">
              Unlocks instant MFT storage scans, full sensors, and FPS capture
            </span>
          </span>
          <input
            type="checkbox"
            className="mt-1 shrink-0"
            checked={autoElevate}
            disabled={useMock}
            onChange={(event) => applyPatch({ autoElevate: event.target.checked })}
          />
        </label>

        <label className="settings-row">
          <span>Show Mini-Overlay</span>
          <input
            type="checkbox"
            checked={overlay}
            disabled={useMock}
            onChange={(event) => applyPatch({ overlayEnabled: event.target.checked })}
          />
        </label>

        <label className="settings-row">
          <span>Overlay opacity</span>
          <span className="settings-opacity">
            <input
              type="range"
              min={0}
              max={1}
              step={0.01}
              value={localOpacity}
              disabled={useMock}
              onChange={(event) => handleOpacityChange(Number(event.target.value))}
            />
            <output className="num">{Math.round(localOpacity * 100)}%</output>
          </span>
        </label>
      </fieldset>

      {useMock && (
        <p className="text-xs text-muted">Tray, startup, and overlay controls require the desktop app.</p>
      )}
      {error && (
        <p className="mt-2 text-sm text-[var(--rose)]" role="alert">
          {error}
        </p>
      )}
      <div className="settings-actions">
        <button type="button" className="search-pill" onClick={onClose}>
          Close
        </button>
      </div>
    </dialog>
  );
}
