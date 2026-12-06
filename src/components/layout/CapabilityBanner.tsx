import { useEffect, useRef, useState } from "react";
import { ChevronDown, TriangleAlert, X } from "lucide-react";
import { relaunchAsAdmin } from "../../services/ipc";
import { refreshSystemInfo, useTelemetryStore } from "../../stores/telemetryStore";

const installCommand = "winget install -e --id namazso.PawnIO";
const DISMISS_KEY = "privastica.capabilityBannerDismissed";

function readDismissed(): boolean {
  try {
    return sessionStorage.getItem(DISMISS_KEY) === "1";
  } catch {
    return false;
  }
}

function PawnIoDialog({ onClose }: { onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [message, setMessage] = useState("");
  const [checking, setChecking] = useState(false);

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => { element?.close(); };
  }, []);

  async function recheck() {
    setChecking(true);
    setMessage("");
    try {
      const { capabilities } = await refreshSystemInfo();
      if (capabilities.pawnIoInstalled) onClose();
      else setMessage("PawnIO was not detected.");
    } catch (error) {
      setMessage(String(error));
    } finally {
      setChecking(false);
    }
  }

  return (
    <dialog className="modal space-y-3 p-5" ref={dialog} aria-labelledby="pawnio-title"
      onCancel={(event) => { event.preventDefault(); onClose(); }}>
      <h2 className="text-base font-semibold" id="pawnio-title">Install PawnIO</h2>
      <p className="text-sm text-muted">PawnIO makes more CPU and motherboard sensor readings available. Run this command in Windows Terminal.</p>
      <code className="num block select-all rounded-md bg-[var(--bg-inset)] p-3 text-xs">{installCommand}</code>
      <div className="flex flex-wrap gap-2">
        <button type="button" className="search-pill" onClick={() => {
          if (!navigator.clipboard) {
            setMessage("Select the command and copy it manually.");
            return;
          }
          void navigator.clipboard.writeText(installCommand).then(
            () => setMessage("Command copied."),
            () => setMessage("Select the command and copy it manually."),
          );
        }}>Copy command</button>
        <button type="button" className="search-pill" disabled={checking} onClick={() => void recheck()}>
          {checking ? "Checking…" : "Re-check Status"}
        </button>
        <button type="button" className="search-pill" onClick={onClose}>Close</button>
      </div>
      {message && <p role="status" className="text-sm text-muted">{message}</p>}
    </dialog>
  );
}

export function CapabilityBanner() {
  const capabilities = useTelemetryStore((state) => state.staticInfo?.capabilities);
  const [expanded, setExpanded] = useState(false);
  const [showInstall, setShowInstall] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [dismissed, setDismissed] = useState(readDismissed);

  if (dismissed || !capabilities || (capabilities.isElevated && capabilities.pawnIoInstalled)) return null;

  const { isElevated, pawnIoInstalled } = capabilities;
  const title = !isElevated && !pawnIoInstalled ? "Administrator access and PawnIO needed"
    : !isElevated ? "Standard access" : "PawnIO driver missing";

  function dismiss() {
    setDismissed(true);
    try {
      sessionStorage.setItem(DISMISS_KEY, "1");
    } catch {
      // Ignore storage failures in restricted contexts.
    }
  }

  return (
    <section className="capability-banner" aria-label="Hardware access">
      <div className="capability-header">
        <button className="capability-toggle" type="button" aria-expanded={expanded} aria-controls="capability-details"
          onClick={() => setExpanded(!expanded)}>
          <TriangleAlert size={14} aria-hidden="true" />
          <span>{title}</span>
          <ChevronDown size={14} className="capability-chevron" aria-hidden="true" />
        </button>
        <button
          type="button"
          className="capability-dismiss"
          aria-label="Dismiss hardware access banner for this session"
          title="Dismiss for this session"
          onClick={dismiss}
        >
          <X size={14} aria-hidden="true" />
        </button>
      </div>
      <div className="capability-details" id="capability-details" hidden={!expanded}>
        {!isElevated && (
          <div className="capability-row">
            <span>Administrator access enables instant NTFS MFT scans, full sensors with PawnIO, and PresentMon FPS capture.</span>
            <button type="button" className="search-pill" onClick={() => {
              setFeedback("");
              void relaunchAsAdmin().catch((error: unknown) => setFeedback(error instanceof Error ? error.message : String(error)));
            }}>Relaunch as Administrator</button>
          </div>
        )}
        {!pawnIoInstalled && (
          <div className="capability-row">
            <span>PawnIO enables CPU and motherboard sensor readings.</span>
            <button type="button" className="search-pill" aria-haspopup="dialog" onClick={() => setShowInstall(true)}>Install instructions</button>
          </div>
        )}
        {!pawnIoInstalled && showInstall && <PawnIoDialog onClose={() => setShowInstall(false)} />}
        {feedback && <p role="status">{feedback}</p>}
      </div>
    </section>
  );
}
