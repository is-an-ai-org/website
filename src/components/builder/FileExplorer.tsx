import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  ChevronDown,
  ChevronRight,
  FileCode2,
  FileImage,
  FilePlus,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  Search,
  Trash2,
  X,
} from "lucide-react";
import type { AiFiles } from "@/lib/aiApi";
import {
  ALLOWED_TEXT_EXTENSIONS_LABEL,
  basename,
  getExtension,
  isImageFilePath,
  validateStaticPath,
} from "@/lib/builder/staticFiles";

export interface FileExplorerProps {
  files: AiFiles;
  activeFilePath: string | null;
  onSelectFile: (path: string) => void;
  onCreateFile: (path: string) => void;
  onDeleteFile: (path: string) => void;
  /** Empty folders that only exist in the sidebar for this session. */
  folders?: string[];
  onCreateFolder?: (folderPath: string) => void;
  onDeleteFolder?: (folderPath: string) => void;
  readOnly?: boolean;
  maxFiles?: number;
  className?: string;
}

interface FolderNode {
  name: string;
  path: string;
  folders: Map<string, FolderNode>;
  files: string[];
}

type CreateMode = "file" | "folder";

type DeleteTarget =
  | { kind: "file"; path: string }
  | { kind: "folder"; path: string };

const CODE_EXTENSIONS = new Set([
  ".html",
  ".css",
  ".js",
  ".mjs",
  ".json",
  ".svg",
]);

function createRootNode(): FolderNode {
  return { name: "", path: "", folders: new Map(), files: [] };
}

function ensureFolder(root: FolderNode, folderPath: string): FolderNode {
  let node = root;
  let current = "";
  for (const segment of folderPath.split("/")) {
    if (!segment) continue;
    current = current ? `${current}/${segment}` : segment;
    let child = node.folders.get(segment);
    if (!child) {
      child = { name: segment, path: current, folders: new Map(), files: [] };
      node.folders.set(segment, child);
    }
    node = child;
  }
  return node;
}

function compareNames(a: string, b: string): number {
  if (a === "index.html") return -1;
  if (b === "index.html") return 1;
  return a.localeCompare(b);
}

function buildTree(files: AiFiles, folders: string[]): FolderNode {
  const root = createRootNode();
  for (const folderPath of folders) ensureFolder(root, folderPath);
  for (const filePath of Object.keys(files)) {
    const slash = filePath.lastIndexOf("/");
    if (slash === -1) {
      root.files.push(filePath);
      continue;
    }
    const node = ensureFolder(root, filePath.slice(0, slash));
    node.files.push(filePath);
  }
  const sortNode = (node: FolderNode) => {
    node.files.sort((a, b) => compareNames(basename(a), basename(b)));
    for (const child of node.folders.values()) sortNode(child);
  };
  sortNode(root);
  return root;
}

function ancestorFolders(folderPath: string): string[] {
  const segments = folderPath.split("/").filter(Boolean);
  const result: string[] = [];
  let current = "";
  for (const segment of segments) {
    current = current ? `${current}/${segment}` : segment;
    result.push(current);
  }
  return result;
}

function validateFolderPath(
  raw: string,
): { ok: true; path: string } | { ok: false; error: string } {
  const folderPath = raw.trim();
  if (folderPath.length === 0) {
    return { ok: false, error: "Enter a folder name" };
  }
  if (folderPath.length > 255) {
    return { ok: false, error: "Folder path must be 255 characters or fewer" };
  }
  if (/[\u0000-\u001f\u007f]/.test(folderPath)) {
    return { ok: false, error: "Folder name contains unsupported characters" };
  }
  if (folderPath.startsWith("/")) {
    return { ok: false, error: "Use a relative folder (no leading /)" };
  }
  if (folderPath.includes("\\")) {
    return { ok: false, error: "Use forward slashes, not backslashes" };
  }
  if (folderPath.includes("..")) {
    return { ok: false, error: "Folders cannot contain .." };
  }
  for (const segment of folderPath.split("/")) {
    if (segment.length === 0 || segment === ".") {
      return { ok: false, error: "Folder path has an empty segment" };
    }
    if (segment.startsWith(".")) {
      return { ok: false, error: "Hidden folders are not allowed" };
    }
    if (segment.endsWith(".") || segment.endsWith(" ")) {
      return { ok: false, error: "Folder names cannot end with a dot or space" };
    }
    if (!/^[A-Za-z0-9][A-Za-z0-9._ -]*$/.test(segment)) {
      return {
        ok: false,
        error: "Use only letters, numbers, dots, dashes, underscores, and spaces",
      };
    }
  }
  return { ok: true, path: folderPath };
}

