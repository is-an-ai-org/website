import { useEffect, useId, useRef } from "react";
import { BlueprintCard } from "@/components/blueprint";

export interface UndoConfirmDialogProps {
  open?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
  /** Disables both actions and swaps the confirm label while undo runs. */
  isPending?: boolean;
  /** Optional inline error from a failed undo attempt. */
  error?: string | null;
}

const FOCUSABLE_SELECTOR = [
  "button:not([disabled])",
  "[href]",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  '[tabindex]:not([tabindex="-1"])',
].join(",");

/**
 * Blueprint Light confirmation dialog for undoing a chat turn, matching the
 * Dashboard delete confirmation modal.
 */
export function UndoConfirmDialog({
  open = true,
  onCancel,
  onConfirm,
  isPending = false,
  error = null,
}: UndoConfirmDialogProps) {
  const titleId = useId();
  const descriptionId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);

  const onCancelRef = useRef(onCancel);
  const isPendingRef = useRef(isPending);

  useEffect(() => {
    onCancelRef.current = onCancel;
  }, [onCancel]);

  useEffect(() => {
    isPendingRef.current = isPending;
  }, [isPending]);

  useEffect(() => {
    if (!open) return;

    const previouslyFocused =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    cancelRef.current?.focus();

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        if (!isPendingRef.current) onCancelRef.current();
        return;
      }

      if (event.key !== "Tab") return;
      const dialog = dialogRef.current;
      if (!dialog) return;
      const focusable = Array.from(
        dialog.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
      );
      if (focusable.length === 0) {
        event.preventDefault();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;
      if (event.shiftKey && (active === first || active === dialog)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      previouslyFocused?.focus();
    };
  }, [open]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-bp-ink/30 p-4"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !isPending) {
          onCancel();
        }
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        className="w-full max-w-md"
      >
        <BlueprintCard
          className="max-w-md w-full p-6"
          tone="accent"
          bg="bg-bp-paper"
          noSnapCorners
        >
          <span className="border border-bp-accent px-1.5 py-0.5 font-mono text-[10px] tracking-tape text-bp-accent">
            ↩ UNDO
          </span>
          <h3
            id={titleId}
            className="mt-3 text-xl font-bold tracking-tight text-bp-ink"
          >
            Undo this message?
          </h3>
          <p id={descriptionId} className="mt-3 text-sm text-bp-ink">
            This removes this message and all following messages, and reverts
            your draft files to how they were before this turn. Your live
            published site stays untouched until you Publish Site. Files
            removed from the draft stay online on the published site until the
            hosting API's cleanup runs.
          </p>

          {error && (
            <p
              className="mt-3 border border-dashed border-bp-accent/60 bg-white/60 px-3 py-2 font-mono text-[11px] text-bp-accent"
              role="alert"
            >
              {error}
            </p>
          )}

          <div className="mt-5 flex justify-end gap-3">
            <button
              ref={cancelRef}
              type="button"
              onClick={onCancel}
              className="bp-btn"
              style={{ fontSize: 14 }}
              disabled={isPending}
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={onConfirm}
              disabled={isPending}
              className="bp-btn bp-btn-accent font-bold"
              style={{ fontSize: 14 }}
            >
              {isPending ? "Undoing..." : "Yes, Undo"}
            </button>
          </div>
        </BlueprintCard>
      </div>
    </div>
  );
}

export default UndoConfirmDialog;
