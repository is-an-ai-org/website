import { useId, useState } from "react";
import { Brain, ChevronRight, Loader2 } from "lucide-react";
import { AiMarkdown } from "./AiMarkdown";

export interface AiReasoningProps {
  status: "running" | "done";
  durationMs?: number;
  text: string;
  className?: string;
}

function formatThoughtDuration(durationMs: number | undefined): string | null {
  if (typeof durationMs !== "number" || !Number.isFinite(durationMs)) {
    return null;
  }
  const safe = Math.max(0, durationMs);
  if (safe < 1000) return `${(safe / 1000).toFixed(1)}s`;
  const seconds = Math.round(safe / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds % 60;
  return remainder === 0 ? `${minutes}m` : `${minutes}m ${remainder}s`;
}

/**
 * Blueprint Light adaptation of the shadcn AI Elements `Reasoning` pattern.
 *
 * - Streaming: shimmering "Thinking..." label + spinner, auto-expanded.
 * - Done: "Thought for Ns" label, auto-collapsed to a single line.
 * - `userOpen ?? running`: the expanded state follows the stream until the
 *   user clicks the trigger, after which their manual choice always wins.
 */
export function AiReasoning({
  status,
  durationMs,
  text,
  className = "",
}: AiReasoningProps) {
  const bodyId = useId();
  const running = status === "running";
  const [userOpen, setUserOpen] = useState<boolean | null>(null);
  const isOpen = userOpen ?? running;

  // Nothing worth showing if a completed reasoning block has no content.
  if (!running && text.trim().length === 0) return null;

  const durationLabel = formatThoughtDuration(durationMs);
  const label = running
    ? "Thinking..."
    : durationLabel
      ? `Thought for ${durationLabel}`
      : "Thought";

  return (
    <div className={className || undefined}>
      <button
        type="button"
        onClick={() => setUserOpen(!isOpen)}
        aria-expanded={isOpen}
        aria-controls={bodyId}
        className="group inline-flex max-w-full items-center gap-1.5 rounded px-1 py-0.5 text-left text-[13px] font-medium text-bp-inkSoft transition-colors hover:text-bp-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-bp-ink/40"
      >
        <Brain
          className="h-3.5 w-3.5 flex-shrink-0 text-bp-inkSoft/80 transition-colors group-hover:text-bp-ink"
          strokeWidth={1.9}
          aria-hidden="true"
        />
        <span
          className={`whitespace-nowrap text-[13px] font-medium ${
            running
              ? "bp-shimmer"
              : "text-bp-inkSoft transition-colors group-hover:text-bp-ink"
          }`}
        >
          {label}
        </span>
        <ChevronRight
          className={`h-3 w-3 flex-shrink-0 text-bp-inkSoft transition-transform duration-150 ${
            isOpen ? "rotate-90" : ""
          }`}
          strokeWidth={2.25}
          aria-hidden="true"
        />
        {running && (
          <Loader2
            className="h-3 w-3 flex-shrink-0 animate-spin text-bp-inkSoft"
            strokeWidth={2}
            aria-hidden="true"
          />
        )}
      </button>

      {isOpen && (
        <div
          id={bodyId}
          className="border-l-2 border-bp-ink/20 ml-[7px] pl-3 mt-1.5"
        >
          {text.length > 0 ? (
            <div className="max-h-60 overflow-y-auto break-words text-xs leading-relaxed text-bp-inkSoft [&_h1]:text-[13px] [&_h2]:text-xs [&_h3]:text-xs [&_h4]:text-xs [&_li]:text-xs [&_ol]:my-1 [&_ol]:text-xs [&_p]:my-1 [&_p]:text-xs [&_pre]:my-1.5 [&_strong]:text-bp-ink [&_table]:text-[11px] [&_ul]:my-1 [&_ul]:text-xs">
              <AiMarkdown text={text} className="text-xs text-bp-inkSoft" />
            </div>
          ) : (
            <div className="text-xs italic leading-relaxed text-bp-inkSoft">
              Working through the request…
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export default AiReasoning;
