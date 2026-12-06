import { useEffect, useRef, useState } from "react";
import type { SettingsPatch } from "../../contracts/settings";
import { useMock } from "../../services/ipc";
import { useUiStore, type PollingInterval } from "../../stores/uiStore";

export function SettingsDialog({ onClose }: { onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const interval = useUiStore((state) => state.pollingIntervalMs);
  const minimize = useUiStore((state) => state.minimizeToTrayOnClose);
  const startup = useUiStore((state) => state.launchOnStartup);
  const overlay = useUiStore((state) => state.overlayEnabled);
  const opacity = useUiStore((state) => state.overlayOpacity);
  const saveSettings = useUiStore((state) => state.saveSettings);
  const [draft, setDraft] = useState<SettingsPatch>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const opacityValue = draft.overlayOpacity ?? opacity;

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => { element?.close(); };
  }, []);

  function edit(patch: SettingsPatch) {
    setDraft((previous) => ({ ...previous, ...patch }));
    setError("");
  }

  return (
    <dialog className="modal settings-dialog" ref={dialog} aria-labelledby="settings-title"
      onCancel={(event) => { event.preventDefault(); if (!saving) onClose(); }}>
      <form onSubmit={(event) => {
        event.preventDefault();
        setSaving(true);
        void saveSettings(draft).then(onClose, (reason: unknown) => {
          setSaving(false);
          setError(String(reason));
        });
      }}>
        <h2 id="settings-title">Settings</h2>
        <fieldset disabled={saving}>
          <label className="settings-row">
            <span>Polling interval</span>
            <select className="num" value={draft.pollingIntervalMs ?? interval}
              onChange={(event) => edit({ pollingIntervalMs: Number(event.target.value) as PollingInterval })}>
              <option value={500}>500 ms</option>
              <option value={1000}>1 second</option>
              <option value={2000}>2 seconds</option>
            </select>
          </label>
          <label className="settings-row">
            <span>Minimize to tray on close</span>
            <input type="checkbox" checked={draft.minimizeToTrayOnClose ?? minimize} disabled={useMock}
              onChange={(event) => edit({ minimizeToTrayOnClose: event.target.checked })} />
          </label>
          <label className="settings-row">
            <span>Launch on startup</span>
            <input type="checkbox" checked={draft.launchOnStartup ?? startup} disabled={useMock}
              onChange={(event) => edit({ launchOnStartup: event.target.checked })} />
          </label>
          <label className="settings-row">
            <span>Show Mini-Overlay</span>
            <input type="checkbox" checked={draft.overlayEnabled ?? overlay} disabled={useMock}
              onChange={(event) => edit({ overlayEnabled: event.target.checked })} />
          </label>
          <label className="settings-row">
            <span>Overlay opacity</span>
            <span className="settings-opacity">
              <input type="range" min={0.65} max={1} step={0.01} value={opacityValue} disabled={useMock}
                onChange={(event) => edit({ overlayOpacity: Number(event.target.value) })} />
              <output className="num">{Math.round(opacityValue * 100)}%</output>
            </span>
          </label>
        </fieldset>
        {useMock && <p className="text-xs text-muted">Tray, startup, and overlay controls require the desktop app.</p>}
        {error && <p className="text-sm text-[var(--rose)]" role="alert">{error}</p>}
        <div className="settings-actions">
          <button type="button" className="search-pill" disabled={saving} onClick={onClose}>Close</button>
          <button type="submit" className="search-pill settings-save" disabled={saving || !Object.keys(draft).length}>
            {saving ? "Saving…" : "Save settings"}
          </button>
        </div>
      </form>
    </dialog>
  );
}
