import { AI_WORKER_URL, AUTH_TOKEN_KEY } from "./constants";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface AiQuota {
  used: number;
  limit: number;
  remaining: number;
  resetAt: string;
}

export interface AiFile {
  content: string;
  size: number;
  contentType: string;
  isBinary: boolean;
}

export type AiFiles = Record<string, AiFile>;

export interface AiProjectSummary {
  id: string;
  subdomain: string;
  createdAt: number;
  updatedAt: number;
}

export interface AiMessage {
  id: string;
  projectId: string;
  seq: number;
  role: "user" | "assistant";
  content: string;
  events: unknown | null;
  snapshot: unknown | null;
  createdAt: number;
}

export interface AiProjectList {
  projects: AiProjectSummary[];
  limit: number;
}

export interface AiEnsureProjectResult {
  project: AiProjectSummary;
  files: AiFiles;
  created: boolean;
}

export interface AiProjectDetail {
  project: AiProjectSummary;
  files: AiFiles;
  messages: AiMessage[];
  quota: AiQuota;
}

export interface AiSaveFilesResult {
  files: AiFiles;
  updatedAt: number;
}

export interface AiUploadImageResult {
  file: AiFile & { path: string };
  updatedAt: number;
}

export interface AiUndoResult {
  files: AiFiles;
  messages: AiMessage[];
}

export interface AiDeleteResult {
  ok: boolean;
}

export type AiTraceStatus = "running" | "ok" | "error";

export interface AiTraceEvent {
  id: string;
  title: string;
  status: AiTraceStatus;
  detail?: string;
  /** Tool name (e.g. "edit_file") used to pick a semantic icon. */
  tool?: string;
}

export interface AiReasoningEvent {
  id: string;
  durationMs?: number;
  text?: string;
}

export type AiDiffLineType = "ctx" | "add" | "del";

export interface AiDiffLine {
  type: AiDiffLineType;
  lineNo?: number;
  text: string;
}

export interface AiDiffHunk {
  lines: AiDiffLine[];
}

export interface AiDiffEvent {
  id: string;
  path: string;
  added: number;
  removed: number;
  hunks: AiDiffHunk[];
}

export type AiChatEvent =
  | { type: "quota"; quota: AiQuota }
  | ({ type: "trace_start" } & AiTraceEvent)
  | ({ type: "trace_delta" } & AiTraceEvent)
  | ({ type: "trace_end" } & AiTraceEvent)
  | ({ type: "diff_start" } & AiDiffEvent)
  | ({ type: "diff_delta" } & AiDiffEvent)
  | ({ type: "diff_end" } & AiDiffEvent)
  | { type: "reasoning_start"; id: string }
  | { type: "reasoning_delta"; id: string; text: string }
  | ({ type: "reasoning_end" } & AiReasoningEvent)
  | { type: "text_delta"; text: string }
  | { type: "snapshot"; messageId: string; seq: number }
  | { type: "error"; code: string; message: string }
  | { type: "done"; messageId: string };

export interface StreamChatOptions {
  onEvent: (event: AiChatEvent) => void;
  signal?: AbortSignal;
}

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

export class AiApiError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, message: string, status = 0) {
    super(message);
    this.name = "AiApiError";
    this.code = code;
    this.status = status;
  }
}

export function isAbortError(error: unknown): boolean {
  return (
    (error instanceof DOMException && error.name === "AbortError") ||
    (error instanceof Error && error.name === "AbortError")
  );
}

function createAbortError(): Error {
  const error = new Error("Aborted");
  error.name = "AbortError";
  return error;
}

async function toApiError(response: Response): Promise<AiApiError> {
  let code = "request_failed";
  let message = response.statusText || "Request failed";

  try {
    const body: unknown = await response.json();
    if (isRecord(body) && isRecord(body.error)) {
      const rawCode = body.error.code;
      const rawMessage = body.error.message;
      if (typeof rawCode === "string" && rawCode.length > 0) code = rawCode;
      if (typeof rawMessage === "string" && rawMessage.length > 0) {
        message = rawMessage;
      }
    }
  } catch {
    // Keep the generic fallback when the body is not JSON.
  }

  return new AiApiError(code, message, response.status);
}

// ---------------------------------------------------------------------------
// Request plumbing
// ---------------------------------------------------------------------------

function apiUrl(path: string): string {
  return `${AI_WORKER_URL.replace(/\/+$/, "")}${path}`;
}

function authHeaders(): Record<string, string> {
  if (typeof window === "undefined") return {};
  const token = window.localStorage.getItem(AUTH_TOKEN_KEY);
  return token ? { Authorization: `Bearer ${token}` } : {};
}

function projectPath(subdomain: string): string {
  return `/projects/${encodeURIComponent(subdomain)}`;
}

