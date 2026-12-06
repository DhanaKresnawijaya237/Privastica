import { Trash2 } from "lucide-react";
import { useEffect, useRef } from "react";
import { formatBytes, formatCount } from "./colors";

interface Props {
  path: string;
  sizeBytes: number;
  simulated: boolean;
  pending: boolean;
  error: string;
  onCancel: () => void;
  onConfirm: () => void;
}

export function DeleteConfirmModal({ path, sizeBytes, simulated, pending, error, onCancel, onConfirm }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    cancel.current?.focus();
    return () => element?.close();
  }, []);

  return (
    <dialog ref={dialog} aria-labelledby="recycle-heading" aria-describedby="recycle-description"
      className="modal p-5"
      onCancel={(event) => {
        event.preventDefault();
        if (!pending) onCancel();
      }}>
      <h2 id="recycle-heading" className="flex items-center gap-2 text-base font-semibold">
        <Trash2 size={16} className="text-[var(--rose)]" aria-hidden="true" /> Move to Recycle Bin?
      </h2>
      <p id="recycle-description" className="mt-2 text-[13px] text-muted">
        {simulated ? "This action moves the item and its contents to the Recycle Bin in the simulated drive."
          : "This item and its contents will go to the Windows Recycle Bin."}
      </p>
      <div className="num mt-4 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-inset)] p-3 text-xs">
        <div className="wrap-anywhere">{path}</div>
        <div className="mt-1 text-muted">{formatBytes(sizeBytes)} · {formatCount.format(sizeBytes)} bytes</div>
      </div>
      {error && <p className="mt-3 text-sm text-[var(--rose)]" role="alert">{error}</p>}
      <div className="mt-5 flex flex-wrap justify-end gap-2">
        <button ref={cancel} type="button" disabled={pending} onClick={onCancel}
          className="cursor-pointer rounded-md border border-[var(--border-hover)] px-3 py-2 text-[13px] hover:bg-surface disabled:cursor-default disabled:opacity-50">
          Cancel
        </button>
        <button type="button" disabled={pending} onClick={onConfirm}
          className="cursor-pointer rounded-md bg-[#8f3949] px-3 py-2 text-[13px] font-medium text-white hover:bg-[#a64a5a] disabled:cursor-default disabled:opacity-50">
          {pending ? "Moving…" : "Move to Recycle Bin"}
        </button>
      </div>
    </dialog>
  );
}
