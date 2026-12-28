import { useEffect, useId, useRef, useState } from "react";
import {
  AlertCircle,
  ChevronRight,
  CircleCheck,
  Eye,
  FileCode2,
  FilePlus2,
  FolderSearch,
  Loader2,
  Pencil,
  Trash2,
  type LucideIcon,
} from "lucide-react";
import type { AiTraceStatus } from "@/lib/aiApi";

export interface AiTraceProps {
  title: string;
  status: AiTraceStatus;
  detail?: string;
  /** Tool name from the worker (e.g. "edit_file") for the semantic icon. */
  tool?: string;
  className?: string;
}

type ToolKind = "list" | "read" | "create" | "edit" | "delete" | "other";

function toolKind(tool: string | undefined, title: string): ToolKind {
  switch (tool) {
    case "list_files":
      return "list";
    case "read_file":
      return "read";
    case "create_file":
      return "create";
    case "edit_file":
      return "edit";
    case "delete_file":
      return "delete";
    default:
      break;
  }
  const lower = title.trim().toLowerCase();
  if (lower.startsWith("list")) return "list";
  if (lower.startsWith("read")) return "read";
  if (lower.startsWith("create")) return "create";
  if (lower.startsWith("edit")) return "edit";
  if (lower.startsWith("delete")) return "delete";
  return "other";
}

function ToolIcon({ kind }: { kind: ToolKind }) {
  let Icon: LucideIcon;
  switch (kind) {
    case "list":
      Icon = FolderSearch;
      break;
    case "create":
      Icon = FilePlus2;
      break;
    case "edit":
      Icon = Pencil;
      break;
    case "delete":
      Icon = Trash2;
      break;
    case "read":
      Icon = Eye;
      break;
    default:
      Icon = FileCode2;
      break;
  }
  return (
    <Icon
      className="h-3.5 w-3.5 flex-shrink-0 text-bp-inkSoft/80 transition-colors group-hover:text-bp-ink"
      strokeWidth={1.9}
      aria-hidden="true"
    />
  );
}

function StatusIcon({ status }: { status: AiTraceStatus }) {
  if (status === "running") {
    return (
      <Loader2
        className="h-3.5 w-3.5 flex-shrink-0 animate-spin text-bp-inkSoft"
        strokeWidth={2}
        aria-hidden="true"
      />
    );
  }

  if (status === "ok") {
    return (
      <CircleCheck
        className="h-3.5 w-3.5 flex-shrink-0 text-bp-accent2"
        strokeWidth={2.25}
        aria-hidden="true"
      />
    );
  }

  return (
    <AlertCircle
      className="h-3.5 w-3.5 flex-shrink-0 text-bp-accent"
      strokeWidth={2.25}
      aria-hidden="true"
    />
  );
}

/**
 * Blueprint Light adaptation of the shadcn AI Elements Trace / Chain of
 * Thought row: `[tool icon] Label [chevron] [status icon]` in sans type.
 *
 * Auto-expands while `status === "running"` and auto-collapses to one tight
 * line once it settles to `ok` / `error`. Once the user toggles the row
 * manually, their choice is respected and automatic expansion/collapse stops.
 */
export function AiTrace({
  title,
  status,
  detail,
  tool,
  className = "",
}: AiTraceProps) {
  const bodyId = useId();
  const [isOpen, setIsOpen] = useState(status === "running");
  const userToggledRef = useRef(false);
  const prevStatusRef = useRef<AiTraceStatus>(status);

  useEffect(() => {
    if (prevStatusRef.current === status) return;
    prevStatusRef.current = status;
    if (userToggledRef.current) return;
    setIsOpen(status === "running");
  }, [status]);

  const handleToggle = () => {
    userToggledRef.current = true;
    setIsOpen((open) => !open);
  };

  const detailText =
    detail && detail.trim().length > 0
      ? detail
      : status === "running"
        ? "Working…"
        : status === "ok"
          ? "Done"
          : "Step failed";

  const srStatus =
    status === "running"
      ? "Running: "
      : status === "ok"
        ? "Done: "
        : "Failed: ";

  const kind = toolKind(tool, title);

  return (
    <div className={className || undefined}>
      <button
        type="button"
        onClick={handleToggle}
        aria-expanded={isOpen}
        aria-controls={bodyId}
        className="group inline-flex max-w-full items-center gap-1.5 rounded px-1 py-0.5 text-left text-[13px] font-medium text-bp-inkSoft transition-colors hover:bg-white/60 hover:text-bp-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-bp-ink/40"
      >
        <ToolIcon kind={kind} />
        <span className="sr-only">{srStatus}</span>
        <span className="min-w-0 truncate text-[13px] font-medium text-bp-inkSoft transition-colors group-hover:text-bp-ink">
          {title}
        </span>
        <ChevronRight
          className={`h-3 w-3 flex-shrink-0 text-bp-inkSoft transition-transform duration-150 ${
            isOpen ? "rotate-90" : ""
          }`}
          strokeWidth={2.25}
          aria-hidden="true"
        />
        <StatusIcon status={status} />
      </button>

      {isOpen && (
        <div
          id={bodyId}
          className="border-l-2 border-bp-ink/20 ml-[7px] pl-3 mt-1.5"
        >
          <div className="whitespace-pre-wrap break-words rounded-md border border-bp-ink/15 bg-white/80 px-3 py-2 font-mono text-[11px] leading-relaxed text-bp-ink">
            {detailText}
          </div>
        </div>
      )}
    </div>
  );
}

export default AiTrace;
