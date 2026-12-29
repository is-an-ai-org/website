import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import {
  AlertCircle,
  ArrowLeft,
  Code2,
  Columns2,
  Eye,
  ImagePlus,
  Loader2,
  MessageSquare,
  PanelLeft,
  RotateCw,
  Send,
  Square,
  UploadCloud,
  X,
} from "lucide-react";
import { useAuth } from "@/hooks/api/useAuth";
import { hostingKeys, useMyHostings } from "@/hooks/api/useHosting";
import Toast from "@/components/Toast";
import {
  AiDiffBlock,
  AiMarkdown,
  AiReasoning,
  AiTrace,
  CodeEditor,
  FileExplorer,
  UndoConfirmDialog,
} from "@/components/builder";
import { BlueprintCard } from "@/components/blueprint";
import * as aiApi from "@/lib/aiApi";
import type {
  AiChatEvent,
  AiFile,
  AiFiles,
  AiMessage,
  AiProjectDetail,
  AiQuota,
} from "@/lib/aiApi";
import { apiClient } from "@/lib/api";
import { AI_DAILY_MSG_LIMIT, DOMAIN_SUFFIX, ROUTES } from "@/lib/constants";
import {
  IMAGE_EXTENSIONS,
  MAX_DRAFT_BYTES,
  MAX_DRAFT_IMAGE_DATA_URL_BYTES,
  MAX_SERIALIZED_DRAFT_BYTES,
  MAX_TEXT_FILE_BYTES,
  createTextFile,
  draftFilesToDeployFiles,
  formatBytes,
  getDraftImageDataUrlBytes,
  getSerializedDraftBytes,
  getExtension,
  getNewFileContent,
  isTextFilePath,
  validateStaticPath,
} from "@/lib/builder/staticFiles";
import { buildPreviewDocument } from "@/lib/builder/preview";
import {
  applyChatEventToTimeline,
  buildTimelineFromPersistedEvents,
  finalizeTimeline,
  type TimelineItem,
} from "@/lib/builder/timeline";

const MAX_PROMPT_CHARS = 4000;
const MAX_FILES_PER_PROJECT = 50;
const AUTOSAVE_DELAY_MS = 1000;
const PREVIEW_DEBOUNCE_MS = 250;
const ATTACH_ACCEPT =
  ".png,.jpg,.jpeg,.webp,.gif,image/png,image/jpeg,image/webp,image/gif";

// Resizable pane bounds (desktop).
const CHAT_MIN_WIDTH = 300;
const CHAT_MAX_WIDTH = 620;
const EXPLORER_MIN_WIDTH = 170;
const EXPLORER_MAX_WIDTH = 360;
const EDITOR_RATIO_MIN = 0.25;
const EDITOR_RATIO_MAX = 0.75;
const WORKSPACE_MIN_WIDTH = 420;

const LS_KEYS = {
  chatWidth: "is-an-ai.builder.chatWidth",
  explorerWidth: "is-an-ai.builder.explorerWidth",
  editorRatio: "is-an-ai.builder.editorRatio",
  explorerOpen: "is-an-ai.builder.explorerOpen",
} as const;

function clampNumber(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), Math.max(min, max));
}

function readStoredNumber(
  key: string,
  fallback: number,
  min: number,
  max: number,
): number {
  if (typeof window === "undefined") return fallback;
  try {
    const raw = window.localStorage.getItem(key);
    if (raw === null) return fallback;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) return fallback;
    return clampNumber(parsed, min, max);
  } catch {
    return fallback;
  }
}

function readStoredBool(key: string, fallback: boolean): boolean {
  if (typeof window === "undefined") return fallback;
  try {
    const raw = window.localStorage.getItem(key);
    if (raw === null) return fallback;
    return raw === "1" || raw === "true";
  } catch {
    return fallback;
  }
}

function writeStoredValue(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Storage can be unavailable (private mode, quota); persistence is optional.
  }
}

function overwritePendingKey(subdomain: string): string {
  return `ai_builder_overwrite_pending:${subdomain.toLowerCase()}`;
}

function readOverwritePending(subdomain: string): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(overwritePendingKey(subdomain)) === "1";
  } catch {
    return false;
  }
}

function writeOverwritePending(subdomain: string, pending: boolean): void {
  if (typeof window === "undefined") return;
  try {
    const key = overwritePendingKey(subdomain);
    if (pending) {
      window.localStorage.setItem(key, "1");
    } else {
      window.localStorage.removeItem(key);
    }
  } catch {
    // Storage can be unavailable (private mode, quota); persistence is optional.
  }
}

type LoadState = "loading" | "ready" | "error";
type RightView = "split" | "code" | "preview";
type MobileTab = "chat" | "code" | "preview";
type SaveStatus = "idle" | "dirty" | "saving" | "saved" | "error";
type PublishStep = "idle" | "prepare" | "upload" | "confirm" | "done";

interface ToastState {
  message: string;
  type: "success" | "error" | "info";
}

interface PendingAttachment {
  id: string;
  /** Project-relative path the image will be stored under. */
  uploadPath: string;
  name: string;
  dataUrl: string;
  size: number;
  file: File;
}

/** Last chat attempt, kept so the inline error card can offer Retry. */
interface SendAttempt {
  text: string;
  attachments: PendingAttachment[];
}

interface LiveTurn {
  userText: string;
  userMessageId: string | null;
  attachments: Array<{ path: string; dataUrl: string }>;
  timeline: TimelineItem[];
  assistantText: string;
  error: string | null;
  status: "streaming" | "done" | "error" | "stopped";
}

const PUBLISH_STEPS: Array<{ key: Exclude<PublishStep, "idle" | "done">; label: string }> = [
  { key: "prepare", label: "Prepare" },
  { key: "upload", label: "Upload" },
  { key: "confirm", label: "Confirm" },
];

function countCodePoints(text: string): number {
  return Array.from(text).length;
}

function errorText(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === "object" && error !== null) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === "string" && message.length > 0) return message;
  }
  return fallback;
}

function sortFilePaths(files: AiFiles): string[] {
  return Object.keys(files).sort((a, b) => {
    if (a === "index.html") return -1;
    if (b === "index.html") return 1;
    return a.localeCompare(b);
  });
}

function pickDefaultFilePath(
  files: AiFiles,
  preferred?: string | null,
): string | null {
  if (preferred && Object.prototype.hasOwnProperty.call(files, preferred)) {
    return preferred;
  }
  if (Object.prototype.hasOwnProperty.call(files, "index.html")) {
    return "index.html";
  }
  return sortFilePaths(files)[0] ?? null;
}

function formatResetTime(resetAt: string): string {
  if (!resetAt) return "later";
  const date = new Date(resetAt);
  if (Number.isNaN(date.getTime())) return "later";
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function buildOutgoingPrompt(
  prompt: string,
  attachments: PendingAttachment[],
): string {
  if (attachments.length === 0) return prompt;
  const names = attachments.map((att) => att.uploadPath).join(", ");
  const label = attachments.length === 1 ? "Attached image" : "Attached images";
  return `${prompt}\n\n${label} (uploaded to the project): ${names}`;
}

function sanitizeImagePath(
  originalName: string,
  existing: AiFiles,
  reserved: Set<string>,
): string | null {
  const match = /\.([A-Za-z0-9]+)$/.exec(originalName.trim());
  const rawExt = match ? `.${match[1].toLowerCase()}` : "";
  if (!rawExt || !(rawExt in IMAGE_EXTENSIONS)) return null;

  const rawStem = match
    ? originalName.trim().slice(0, originalName.trim().length - match[0].length)
    : "image";
  let stem = rawStem
    .replace(/[^A-Za-z0-9._ -]+/g, "-")
    .replace(/\s+/g, "-")
    .replace(/\.{2,}/g, ".")
    .replace(/-{2,}/g, "-")
    .replace(/^[^A-Za-z0-9]+/, "")
    .replace(/[.-]+$/g, "")
    .trim();
  if (!stem) stem = "image";
  stem = stem.slice(0, 80).replace(/[.-]+$/g, "") || "image";

  let candidate = `${stem}${rawExt}`;
  let counter = 2;
  while (
    Object.prototype.hasOwnProperty.call(existing, candidate) ||
    reserved.has(candidate)
  ) {
    candidate = `${stem}-${counter}${rawExt}`;
    counter += 1;
  }
  const check = validateStaticPath(candidate, { allowImages: true });
  return check.ok ? candidate : null;
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      resolve(typeof reader.result === "string" ? reader.result : "");
    };
    reader.onerror = () => {
      reject(reader.error ?? new Error("Could not read image"));
    };
    reader.readAsDataURL(file);
  });
}

function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState<boolean>(() => {
    if (typeof window === "undefined" || !window.matchMedia) return true;
    return window.matchMedia(query).matches;
  });

  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const media = window.matchMedia(query);
    const update = () => setMatches(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, [query]);

  return matches;
}

// ---------------------------------------------------------------------------
// Small shared presentational pieces
// ---------------------------------------------------------------------------

function BuilderSplash({ label }: { label: string }) {
  return (
    <div className="flex h-[calc(100vh-3.5rem)] min-h-[420px] items-center justify-center bg-bp-bg bp-paper p-6">
      <div className="flex items-center gap-3 border-2 border-bp-ink bg-bp-paper px-5 py-4 shadow-[4px_4px_0_var(--bp-ink)]">
        <Loader2 className="h-4 w-4 animate-spin text-bp-ink" aria-hidden="true" />
        <div>
          <p className="font-mono text-[10px] uppercase tracking-tape text-bp-inkSoft">
            AI BUILDER
          </p>
          <p className="mt-0.5 font-mono text-xs text-bp-ink">{label}</p>
        </div>
      </div>
    </div>
  );
}

const ASSISTANT_MARKDOWN_CLASS = "text-[13.5px] text-bp-graphite";

const TimelineList = memo(function TimelineList({
  items,
}: {
  items: TimelineItem[];
}) {
  if (items.length === 0) return null;
  return (
    <div className="space-y-1.5">
      {items.map((item) => {
        if (item.kind === "trace") {
          return (
            <AiTrace
              key={`trace-${item.id}`}
              title={item.title}
              status={item.status}
              detail={item.detail}
              tool={item.tool}
            />
          );
        }
        if (item.kind === "reasoning") {
          return (
            <AiReasoning
              key={`reasoning-${item.id}`}
              status={item.status}
              durationMs={item.durationMs}
              text={item.text}
            />
          );
        }
        return (
          <AiDiffBlock
            key={`diff-${item.id}`}
            path={item.path}
            added={item.added}
            removed={item.removed}
            hunks={item.hunks}
            isStreaming={item.isStreaming}
          />
        );
      })}
    </div>
  );
});

interface UserMessageItemProps {
  messageId: string;
  content: string;
  attachments?: Array<{ path: string; dataUrl: string }>;
  onUndo?: (messageId: string) => void;
  undoDisabled?: boolean;
}

const UserMessageItem = memo(function UserMessageItem({
  messageId,
  content,
  attachments,
  onUndo,
  undoDisabled = false,
}: UserMessageItemProps) {
  return (
    <div className="group flex flex-col items-end gap-1">
      <div className="max-w-[88%] rounded-xl rounded-br-sm bg-bp-ink px-3.5 py-2 text-bp-paper shadow-sm">
        {attachments && attachments.length > 0 && (
          <div className="mb-2 flex flex-wrap justify-end gap-1.5">
            {attachments.map((att) => (
              <img
                key={att.path}
                src={att.dataUrl}
                alt={att.path}
                className="h-14 w-14 rounded-md border border-white/25 bg-white object-cover"
              />
            ))}
          </div>
        )}
        <p className="whitespace-pre-wrap break-words text-[13.5px] leading-relaxed text-bp-paper">
          {content}
        </p>
      </div>
      {onUndo && (
        <button
          type="button"
          onClick={() => onUndo(messageId)}
          disabled={undoDisabled}
          title="Undo this message and everything after it"
          className="inline-flex items-center gap-1 rounded-full border border-bp-ink/15 bg-bp-paper px-2 py-0.5 font-mono text-[10px] text-bp-inkSoft opacity-0 shadow-sm transition-all hover:border-bp-ink/30 hover:text-bp-ink focus-visible:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100 disabled:cursor-not-allowed disabled:opacity-40"
        >
          ↶ Undo
        </button>
      )}
    </div>
  );
});

