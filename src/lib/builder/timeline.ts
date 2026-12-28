import type {
  AiChatEvent,
  AiDiffHunk,
  AiDiffLine,
  AiTraceStatus,
} from "@/lib/aiApi";

export interface TimelineTrace {
  kind: "trace";
  id: string;
  title: string;
  status: AiTraceStatus;
  detail?: string;
  tool?: string;
}

export interface TimelineDiff {
  kind: "diff";
  id: string;
  path: string;
  added: number;
  removed: number;
  hunks: AiDiffHunk[];
  isStreaming: boolean;
}

/** Real streamed model thinking; `text` is already sanitized server-side. */
export interface TimelineReasoning {
  kind: "reasoning";
  id: string;
  status: "running" | "done";
  durationMs?: number;
  text: string;
}

export type TimelineItem = TimelineTrace | TimelineDiff | TimelineReasoning;

type TraceTimelineEvent = {
  type: "trace_start" | "trace_delta" | "trace_end";
  id: string;
  title: string;
  status: AiTraceStatus;
  detail?: string;
  tool?: string;
};

type DiffTimelineEvent = {
  type: "diff_start" | "diff_delta" | "diff_end";
  id: string;
  path: string;
  added: number;
  removed: number;
  hunks: AiDiffHunk[];
};

type ReasoningTimelineEvent =
  | { type: "reasoning_start"; id: string }
  | { type: "reasoning_delta"; id: string; text: string }
  | { type: "reasoning_end"; id: string; durationMs?: number; text?: string };

export type TimelineEvent =
  | TraceTimelineEvent
  | DiffTimelineEvent
  | ReasoningTimelineEvent;

