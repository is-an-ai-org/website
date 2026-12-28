import { useEffect, useId, useRef, useState } from "react";
import type { AiDiffHunk, AiDiffLine } from "@/lib/aiApi";

export interface AiDiffBlockProps {
  path: string;
  added: number;
  removed: number;
  hunks: AiDiffHunk[];
  /** True while diff hunks are still arriving from the stream. */
  isStreaming?: boolean;
  className?: string;
}

function Chevron({ open }: { open: boolean }) {
  return (
    <svg
      className={`h-3.5 w-3.5 flex-shrink-0 text-bp-inkSoft transition-transform duration-150 ${
        open ? "rotate-180" : ""
      }`}
      viewBox="0 0 20 20"
      fill="currentColor"
      aria-hidden="true"
    >
      <path
        fillRule="evenodd"
        d="M5.23 7.21a.75.75 0 011.06.02L10 11.168l3.71-3.938a.75.75 0 111.08 1.04l-4.25 4.5a.75.75 0 01-1.08 0l-4.25-4.5a.75.75 0 01.02-1.06z"
        clipRule="evenodd"
      />
    </svg>
  );
}

function DiffLineRow({ line }: { line: AiDiffLine }) {
  const isAdd = line.type === "add";
  const isDel = line.type === "del";
  const isCtx = line.type === "ctx";

  const rowTone = isAdd
    ? "border-l-[3px] border-solid border-bp-accent2 bg-[#2f8c4d]/10"
    : isDel
      ? "border-l-[3px] border-dashed border-bp-accent bg-bp-accent/10"
      : "border-l-[3px] border-solid border-transparent bg-[#fffdf8]";

  const sign = isAdd ? "+" : isDel ? "-" : " ";
  const signTone = isAdd
    ? "text-bp-accent2"
    : isDel
      ? "text-bp-accent"
      : "text-transparent";
  const textTone = isCtx ? "text-bp-graphite/70" : "text-bp-graphite";

  return (
    <div
      className={`flex min-h-[20px] items-start font-mono text-xs leading-5 ${rowTone}`}
    >
      <span
        className="w-9 flex-shrink-0 select-none pr-2 text-right text-[10px] leading-5 text-bp-graphite/35"
        aria-hidden="true"
      >
        {line.lineNo ?? ""}
      </span>
      <span
        className={`w-4 flex-shrink-0 select-none text-center font-bold leading-5 ${signTone}`}
        aria-hidden="true"
      >
        {sign === " " ? "\u00a0" : sign}
      </span>
      <span className={`whitespace-pre pr-4 leading-5 ${textTone}`}>
        {line.text}
      </span>
    </div>
  );
}

/**
 * Blueprint Light code-diff block for a single edited file.
 *
 * Shows one compact header line (filename, +added, -removed, chevron) when
 * finished. Auto-expands while `isStreaming` and auto-collapses to the single
 * header line once streaming ends. After a manual toggle, the user's choice
 * is respected and automatic expansion/collapse stops.
 */
export function AiDiffBlock({
  path,
  added,
  removed,
  hunks,
  isStreaming = false,
  className = "",
}: AiDiffBlockProps) {
  const bodyId = useId();
  const [isOpen, setIsOpen] = useState(isStreaming);
  const userToggledRef = useRef(false);
  const prevStreamingRef = useRef(isStreaming);

  useEffect(() => {
    if (prevStreamingRef.current === isStreaming) return;
    prevStreamingRef.current = isStreaming;
    if (userToggledRef.current) return;
    setIsOpen(isStreaming);
  }, [isStreaming]);

  const handleToggle = () => {
    userToggledRef.current = true;
    setIsOpen((open) => !open);
  };

  const hasLines = hunks.some((hunk) => hunk.lines.length > 0);

  return (
    <div
      className={`border border-dashed border-bp-ink/50 bg-white/70 ${className}`.trim()}
    >
      <button
        type="button"
        onClick={handleToggle}
        aria-expanded={isOpen}
        aria-controls={bodyId}
        className="flex w-full items-center gap-2 whitespace-nowrap px-3 py-1.5 text-left transition-colors hover:bg-bp-paper/70 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-bp-ink/40"
      >
        <span
          className="min-w-0 flex-1 truncate font-mono text-xs font-semibold text-bp-ink"
          title={path}
        >
          {path}
        </span>
        <span className="flex-shrink-0 font-mono text-[11px] font-bold leading-5 text-bp-accent2">
          +{added}
        </span>
        <span className="flex-shrink-0 font-mono text-[11px] font-bold leading-5 text-bp-accent">
          -{removed}
        </span>
        <Chevron open={isOpen} />
      </button>

      {isOpen && (
        <div
          id={bodyId}
          className="overflow-x-auto border-t border-dashed border-bp-ink/40 bg-[#fffdf8]"
        >
          {!hasLines ? (
            <div className="px-3 py-2 font-mono text-[11px] text-bp-graphite/60">
              {isStreaming ? "Waiting for changes…" : "No line changes"}
            </div>
          ) : (
            <div className="w-max min-w-full">
              {hunks.map((hunk, hunkIndex) => (
                <div key={hunkIndex}>
                  {hunkIndex > 0 && (
                    <div
                      className="border-t border-dashed border-bp-ink/25"
                      aria-hidden="true"
                    />
                  )}
                  {hunk.lines.map((line, lineIndex) => (
                    <DiffLineRow key={lineIndex} line={line} />
                  ))}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export default AiDiffBlock;