interface RequestOptions {
  method?: "GET" | "POST" | "PUT" | "DELETE";
  body?: unknown;
  formData?: FormData;
  signal?: AbortSignal;
}

async function request<T>(
  path: string,
  options: RequestOptions = {},
): Promise<T> {
  const headers: Record<string, string> = {
    Accept: "application/json",
    ...authHeaders(),
  };

  let body: BodyInit | undefined;
  if (options.formData) {
    body = options.formData;
  } else if (options.body !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(options.body);
  }

  let response: Response;
  try {
    response = await fetch(apiUrl(path), {
      method: options.method ?? "GET",
      headers,
      body,
      signal: options.signal,
    });
  } catch (error) {
    if (isAbortError(error)) throw error;
    throw new AiApiError("network_error", "Unable to reach the AI service");
  }

  if (!response.ok) {
    throw await toApiError(response);
  }

  if (response.status === 204) {
    return undefined as T;
  }

  try {
    return (await response.json()) as T;
  } catch {
    throw new AiApiError(
      "invalid_response",
      "Unexpected response from the AI service",
      response.status,
    );
  }
}

// ---------------------------------------------------------------------------
// Quota & projects
// ---------------------------------------------------------------------------

export function getQuota(): Promise<AiQuota> {
  return request<AiQuota>("/quota");
}

export function listProjects(): Promise<AiProjectList> {
  return request<AiProjectList>("/projects");
}

/** Creates (or returns) the builder project for an owned subdomain. */
export function ensureProject(subdomain: string): Promise<AiEnsureProjectResult> {
  return request<AiEnsureProjectResult>(projectPath(subdomain), {
    method: "POST",
  });
}

export function getProject(subdomain: string): Promise<AiProjectDetail> {
  return request<AiProjectDetail>(projectPath(subdomain));
}

export function saveFiles(
  subdomain: string,
  files: AiFiles,
): Promise<AiSaveFilesResult> {
  return request<AiSaveFilesResult>(`${projectPath(subdomain)}/files`, {
    method: "PUT",
    body: { files },
  });
}

/**
 * Uploads an image file into the project draft. `path` defaults to the file's
 * own name on the server when omitted.
 */
export function uploadImage(
  subdomain: string,
  file: File | Blob,
  path?: string,
): Promise<AiUploadImageResult> {
  const formData = new FormData();
  const maybeName = (file as { name?: unknown }).name;
  const fileName =
    typeof maybeName === "string" && maybeName.length > 0
      ? maybeName
      : "image";
  formData.append("file", file, fileName);
  if (path) formData.append("path", path);

  return request<AiUploadImageResult>(
    `${projectPath(subdomain)}/files/upload`,
    { method: "POST", formData },
  );
}

export function undoMessage(
  subdomain: string,
  messageId: string,
): Promise<AiUndoResult> {
  return request<AiUndoResult>(`${projectPath(subdomain)}/undo`, {
    method: "POST",
    body: { messageId },
  });
}

export function deleteProject(subdomain: string): Promise<AiDeleteResult> {
  return request<AiDeleteResult>(projectPath(subdomain), {
    method: "DELETE",
  });
}

// ---------------------------------------------------------------------------
// SSE parsing
// ---------------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function asNumber(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function parseQuota(data: Record<string, unknown>): AiQuota {
  return {
    used: asNumber(data.used),
    limit: asNumber(data.limit),
    remaining: asNumber(data.remaining),
    resetAt: asString(data.resetAt),
  };
}

function parseTraceFields(
  data: Record<string, unknown>,
  fallbackStatus: AiTraceStatus,
): AiTraceEvent {
  const rawStatus = data.status;
  const status: AiTraceStatus =
    rawStatus === "running" || rawStatus === "ok" || rawStatus === "error"
      ? rawStatus
      : fallbackStatus;
  const event: AiTraceEvent = {
    id: asString(data.id),
    title: asString(data.title, "Working"),
    status,
  };
  if (typeof data.detail === "string") {
    event.detail = data.detail;
  }
  if (typeof data.tool === "string" && data.tool.length > 0) {
    event.tool = data.tool;
  }
  return event;
}