export type TimelineOutcome = "ok" | "error" | "stopped";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function asNumber(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function parseHunks(raw: unknown): AiDiffHunk[] {
  if (!Array.isArray(raw)) return [];
  const hunks: AiDiffHunk[] = [];
  for (const rawHunk of raw) {
    if (!isRecord(rawHunk) || !Array.isArray(rawHunk.lines)) continue;
    const lines: AiDiffLine[] = [];
    for (const rawLine of rawHunk.lines) {
      if (!isRecord(rawLine)) continue;
      const type = rawLine.type;
      if (type !== "ctx" && type !== "add" && type !== "del") continue;
      const line: AiDiffLine = {
        type,
        text: asString(rawLine.text),
      };
      if (
        typeof rawLine.lineNo === "number" &&
        Number.isFinite(rawLine.lineNo)
      ) {
        line.lineNo = rawLine.lineNo;
      }
      lines.push(line);
    }
    hunks.push({ lines });
  }
  return hunks;
}

function parseTimelineEvent(
  raw: unknown,
  index: number,
): TimelineEvent | null {
  if (!isRecord(raw) || typeof raw.type !== "string") return null;
  const type = raw.type;

  if (
    type === "trace_start" ||
    type === "trace_delta" ||
    type === "trace_end"
  ) {
    const rawStatus = raw.status;
    const status: AiTraceStatus =
      rawStatus === "running" || rawStatus === "ok" || rawStatus === "error"
        ? rawStatus
        : type === "trace_end"
          ? "ok"
          : "running";
    const event: TraceTimelineEvent = {
      type,
      id: asString(raw.id, `trace-${index}`),
      title: asString(raw.title, "Working"),
      status,
    };
    if (typeof raw.detail === "string") {
      event.detail = raw.detail;
    }
    if (typeof raw.tool === "string" && raw.tool.length > 0) {
      event.tool = raw.tool;
    }
    return event;
  }

  if (type === "reasoning_start") {
    return { type: "reasoning_start", id: asString(raw.id, `reasoning-${index}`) };
  }

  if (type === "reasoning_delta") {
    return {
      type: "reasoning_delta",
      id: asString(raw.id, `reasoning-${index}`),
      text: asString(raw.text),
    };
  }

  if (type === "reasoning_end") {
    const event: ReasoningTimelineEvent & { type: "reasoning_end" } = {
      type: "reasoning_end",
      id: asString(raw.id, `reasoning-${index}`),
    };
    if (typeof raw.durationMs === "number" && Number.isFinite(raw.durationMs)) {
      event.durationMs = raw.durationMs;
    }
    if (typeof raw.text === "string") event.text = raw.text;
    return event;
  }

  if (type === "diff_start" || type === "diff_delta" || type === "diff_end") {
    return {
      type,
      id: asString(raw.id, `diff-${index}`),
      path: asString(raw.path, "file"),
      added: asNumber(raw.added),
      removed: asNumber(raw.removed),
      hunks: parseHunks(raw.hunks),
    };
  }

  return null;
}

export function applyTimelineEvent(
  items: TimelineItem[],
  event: TimelineEvent,
): TimelineItem[] {
  if (
    event.type === "trace_start" ||
    event.type === "trace_delta" ||
    event.type === "trace_end"
  ) {
    const index = items.findIndex(
      (item) => item.kind === "trace" && item.id === event.id,
    );
    const existing =
      index >= 0 ? (items[index] as TimelineTrace) : undefined;
    const detail =
      event.detail !== undefined ? event.detail : existing?.detail;
    const tool = event.tool ?? existing?.tool;
    const next: TimelineTrace = {
      kind: "trace",
      id: event.id,
      title: event.title || existing?.title || "Working",
      status: event.status,
      ...(detail !== undefined ? { detail } : {}),
      ...(tool !== undefined ? { tool } : {}),
    };
    const copy = items.slice();
    if (index >= 0) {
      copy[index] = next;
    } else {
      copy.push(next);
    }
    return copy;
  }

  if (
    event.type === "reasoning_start" ||
    event.type === "reasoning_delta" ||
    event.type === "reasoning_end"
  ) {
    const index = items.findIndex(
      (item) => item.kind === "reasoning" && item.id === event.id,
    );
    const existing =
      index >= 0 ? (items[index] as TimelineReasoning) : undefined;

    let next: TimelineReasoning;
    if (event.type === "reasoning_start") {
      next = existing ?? {
        kind: "reasoning",
        id: event.id,
        status: "running",
        text: "",
      };
    } else if (event.type === "reasoning_delta") {
      next = {
        kind: "reasoning",
        id: event.id,
        status: "running",
        text: `${existing?.text ?? ""}${event.text}`,
      };
    } else {
      next = {
        kind: "reasoning",
        id: event.id,
        status: "done",
        durationMs: event.durationMs ?? existing?.durationMs ?? 0,
        text: event.text ?? existing?.text ?? "",
      };
    }

    const copy = items.slice();
    if (index >= 0) {
      copy[index] = next;
    } else {
      copy.push(next);
    }
    return copy;
  }

  const diffEvent = event as DiffTimelineEvent;
  const index = items.findIndex(
    (item) => item.kind === "diff" && item.id === diffEvent.id,
  );
  const existing = index >= 0 ? (items[index] as TimelineDiff) : undefined;
  const path = diffEvent.path || existing?.path || "file";

  let next: TimelineDiff;
  if (diffEvent.type === "diff_start") {
    next = {
      kind: "diff",
      id: diffEvent.id,
      path,
      added: diffEvent.added,
      removed: diffEvent.removed,
      hunks: diffEvent.hunks,
      isStreaming: true,
    };
  } else if (diffEvent.type === "diff_delta") {
    next = {
      kind: "diff",
      id: diffEvent.id,
      path,
      added: diffEvent.added,
      removed: diffEvent.removed,
      hunks: existing
        ? [...existing.hunks, ...diffEvent.hunks]
        : diffEvent.hunks,
      isStreaming: true,
    };
  } else {
    next = {
      kind: "diff",
      id: diffEvent.id,
      path,
      added: diffEvent.added,
      removed: diffEvent.removed,
      hunks: diffEvent.hunks,
      isStreaming: false,
    };
  }

  const copy = items.slice();
  if (index >= 0) {
    copy[index] = next;
  } else {
    copy.push(next);
  }
  return copy;
}

/**
 * Settles anything still marked running so spinners stop and diff blocks
 * collapse when a stream ends, fails, or is stopped by the user.
 */
export function finalizeTimeline(
  items: TimelineItem[],
  outcome: TimelineOutcome,
): TimelineItem[] {
  let changed = false;
  const next = items.map((item): TimelineItem => {
    if (item.kind === "trace") {
      if (item.status !== "running") return item;
      changed = true;
      const status: AiTraceStatus = outcome === "ok" ? "ok" : "error";
      const detail =
        item.detail ??
        (outcome === "stopped"
          ? "Stopped"
          : outcome === "ok"
            ? "Done"
            : "Step did not finish");
      return { ...item, status, detail };
    }
    if (item.kind === "reasoning") {
      if (item.status !== "running") return item;
      changed = true;
      return {
        ...item,
        status: "done",
        durationMs: item.durationMs ?? 0,
      };
    }
    if (!item.isStreaming) return item;
    changed = true;
    return { ...item, isStreaming: false };
  });
  return changed ? next : items;
}

/** Applies a live SSE event to the timeline when it is a trace/diff event. */
export function applyChatEventToTimeline(
  items: TimelineItem[],
  event: AiChatEvent,
): TimelineItem[] {
  if (
    event.type === "trace_start" ||
    event.type === "trace_delta" ||
    event.type === "trace_end" ||
    event.type === "diff_start" ||
    event.type === "diff_delta" ||
    event.type === "diff_end" ||
    event.type === "reasoning_start" ||
    event.type === "reasoning_delta" ||
    event.type === "reasoning_end"
  ) {
    return applyTimelineEvent(items, event);
  }
  return items;
}

/**
 * Rebuilds the ordered trace/diff timeline from the `events` JSON stored on a
 * persisted assistant message.
 */
export function buildTimelineFromPersistedEvents(
  events: unknown,
): TimelineItem[] {
  if (!Array.isArray(events)) return [];
  let items: TimelineItem[] = [];
  events.forEach((raw, index) => {
    const event = parseTimelineEvent(raw, index);
    if (event) items = applyTimelineEvent(items, event);
  });
  return finalizeTimeline(items, "ok");
}
