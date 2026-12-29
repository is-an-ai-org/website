import type { AiFile, AiFiles } from "@/lib/aiApi";

/** Text file extensions accepted by the builder draft store. */
export const TEXT_EXTENSIONS: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
};

/** Static image extensions accepted for uploads and draft previews. */
export const IMAGE_EXTENSIONS: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
};

export const ALLOWED_TEXT_EXTENSIONS_LABEL =
  ".html, .css, .js, .mjs, .json, .svg, .txt, .md";

export const MAX_DRAFT_BYTES = 10 * 1024 * 1024;
export const MAX_TEXT_FILE_BYTES = 1800 * 1024;
/**
 * Cap for the UTF-8 byte length of JSON.stringify(files) stored in D1.
 * Leaves ~100 KB of headroom under D1's 2,000,000-byte string/row limit
 * for the other columns in the row and JSON escaping overhead.
 */
export const MAX_SERIALIZED_DRAFT_BYTES = 1_900_000;
/**
 * Cap for the combined base64 image payload stored in a draft. Keeps the
 * serialized draft comfortably under D1's ~1.43 MiB row/binary ceiling.
 */
export const MAX_DRAFT_IMAGE_DATA_URL_BYTES = Math.floor(1.35 * 1024 * 1024);

export function getSerializedDraftBytes(files: AiFiles): number {
  return new TextEncoder().encode(JSON.stringify(files)).byteLength;
}

export type StaticFileKind = "text" | "image";

export interface StaticPathInfo {
  path: string;
  kind: StaticFileKind;
  extension: string;
  contentType: string;
}

export type StaticPathResult =
  | { ok: true; info: StaticPathInfo }
  | { ok: false; error: string };

export function getExtension(filePath: string): string {
  const slash = filePath.lastIndexOf("/");
  const filename = slash === -1 ? filePath : filePath.slice(slash + 1);
  const dot = filename.lastIndexOf(".");
  return dot <= 0 ? "" : filename.slice(dot).toLowerCase();
}

export function basename(filePath: string): string {
  const slash = filePath.lastIndexOf("/");
  return slash === -1 ? filePath : filePath.slice(slash + 1);
}

export function dirname(filePath: string): string {
  const slash = filePath.lastIndexOf("/");
  return slash === -1 ? "" : filePath.slice(0, slash);
}

export function isTextFilePath(filePath: string): boolean {
  return getExtension(filePath) in TEXT_EXTENSIONS;
}

export function isImageFilePath(filePath: string): boolean {
  return getExtension(filePath) in IMAGE_EXTENSIONS;
}

/**
 * Shared path rules for draft files and folders: relative forward-slash paths
 * with printable ASCII-safe segments.
 */
function validatePathSyntax(
  rawPath: string,
  kind: "file" | "folder",
): string | null {
  const isFolder = kind === "folder";
  if (rawPath.length === 0) {
    return isFolder ? "Enter a folder name" : "Enter a file path";
  }
  if (rawPath !== rawPath.trim()) {
    return isFolder
      ? "Folder path cannot start or end with spaces"
      : "Paths cannot start or end with spaces";
  }
  if (rawPath.length > 255) {
    return isFolder
      ? "Folder path must be 255 characters or fewer"
      : "Path must be 255 characters or fewer";
  }
  if (/\p{Cc}/u.test(rawPath)) {
    return isFolder
      ? "Folder name contains unsupported characters"
      : "Path contains unsupported characters";
  }
  if (rawPath.startsWith("/")) {
    return isFolder
      ? "Use a relative folder (no leading /)"
      : "Use a relative path (no leading /)";
  }
  if (rawPath.includes("\\")) {
    return "Use forward slashes, not backslashes";
  }
  if (rawPath.includes("..")) {
    return isFolder
      ? "Folders cannot contain .."
      : "Paths cannot contain ..";
  }

  for (const segment of rawPath.split("/")) {
    if (segment.length === 0 || segment === ".") {
      return isFolder
        ? "Folder path has an empty segment"
        : "Path has an empty folder segment";
    }
    if (segment.startsWith(".")) {
      return isFolder
        ? "Hidden folders are not allowed"
        : "Dotfiles and hidden paths are not allowed";
    }
    if (segment.endsWith(".") || segment.endsWith(" ")) {
      return isFolder
        ? "Folder names cannot end with a dot or space"
        : "File and folder names cannot end with a dot or space";
    }
    if (!/^[A-Za-z0-9][A-Za-z0-9._ -]*$/.test(segment)) {
      return "Use only letters, numbers, dots, dashes, underscores, and spaces";
    }
  }
  return null;
}

export function validateFolderPath(
  rawPath: string,
): { ok: true; path: string } | { ok: false; error: string } {
  const folderPath = rawPath.trim();
  const error = validatePathSyntax(folderPath, "folder");
  if (error) return { ok: false, error };
  return { ok: true, path: folderPath };
}