function parseDiffHunks(raw: unknown): AiDiffHunk[] {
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

function parseDiffFields(data: Record<string, unknown>): AiDiffEvent {
  return {
    id: asString(data.id),
    path: asString(data.path),
    added: asNumber(data.added),
    removed: asNumber(data.removed),
    hunks: parseDiffHunks(data.hunks),
  };
}

function parseChatEvent(eventName: string, rawData: string): AiChatEvent | null {
  let payload: unknown;
  try {
    payload = JSON.parse(rawData);
  } catch {
    return null;
  }
  if (!isRecord(payload)) return null;

  switch (eventName) {
    case "quota":
      return { type: "quota", quota: parseQuota(payload) };
    case "trace_start":
      return { type: "trace_start", ...parseTraceFields(payload, "running") };
    case "trace_delta":
      return { type: "trace_delta", ...parseTraceFields(payload, "running") };
    case "trace_end":
      return { type: "trace_end", ...parseTraceFields(payload, "ok") };
    case "diff_start":
      return { type: "diff_start", ...parseDiffFields(payload) };
    case "diff_delta":
      return { type: "diff_delta", ...parseDiffFields(payload) };
    case "diff_end":
      return { type: "diff_end", ...parseDiffFields(payload) };
    case "reasoning_start":
      return { type: "reasoning_start", id: asString(payload.id) };
    case "reasoning_delta":
      return {
        type: "reasoning_delta",
        id: asString(payload.id),
        text: asString(payload.text),
      };
    case "reasoning_end": {
      const event: AiReasoningEvent & { type: "reasoning_end" } = {
        type: "reasoning_end",
        id: asString(payload.id),
      };
      if (typeof payload.durationMs === "number" && Number.isFinite(payload.durationMs)) {
        event.durationMs = payload.durationMs;
      }
      if (typeof payload.text === "string") event.text = payload.text;
      return event;
    }
    case "text_delta":
      return { type: "text_delta", text: asString(payload.text) };
    case "snapshot":
      return {
        type: "snapshot",
        messageId: asString(payload.messageId),
        seq: asNumber(payload.seq),
      };
    case "error":
      return {
        type: "error",
        code: asString(payload.code, "chat_error"),
        message: asString(
          payload.message,
          "Something went wrong. Please try again.",
        ),
      };
    case "done":
      return { type: "done", messageId: asString(payload.messageId) };
    default:
      return null;
  }
}

interface ParsedSseFrame {
  event: string;
  data: string;
}

function parseSseFrame(frame: string): ParsedSseFrame | null {
  let event = "message";
  const dataLines: string[] = [];

  for (const line of frame.split("\n")) {
    if (line.length === 0 || line.startsWith(":")) continue;
    const colon = line.indexOf(":");
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? "" : line.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);

    if (field === "event") {
      event = value;
    } else if (field === "data") {
      dataLines.push(value);
    }
  }

  if (dataLines.length === 0) return null;
  return { event, data: dataLines.join("\n") };
}

/**
 * POSTs a chat prompt and consumes the server-sent event stream. Events are
 * surfaced through `onEvent`; abort with `signal` to cancel the stream.
 */
export async function streamChat(
  subdomain: string,
  prompt: string,
  { onEvent, signal }: StreamChatOptions,
): Promise<void> {
  const headers: Record<string, string> = {
    Accept: "text/event-stream",
    "Content-Type": "application/json",
    ...authHeaders(),
  };

  let response: Response;
  try {
    response = await fetch(apiUrl(`${projectPath(subdomain)}/chat`), {
      method: "POST",
      headers,
      body: JSON.stringify({ prompt }),
      signal,
    });
  } catch (error) {
    if (isAbortError(error) || signal?.aborted) {
      throw createAbortError();
    }
    throw new AiApiError("network_error", "Unable to reach the AI service");
  }

  if (!response.ok) {
    throw await toApiError(response);
  }

  if (!response.body) {
    throw new AiApiError(
      "stream_unavailable",
      "Streaming is not available in this browser",
      response.status,
    );
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  const dispatchFrame = (frame: string): void => {
    const parsedFrame = parseSseFrame(frame);
    if (!parsedFrame) return;
    const event = parseChatEvent(parsedFrame.event, parsedFrame.data);
    if (event) onEvent(event);
  };

  const drainFrames = (): void => {
    buffer = buffer.replace(/\r\n/g, "\n");
    let boundary = buffer.indexOf("\n\n");
    while (boundary !== -1) {
      const frame = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      if (frame.trim().length > 0) dispatchFrame(frame);
      boundary = buffer.indexOf("\n\n");
    }
  };

  try {
    while (true) {
      if (signal?.aborted) throw createAbortError();

      let chunk: ReadableStreamReadResult<Uint8Array>;
      try {
        chunk = await reader.read();
      } catch (error) {
        if (isAbortError(error) || signal?.aborted) {
          throw createAbortError();
        }
        throw new AiApiError(
          "stream_interrupted",
          "The response was interrupted. Please try again.",
        );
      }

      if (chunk.done) break;
      buffer += decoder.decode(chunk.value, { stream: true });
      drainFrames();
    }

    buffer += decoder.decode();
    drainFrames();
    if (signal?.aborted) throw createAbortError();
    if (buffer.trim().length > 0) dispatchFrame(buffer);
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // Reader was already released.
    }
  }
}