function FileTypeIcon({
  path,
  className = "h-3.5 w-3.5 flex-shrink-0",
}: {
  path: string;
  className?: string;
}) {
  if (isImageFilePath(path)) {
    return <FileImage className={className} aria-hidden="true" />;
  }
  if (CODE_EXTENSIONS.has(getExtension(path))) {
    return <FileCode2 className={className} aria-hidden="true" />;
  }
  return <FileText className={className} aria-hidden="true" />;
}

export function FileExplorer({
  files,
  activeFilePath,
  onSelectFile,
  onCreateFile,
  onDeleteFile,
  folders = [],
  onCreateFolder,
  onDeleteFolder,
  readOnly = false,
  maxFiles = 50,
  className = "",
}: FileExplorerProps) {
  const [query, setQuery] = useState("");
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [targetFolder, setTargetFolder] = useState("");
  const [createMode, setCreateMode] = useState<CreateMode | null>(null);
  const [createValue, setCreateValue] = useState("");
  const [createError, setCreateError] = useState<string | null>(null);
  const [formSession, setFormSession] = useState(0);
  const [deleteTarget, setDeleteTarget] = useState<DeleteTarget | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const filePaths = useMemo(() => Object.keys(files), [files]);
  const fileCount = filePaths.length;
  const tree = useMemo(() => buildTree(files, folders), [files, folders]);
  const trimmedQuery = query.trim().toLowerCase();
  const searching = trimmedQuery.length > 0;

  const searchResults = useMemo(() => {
    if (!searching) return [];
    return filePaths
      .filter((path) => path.toLowerCase().includes(trimmedQuery))
      .sort((a, b) => compareNames(a, b));
  }, [filePaths, searching, trimmedQuery]);

  useEffect(() => {
    if (createMode === null) return;
    const input = inputRef.current;
    if (!input) return;
    input.focus();
    if (createMode === "folder") {
      input.select();
    } else {
      const slash = input.value.lastIndexOf("/");
      const caret = slash + 1;
      input.setSelectionRange(caret, input.value.length);
    }
  }, [createMode, formSession]);

  useEffect(() => {
    if (readOnly) {
      setCreateMode(null);
      setDeleteTarget(null);
      setCreateError(null);
    }
  }, [readOnly]);

  useEffect(() => {
    if (!deleteTarget) return;
    if (deleteTarget.kind === "file" && !files[deleteTarget.path]) {
      setDeleteTarget(null);
    }
    if (
      deleteTarget.kind === "folder" &&
      !folders.includes(deleteTarget.path) &&
      !filePaths.some((path) => path.startsWith(`${deleteTarget.path}/`))
    ) {
      setDeleteTarget(null);
    }
  }, [deleteTarget, files, folders, filePaths]);

  const expandFolder = (folderPath: string) => {
    setCollapsed((prev) => {
      if (prev.size === 0) return prev;
      let changed = false;
      const next = new Set(prev);
      for (const ancestor of ancestorFolders(folderPath)) {
        if (next.delete(ancestor)) changed = true;
      }
      return changed ? next : prev;
    });
  };

  const toggleFolder = (folderPath: string) => {
    setTargetFolder(folderPath);
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(folderPath)) {
        next.delete(folderPath);
      } else {
        next.add(folderPath);
      }
      return next;
    });
  };

  const openCreateForm = (mode: CreateMode, folderPath = "") => {
    if (readOnly) return;
    setDeleteTarget(null);
    setCreateError(null);
    setCreateMode(mode);
    setCreateValue(folderPath ? `${folderPath}/` : "");
    setFormSession((count) => count + 1);
  };

  const closeCreateForm = () => {
    setCreateMode(null);
    setCreateValue("");
    setCreateError(null);
  };

  const handleCreateSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (readOnly || !createMode) return;
    const trimmed = createValue.trim();
    setCreateError(null);

    if (createMode === "folder") {
      const validation = validateFolderPath(trimmed);
      if (!validation.ok) {
        setCreateError(validation.error);
        return;
      }
      const folderPath = validation.path;
      const exists =
        folders.includes(folderPath) ||
        filePaths.some((path) => path.startsWith(`${folderPath}/`)) ||
        Object.prototype.hasOwnProperty.call(files, folderPath);
      if (exists) {
        setCreateError(`${folderPath}/ already exists`);
        return;
      }
      onCreateFolder?.(folderPath);
      expandFolder(folderPath);
      setTargetFolder(folderPath);
      // Flow straight into adding a file inside the new folder.
      setCreateMode("file");
      setCreateValue(`${folderPath}/`);
      setFormSession((count) => count + 1);
      return;
    }

    if (!trimmed) {
      setCreateError("Enter a file path");
      return;
    }
    const validation = validateStaticPath(trimmed);
    if (!validation.ok) {
      setCreateError(validation.error);
      return;
    }
    const path = validation.info.path;
    if (Object.prototype.hasOwnProperty.call(files, path)) {
      setCreateError(`${path} already exists`);
      return;
    }
    if (fileCount >= maxFiles) {
      setCreateError(`Projects can hold up to ${maxFiles} files`);
      return;
    }
    const slash = path.lastIndexOf("/");
    if (slash !== -1) expandFolder(path.slice(0, slash));
    onCreateFile(path);
    closeCreateForm();
  };

  const handleDeleteConfirm = () => {
    const target = deleteTarget;
    setDeleteTarget(null);
    if (!target || readOnly) return;
    if (target.kind === "file") {
      if (target.path === "index.html") return;
      onDeleteFile(target.path);
      return;
    }
    onDeleteFolder?.(target.path);
  };

  const folderFileCount = (folderPath: string): number =>
    filePaths.filter((path) => path.startsWith(`${folderPath}/`)).length;

  const renderRowActions = (
    kind: "file" | "folder",
    path: string,
    protectedItem: boolean,
  ) => {
    if (kind === "file" && protectedItem) {
      return (
        <span className="flex flex-shrink-0 items-center pr-1">
          <button
            type="button"
            disabled
            aria-label="index.html is protected and can't be deleted"
            title="index.html is protected and can't be deleted"
            className="cursor-not-allowed p-0.5 text-bp-inkSoft opacity-30"
          >
            <Trash2 className="h-3 w-3" aria-hidden="true" />
          </button>
        </span>
      );
    }
    return (
      <span className="flex flex-shrink-0 items-center gap-0.5 pr-1 opacity-60 transition-opacity sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100">
        {kind === "folder" && (
          <button
            type="button"
            disabled={readOnly || fileCount >= maxFiles}
            onClick={() => openCreateForm("file", path)}
            aria-label={`New file in ${path}/`}
            title={`New file in ${path}/`}
            className="p-0.5 text-bp-inkSoft transition-colors hover:text-bp-ink disabled:cursor-not-allowed disabled:opacity-30"
          >
            <FilePlus className="h-3 w-3" aria-hidden="true" />
          </button>
        )}
        <button
          type="button"
          disabled={readOnly}
          onClick={() =>
            setDeleteTarget(
              kind === "file" ? { kind: "file", path } : { kind: "folder", path },
            )
          }
          aria-label={
            kind === "file" ? `Delete ${path}` : `Delete folder ${path}/`
          }
          title={
            kind === "file" ? `Delete ${path}` : `Delete folder ${path}/`
          }
          className="p-0.5 text-bp-inkSoft transition-colors hover:text-bp-accent disabled:cursor-not-allowed disabled:opacity-30"
        >
          <Trash2 className="h-3 w-3" aria-hidden="true" />
        </button>
      </span>
    );
  };

  const renderFileRow = (path: string, extraClass = "") => {
    const isActive = path === activeFilePath;
    return (
      <div
        key={path}
        className={`group flex min-w-0 items-center rounded-sm transition-colors ${
          isActive
            ? "bg-white/90 shadow-[inset_2px_0_0_var(--bp-ink)]"
            : "hover:bg-white/60"
        } ${extraClass}`}
      >
        <button
          type="button"
          onClick={() => {
            setTargetFolder("");
            onSelectFile(path);
          }}
          aria-current={isActive ? "true" : undefined}
          title={path}
          className={`flex min-w-0 flex-1 items-center gap-1.5 py-[3px] pl-2 pr-1 text-left font-mono text-[11px] transition-colors ${
            isActive
              ? "font-bold text-bp-ink"
              : "text-bp-graphite/90 hover:text-bp-ink"
          }`}
        >
          <FileTypeIcon
            path={path}
            className={`h-3.5 w-3.5 flex-shrink-0 ${
              isActive ? "text-bp-ink" : "text-bp-inkSoft"
            }`}
          />
          <span className="truncate">{basename(path)}</span>
        </button>
        {renderRowActions("file", path, path === "index.html")}
      </div>
    );
  };

  const renderFolder = (folder: FolderNode) => {
    const isCollapsed = collapsed.has(folder.path);
    const children = Array.from(folder.folders.values()).sort((a, b) =>
      a.name.localeCompare(b.name),
    );
    const hasChildren = children.length > 0 || folder.files.length > 0;
    return (
      <div key={folder.path}>
        <div
          className={`group flex min-w-0 items-center rounded-sm transition-colors ${
            targetFolder === folder.path
              ? "bg-bp-bg"
              : "hover:bg-white/60"
          }`}
        >
          <button
            type="button"
            onClick={() => toggleFolder(folder.path)}
            aria-expanded={!isCollapsed}
            title={folder.path}
            className="flex min-w-0 flex-1 items-center gap-1 py-[3px] pl-1.5 pr-1 text-left font-mono text-[11px] text-bp-graphite/90 transition-colors hover:text-bp-ink"
          >
            {isCollapsed ? (
              <ChevronRight
                className="h-3 w-3 flex-shrink-0 text-bp-inkSoft"
                aria-hidden="true"
              />
            ) : (
              <ChevronDown
                className="h-3 w-3 flex-shrink-0 text-bp-inkSoft"
                aria-hidden="true"
              />
            )}
            {isCollapsed ? (
              <Folder
                className="h-3.5 w-3.5 flex-shrink-0 text-bp-inkSoft"
                aria-hidden="true"
              />
            ) : (
              <FolderOpen
                className="h-3.5 w-3.5 flex-shrink-0 text-bp-inkSoft"
                aria-hidden="true"
              />
            )}
            <span className="truncate">{folder.name}</span>
          </button>
          {renderRowActions("folder", folder.path, false)}
        </div>
        {!isCollapsed && hasChildren && (
          <div className="ml-3 border-l border-bp-ink/15">
            {children.map((child) => renderFolder(child))}
            {folder.files.map((path) => renderFileRow(path))}
          </div>
        )}
      </div>
    );
  };

  const folderChildren = Array.from(tree.folders.values()).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  const rootEmpty = fileCount === 0 && folders.length === 0;

  return (
    <div
      className={`flex h-full min-h-0 w-full min-w-0 flex-col bg-bp-paper ${className}`}
    >
      {/* Sidebar header */}
      <div className="flex flex-shrink-0 items-center justify-between gap-1 border-b border-bp-ink/25 px-2 py-1.5">
        <span className="pl-1 font-mono text-[10px] font-bold uppercase tracking-[0.14em] text-bp-inkSoft">
          Explorer
        </span>
        <span className="flex items-center gap-0.5">
          <button
            type="button"
            onClick={() => openCreateForm("file", targetFolder)}
            disabled={readOnly || fileCount >= maxFiles}
            aria-label="New file"
            title={
              fileCount >= maxFiles
                ? `Projects can hold up to ${maxFiles} files`
                : `New file (${ALLOWED_TEXT_EXTENSIONS_LABEL})`
            }
            className="flex h-6 w-6 items-center justify-center border border-transparent text-bp-inkSoft transition-colors hover:border-bp-ink/30 hover:bg-white/70 hover:text-bp-ink disabled:cursor-not-allowed disabled:opacity-30"
          >
            <FilePlus className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => openCreateForm("folder", "")}
            disabled={readOnly}
            aria-label="New folder"
            title="New folder"
            className="flex h-6 w-6 items-center justify-center border border-transparent text-bp-inkSoft transition-colors hover:border-bp-ink/30 hover:bg-white/70 hover:text-bp-ink disabled:cursor-not-allowed disabled:opacity-30"
          >
            <FolderPlus className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </span>
      </div>

      {/* Inline create form */}
      {createMode && (
        <form
          onSubmit={handleCreateSubmit}
          className="flex-shrink-0 space-y-1.5 border-b border-bp-ink/25 bg-white/60 px-2 py-2"
        >
          <div className="flex items-center gap-1.5">
            <input
              ref={inputRef}
              value={createValue}
              onChange={(event) => {
                setCreateValue(event.target.value);
                setCreateError(null);
              }}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  event.preventDefault();
                  closeCreateForm();
                }
              }}
              placeholder={
                createMode === "file" ? "styles/theme.css" : "assets/icons"
              }
              aria-label={
                createMode === "file" ? "New file path" : "New folder path"
              }
              spellCheck={false}
              autoComplete="off"
              className="min-w-0 flex-1 border border-dashed border-bp-ink/50 bg-white px-2 py-1 font-mono text-[11px] text-bp-graphite focus:border-solid focus:border-bp-ink focus:outline-none"
            />
            <button
              type="submit"
              className="bp-btn flex-shrink-0 font-bold"
              style={{ fontSize: 10, padding: "3px 7px" }}
            >
              {createMode === "file" ? "Add" : "Create"}
            </button>
            <button
              type="button"
              onClick={closeCreateForm}
              aria-label="Cancel"
              title="Cancel"
              className="flex h-5 w-5 flex-shrink-0 items-center justify-center text-bp-inkSoft transition-colors hover:text-bp-ink"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
          {createError ? (
            <p className="font-mono text-[10px] leading-snug text-bp-accent">
              ✕ {createError}
            </p>
          ) : (
            <p className="font-mono text-[9px] leading-snug text-bp-inkSoft">
              {createMode === "file"
                ? `Static text files only: ${ALLOWED_TEXT_EXTENSIONS_LABEL}`
                : "Folders appear as soon as files are added inside them."}
            </p>
          )}
        </form>
      )}

      {/* Inline delete confirmation */}
      {deleteTarget && (
        <div className="flex-shrink-0 space-y-1.5 border-b border-bp-accent/40 bg-bp-accent/5 px-2 py-1.5 font-mono text-[10px] leading-snug text-bp-accent">
          <p className="break-all">
            {deleteTarget.kind === "file"
              ? `Delete ${deleteTarget.path}?`
              : `Delete folder ${deleteTarget.path}/${
                  folderFileCount(deleteTarget.path) > 0
                    ? ` and its ${folderFileCount(deleteTarget.path)} file${
                        folderFileCount(deleteTarget.path) === 1 ? "" : "s"
                      }?`
                    : "?"
                }`}
          </p>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={handleDeleteConfirm}
              disabled={readOnly}
              className="bp-btn font-bold"
              style={{
                fontSize: 10,
                padding: "2px 7px",
                borderColor: "var(--bp-accent)",
                color: "var(--bp-accent)",
              }}
            >
              Delete
            </button>
            <button
              type="button"
              onClick={() => setDeleteTarget(null)}
              className="bp-btn"
              style={{ fontSize: 10, padding: "2px 7px" }}
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* Search */}
      <div className="flex-shrink-0 px-2 pb-1.5 pt-2">
        <div className="relative">
          <Search
            className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-bp-inkSoft"
            aria-hidden="true"
          />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search files…"
            aria-label="Search files by name or path"
            spellCheck={false}
            autoComplete="off"
            className="w-full border border-dashed border-bp-ink/40 bg-white/70 py-1 pl-7 pr-7 font-mono text-[11px] text-bp-graphite placeholder:text-bp-inkSoft/70 focus:border-solid focus:border-bp-ink focus:outline-none"
          />
          {query.length > 0 && (
            <button
              type="button"
              onClick={() => setQuery("")}
              aria-label="Clear search"
              title="Clear search"
              className="absolute right-1.5 top-1/2 -translate-y-1/2 p-0.5 text-bp-inkSoft transition-colors hover:text-bp-ink"
            >
              <X className="h-3 w-3" aria-hidden="true" />
            </button>
          )}
        </div>
      </div>

      {/* Tree / search results */}
      <div
        className="min-h-0 flex-1 overflow-y-auto px-1 pb-2"
        role="tree"
        aria-label="Project files"
      >
        {searching ? (
          searchResults.length === 0 ? (
            <p className="px-2 py-3 font-mono text-[10px] leading-relaxed text-bp-inkSoft">
              No files match “{query.trim()}”.
            </p>
          ) : (
            searchResults.map((path) => renderFileRow(path))
          )
        ) : rootEmpty ? (
          <p className="px-2 py-3 font-mono text-[10px] leading-relaxed text-bp-inkSoft">
            No files yet. Use the new file button above to add one.
          </p>
        ) : (
          <>
            {folderChildren.map((folder) => renderFolder(folder))}
            {tree.files.map((path) => renderFileRow(path))}
          </>
        )}
      </div>

      {/* Footer */}
      <div className="flex flex-shrink-0 items-center justify-between gap-2 border-t border-bp-ink/20 px-2 py-1 font-mono text-[9px] text-bp-inkSoft">
        <span className="truncate">
          {fileCount} file{fileCount === 1 ? "" : "s"}
        </span>
        <span className="truncate">Static only</span>
      </div>
    </div>
  );
}

export default FileExplorer;