const PersistedAssistantMessage = memo(function PersistedAssistantMessage({
  message,
}: {
  message: AiMessage;
}) {
  const timeline = useMemo(
    () => buildTimelineFromPersistedEvents(message.events),
    [message.events],
  );
  const hasContent = message.content.trim().length > 0;
  if (timeline.length === 0 && !hasContent) return null;

  return (
    <div className="min-w-0">
      <TimelineList items={timeline} />
      {hasContent && (
        <AiMarkdown
          text={message.content}
          className={`${ASSISTANT_MARKDOWN_CLASS} ${timeline.length > 0 ? "mt-2.5" : ""}`.trim()}
        />
      )}
    </div>
  );
});

interface PersistedMessageItemProps {
  message: AiMessage;
  onUndo: (messageId: string) => void;
  undoDisabled: boolean;
}

const PersistedMessageItem = memo(function PersistedMessageItem({
  message,
  onUndo,
  undoDisabled,
}: PersistedMessageItemProps) {
  if (message.role === "user") {
    return (
      <UserMessageItem
        messageId={message.id}
        content={message.content}
        onUndo={onUndo}
        undoDisabled={undoDisabled}
      />
    );
  }
  return <PersistedAssistantMessage message={message} />;
});

const ChatErrorCard = memo(function ChatErrorCard({
  message,
  onRetry,
  retryDisabled = false,
  onDismiss,
}: {
  message: string;
  onRetry?: () => void;
  retryDisabled?: boolean;
  onDismiss?: () => void;
}) {
  return (
    <div
      role="alert"
      className="flex items-start gap-2.5 rounded-xl border border-bp-accent/30 bg-white px-3 py-2.5 text-[12.5px] leading-relaxed text-bp-graphite shadow-sm"
    >
      <AlertCircle
        className="mt-0.5 h-4 w-4 flex-shrink-0 text-bp-accent"
        strokeWidth={2}
        aria-hidden="true"
      />
      <div className="min-w-0 flex-1">
        <p className="break-words">{message}</p>
      </div>
      <div className="flex flex-shrink-0 items-center gap-1">
        {onRetry && (
          <button
            type="button"
            onClick={onRetry}
            disabled={retryDisabled}
            className="inline-flex items-center gap-1 rounded-full border border-bp-ink/20 bg-bp-paper px-2 py-0.5 text-[11px] font-medium text-bp-ink transition-colors hover:border-bp-ink/40 hover:bg-bp-bg disabled:cursor-not-allowed disabled:opacity-40"
          >
            <RotateCw className="h-3 w-3" aria-hidden="true" />
            Retry
          </button>
        )}
        {onDismiss && (
          <button
            type="button"
            onClick={onDismiss}
            aria-label="Dismiss error"
            className="rounded p-1 text-bp-inkSoft transition-colors hover:text-bp-ink"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        )}
      </div>
    </div>
  );
});

const LiveTurnItem = memo(function LiveTurnItem({ turn }: { turn: LiveTurn }) {
  const showAssistant =
    turn.timeline.length > 0 ||
    turn.assistantText.length > 0 ||
    turn.error !== null ||
    turn.status === "streaming";

  return (
    <>
      <UserMessageItem
        messageId="live"
        content={turn.userText}
        attachments={turn.attachments}
        undoDisabled
      />
      {showAssistant && (
        <div className="min-w-0">
          {turn.timeline.length > 0 && <TimelineList items={turn.timeline} />}
          {turn.assistantText.length > 0 && (
            <div className={turn.timeline.length > 0 ? "mt-2.5" : ""}>
              <AiMarkdown
                text={turn.assistantText}
                className={ASSISTANT_MARKDOWN_CLASS}
              />
              {turn.status === "streaming" && (
                <span
                  className="bp-cursor ml-0.5 inline-block h-3.5 w-[3px] align-middle"
                  aria-hidden="true"
                />
              )}
            </div>
          )}
          {turn.status === "streaming" &&
            turn.timeline.length === 0 &&
            turn.assistantText.length === 0 && (
              <div className="flex items-center gap-2 py-1 text-[13px] font-medium text-bp-inkSoft">
                <Loader2
                  className="h-3.5 w-3.5 animate-spin"
                  aria-hidden="true"
                />
                <span className="bp-shimmer">Thinking...</span>
              </div>
            )}
          {turn.error && (
            <div className="mt-2">
              <ChatErrorCard message={turn.error} />
            </div>
          )}
        </div>
      )}
    </>
  );
});

interface ChatHistoryProps {
  messages: AiMessage[];
  liveTurn: LiveTurn | null;
  onUndo: (messageId: string) => void;
  undoDisabled: boolean;
  active: boolean;
  chatError: string | null;
  onDismissError: () => void;
  onRetry?: () => void;
  retryDisabled: boolean;
}

const ChatHistory = memo(function ChatHistory({
  messages,
  liveTurn,
  onUndo,
  undoDisabled,
  active,
  chatError,
  onDismissError,
  onRetry,
  retryDisabled,
}: ChatHistoryProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const stickToBottomRef = useRef(true);
  const prevActiveRef = useRef(active);

  const handleScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    stickToBottomRef.current = distance < 80;
  }, []);

  useEffect(() => {
    const el = scrollRef.current;
    const becameActive = active && !prevActiveRef.current;
    prevActiveRef.current = active;
    if (!el || !active) return;
    if (becameActive) {
      stickToBottomRef.current = true;
      el.scrollTop = el.scrollHeight;
      return;
    }
    if (stickToBottomRef.current) {
      el.scrollTop = el.scrollHeight;
    }
  }, [messages, liveTurn, active]);

  const isEmpty = messages.length === 0 && !liveTurn && !chatError;
  const showChatError = chatError && !liveTurn?.error;

  return (
    <div
      ref={scrollRef}
      onScroll={handleScroll}
      className="min-h-0 flex-1 overflow-y-auto"
      aria-label="Conversation"
    >
      {isEmpty ? (
        <div className="flex h-full min-h-[240px] flex-col items-center justify-center px-6 text-center">
          <span className="bp-tape">START BUILDING</span>
          <p className="mt-4 font-script text-3xl font-bold leading-none text-bp-ink">
            Describe your site.
          </p>
          <p className="mt-2 max-w-xs text-xs leading-relaxed text-bp-inkSoft">
            Ask for a landing page, a portfolio, or a fix. The assistant edits
            your draft files — nothing goes live until you press Publish Site.
          </p>
        </div>
      ) : (
        <div className="space-y-4 p-4">
          {messages.map((message) => (
            <PersistedMessageItem
              key={message.id}
              message={message}
              onUndo={onUndo}
              undoDisabled={undoDisabled}
            />
          ))}
          {liveTurn && <LiveTurnItem turn={liveTurn} />}
          {showChatError && (
            <ChatErrorCard
              message={chatError}
              onRetry={onRetry}
              retryDisabled={retryDisabled}
              onDismiss={onDismissError}
            />
          )}
        </div>
      )}
    </div>
  );
});

interface ComposerProps {
  prompt: string;
  onPromptChange: (value: string) => void;
  onSend: () => void;
  onStop: () => void;
  onAttachFiles: (files: FileList | File[]) => void;
  attachments: PendingAttachment[];
  onRemoveAttachment: (id: string) => void;
  removeDisabled: boolean;
  attachDisabled: boolean;
  isStreaming: boolean;
  isPreparing: boolean;
  quota: AiQuota | null;
  quotaExhausted: boolean;
  disabled?: boolean;
}