/**
 * Client-side mirror of the worker's draft path allowlist. Only relative,
 * forward-slash paths with allowlisted static extensions are accepted.
 */
export function validateStaticPath(
  rawPath: string,
  options: { allowImages?: boolean } = {},
): StaticPathResult {
  const allowImages = options.allowImages ?? false;
  const filePath = rawPath;

  const pathError = validatePathSyntax(filePath, "file");
  if (pathError) return { ok: false, error: pathError };

  const segments = filePath.split("/");
  const filename = segments[segments.length - 1];
  const dotIndex = filename.lastIndexOf(".");
  if (dotIndex <= 0) {
    return {
      ok: false,
      error: `Add a supported extension: ${ALLOWED_TEXT_EXTENSIONS_LABEL}`,
    };
  }
  const extension = filename.slice(dotIndex).toLowerCase();

  const textType = TEXT_EXTENSIONS[extension];
  if (textType) {
    return {
      ok: true,
      info: { path: filePath, kind: "text", extension, contentType: textType },
    };
  }

  const imageType = IMAGE_EXTENSIONS[extension];
  if (imageType) {
    if (!allowImages) {
      return {
        ok: false,
        error: "Images can't be created as empty files — attach them in chat",
      };
    }
    return {
      ok: true,
      info: {
        path: filePath,
        kind: "image",
        extension,
        contentType: imageType,
      },
    };
  }

  return {
    ok: false,
    error: `Unsupported file type. Use ${ALLOWED_TEXT_EXTENSIONS_LABEL}`,
  };
}

const utf8Encoder = new TextEncoder();

/** Total base64/data-URL bytes currently occupied by draft image files. */
export function getDraftImageDataUrlBytes(files: AiFiles): number {
  let total = 0;
  for (const file of Object.values(files)) {
    if (file.isBinary) total += file.content.length;
  }
  return total;
}

export function createTextFile(path: string, content: string): AiFile {
  const extension = getExtension(path);
  return {
    content,
    size: utf8Encoder.encode(content).byteLength,
    contentType: TEXT_EXTENSIONS[extension] ?? "text/plain; charset=utf-8",
    isBinary: false,
  };
}

function escapeHtmlTitle(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** Minimal starter content for a freshly created static file. */
export function getNewFileContent(filePath: string): string {
  const extension = getExtension(filePath);
  const name = basename(filePath);
  const title = escapeHtmlTitle(name.replace(/\.[^.]+$/, "") || "Page");

  switch (extension) {
    case ".html":
      return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${title}</title>
  </head>
  <body>
    <h1>${title}</h1>
  </body>
</html>
`;
    case ".css":
      return `/* ${filePath} */\n`;
    case ".js":
    case ".mjs":
      return `// ${filePath}\n`;
    case ".json":
      return "{}\n";
    case ".svg":
      return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 80">\n  <rect x="2" y="2" width="116" height="76" fill="#f6f4ec" stroke="#1e5fa8" stroke-width="2" />\n  <text x="60" y="45" text-anchor="middle" font-family="monospace" font-size="12" fill="#1e5fa8">${title}</text>\n</svg>\n`;
    case ".md":
      return `# ${title}\n`;
    default:
      return "";
  }
}

function decodeBase64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/**
 * Converts the in-memory draft map into the File[] shape expected by
 * `apiClient.deployHosting`. Binary draft files store a base64 data URL and are
 * decoded back to raw bytes; nested paths ride on `webkitRelativePath` with a
 * synthetic root folder because deployHosting strips the first segment.
 */
export function draftFilesToDeployFiles(files: AiFiles): File[] {
  return Object.entries(files)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([filePath, file]) => {
      const name = basename(filePath);
      let deployFile: File;

      if (file.isBinary) {
        const match = /^data:([^;,]+)?(;base64)?,(.*)$/s.exec(file.content);
        if (!match) {
          throw new Error(`Image ${filePath} is not a valid data URL`);
        }
        const mime = match[1] || file.contentType || "application/octet-stream";
        const bytes = match[2]
          ? decodeBase64ToBytes(match[3])
          : new TextEncoder().encode(decodeURIComponent(match[3]));
        deployFile = new File([bytes], name, {
          type: file.contentType || mime,
        });
      } else {
        deployFile = new File([file.content], name, {
          type: file.contentType || "text/plain;charset=utf-8",
        });
      }

      // deployHosting derives the upload path from webkitRelativePath by
      // dropping the first segment (the picked root folder).
      Object.defineProperty(deployFile, "webkitRelativePath", {
        value: `draft/${filePath}`,
        configurable: true,
      });

      return deployFile;
    });
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}
