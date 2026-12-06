import { Trash2 } from "lucide-react";
import { useEffect, useRef } from "react";
import { formatBytes, formatCount } from "./colors";

export interface DeleteItemSummary {
  path: string;
  sizeBytes: number;
}

interface Props {
  items: DeleteItemSummary[];
  simulated: boolean;
  pending: boolean;
  error: string;
  onCancel: () => void;
  onConfirm: () => void;
}

export function DeleteConfirmModal({ items, simulated, pending, error, onCancel, onConfirm }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    cancel.current?.focus();
    return () => element?.close();
  }, []);

  const totalBytes = items.reduce((sum, item) => sum + item.sizeBytes, 0);
  const batch = items.length > 1;

  return (
    <dialog
      ref={dialog}
      aria-labelledby="recycle-heading"
      aria-describedby="recycle-description"
      className="modal p-5"
      onCancel={(event) => {
        event.preventDefault();
        if (!pending) onCancel();
      }}
    >
      <h2 id="recycle-heading" className="flex items-center gap-2 text-base font-semibold">
        <Trash2 size={16} className="text-[var(--rose)]" aria-hidden="true" />
        {batch ? `Move ${items.length} items to Recycle Bin?` : "Move to Recycle Bin?"}
      </h2>
      <p id="recycle-description" className="mt-2 text-[13px] text-muted">
        {simulated
          ? batch
            ? "This action moves the selected items and their contents to the Recycle Bin in the simulated drive."
            : "This action moves the item and its contents to the Recycle Bin in the simulated drive."
          : batch
            ? "These items and their contents will go to the Windows Recycle Bin."
            : "This item and its contents will go to the Windows Recycle Bin."}
      </p>

      <div className="num mt-4 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-inset)] p-3 text-xs">
        {batch ? (
          <>
            <div className="mb-2 flex items-center justify-between text-[var(--text-secondary)]">
              <span>{items.length} items</span>
              <span>{formatBytes(totalBytes)}</span>
            </div>
            <ul className="storage-scroll max-h-36 space-y-1 overflow-y-auto pr-1 text-[11px] text-muted">
              {items.map((item) => (
                <li key={item.path} className="flex items-center justify-between gap-2">
                  <span className="truncate">{item.path}</span>
                  <span className="shrink-0">{formatBytes(item.sizeBytes)}</span>
                </li>
              ))}
            </ul>
          </>
        ) : items[0] ? (
          <>
            <div className="wrap-anywhere">{items[0].path}</div>
            <div className="mt-1 text-muted">
              {formatBytes(items[0].sizeBytes)} · {formatCount.format(items[0].sizeBytes)} bytes
            </div>
          </>
        ) : null}
      </div>

      {error && <p className="mt-3 text-sm text-[var(--rose)]" role="alert">{error}</p>}

      <div className="mt-5 flex flex-wrap justify-end gap-2">
        <button
          ref={cancel}
          type="button"
          disabled={pending}
          onClick={onCancel}
          className="cursor-pointer rounded-md border border-[var(--border-hover)] px-3 py-2 text-[13px] hover:bg-surface disabled:cursor-default disabled:opacity-50"
        >
          Cancel
        </button>
        <button
          type="button"
          disabled={pending}
          onClick={onConfirm}
          className="cursor-pointer rounded-md bg-[#8f3949] px-3 py-2 text-[13px] font-medium text-white hover:bg-[#a64a5a] disabled:cursor-default disabled:opacity-50"
        >
          {pending ? "Moving…" : batch ? `Move ${items.length} items` : "Move to Recycle Bin"}
        </button>
      </div>
    </dialog>
  );
}