const Composer = memo(function Composer({
  prompt,
  onPromptChange,
  onSend,
  onStop,
  onAttachFiles,
  attachments,
  onRemoveAttachment,
  removeDisabled,
  attachDisabled,
  isStreaming,
  isPreparing,
  quota,
  quotaExhausted,
  disabled = false,
}: ComposerProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const typedCount = countCodePoints(prompt);
  const trimmed = prompt.trim();
  const outgoingCount = countCodePoints(buildOutgoingPrompt(trimmed, attachments));
  const overLimit = typedCount > MAX_PROMPT_CHARS || outgoingCount > MAX_PROMPT_CHARS;
  const hasPrompt = trimmed.length > 0;
  const canSend = hasPrompt && !overLimit && !quotaExhausted && !disabled;
  const counterTone = overLimit ? "text-bp-accent" : "text-bp-inkSoft";

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== "Enter" || event.shiftKey) return;
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) {
      return;
    }
    event.preventDefault();
    if (!disabled && !isStreaming && !isPreparing && canSend) onSend();
  };

  const handleFileInput = (event: React.ChangeEvent<HTMLInputElement>) => {
    const selected = event.target.files;
    if (selected && selected.length > 0) onAttachFiles(selected);
    event.target.value = "";
  };

  return (
    <div className="flex-shrink-0 space-y-2 border-t border-bp-ink/30 bg-bp-paper p-3">
      {quotaExhausted && quota && (
        <div className="border border-dashed border-bp-accent/70 bg-bp-accent/5 px-3 py-2 font-mono text-[11px] leading-relaxed text-bp-accent">
          Daily message limit reached ({quota.used}/{quota.limit}). Resets at{" "}
          {formatResetTime(quota.resetAt)}.
        </div>
      )}

      {attachments.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {attachments.map((att) => (
            <div key={att.id} className="relative w-14">
              <img
                src={att.dataUrl}
                alt={att.uploadPath}
                title={`${att.uploadPath} · ${formatBytes(att.size)}`}
                className="h-14 w-14 border border-dashed border-bp-ink/60 bg-white object-cover"
              />
              <button
                type="button"
                onClick={() => onRemoveAttachment(att.id)}
                disabled={removeDisabled || disabled}
                aria-label={`Remove ${att.uploadPath}`}
                title={`Remove ${att.uploadPath}`}
                className="absolute -right-1.5 -top-1.5 flex h-4 w-4 items-center justify-center border border-bp-ink bg-bp-paper text-bp-ink transition-colors hover:text-bp-accent disabled:cursor-not-allowed disabled:opacity-40"
              >
                <X className="h-2.5 w-2.5" aria-hidden="true" />
              </button>
              <p className="mt-1 truncate font-mono text-[8px] text-bp-inkSoft">
                {att.uploadPath}
              </p>
            </div>
          ))}
        </div>
      )}

      <textarea
        value={prompt}
        onChange={(event) => onPromptChange(event.target.value)}
        onKeyDown={handleKeyDown}
        rows={3}
        disabled={disabled}
        aria-label="Message the AI builder"
        placeholder={
          disabled
            ? "Draft needs sync — retry sync before sending another message."
            : quotaExhausted
              ? "Daily message limit reached — come back after the reset."
              : "Describe what to build or change… (Enter to send, Shift+Enter for a new line)"
        }
        className="w-full resize-none border border-dashed border-bp-ink/50 bg-white/70 px-3 py-2 font-mono text-[13px] leading-relaxed text-bp-graphite placeholder:text-bp-inkSoft/70 focus:border-solid focus:border-bp-ink focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
      />

      <div className="flex flex-wrap items-center gap-2">
        <input
          ref={fileInputRef}
          type="file"
          accept={ATTACH_ACCEPT}
          multiple
          className="hidden"
          onChange={handleFileInput}
          tabIndex={-1}
          aria-hidden="true"
        />
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          disabled={attachDisabled || disabled}
          title="Attach image (.png, .jpg, .jpeg, .webp, .gif)"
          aria-label="Attach image"
          className="bp-btn flex-shrink-0 font-bold"
          style={{ fontSize: 12, padding: "5px 9px" }}
        >
          <ImagePlus className="h-4 w-4" aria-hidden="true" />
          <span className="hidden sm:inline">Image</span>
        </button>

        <span
          className={`font-mono text-[10px] ${counterTone}`}
          title={
            attachments.length > 0
              ? `With attachment note: ${outgoingCount} / ${MAX_PROMPT_CHARS}`
              : undefined
          }
        >
          {typedCount} / {MAX_PROMPT_CHARS} chars
        </span>

        <div className="ml-auto flex items-center gap-2">
          {isStreaming ? (
            <button
              type="button"
              onClick={onStop}
              className="bp-btn font-bold"
              style={{
                fontSize: 13,
                padding: "7px 14px",
                borderColor: "var(--bp-accent)",
                color: "var(--bp-accent)",
              }}
            >
              <Square className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
              Stop
            </button>
          ) : (
            <button
              type="button"
              onClick={onSend}
              disabled={!canSend || isPreparing}
              title={
                quotaExhausted
                  ? "Daily message limit reached"
                  : overLimit
                    ? "Message is over the character limit"
                    : undefined
              }
              className="bp-btn bp-btn-accent font-bold"
              style={{ fontSize: 13, padding: "7px 14px" }}
            >
              {isPreparing ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Send className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              {isPreparing ? "Preparing…" : "Send"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
});

// ---------------------------------------------------------------------------
// Editor pane
// ---------------------------------------------------------------------------

interface EditorPaneProps {
  files: AiFiles;
  activeFilePath: string | null;
  onEditorChange: (path: string, value: string) => void;
  readOnly: boolean;
  lockedLabel: string;
  editorResetNonce: number;
  saveStatus: SaveStatus;
  saveError: string | null;
  onRetrySave: () => void;
  onToggleExplorer: () => void;
  explorerOpen: boolean;
}

const SaveIndicator = memo(function SaveIndicator({
  status,
  error,
  onRetry,
}: {
  status: SaveStatus;
  error: string | null;
  onRetry: () => void;
}) {
  if (status === "idle") return null;
  if (status === "dirty") {
    return (
      <span
        className="whitespace-nowrap font-mono text-[10px] text-bp-inkSoft"
        title="Changes will save automatically"
      >
        ● Unsaved
      </span>
    );
  }
  if (status === "saving") {
    return (
      <span className="flex items-center gap-1.5 whitespace-nowrap font-mono text-[10px] text-bp-inkSoft">
        <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
        Saving...
      </span>
    );
  }
  if (status === "saved") {
    return (
      <span className="whitespace-nowrap font-mono text-[10px] text-bp-accent2">
        ✓ Saved
      </span>
    );
  }
  return (
    <span className="flex items-center gap-2 whitespace-nowrap font-mono text-[10px] text-bp-accent">
      <span className="max-w-[120px] truncate" title={error ?? "Save failed"}>
        ✕ Save failed
      </span>
      <button
        type="button"
        onClick={onRetry}
        className="border border-bp-accent px-1 py-0.5 font-bold uppercase tracking-[0.08em] hover:bg-bp-accent/10"
      >
        Retry
      </button>
    </span>
  );
});

const EditorPane = memo(function EditorPane({
  files,
  activeFilePath,
  onEditorChange,
  readOnly,
  lockedLabel,
  editorResetNonce,
  saveStatus,
  saveError,
  onRetrySave,
  onToggleExplorer,
  explorerOpen,
}: EditorPaneProps) {
  const activeFile = activeFilePath ? files[activeFilePath] : undefined;
  const pathSegments = activeFilePath ? activeFilePath.split("/") : [];

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col bg-white">
      {/* Single-line active file bar: mobile Files toggle, breadcrumb, save state */}
      <div className="flex flex-shrink-0 items-center gap-2 border-b border-bp-ink/30 bg-bp-paper px-2 py-1.5 sm:px-3">
        <button
          type="button"
          onClick={onToggleExplorer}
          aria-label={explorerOpen ? "Hide file explorer" : "Show file explorer"}
          aria-pressed={explorerOpen}
          title={explorerOpen ? "Hide file explorer" : "Show file explorer"}
          className="flex flex-shrink-0 items-center gap-1 border border-dashed border-bp-ink/40 px-1.5 py-0.5 font-mono text-[10px] text-bp-ink transition-colors hover:border-solid hover:border-bp-ink hover:bg-white lg:hidden"
        >
          <PanelLeft className="h-3.5 w-3.5" aria-hidden="true" />
          Files
        </button>

        <div
          className="flex min-w-0 flex-1 items-center gap-1 overflow-hidden whitespace-nowrap font-mono text-[11px]"
          title={activeFilePath ?? undefined}
        >
          {pathSegments.length > 0 ? (
            pathSegments.map((segment, index) => {
              const isLast = index === pathSegments.length - 1;
              return (
                <span
                  key={`${segment}-${index}`}
                  className={`flex items-center gap-1 ${
                    isLast
                      ? "min-w-0 truncate font-bold text-bp-ink"
                      : "flex-shrink-0 text-bp-inkSoft"
                  }`}
                >
                  {index > 0 && (
                    <span
                      className="flex-shrink-0 text-bp-inkSoft/60"
                      aria-hidden="true"
                    >
                      /
                    </span>
                  )}
                  <span className={isLast ? "truncate" : undefined}>{segment}</span>
                </span>
              );
            })
          ) : (
            <span className="text-bp-inkSoft">No file selected</span>
          )}
        </div>

        <div className="flex flex-shrink-0 items-center">
          <SaveIndicator status={saveStatus} error={saveError} onRetry={onRetrySave} />
        </div>
      </div>

      <div className="relative min-h-0 flex-1">
        {activeFile && activeFilePath ? (
          activeFile.isBinary ? (
            <div className="flex h-full flex-col items-center justify-center gap-4 overflow-y-auto bg-bp-paper p-6 text-center">
              <span className="bp-tape">IMAGE ASSET</span>
              <img
                src={activeFile.content}
                alt={activeFilePath}
                className="max-h-[50%] max-w-full border border-dashed border-bp-ink/50 bg-white object-contain p-2 shadow-[4px_4px_0_rgba(30,95,168,0.18)]"
              />
              <div>
                <p className="break-all font-mono text-xs font-bold text-bp-ink">
                  {activeFilePath}
                </p>
                <p className="mt-1 font-mono text-[11px] text-bp-inkSoft">
                  Binary image · {formatBytes(activeFile.size)} ·{" "}
                  {activeFile.contentType}
                </p>
                <p className="mx-auto mt-2 max-w-xs text-[11px] leading-relaxed text-bp-inkSoft">
                  Uploaded images aren't text-editable. Reference this file in
                  HTML or CSS, or attach a replacement in chat.
                </p>
              </div>
            </div>
          ) : (
            <CodeEditor
              path={activeFilePath}
              value={activeFile.content}
              readOnly={readOnly}
              resetNonce={editorResetNonce}
              onChange={(value) => onEditorChange(activeFilePath, value)}
            />
          )
        ) : (
          <div className="flex h-full flex-col items-center justify-center gap-3 bg-bp-paper p-6 text-center">
            <span className="bp-tape">NO FILE SELECTED</span>
            <p className="max-w-xs text-xs leading-relaxed text-bp-inkSoft">
              Pick a file from the explorer to start editing.
            </p>
          </div>
        )}

        {readOnly && activeFile && !activeFile.isBinary && (
          <div className="pointer-events-none absolute right-3 top-2 border border-dashed border-bp-ink/50 bg-bp-paper/95 px-2 py-1 font-mono text-[10px] uppercase tracking-[0.1em] text-bp-inkSoft">
            {lockedLabel}
          </div>
        )}
      </div>
    </div>
  );
});

// ---------------------------------------------------------------------------
// Preview pane
// ---------------------------------------------------------------------------

const PreviewPane = memo(function PreviewPane({
  srcdoc,
  interactive = true,
}: {
  srcdoc: string;
  interactive?: boolean;
}) {
  return (
    <div className="flex h-full min-h-0 w-full min-w-0 flex-1 flex-col bg-bp-paper">
      <div className="flex flex-shrink-0 items-center justify-between gap-2 border-b border-bp-ink/30 bg-bp-paper px-3 py-1.5">
        <span className="flex items-center gap-2 font-mono text-[10px] uppercase tracking-[0.14em] text-bp-inkSoft">
          <Eye className="h-3.5 w-3.5" aria-hidden="true" />
          Live preview
        </span>
        <span
          className="hidden items-center gap-1.5 font-mono text-[9px] uppercase tracking-[0.1em] text-bp-inkSoft sm:flex"
          title="All local assets are inlined; external requests are blocked."
        >
          <span
            className="inline-block h-1.5 w-1.5 bg-bp-accent2"
            aria-hidden="true"
          />
          Offline · inlined
        </span>
      </div>
      <div className="relative flex min-h-[60vh] w-full min-w-0 flex-1 flex-col bg-white lg:min-h-0">
        {srcdoc ? (
          <iframe
            title="Live site preview"
            sandbox="allow-scripts allow-forms"
            srcDoc={srcdoc}
            className={`block h-full min-h-[60vh] w-full flex-1 border-0 bg-white lg:min-h-0 ${
              interactive ? "" : "pointer-events-none"
            }`.trim()}
          />
        ) : (
          <div className="flex min-h-[60vh] w-full flex-1 items-center justify-center gap-2 font-mono text-[11px] text-bp-inkSoft lg:min-h-0">
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            Building preview…
          </div>
        )}
      </div>
    </div>
  );
});

// ---------------------------------------------------------------------------
// Resizable column divider
// ---------------------------------------------------------------------------

function ResizeHandle({
  active,
  onPointerDown,
  label,
}: {
  active: boolean;
  onPointerDown: (event: React.PointerEvent<HTMLDivElement>) => void;
  label: string;
}) {
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      onPointerDown={onPointerDown}
      className={`group relative w-[6px] flex-shrink-0 cursor-col-resize touch-none select-none transition-colors ${
        active ? "bg-bp-accent/15" : "bg-bp-paper hover:bg-bp-bg"
      }`}
    >
      <span
        className={`pointer-events-none absolute inset-y-0 left-1/2 w-px -translate-x-1/2 transition-colors ${
          active ? "bg-bp-accent" : "bg-bp-ink/30 group-hover:bg-bp-ink"
        }`}
        aria-hidden="true"
      />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Auth guard wrapper
// ---------------------------------------------------------------------------

export function BuilderPage() {
  const { subdomain = "" } = useParams<{ subdomain: string }>();
  const location = useLocation();
  const navigate = useNavigate();
  const { isAuthenticated, isLoading: authLoading, logout } = useAuth();
  const newlyCreated =
    typeof location.state === "object" &&
    location.state !== null &&
    (location.state as { newlyCreated?: unknown }).newlyCreated === true;

  useEffect(() => {
    if (!authLoading && !isAuthenticated) {
      navigate(ROUTES.HOME, { replace: true });
    }
  }, [authLoading, isAuthenticated, navigate]);

  if (authLoading) {
    return <BuilderSplash label="Checking your session…" />;
  }
  if (!isAuthenticated) {
    return <BuilderSplash label="Redirecting to sign in…" />;
  }

  return (
    <BuilderWorkspace
      key={subdomain}
      subdomain={subdomain}
      logout={logout}
      newlyCreated={newlyCreated}
    />
  );
}

// ---------------------------------------------------------------------------
// Workspace
// ---------------------------------------------------------------------------

interface BuilderWorkspaceProps {
  subdomain: string;
  logout: () => void;
  newlyCreated: boolean;
}

function BuilderWorkspace({
  subdomain,
  logout,
  newlyCreated,
}: BuilderWorkspaceProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const isDesktop = useMediaQuery("(min-width: 1024px)");
  const { data: hostings, isSuccess: hostingsVerified } = useMyHostings();
  const hostingExists = useMemo(
    () =>
      (hostings ?? []).some(
        (hosting) =>
          hosting.subdomain.toLowerCase() === subdomain.toLowerCase(),
      ),
    [hostings, subdomain],
  );

  // Project load state.
  const [loadState, setLoadState] = useState<LoadState>("loading");
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadNonce, setLoadNonce] = useState(0);
  const [quota, setQuota] = useState<AiQuota | null>(null);
  const [messages, setMessages] = useState<AiMessage[]>([]);
  const [openedWithoutDraft, setOpenedWithoutDraft] = useState(false);
  const [needsOverwriteConfirm, setNeedsOverwriteConfirm] = useState(
    () => !newlyCreated && readOverwritePending(subdomain),
  );
  const [needsSync, setNeedsSync] = useState(false);
  const needsSyncRef = useRef(false);
  const [syncRetrying, setSyncRetrying] = useState(false);
  const syncRetryingRef = useRef(false);
  const [syncError, setSyncError] = useState<string | null>(null);

  // Draft files + editor.
  const [files, setFiles] = useState<AiFiles>({});
  const filesRef = useRef<AiFiles>({});
  const [activeFilePath, setActiveFilePath] = useState<string | null>(null);
  const activeFilePathRef = useRef<string | null>(null);
  const [editorResetNonce, setEditorResetNonce] = useState(0);

  // Autosave.
  const [saveStatus, setSaveStatus] = useState<SaveStatus>("idle");
  const [saveError, setSaveError] = useState<string | null>(null);
  const saveTimerRef = useRef<number | null>(null);
  const saveInFlightRef = useRef<Promise<boolean> | null>(null);
  const dirtyRef = useRef(false);
  const filesEpochRef = useRef(0);

  // Chat.
  const [prompt, setPrompt] = useState("");
  const [attachments, setAttachments] = useState<PendingAttachment[]>([]);
  const [chatError, setChatError] = useState<string | null>(null);
  const [chatErrorRetryable, setChatErrorRetryable] = useState(false);
  const [isStreaming, setIsStreaming] = useState(false);
  const [isPreparing, setIsPreparing] = useState(false);
  const [liveTurn, setLiveTurn] = useState<LiveTurn | null>(null);
  const liveTurnRef = useRef<LiveTurn | null>(null);
  const lastAttemptRef = useRef<SendAttempt | null>(null);
  const liveRafRef = useRef<number | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const sendLockRef = useRef(false);
  const isStreamingRef = useRef(false);
  const attachmentCounterRef = useRef(0);

  // Undo.
  const [undoTarget, setUndoTarget] = useState<string | null>(null);
  const [undoPending, setUndoPending] = useState(false);
  const [undoError, setUndoError] = useState<string | null>(null);

  // View.
  const [rightView, setRightView] = useState<RightView>("split");
  const [mobileTab, setMobileTab] = useState<MobileTab>("chat");
  const [srcdoc, setSrcdoc] = useState("");
  const [mobileExplorerOpen, setMobileExplorerOpen] = useState(false);

  // Layout: explorer sidebar + resizable desktop columns.
  const [explorerOpen, setExplorerOpen] = useState<boolean>(() =>
    readStoredBool(LS_KEYS.explorerOpen, true),
  );
  const [explorerWidth, setExplorerWidth] = useState<number>(() =>
    readStoredNumber(
      LS_KEYS.explorerWidth,
      232,
      EXPLORER_MIN_WIDTH,
      EXPLORER_MAX_WIDTH,
    ),
  );
  const [chatWidth, setChatWidth] = useState<number>(() =>
    readStoredNumber(LS_KEYS.chatWidth, 400, CHAT_MIN_WIDTH, CHAT_MAX_WIDTH),
  );
  const [editorRatio, setEditorRatio] = useState<number>(() =>
    readStoredNumber(
      LS_KEYS.editorRatio,
      0.5,
      EDITOR_RATIO_MIN,
      EDITOR_RATIO_MAX,
    ),
  );
  const [extraFolders, setExtraFolders] = useState<string[]>([]);
  const [dragging, setDragging] = useState<
    "chat" | "explorer" | "editor" | null
  >(null);
  const splitAreaRef = useRef<HTMLDivElement | null>(null);
  const chatWidthRef = useRef(chatWidth);
  chatWidthRef.current = chatWidth;
  const dragRef = useRef<{
    kind: "chat" | "explorer" | "editor";
    startX: number;
    startValue: number;
    containerWidth: number;
  } | null>(null);

  // Publish + toast.
  const [publishStep, setPublishStep] = useState<PublishStep>("idle");
  const publishingRef = useRef(false);
  const publishResetTimerRef = useRef<number | null>(null);
  const [toast, setToast] = useState<ToastState | null>(null);
  const [firstPublishConfirmOpen, setFirstPublishConfirmOpen] = useState(false);
  const firstPublishConfirmedRef = useRef(false);

  const mountedRef = useRef(true);
  const loadKeyRef = useRef<{
    key: string;
    promise: Promise<{ detail: AiProjectDetail; created: boolean }>;
  } | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Warn before leaving while edits are unsaved, syncing, or a save is in flight.
  useEffect(() => {
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      if (
        !dirtyRef.current &&
        !saveInFlightRef.current &&
        !needsSyncRef.current
      ) {
        return;
      }
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, []);

  // ---- Layout persistence + column dragging -------------------------------

  useEffect(() => {
    if (dragging) return;
    writeStoredValue(LS_KEYS.chatWidth, String(Math.round(chatWidth)));
  }, [chatWidth, dragging]);

  useEffect(() => {
    if (dragging) return;
    writeStoredValue(LS_KEYS.explorerWidth, String(Math.round(explorerWidth)));
  }, [explorerWidth, dragging]);

  useEffect(() => {
    if (dragging) return;
    writeStoredValue(LS_KEYS.editorRatio, editorRatio.toFixed(4));
  }, [editorRatio, dragging]);

  useEffect(() => {
    writeStoredValue(LS_KEYS.explorerOpen, explorerOpen ? "1" : "0");
  }, [explorerOpen]);

  const beginDrag = useCallback(
    (
      kind: "chat" | "explorer" | "editor",
      event: React.PointerEvent<HTMLDivElement>,
    ) => {
      if (event.pointerType === "mouse" && event.button !== 0) return;
      event.preventDefault();
      const containerWidth =
        kind === "editor" && splitAreaRef.current
          ? splitAreaRef.current.getBoundingClientRect().width
          : 0;
      dragRef.current = {
        kind,
        startX: event.clientX,
        startValue:
          kind === "chat"
            ? chatWidth
            : kind === "explorer"
              ? explorerWidth
              : editorRatio,
        containerWidth,
      };
      setDragging(kind);
    },
    [chatWidth, explorerWidth, editorRatio],
  );

  useEffect(() => {
    if (!dragging) return;
    const body = document.body;
    body.classList.add("select-none", "cursor-col-resize");
    const handleMove = (event: PointerEvent) => {
      const drag = dragRef.current;
      if (!drag || drag.kind !== dragging) return;
      const dx = event.clientX - drag.startX;
      if (drag.kind === "chat") {
        const maxChat = Math.min(
          CHAT_MAX_WIDTH,
          Math.max(CHAT_MIN_WIDTH, window.innerWidth - WORKSPACE_MIN_WIDTH - 24),
        );
        setChatWidth(
          clampNumber(drag.startValue + dx, CHAT_MIN_WIDTH, maxChat),
        );
      } else if (drag.kind === "explorer") {
        const maxExplorer = Math.max(
          EXPLORER_MIN_WIDTH,
          Math.min(
            EXPLORER_MAX_WIDTH,
            window.innerWidth - chatWidthRef.current - 360,
          ),
        );
        setExplorerWidth(
          clampNumber(drag.startValue + dx, EXPLORER_MIN_WIDTH, maxExplorer),
        );
      } else {
        const width = drag.containerWidth > 0 ? drag.containerWidth : 800;
        setEditorRatio(
          clampNumber(
            drag.startValue + dx / width,
            EDITOR_RATIO_MIN,
            EDITOR_RATIO_MAX,
          ),
        );
      }
    };
    const handleEnd = () => {
      dragRef.current = null;
      setDragging(null);
    };
    window.addEventListener("pointermove", handleMove);
    window.addEventListener("pointerup", handleEnd);
    window.addEventListener("pointercancel", handleEnd);
    return () => {
      body.classList.remove("select-none", "cursor-col-resize");
      window.removeEventListener("pointermove", handleMove);
      window.removeEventListener("pointerup", handleEnd);
      window.removeEventListener("pointercancel", handleEnd);
    };
  }, [dragging]);

  const toggleExplorer = useCallback(() => {
    if (isDesktop) {
      setExplorerOpen((open) => !open);
    } else {
      setMobileExplorerOpen((open) => !open);
    }
  }, [isDesktop]);

  const handleAuthFailure = useCallback(
    (error: unknown): boolean => {
      if (error instanceof aiApi.AiApiError && error.status === 401) {
        logout();
        navigate(ROUTES.HOME, { replace: true });
        return true;
      }
      return false;
    },
    [logout, navigate],
  );

  const showChatError = useCallback((message: string, retryable = false) => {
    setChatError(message);
    setChatErrorRetryable(retryable);
    // Never leave a stale retry action around for validation/attachment errors.
    if (!retryable) lastAttemptRef.current = null;
  }, []);

  const clearChatError = useCallback(() => {
    setChatError(null);
    setChatErrorRetryable(false);
  }, []);

  const updateNeedsSync = useCallback((next: boolean) => {
    needsSyncRef.current = next;
    setNeedsSync(next);
  }, []);

  // ---- Draft state helpers ------------------------------------------------

  const flushSave = useCallback(async (): Promise<boolean> => {
    for (let attempt = 0; attempt < 6; attempt += 1) {
      // Never push stale local files over newer server-side AI edits.
      if (needsSyncRef.current) return false;
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      const inFlight = saveInFlightRef.current;
      if (inFlight) {
        const ok = await inFlight;
        if (saveInFlightRef.current === inFlight) saveInFlightRef.current = null;
        if (!ok) return false;
        // Re-check in-flight/timer/dirty state on the next iteration instead
        // of treating the awaited save as the final word.
        continue;
      }
      if (!dirtyRef.current) return true;

      const snapshot = filesRef.current;
      const epoch = filesEpochRef.current;
      dirtyRef.current = false;
      if (mountedRef.current) {
        setSaveStatus("saving");
        setSaveError(null);
      }

      const request = (async (): Promise<boolean> => {
        try {
          await aiApi.saveFiles(subdomain, snapshot);
          if (epoch === filesEpochRef.current && mountedRef.current) {
            if (dirtyRef.current) {
              setSaveStatus("dirty");
            } else {
              setSaveStatus("saved");
            }
          }
          return true;
        } catch (error) {
          if (epoch === filesEpochRef.current) {
            dirtyRef.current = true;
            if (mountedRef.current) {
              setSaveStatus("error");
              setSaveError(errorText(error, "Couldn't save changes"));
            }
          }
          handleAuthFailure(error);
          return false;
        }
      })();

      saveInFlightRef.current = request;
      const ok = await request;
      if (saveInFlightRef.current === request) saveInFlightRef.current = null;
      if (!ok) return false;
      // Loop again in case new edits arrived while the request was in flight.
    }
    return !dirtyRef.current;
  }, [subdomain, handleAuthFailure]);

  const scheduleAutosave = useCallback(() => {
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
    }
    saveTimerRef.current = window.setTimeout(() => {
      saveTimerRef.current = null;
      void flushSave();
    }, AUTOSAVE_DELAY_MS);
  }, [flushSave]);

  const applyServerFiles = useCallback((next: AiFiles) => {
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    filesEpochRef.current += 1;
    dirtyRef.current = false;
    filesRef.current = next;
    setFiles(next);
    setSaveStatus("saved");
    setSaveError(null);
    const fallback = pickDefaultFilePath(next, activeFilePathRef.current);
    if (fallback !== activeFilePathRef.current) {
      activeFilePathRef.current = fallback;
      setActiveFilePath(fallback);
    }
  }, []);

  const applyLocalFiles = useCallback(
    (next: AiFiles) => {
      filesRef.current = next;
      setFiles(next);
      const fallback = pickDefaultFilePath(next, activeFilePathRef.current);
      if (fallback !== activeFilePathRef.current) {
        activeFilePathRef.current = fallback;
        setActiveFilePath(fallback);
      }
      dirtyRef.current = true;
      setSaveStatus("dirty");
      setSaveError(null);
      scheduleAutosave();
    },
    [scheduleAutosave],
  );

  // ---- rAF-throttled live chat state --------------------------------------

  const flushLiveState = useCallback((immediate: boolean) => {
    const apply = () => {
      liveRafRef.current = null;
      if (!mountedRef.current) return;
      const current = liveTurnRef.current;
      setLiveTurn(current ? { ...current } : null);
    };
    if (immediate) {
      if (liveRafRef.current !== null) {
        cancelAnimationFrame(liveRafRef.current);
        liveRafRef.current = null;
      }
      apply();
      return;
    }
    if (liveRafRef.current === null) {
      liveRafRef.current = requestAnimationFrame(apply);
    }
  }, []);

  // ---- Project loading / refresh ------------------------------------------

  const fetchInitialProject = useCallback((): Promise<{
    detail: AiProjectDetail;
    created: boolean;
  }> => {
    const existing = loadKeyRef.current;
    if (existing && existing.key === subdomain) return existing.promise;
    const promise = (async () => {
      const ensured = await aiApi.ensureProject(subdomain);
      const detail = await aiApi.getProject(subdomain);
      return { detail, created: ensured.created };
    })();
    loadKeyRef.current = { key: subdomain, promise };
    promise.catch(() => {
      if (loadKeyRef.current?.promise === promise) loadKeyRef.current = null;
    });
    return promise;
  }, [subdomain]);

  const refreshProject = useCallback(async (): Promise<boolean> => {
    try {
      const detail = await aiApi.getProject(subdomain);
      if (!mountedRef.current) return true;
      applyServerFiles(detail.files);
      setMessages(detail.messages);
      setQuota(detail.quota);
      return true;
    } catch (error) {
      handleAuthFailure(error);
      return false;
    }
  }, [subdomain, applyServerFiles, handleAuthFailure]);

  const handleRetrySync = useCallback(async () => {
    if (syncRetryingRef.current || isStreamingRef.current || sendLockRef.current) {
      return;
    }
    syncRetryingRef.current = true;
    setSyncRetrying(true);
    setSyncError(null);
    try {
      const ok = await refreshProject();
      if (!mountedRef.current) return;
      if (ok) {
        updateNeedsSync(false);
        lastAttemptRef.current = null;
        clearChatError();
        liveTurnRef.current = null;
        flushLiveState(true);
      } else {
        setSyncError(
          "Still couldn't load the latest draft. Check your connection and try again.",
        );
      }
    } finally {
      syncRetryingRef.current = false;
      if (mountedRef.current) setSyncRetrying(false);
    }
  }, [refreshProject, updateNeedsSync, clearChatError, flushLiveState]);

  useEffect(() => {
    let cancelled = false;
    setLoadState("loading");
    setLoadError(null);
    fetchInitialProject()
      .then(({ detail, created }) => {
        if (cancelled) return;
        // Keep the flag sticky if a retry loses the original `created` result.
        if (created) setOpenedWithoutDraft(true);
        applyServerFiles(detail.files);
        setMessages(detail.messages);
        setQuota(detail.quota);
        liveTurnRef.current = null;
        setLiveTurn(null);
        setLoadState("ready");
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        if (handleAuthFailure(error)) return;
        setLoadError(
          errorText(error, "Couldn't open this site's builder. Please try again."),
        );
        setLoadState("error");
      });
    return () => {
      cancelled = true;
    };
  }, [fetchInitialProject, loadNonce, applyServerFiles, handleAuthFailure]);

  const handleRetryLoad = useCallback(() => {
    setLoadNonce((nonce) => nonce + 1);
  }, []);

  // Flush pending autosave when leaving the workspace; abort any stream.
  useEffect(() => {
    return () => {
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      if (dirtyRef.current) {
        void flushSave();
      }
      if (liveRafRef.current !== null) {
        cancelAnimationFrame(liveRafRef.current);
        liveRafRef.current = null;
      }
      if (publishResetTimerRef.current !== null) {
        window.clearTimeout(publishResetTimerRef.current);
        publishResetTimerRef.current = null;
      }
      abortRef.current?.abort();
    };
  }, [flushSave]);

  // ---- Preview pipeline (immediate on reveal, 250ms debounce on edits) ----

  const previewActive = isDesktop
    ? rightView !== "code"
    : mobileTab === "preview";
  const previewWasActiveRef = useRef(false);

  useEffect(() => {
    if (loadState !== "ready" || !previewActive) {
      previewWasActiveRef.current = false;
      return;
    }
    const becameActive = !previewWasActiveRef.current;
    previewWasActiveRef.current = true;
    let rafId: number | null = null;
    const build = () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        rafId = null;
        if (!mountedRef.current) return;
        setSrcdoc(buildPreviewDocument(filesRef.current));
      });
    };
    if (becameActive) {
      build();
      return () => {
        if (rafId !== null) cancelAnimationFrame(rafId);
      };
    }
    const timer = window.setTimeout(build, PREVIEW_DEBOUNCE_MS);
    return () => {
      window.clearTimeout(timer);
      if (rafId !== null) cancelAnimationFrame(rafId);
    };
  }, [files, previewActive, loadState]);

  // ---- Editor callbacks ---------------------------------------------------

  const handleSelectFile = useCallback((path: string) => {
    if (!Object.prototype.hasOwnProperty.call(filesRef.current, path)) return;
    activeFilePathRef.current = path;
    setActiveFilePath(path);
    setMobileExplorerOpen(false);
  }, []);

  const handleEditorChange = useCallback(
    (path: string, value: string) => {
      if (needsSyncRef.current) return;
      const current = filesRef.current[path];
      if (!current || current.isBinary || !isTextFilePath(path)) return;
      if (current.content === value) return;
      const nextFile = createTextFile(path, value);
      if (nextFile.size > MAX_TEXT_FILE_BYTES) {
        // Push the rejected CodeMirror change back out of the editor.
        setEditorResetNonce((nonce) => nonce + 1);
        showChatError(
          `${path} is ${formatBytes(nextFile.size)}; text files are limited to ${formatBytes(MAX_TEXT_FILE_BYTES)}. Shorten the file to save it.`,
        );
        return;
      }
      const nextFiles: AiFiles = {
        ...filesRef.current,
        [path]: nextFile,
      };
      const serializedBytes = getSerializedDraftBytes(nextFiles);
      if (serializedBytes > MAX_SERIALIZED_DRAFT_BYTES) {
        // Push the rejected CodeMirror change back out of the editor.
        setEditorResetNonce((nonce) => nonce + 1);
        showChatError(
          `Saving ${path} would make the serialized draft ${formatBytes(serializedBytes)}, exceeding the ${formatBytes(MAX_SERIALIZED_DRAFT_BYTES)} storage limit. Shorten the file to save it.`,
        );
        return;
      }
      applyLocalFiles(nextFiles);
    },
    [applyLocalFiles, showChatError],
  );

  const handleCreateFile = useCallback(
    (path: string) => {
      if (needsSyncRef.current) return;
      if (Object.prototype.hasOwnProperty.call(filesRef.current, path)) return;
      if (Object.keys(filesRef.current).length >= MAX_FILES_PER_PROJECT) {
        showChatError(`Projects can hold up to ${MAX_FILES_PER_PROJECT} files.`);
        return;
      }
      const nextFile = createTextFile(path, getNewFileContent(path));
      if (nextFile.size > MAX_TEXT_FILE_BYTES) {
        showChatError(
          `${path} would exceed the ${formatBytes(MAX_TEXT_FILE_BYTES)} text-file limit.`,
        );
        return;
      }
      const nextFiles: AiFiles = {
        ...filesRef.current,
        [path]: nextFile,
      };
      const serializedBytes = getSerializedDraftBytes(nextFiles);
      if (serializedBytes > MAX_SERIALIZED_DRAFT_BYTES) {
        showChatError(
          `Creating ${path} would make the serialized draft ${formatBytes(serializedBytes)}, exceeding the ${formatBytes(MAX_SERIALIZED_DRAFT_BYTES)} storage limit.`,
        );
        return;
      }
      activeFilePathRef.current = path;
      setActiveFilePath(path);
      applyLocalFiles(nextFiles);
    },
    [applyLocalFiles, showChatError],
  );

  const handleDeleteFile = useCallback(
    (path: string) => {
      if (needsSyncRef.current || path === "index.html") return;
      const current = filesRef.current;
      if (!Object.prototype.hasOwnProperty.call(current, path)) return;
      const nextFiles: AiFiles = { ...current };
      delete nextFiles[path];
      applyLocalFiles(nextFiles);
    },
    [applyLocalFiles],
  );

  const handleCreateFolder = useCallback((folderPath: string) => {
    setExtraFolders((prev) =>
      prev.includes(folderPath) ? prev : [...prev, folderPath],
    );
  }, []);

  const handleDeleteFolder = useCallback(
    (folderPath: string) => {
      if (needsSyncRef.current) return;
      const prefix = `${folderPath}/`;
      setExtraFolders((prev) =>
        prev.filter(
          (folder) => folder !== folderPath && !folder.startsWith(prefix),
        ),
      );
      const current = filesRef.current;
      const nextFiles: AiFiles = {};
      let removedAny = false;
      for (const [path, file] of Object.entries(current)) {
        if (path.startsWith(prefix) && path !== "index.html") {
          removedAny = true;
          continue;
        }
        nextFiles[path] = file;
      }
      if (removedAny) applyLocalFiles(nextFiles);
    },
    [applyLocalFiles],
  );

  const handleRetrySave = useCallback(() => {
    void flushSave();
  }, [flushSave]);

  // ---- Undo ---------------------------------------------------------------

  const handleUndoRequest = useCallback((messageId: string) => {
    if (isStreamingRef.current || sendLockRef.current || needsSyncRef.current) {
      return;
    }
    setUndoError(null);
    setUndoTarget(messageId);
  }, []);

  const handleUndoCancel = useCallback(() => {
    setUndoTarget(null);
    setUndoError(null);
  }, []);

  const handleUndoConfirm = useCallback(async () => {
    const target = undoTarget;
    if (
      !target ||
      isStreamingRef.current ||
      sendLockRef.current ||
      needsSyncRef.current
    ) {
      return;
    }
    sendLockRef.current = true;
    setUndoPending(true);
    setUndoError(null);
    try {
      // Let pending/in-flight saves settle first so nothing lands after undo.
      await flushSave();
      if (!mountedRef.current) return;
      const result = await aiApi.undoMessage(subdomain, target);
      if (!mountedRef.current) return;
      applyServerFiles(result.files);
      setMessages(result.messages);
      liveTurnRef.current = null;
      flushLiveState(true);
      setUndoTarget(null);
      setUndoError(null);
    } catch (error) {
      if (handleAuthFailure(error)) return;
      if (dirtyRef.current) scheduleAutosave();
      if (mountedRef.current) {
        setUndoError(errorText(error, "Couldn't undo that message. Please try again."));
      }
    } finally {
      sendLockRef.current = false;
      if (mountedRef.current) setUndoPending(false);
    }
  }, [
    undoTarget,
    subdomain,
    flushSave,
    scheduleAutosave,
    applyServerFiles,
    flushLiveState,
    handleAuthFailure,
  ]);

  // ---- Images -------------------------------------------------------------

  const handleAttachFiles = useCallback(
    async (fileList: FileList | File[]) => {
      if (needsSyncRef.current) return;
      const incoming = Array.from(fileList);
      if (incoming.length === 0) return;
      const errors: string[] = [];
      const accepted: PendingAttachment[] = [];
      const reserved = new Set(attachments.map((att) => att.uploadPath));
      let totalImageDataUrlBytes =
        getDraftImageDataUrlBytes(filesRef.current) +
        attachments.reduce((sum, att) => sum + att.dataUrl.length, 0);
      const imageDraftLimitLabel = formatBytes(MAX_DRAFT_IMAGE_DATA_URL_BYTES);

      for (const file of incoming) {
        const ext = getExtension(file.name);
        if (!ext || !(ext in IMAGE_EXTENSIONS)) {
          errors.push(`${file.name}: only PNG, JPG, JPEG, WEBP, or GIF images`);
          continue;
        }
        if (file.size === 0) {
          errors.push(`${file.name}: file is empty`);
          continue;
        }
        if (file.size > MAX_DRAFT_BYTES) {
          errors.push(
            `${file.name}: larger than the ${formatBytes(MAX_DRAFT_BYTES)} draft limit`,
          );
          continue;
        }
        // Reject oversized base64 payloads before reading them. The combined
        // draft image store is capped below D1's row/binary ceiling.
        const estimatedDataUrlBytes = Math.ceil(file.size / 3) * 4 + 64;
        if (
          totalImageDataUrlBytes + estimatedDataUrlBytes >
          MAX_DRAFT_IMAGE_DATA_URL_BYTES
        ) {
          errors.push(
            `${file.name}: image draft storage limit reached (${imageDraftLimitLabel} of base64 images across the draft). Remove an image or choose smaller files.`,
          );
          continue;
        }
        const uploadPath = sanitizeImagePath(
          file.name,
          filesRef.current,
          reserved,
        );
        if (!uploadPath) {
          errors.push(`${file.name}: filename can't be used`);
          continue;
        }
        try {
          const dataUrl = await readFileAsDataUrl(file);
          if (
            totalImageDataUrlBytes + dataUrl.length >
            MAX_DRAFT_IMAGE_DATA_URL_BYTES
          ) {
            errors.push(
              `${file.name}: image draft storage limit reached (${imageDraftLimitLabel} of base64 images across the draft). Remove an image or choose smaller files.`,
            );
            continue;
          }
          totalImageDataUrlBytes += dataUrl.length;
          reserved.add(uploadPath);
          attachmentCounterRef.current += 1;
          accepted.push({
            id: `att-${Date.now()}-${attachmentCounterRef.current}`,
            uploadPath,
            name: file.name,
            dataUrl,
            size: file.size,
            file,
          });
        } catch {
          errors.push(`${file.name}: couldn't read the image`);
        }
      }

      if (!mountedRef.current) return;
      if (accepted.length > 0) {
        setAttachments((prev) => [...prev, ...accepted]);
      }
      if (errors.length > 0) {
        // Attachment rejection is not a failed chat send — never offer Retry.
        showChatError(errors.join(" · "));
      }
    },
    [attachments, showChatError],
  );

  const handleRemoveAttachment = useCallback((id: string) => {
    setAttachments((prev) => prev.filter((att) => att.id !== id));
  }, []);

  const handleDismissError = useCallback(() => {
    clearChatError();
    lastAttemptRef.current = null;
  }, [clearChatError]);

  // ---- Chat send / stop ---------------------------------------------------

  const handleStop = useCallback(() => {
    abortRef.current?.abort();
  }, []);

  const handleSend = useCallback(async (attempt?: SendAttempt) => {
    if (
      sendLockRef.current ||
      isStreamingRef.current ||
      needsSyncRef.current
    ) {
      return;
    }
    const typed = (attempt ? attempt.text : prompt).trim();
    if (!typed) return;
    const queued = attempt ? attempt.attachments.slice() : attachments.slice();
    if (quota && quota.used >= quota.limit) {
      showChatError(
        "Daily message limit reached. Try again after the quota resets.",
      );
      return;
    }
    if (!Object.prototype.hasOwnProperty.call(filesRef.current, "index.html")) {
      showChatError(
        "index.html is missing from the draft. Restore or create it before chatting.",
      );
      return;
    }
    const projectedPrompt = buildOutgoingPrompt(typed, queued);
    const projectedCount = countCodePoints(projectedPrompt);
    if (projectedCount > MAX_PROMPT_CHARS) {
      showChatError(
        `Message with its attachment note is ${projectedCount} / ${MAX_PROMPT_CHARS} chars. Shorten it before sending.`,
      );
      return;
    }

    lastAttemptRef.current = { text: typed, attachments: queued.slice() };
    sendLockRef.current = true;
    clearChatError();
    setIsPreparing(true);

    try {
      // 1) Save hand edits so the assistant works from the latest draft.
      const saved = await flushSave();
      if (!mountedRef.current) return;
      if (!saved) {
        showChatError(
          "Couldn't save your latest edits, so the message wasn't sent. Fix the save error and try again.",
          true,
        );
        return;
      }

      // 2) Upload attached images into the draft before chatting.
      const uploaded: Array<{ path: string; dataUrl: string }> = [];
      let workingFiles = filesRef.current;
      for (const att of queued) {
        try {
          const result = await aiApi.uploadImage(
            subdomain,
            att.file,
            att.uploadPath,
          );
          const stored: AiFile = {
            content: result.file.content,
            size: result.file.size,
            contentType: result.file.contentType,
            isBinary: result.file.isBinary,
          };
          workingFiles = { ...workingFiles, [result.file.path]: stored };
          uploaded.push({
            path: result.file.path,
            dataUrl: stored.content.startsWith("data:")
              ? stored.content
              : att.dataUrl,
          });
        } catch (error) {
          if (handleAuthFailure(error)) return;
          if (uploaded.length > 0 && mountedRef.current) {
            applyServerFiles(workingFiles);
          }
          if (mountedRef.current) {
            showChatError(
              errorText(error, `Couldn't upload ${att.uploadPath}.`),
              true,
            );
          }
          return;
        }
      }
      if (!mountedRef.current) return;
      if (uploaded.length > 0) applyServerFiles(workingFiles);

      // 3) Open the streaming turn.
      const outgoingPrompt = buildOutgoingPrompt(typed, queued);
      const controller = new AbortController();
      abortRef.current = controller;
      isStreamingRef.current = true;
      setIsStreaming(true);
      setIsPreparing(false);
      if (attempt === undefined) {
        setPrompt("");
        setAttachments([]);
      } else {
        // Retrying an earlier message must not wipe unrelated composer edits.
        setPrompt((current) => (current.trim() === typed ? "" : current));
        setAttachments((current) => {
          const matchesAttempt =
            current.length === queued.length &&
            current.every((att, index) => att.id === queued[index]?.id);
          return matchesAttempt ? [] : current;
        });
      }

      liveTurnRef.current = {
        userText: outgoingPrompt,
        userMessageId: null,
        attachments: uploaded,
        timeline: [],
        assistantText: "",
        error: null,
        status: "streaming",
      };
      flushLiveState(true);

      let sawDone = false;
      let snapshotReceived = false;
      let streamError: string | null = null;

      const onEvent = (event: AiChatEvent) => {
        const turn = liveTurnRef.current;
        switch (event.type) {
          case "quota":
            if (mountedRef.current) setQuota(event.quota);
            break;
          case "snapshot":
            snapshotReceived = true;
            if (turn) turn.userMessageId = event.messageId;
            break;
          case "trace_start":
          case "trace_delta":
          case "trace_end":
          case "diff_start":
          case "diff_delta":
          case "diff_end":
          case "reasoning_start":
          case "reasoning_delta":
          case "reasoning_end":
            if (turn) {
              turn.timeline = applyChatEventToTimeline(turn.timeline, event);
              flushLiveState(false);
            }
            break;
          case "text_delta":
            if (turn && event.text) {
              turn.assistantText += event.text;
              flushLiveState(false);
            }
            break;
          case "done":
            sawDone = true;
            break;
          case "error":
            streamError = event.message || "Something went wrong. Please try again.";
            if (turn) {
              turn.error = streamError;
              turn.status = "error";
              turn.timeline = finalizeTimeline(turn.timeline, "error");
              flushLiveState(false);
            }
            break;
          default:
            break;
        }
      };

      let aborted = false;
      let thrownMessage: string | null = null;
      try {
        await aiApi.streamChat(subdomain, outgoingPrompt, {
          signal: controller.signal,
          onEvent,
        });
      } catch (error) {
        if (aiApi.isAbortError(error) || controller.signal.aborted) {
          aborted = true;
        } else if (error instanceof aiApi.AiApiError && error.status === 401) {
          handleAuthFailure(error);
          return;
        } else {
          thrownMessage = errorText(
            error,
            "The response was interrupted. Please try again.",
          );
        }
      } finally {
        if (abortRef.current === controller) abortRef.current = null;
      }

      if (!mountedRef.current) return;

      if (aborted) {
        if (snapshotReceived) {
          const ok = await refreshProject();
          if (!mountedRef.current) return;
          if (ok) {
            lastAttemptRef.current = null;
            clearChatError();
            liveTurnRef.current = null;
            flushLiveState(true);
          } else {
            const turn = liveTurnRef.current;
            if (turn) {
              turn.status = "stopped";
              turn.timeline = finalizeTimeline(turn.timeline, "stopped");
              flushLiveState(true);
            }
            lastAttemptRef.current = null;
            clearChatError();
            updateNeedsSync(true);
          }
        } else {
          liveTurnRef.current = null;
          flushLiveState(true);
          setPrompt((current) => (current.length === 0 ? typed : current));
          setAttachments((current) =>
            current.length === 0 ? queued : current,
          );
        }
        return;
      }

      const errorMessage =
        streamError ??
        thrownMessage ??
        (sawDone ? null : "The response was interrupted. Please try again.");

      if (sawDone && !errorMessage) {
        const ok = await refreshProject();
        if (!mountedRef.current) return;
        if (ok) {
          lastAttemptRef.current = null;
          clearChatError();
          liveTurnRef.current = null;
          flushLiveState(true);
        } else {
          const turn = liveTurnRef.current;
          if (turn) {
            turn.status = "done";
            turn.timeline = finalizeTimeline(turn.timeline, "ok");
            turn.error = null;
            flushLiveState(true);
          }
          // Keep the local draft untouched and block editing/publishing until
          // the newer server-side files are loaded so autosave can't clobber
          // the assistant's edits.
          lastAttemptRef.current = null;
          clearChatError();
          updateNeedsSync(true);
        }
        return;
      }

      const message = errorMessage ?? "Something went wrong. Please try again.";
      const refreshed = await refreshProject();
      if (!mountedRef.current) return;
      if (snapshotReceived) {
        if (refreshed) {
          liveTurnRef.current = null;
          flushLiveState(true);
          showChatError(message, true);
        } else {
          const turn = liveTurnRef.current;
          if (turn) {
            turn.status = "error";
            turn.error = message;
            turn.timeline = finalizeTimeline(turn.timeline, "error");
            flushLiveState(true);
          }
          lastAttemptRef.current = null;
          updateNeedsSync(true);
          showChatError(message);
        }
      } else {
        liveTurnRef.current = null;
        flushLiveState(true);
        setPrompt((current) => (current.length === 0 ? typed : current));
        setAttachments((current) =>
          current.length === 0 ? queued : current,
        );
        showChatError(message, true);
      }
    } catch (error) {
      if (handleAuthFailure(error)) return;
      if (mountedRef.current) {
        showChatError(
          errorText(error, "Something went wrong. Please try again."),
          lastAttemptRef.current !== null,
        );
      }
    } finally {
      sendLockRef.current = false;
      isStreamingRef.current = false;
      abortRef.current = null;
      if (mountedRef.current) {
        setIsPreparing(false);
        setIsStreaming(false);
      }
    }
  }, [
    prompt,
    attachments,
    quota,
    subdomain,
    flushSave,
    applyServerFiles,
    flushLiveState,
    clearChatError,
    showChatError,
    handleAuthFailure,
    refreshProject,
    updateNeedsSync,
  ]);

  const handleRetry = useCallback(() => {
    const attempt = lastAttemptRef.current;
    if (!attempt) return;
    clearChatError();
    void handleSend(attempt);
  }, [clearChatError, handleSend]);

  // ---- Publish ------------------------------------------------------------

  const handleDismissToast = useCallback(() => setToast(null), []);

  // A hosted site with no AI draft gets a freshly generated starter draft.
  // Make the first publish explicitly confirm overwriting the live site.
  // If the hosting list hasn't loaded (or failed), stay conservative and ask.
  // Sites created fresh via AI Builder never need overwrite confirmation, and
  // pending confirmations persist in localStorage until the first successful
  // publish for this subdomain.
  const publishNeedsOverwriteConfirm =
    !newlyCreated &&
    (needsOverwriteConfirm ||
      (openedWithoutDraft &&
        loadState === "ready" &&
        (hostingExists || !hostingsVerified)));

  useEffect(() => {
    if (
      newlyCreated ||
      loadState !== "ready" ||
      !openedWithoutDraft ||
      !hostingExists
    ) {
      return;
    }
    setNeedsOverwriteConfirm(true);
    writeOverwritePending(subdomain, true);
  }, [newlyCreated, loadState, openedWithoutDraft, hostingExists, subdomain]);

  const handlePublish = useCallback(async () => {
    if (publishingRef.current || needsSyncRef.current) return;
    if (publishNeedsOverwriteConfirm && !firstPublishConfirmedRef.current) {
      setFirstPublishConfirmOpen(true);
      return;
    }
    const snapshot = filesRef.current;
    if (!Object.prototype.hasOwnProperty.call(snapshot, "index.html")) {
      setToast({
        message: "index.html is missing, so the site can't be published yet.",
        type: "error",
      });
      return;
    }
    let deployFiles: File[];
    try {
      deployFiles = draftFilesToDeployFiles(snapshot);
    } catch (error) {
      setToast({
        message: errorText(error, "Couldn't prepare the draft files for publishing."),
        type: "error",
      });
      return;
    }

    publishingRef.current = true;
    if (publishResetTimerRef.current !== null) {
      window.clearTimeout(publishResetTimerRef.current);
      publishResetTimerRef.current = null;
    }
    setPublishStep("prepare");
    try {
      await apiClient.deployHosting(subdomain, deployFiles, (step) => {
        if (mountedRef.current) setPublishStep(step);
      });
      if (!mountedRef.current) return;
      setPublishStep("done");
      firstPublishConfirmedRef.current = true;
      setFirstPublishConfirmOpen(false);
      setOpenedWithoutDraft(false);
      setNeedsOverwriteConfirm(false);
      writeOverwritePending(subdomain, false);
      setToast({
        message: `Published! ${subdomain}${DOMAIN_SUFFIX} is live.`,
        type: "success",
      });
      void queryClient.invalidateQueries({ queryKey: hostingKeys.my() });
      publishResetTimerRef.current = window.setTimeout(() => {
        publishResetTimerRef.current = null;
        if (mountedRef.current) setPublishStep("idle");
      }, 2500);
    } catch (error) {
      const code =
        typeof error === "object" && error !== null
          ? (error as { code?: unknown }).code
          : undefined;
      if (code === 401) {
        logout();
        navigate(ROUTES.HOME, { replace: true });
        return;
      }
      if (!mountedRef.current) return;
      setPublishStep("idle");
      setToast({
        message: errorText(error, "Publish failed. Please try again."),
        type: "error",
      });
    } finally {
      publishingRef.current = false;
    }
  }, [
    subdomain,
    queryClient,
    logout,
    navigate,
    publishNeedsOverwriteConfirm,
  ]);

  // ---- Derived view state -------------------------------------------------

  const interactionsLocked =
    isStreaming || isPreparing || undoPending || needsSync;
  const showChat = isDesktop || mobileTab === "chat";
  const workspaceVisible = isDesktop || mobileTab !== "chat";
  const showEditor = isDesktop ? rightView !== "preview" : mobileTab === "code";
  const showPreview = isDesktop ? rightView !== "code" : mobileTab === "preview";

  const quotaUsed = quota?.used ?? 0;
  const quotaLimit = quota?.limit ?? AI_DAILY_MSG_LIMIT;
  const quotaExhausted = quota !== null && quota.used >= quota.limit;
  const publishBusy =
    publishStep === "prepare" ||
    publishStep === "upload" ||
    publishStep === "confirm";
  const publishLabel =
    publishStep === "prepare"
      ? "Preparing…"
      : publishStep === "upload"
        ? "Uploading…"
        : publishStep === "confirm"
          ? "Confirming…"
          : publishStep === "done"
            ? "Published ✓"
            : "Publish Site";
  const publishDisabled =
    loadState !== "ready" || publishBusy || interactionsLocked || needsSync;
  const hostedWithoutDraftWarning =
    publishNeedsOverwriteConfirm && !firstPublishConfirmedRef.current;

  const currentStepIndex = PUBLISH_STEPS.findIndex(
    (step) => step.key === publishStep,
  );

  const explorerPane = (
    <FileExplorer
      files={files}
      activeFilePath={activeFilePath}
      onSelectFile={handleSelectFile}
      onCreateFile={handleCreateFile}
      onDeleteFile={handleDeleteFile}
      folders={extraFolders}
      onCreateFolder={handleCreateFolder}
      onDeleteFolder={handleDeleteFolder}
      readOnly={interactionsLocked}
      maxFiles={MAX_FILES_PER_PROJECT}
    />
  );
  const editorPane = (
    <EditorPane
      files={files}
      activeFilePath={activeFilePath}
      onEditorChange={handleEditorChange}
      readOnly={interactionsLocked}
      lockedLabel={
        needsSync
          ? "Editing paused — sync draft first"
          : "Editing paused while the assistant works"
      }
      editorResetNonce={editorResetNonce}
      saveStatus={saveStatus}
      saveError={saveError}
      onRetrySave={handleRetrySave}
      onToggleExplorer={toggleExplorer}
      explorerOpen={isDesktop ? explorerOpen : mobileExplorerOpen}
    />
  );
  const previewPane = (
    <PreviewPane srcdoc={srcdoc} interactive={dragging === null} />
  );

  return (
    <div className="flex h-[calc(100vh-3.5rem)] min-h-[520px] flex-col overflow-hidden bg-bp-bg">
      {/* Top bar: one sleek horizontal row on mobile and desktop */}
      <header className="flex flex-shrink-0 flex-nowrap items-center justify-between gap-2 border-b-2 border-bp-ink bg-bp-paper px-3 py-2 sm:px-4">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <Link
            to={ROUTES.DASHBOARD}
            aria-label="Back to Dashboard"
            title="Back to Dashboard"
            className="bp-btn flex-shrink-0 font-bold"
            style={{ fontSize: 13, padding: "5px 9px" }}
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            <span className="hidden sm:inline">Dashboard</span>
          </Link>
          <span
            className="min-w-0 truncate font-mono text-sm font-bold text-bp-ink"
            title={`${subdomain}${DOMAIN_SUFFIX}`}
          >
            {subdomain}
            <span className="hidden sm:inline">{DOMAIN_SUFFIX}</span>
          </span>
          <span className="bp-tag hidden flex-shrink-0 whitespace-nowrap sm:inline-flex">
            STATIC ONLY · HTML/CSS/JS
          </span>
        </div>

        <div className="flex flex-shrink-0 items-center gap-1.5 sm:gap-2">
          {publishBusy && (
            <div
              className="hidden items-center gap-1.5 font-mono text-[10px] uppercase tracking-[0.1em] lg:flex"
              aria-live="polite"
            >
              {PUBLISH_STEPS.map((step, index) => {
                const isActive = step.key === publishStep;
                const isComplete = currentStepIndex > index;
                return (
                  <span key={step.key} className="flex items-center gap-1.5">
                    {index > 0 && (
                      <span className="text-bp-inkSoft/60" aria-hidden="true">
                        →
                      </span>
                    )}
                    <span
                      className={
                        isActive
                          ? "font-bold text-bp-accent"
                          : isComplete
                            ? "text-bp-accent2"
                            : "text-bp-inkSoft/70"
                      }
                    >
                      {isActive ? "▸ " : isComplete ? "✓ " : ""}
                      {step.label}
                    </span>
                  </span>
                );
              })}
            </div>
          )}

          <span
            className="bp-tag whitespace-nowrap"
            title={
              quota
                ? `Daily AI messages · resets at ${formatResetTime(quota.resetAt)}`
                : "Daily AI messages"
            }
            style={
              quotaExhausted
                ? { borderColor: "var(--bp-accent)", color: "var(--bp-accent)" }
                : undefined
            }
          >
            <span className="sm:hidden">
              {quota ? `${quotaUsed}/${quotaLimit}` : `…/${quotaLimit}`}
            </span>
            <span className="hidden sm:inline">
              {quota ? `${quotaUsed} / ${quotaLimit}` : `… / ${quotaLimit}`} MSGS
              TODAY
            </span>
          </span>

          <button
            type="button"
            onClick={() => void handlePublish()}
            disabled={publishDisabled}
            title={
              needsSync
                ? "Retry sync before publishing"
                : isStreaming
                  ? "Wait for the assistant to finish before publishing"
                  : "Deploy your draft to your live site. Files removed from the draft stay online on the published site."
            }
            className="bp-btn bp-btn-accent flex-shrink-0 font-bold"
            style={{ fontSize: 13, padding: "5px 10px" }}
          >
            {publishBusy ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <UploadCloud className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            <span className="hidden sm:inline">{publishLabel}</span>
            <span className="sm:hidden">{publishBusy ? "…" : "Publish"}</span>
          </button>
        </div>
      </header>

      {loadState === "loading" ? (
        <div className="flex min-h-0 flex-1 items-center justify-center bp-paper p-6">
          <div className="flex items-center gap-3 border-2 border-bp-ink bg-bp-paper px-5 py-4 shadow-[4px_4px_0_var(--bp-ink)]">
            <Loader2
              className="h-4 w-4 animate-spin text-bp-ink"
              aria-hidden="true"
            />
            <div>
              <p className="font-mono text-[10px] uppercase tracking-tape text-bp-inkSoft">
                AI BUILDER
              </p>
              <p className="mt-0.5 break-all font-mono text-xs text-bp-ink">
                Opening {subdomain}
                {DOMAIN_SUFFIX}…
              </p>
            </div>
          </div>
        </div>
      ) : loadState === "error" ? (
        <div className="flex min-h-0 flex-1 items-center justify-center bp-paper p-6">
          <div className="w-full max-w-md border-2 border-bp-ink bg-bp-paper p-6 shadow-[4px_4px_0_var(--bp-ink)]">
            <span className="bp-tape">BUILDER ERROR</span>
            <p className="mt-4 text-sm leading-relaxed text-bp-graphite">
              {loadError}
            </p>
            <div className="mt-5 flex flex-wrap gap-3">
              <button
                type="button"
                onClick={handleRetryLoad}
                className="bp-btn bp-btn-accent font-bold"
                style={{ fontSize: 13, padding: "7px 14px" }}
              >
                <RotateCw className="h-3.5 w-3.5" aria-hidden="true" />
                Retry
              </button>
              <Link
                to={ROUTES.DASHBOARD}
                className="bp-btn font-bold"
                style={{ fontSize: 13, padding: "7px 14px" }}
              >
                ← Dashboard
              </Link>
            </div>
          </div>
        </div>
      ) : (
        <>
          {/* Mobile tabs */}
          <div
            className="flex flex-shrink-0 border-b border-bp-ink/40 bg-bp-paper lg:hidden"
            role="tablist"
            aria-label="Builder sections"
          >
            {(
              [
                { key: "chat", label: "Chat", icon: MessageSquare },
                { key: "code", label: "Code", icon: Code2 },
                { key: "preview", label: "Preview", icon: Eye },
              ] as const
            ).map(({ key, label, icon: Icon }) => {
              const active = mobileTab === key;
              return (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setMobileTab(key)}
                  className={`flex flex-1 items-center justify-center gap-1.5 border-r border-dashed border-bp-ink/30 px-2 py-2 font-mono text-[11px] uppercase tracking-[0.12em] transition-colors last:border-r-0 ${
                    active
                      ? "bg-bp-bg font-bold text-bp-ink shadow-[inset_0_-2px_0_var(--bp-ink)]"
                      : "text-bp-inkSoft hover:text-bp-ink"
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                  {label}
                </button>
              );
            })}
          </div>

          {needsSync && (
            <div
              role="alert"
              className="flex flex-shrink-0 flex-wrap items-center justify-between gap-2 border-b-2 border-bp-accent bg-bp-paper px-3 py-2 sm:px-4"
            >
              <div className="min-w-0">
                <p className="font-mono text-[11px] leading-relaxed text-bp-ink">
                  <span className="mr-2 border border-bp-accent px-1.5 py-0.5 text-[10px] tracking-tape text-bp-accent">
                    ⚠ NEEDS SYNC
                  </span>
                  The assistant finished, but the latest draft couldn&apos;t be
                  loaded. Editing and publishing are paused so local changes
                  can&apos;t overwrite newer server files.
                </p>
                {syncError && (
                  <p className="mt-1 font-mono text-[10px] text-bp-accent">
                    {syncError}
                  </p>
                )}
              </div>
              <button
                type="button"
                onClick={() => void handleRetrySync()}
                disabled={syncRetrying}
                className="bp-btn bp-btn-accent flex-shrink-0 font-bold"
                style={{ fontSize: 12, padding: "6px 12px" }}
              >
                {syncRetrying ? (
                  <Loader2
                    className="h-3.5 w-3.5 animate-spin"
                    aria-hidden="true"
                  />
                ) : (
                  <RotateCw className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                {syncRetrying ? "Syncing…" : "Retry Sync"}
              </button>
            </div>
          )}

          {hostedWithoutDraftWarning && !needsSync && (
            <div className="flex flex-shrink-0 items-start gap-2 border-b border-dashed border-bp-accent/70 bg-bp-paper px-3 py-2 sm:px-4">
              <AlertCircle
                className="mt-0.5 h-3.5 w-3.5 flex-shrink-0 text-bp-accent"
                aria-hidden="true"
              />
              <p className="font-mono text-[10px] leading-relaxed text-bp-inkSoft">
                {hostingExists
                  ? "This subdomain already has a live hosted site, but no AI Builder draft was found."
                  : "We couldn't verify whether this subdomain already has a live hosted site, and no AI Builder draft was found."}{" "}
                Your first Publish will overwrite the live{" "}
                <span className="font-bold text-bp-ink">index.html</span> and
                request confirmation first.
              </p>
            </div>
          )}

          <div className="flex min-h-0 flex-1">
            {/* Chat pane */}
            <section
              aria-label="AI chat"
              className={`${
                showChat ? "flex" : "hidden"
              } min-h-0 w-full min-w-0 flex-col bg-bp-bg lg:flex lg:flex-shrink-0`}
              style={isDesktop ? { width: chatWidth } : undefined}
            >
              <ChatHistory
                messages={messages}
                liveTurn={liveTurn}
                onUndo={handleUndoRequest}
                undoDisabled={interactionsLocked}
                active={showChat}
                chatError={chatError}
                onDismissError={handleDismissError}
                onRetry={chatErrorRetryable ? handleRetry : undefined}
                retryDisabled={isStreaming || isPreparing || undoPending || needsSync}
              />
              <Composer
                prompt={prompt}
                onPromptChange={setPrompt}
                onSend={() => void handleSend()}
                onStop={handleStop}
                onAttachFiles={(list) => void handleAttachFiles(list)}
                attachments={attachments}
                onRemoveAttachment={handleRemoveAttachment}
                removeDisabled={isPreparing || undoPending || needsSync}
                attachDisabled={
                  isPreparing || undoPending || quotaExhausted || needsSync
                }
                isStreaming={isStreaming}
                isPreparing={isPreparing}
                quota={quota}
                quotaExhausted={quotaExhausted}
                disabled={needsSync}
              />
            </section>

            {isDesktop && (
              <ResizeHandle
                active={dragging === "chat"}
                onPointerDown={(event) => beginDrag("chat", event)}
                label="Resize chat and workspace"
              />
            )}

            {/* Workspace */}
            <section
              aria-label="Code and preview"
              className={`${
                workspaceVisible ? "flex" : "hidden"
              } min-h-0 min-w-0 flex-1 flex-col bg-bp-bg lg:flex`}
            >
              <div className="hidden flex-shrink-0 flex-wrap items-center justify-between gap-2 border-b border-bp-ink/40 bg-bp-paper px-3 py-1.5 lg:flex">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={toggleExplorer}
                    aria-pressed={explorerOpen}
                    title={
                      explorerOpen
                        ? "Hide file explorer"
                        : "Show file explorer"
                    }
                    className={`flex items-center gap-1.5 border px-2 py-1 font-mono text-[11px] transition-colors ${
                      explorerOpen
                        ? "border-bp-ink bg-bp-bg font-bold text-bp-ink shadow-[2px_2px_0_rgba(30,95,168,0.18)]"
                        : "border-transparent text-bp-inkSoft hover:text-bp-ink"
                    }`}
                  >
                    <PanelLeft className="h-3.5 w-3.5" aria-hidden="true" />
                    Files
                  </button>
                  <span
                    className="h-4 w-px bg-bp-ink/25"
                    aria-hidden="true"
                  />
                  <div
                    className="flex items-center gap-1"
                    role="tablist"
                    aria-label="Workspace view"
                  >
                    {(
                      [
                        { key: "split", label: "Split", icon: Columns2 },
                        { key: "code", label: "Code", icon: Code2 },
                        { key: "preview", label: "Preview", icon: Eye },
                      ] as const
                    ).map(({ key, label, icon: Icon }) => {
                      const active = rightView === key;
                      return (
                        <button
                          key={key}
                          type="button"
                          role="tab"
                          aria-selected={active}
                          onClick={() => setRightView(key)}
                          className={`flex items-center gap-1.5 border px-2.5 py-1 font-mono text-[11px] transition-colors ${
                            active
                              ? "border-bp-ink bg-bp-bg font-bold text-bp-ink shadow-[2px_2px_0_rgba(30,95,168,0.18)]"
                              : "border-transparent text-bp-inkSoft hover:text-bp-ink"
                          }`}
                        >
                          <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                          {label}
                        </button>
                      );
                    })}
                  </div>
                </div>
                <span
                  className="ml-2 min-w-0 truncate font-mono text-[10px] text-bp-inkSoft"
                  title="Files removed from the draft stay online on the published site."
                >
                  Draft · autosaved · removed files stay online
                </span>
              </div>

              <div className="relative flex min-h-0 flex-1 overflow-hidden">
                {/* Desktop explorer sidebar (animated collapse, resizable) */}
                {isDesktop && (
                  <>
                    <div
                      aria-hidden={!explorerOpen}
                      ref={(node) => {
                        if (node) {
                          (
                            node as HTMLElement & { inert?: boolean }
                          ).inert = !explorerOpen;
                        }
                      }}
                      className={`flex min-h-0 flex-shrink-0 overflow-hidden ${
                        dragging
                          ? "transition-none"
                          : "transition-[width,opacity] duration-200 ease-out"
                      } ${
                        explorerOpen ? "opacity-100" : "pointer-events-none opacity-0"
                      }`}
                      style={{ width: explorerOpen ? explorerWidth : 0 }}
                    >
                      <div
                        className="h-full min-h-0 flex-shrink-0 border-r border-bp-ink/30"
                        style={{ width: explorerWidth }}
                      >
                        {explorerPane}
                      </div>
                    </div>
                    {explorerOpen && (
                      <ResizeHandle
                        active={dragging === "explorer"}
                        onPointerDown={(event) => beginDrag("explorer", event)}
                        label="Resize file explorer"
                      />
                    )}
                  </>
                )}

                {/* Mobile explorer overlay */}
                {!isDesktop && workspaceVisible && mobileExplorerOpen && (
                  <>
                    <div
                      aria-hidden="true"
                      onClick={() => setMobileExplorerOpen(false)}
                      className="absolute inset-0 z-20 bg-bp-ink/20"
                    />
                    <aside className="absolute inset-y-0 left-0 z-30 flex w-[82%] max-w-[300px] border-r-2 border-bp-ink bg-bp-paper shadow-[4px_0_0_rgba(30,95,168,0.18)]">
                      {explorerPane}
                    </aside>
                  </>
                )}

                {/* Editor + preview area. Both panes stay mounted (hidden via CSS
                    when not selected) so CodeMirror keeps cursor, scroll, and
                    undo history across Split / Code / Preview switches. */}
                <div className="flex min-h-0 min-w-0 flex-1">
                  {isDesktop ? (
                    <div
                      ref={splitAreaRef}
                      className="flex h-full min-h-0 w-full min-w-0"
                    >
                      <div
                        className={`min-h-0 min-w-0 flex-col ${
                          showEditor ? "flex" : "hidden"
                        } ${showEditor && showPreview ? "flex-shrink-0" : "flex-1"}`}
                        style={
                          showEditor && showPreview
                            ? { width: `${editorRatio * 100}%` }
                            : undefined
                        }
                      >
                        {editorPane}
                      </div>
                      {showEditor && showPreview && (
                        <ResizeHandle
                          active={dragging === "editor"}
                          onPointerDown={(event) => beginDrag("editor", event)}
                          label="Resize editor and preview"
                        />
                      )}
                      <div
                        className={`min-h-0 min-w-0 flex-1 flex-col ${
                          showPreview ? "flex" : "hidden"
                        }`}
                      >
                        {previewPane}
                      </div>
                    </div>
                  ) : (
                    <>
                      <div
                        className={`h-full min-h-0 w-full min-w-0 flex-col ${
                          showEditor ? "flex" : "hidden"
                        }`}
                      >
                        {editorPane}
                      </div>
                      <div
                        className={`h-full min-h-0 w-full min-w-0 flex-1 flex-col ${
                          showPreview ? "flex" : "hidden"
                        }`}
                      >
                        {previewPane}
                      </div>
                    </>
                  )}
                </div>
              </div>
            </section>
          </div>

          <UndoConfirmDialog
            open={undoTarget !== null}
            onCancel={handleUndoCancel}
            onConfirm={() => void handleUndoConfirm()}
            isPending={undoPending}
            error={undoError}
          />

          {firstPublishConfirmOpen && (
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-bp-ink/30 p-4">
              <BlueprintCard
                className="w-full max-w-md p-6"
                tone="accent"
                bg="bg-bp-paper"
                noSnapCorners
              >
                <span className="border border-bp-accent px-1.5 py-0.5 font-mono text-[10px] tracking-tape text-bp-accent">
                  ⚠ OVERWRITE LIVE SITE
                </span>
                <h3 className="mt-3 text-xl font-bold tracking-tight text-bp-ink">
                  Publish over the existing site?
                </h3>
                <p className="mt-3 text-sm leading-relaxed text-bp-ink">
                  <span className="font-mono font-bold">
                    {subdomain}
                    {DOMAIN_SUFFIX}
                  </span>{" "}
                  {hostingExists
                    ? "already has a live hosted site"
                    : "may already have a live hosted site (its hosting status couldn't be verified)"}{" "}
                  and no AI Builder draft was found. Publishing now replaces the
                  live <span className="font-mono font-bold">index.html</span>{" "}
                  (and deploys this draft) instead of the previously uploaded
                  files.
                </p>
                <p className="mt-2 font-mono text-[10px] leading-relaxed text-bp-inkSoft">
                  Files removed from this draft stay online on the published
                  site.
                </p>
                <div className="mt-5 flex justify-end gap-3">
                  <button
                    type="button"
                    onClick={() => setFirstPublishConfirmOpen(false)}
                    className="bp-btn"
                    style={{ fontSize: 14 }}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      firstPublishConfirmedRef.current = true;
                      setFirstPublishConfirmOpen(false);
                      void handlePublish();
                    }}
                    className="bp-btn bp-btn-accent font-bold"
                    style={{ fontSize: 14 }}
                  >
                    Overwrite &amp; Publish
                  </button>
                </div>
              </BlueprintCard>
            </div>
          )}
        </>
      )}

      <Toast
        message={toast?.message ?? ""}
        type={toast?.type ?? "info"}
        isVisible={toast !== null}
        onClose={handleDismissToast}
        duration={toast?.type === "error" ? 4500 : 3000}
      />
    </div>
  );
}

export default BuilderPage;
