import {
  isValidElement,
  memo,
  useState,
  type ReactNode,
} from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { Components } from "react-markdown";
import { Check, Copy } from "lucide-react";

const REMARK_PLUGINS = [remarkGfm];

function nodeToText(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") {
    return String(node);
  }
  if (Array.isArray(node)) {
    return node.map(nodeToText).join("");
  }
  if (isValidElement(node)) {
    const props = node.props as { children?: ReactNode };
    return nodeToText(props.children);
  }
  return "";
}

function CodeBlock({ code, language }: { code: string; language?: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard access can be blocked; the code stays selectable.
    }
  };

  return (
    <div className="my-2.5 overflow-hidden rounded-md border border-bp-ink/20 bg-white/90 first:mt-0 last:mb-0">
      <div className="flex items-center justify-between gap-2 border-b border-bp-ink/10 bg-bp-paper px-3 py-1">
        <span className="font-mono text-[9.5px] uppercase tracking-[0.12em] text-bp-inkSoft">
          {language ?? "code"}
        </span>
        <button
          type="button"
          onClick={() => void handleCopy()}
          className="inline-flex items-center gap-1 rounded px-1 py-0.5 font-mono text-[10px] text-bp-inkSoft transition-colors hover:bg-white hover:text-bp-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-bp-ink/40"
          aria-label={copied ? "Code copied" : "Copy code"}
        >
          {copied ? (
            <Check className="h-3 w-3 text-bp-accent2" aria-hidden="true" />
          ) : (
            <Copy className="h-3 w-3" aria-hidden="true" />
          )}
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <pre className="overflow-x-auto px-3 py-2 font-mono text-[11.5px] leading-relaxed text-bp-graphite">
        <code className="bg-transparent p-0 font-mono text-[11.5px] text-bp-graphite">
          {code}
        </code>
      </pre>
    </div>
  );
}

const MARKDOWN_COMPONENTS: Components = {
  p: ({ children }) => (
    <p className="my-2 whitespace-pre-wrap break-words first:mt-0 last:mb-0">
      {children}
    </p>
  ),
  strong: ({ children }) => (
    <strong className="font-semibold text-bp-ink">{children}</strong>
  ),
  em: ({ children }) => <em className="italic">{children}</em>,
  ul: ({ children }) => (
    <ul className="my-2 list-disc space-y-1 pl-5 marker:text-bp-inkSoft first:mt-0 last:mb-0">
      {children}
    </ul>
  ),
  ol: ({ children }) => (
    <ol className="my-2 list-decimal space-y-1 pl-5 marker:font-mono marker:text-[11px] marker:text-bp-inkSoft first:mt-0 last:mb-0">
      {children}
    </ol>
  ),
  li: ({ children }) => <li className="pl-0.5 leading-relaxed">{children}</li>,
  code: ({ children }) => (
    <code className="rounded px-1 py-0.5 bg-bp-ink/10 font-mono text-[0.88em] text-bp-ink">
      {children}
    </code>
  ),
  pre: ({ children }) => {
    if (isValidElement(children)) {
      const childProps = children.props as {
        className?: unknown;
        children?: ReactNode;
      };
      const className =
        typeof childProps.className === "string" ? childProps.className : "";
      const language = /language-([\w+#.-]+)/.exec(className)?.[1];
      const code = nodeToText(childProps.children).replace(/\n$/, "");
      return <CodeBlock code={code} language={language} />;
    }
    if (typeof children === "string") {
      return <CodeBlock code={children.replace(/\n$/, "")} />;
    }
    return null;
  },
  a: ({ children, href }) => (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer nofollow"
      className="font-medium text-bp-ink underline decoration-dotted underline-offset-2 hover:text-bp-accent"
    >
      {children}
    </a>
  ),
  h1: ({ children }) => (
    <h1 className="mb-2 mt-4 text-base font-semibold tracking-tight text-bp-ink first:mt-0">
      {children}
    </h1>
  ),
  h2: ({ children }) => (
    <h2 className="mb-1.5 mt-3.5 text-[15px] font-semibold tracking-tight text-bp-ink first:mt-0">
      {children}
    </h2>
  ),
  h3: ({ children }) => (
    <h3 className="mb-1 mt-3 text-sm font-semibold text-bp-ink first:mt-0">
      {children}
    </h3>
  ),
  h4: ({ children }) => (
    <h4 className="mb-1 mt-2.5 text-[13px] font-semibold text-bp-ink first:mt-0">
      {children}
    </h4>
  ),
  blockquote: ({ children }) => (
    <blockquote className="my-2 border-l-2 border-bp-ink/25 pl-3 text-bp-inkSoft">
      {children}
    </blockquote>
  ),
  hr: () => <hr className="my-2.5 border-bp-ink/20" />,
  table: ({ children }) => (
    <div className="my-2 overflow-x-auto">
      <table className="w-full border-collapse text-left text-xs">{children}</table>
    </div>
  ),
  th: ({ children }) => (
    <th className="border border-bp-ink/25 bg-bp-paper px-2 py-1 font-mono text-[11px] font-bold text-bp-ink">
      {children}
    </th>
  ),
  td: ({ children }) => (
    <td className="border border-bp-ink/20 px-2 py-1 align-top text-bp-graphite">
      {children}
    </td>
  ),
};

export interface AiMarkdownProps {
  text: string;
  className?: string;
}

/**
 * Safe (no raw HTML) GitHub-flavored Markdown rendered with Blueprint Light
 * typography. Shared by assistant replies and streamed reasoning text so both
 * render fenced code blocks as code boxes instead of raw backticks.
 */
export const AiMarkdown = memo(function AiMarkdown({
  text,
  className = "",
}: AiMarkdownProps) {
  return (
    <div className={`break-words leading-relaxed ${className}`.trim()}>
      <ReactMarkdown
        remarkPlugins={REMARK_PLUGINS}
        components={MARKDOWN_COMPONENTS}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
});

export default AiMarkdown;
