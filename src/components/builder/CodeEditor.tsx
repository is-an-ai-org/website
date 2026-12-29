import { useEffect, useRef } from "react";
import { Compartment, EditorState, type Extension } from "@codemirror/state";
import {
  EditorView,
  drawSelection,
  dropCursor,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
} from "@codemirror/view";
import {
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab,
} from "@codemirror/commands";
import {
  HighlightStyle,
  bracketMatching,
  indentUnit,
  syntaxHighlighting,
} from "@codemirror/language";
import { tags } from "@lezer/highlight";
import { css } from "@codemirror/lang-css";
import { html } from "@codemirror/lang-html";
import { javascript } from "@codemirror/lang-javascript";
import { getExtension } from "@/lib/builder/staticFiles";

export interface CodeEditorProps {
  /** Project path of the file being edited; selects the language mode. */
  path: string;
  value: string;
  readOnly?: boolean;
  /** Bump to force the editor back to `value` after a rejected change. */
  resetNonce?: number;
  onChange: (value: string) => void;
}

function editableExtensions(readOnly: boolean): Extension {
  return [
    EditorView.editable.of(!readOnly),
    EditorState.readOnly.of(readOnly),
  ];
}

function languageForPath(filePath: string): Extension {
  switch (getExtension(filePath)) {
    case ".html":
      return html({ matchClosingTags: true, autoCloseTags: true });
    case ".svg":
      return html();
    case ".css":
      return css();
    case ".js":
    case ".mjs":
    case ".json":
      return javascript();
    default:
      return [];
  }
}

const blueprintTheme = EditorView.theme(
  {
    "&": {
      color: "#2a2a2a",
      backgroundColor: "#fffdf8",
      height: "100%",
      fontSize: "13px",
    },
    "&.cm-focused": {
      outline: "none",
    },
    ".cm-scroller": {
      fontFamily:
        '"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
      lineHeight: "1.65",
      overflow: "auto",
    },
    ".cm-content": {
      caretColor: "#d9542a",
      padding: "12px 0",
    },
    ".cm-line": {
      padding: "0 14px 0 8px",
    },
    ".cm-gutters": {
      backgroundColor: "#f6f4ec",
      color: "#4d8bc9",
      border: "none",
      borderRight: "1px dashed rgba(30, 95, 168, 0.35)",
    },
    ".cm-lineNumbers .cm-gutterElement": {
      padding: "0 10px 0 12px",
      fontSize: "11px",
    },
    ".cm-activeLine": {
      backgroundColor: "rgba(30, 95, 168, 0.055)",
    },
    ".cm-activeLineGutter": {
      backgroundColor: "rgba(30, 95, 168, 0.08)",
      color: "#1e5fa8",
    },
    "&.cm-focused .cm-cursor": {
      borderLeftColor: "#d9542a",
    },
    "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection":
      {
        backgroundColor: "rgba(30, 95, 168, 0.22)",
      },
    ".cm-matchingBracket": {
      backgroundColor: "rgba(246, 229, 141, 0.75)",
      outline: "1px solid rgba(30, 95, 168, 0.4)",
    },
    ".cm-selectionMatch": {
      backgroundColor: "rgba(246, 229, 141, 0.45)",
    },
  },
  { dark: false },
);

const blueprintHighlight = HighlightStyle.define([
  {
    tag: [
      tags.keyword,
      tags.modifier,
      tags.operatorKeyword,
      tags.controlKeyword,
      tags.definitionKeyword,
      tags.moduleKeyword,
    ],
    color: "#1e5fa8",
    fontWeight: "700",
  },
  {
    tag: [tags.tagName, tags.angleBracket],
    color: "#1e5fa8",
    fontWeight: "700",
  },
  {
    tag: [tags.attributeName, tags.propertyName],
    color: "#b0431f",
  },
  {
    tag: [tags.string, tags.special(tags.string), tags.regexp, tags.url],
    color: "#2f8c4d",
  },
  {
    tag: [tags.number, tags.bool, tags.null, tags.atom, tags.color, tags.unit],
    color: "#d9542a",
  },
  {
    tag: [
      tags.comment,
      tags.lineComment,
      tags.blockComment,
      tags.docComment,
    ],
    color: "#4d8bc9",
    fontStyle: "italic",
  },
  {
    tag: [
      tags.variableName,
      tags.definition(tags.variableName),
      tags.function(tags.variableName),
      tags.className,
      tags.typeName,
      tags.namespace,
    ],
    color: "#2a2a2a",
  },
  {
    tag: [
      tags.meta,
      tags.annotation,
      tags.processingInstruction,
      tags.definition(tags.propertyName),
    ],
    color: "#4d8bc9",
  },
  {
    tag: tags.invalid,
    color: "#d9542a",
    textDecoration: "underline wavy",
  },
]);

/**
 * CodeMirror 6 editor with a Blueprint Light theme. Language mode follows the
 * file extension; external value replacement (AI edits, undo) is applied
 * without echoing back through `onChange`.
 */
export function CodeEditor({
  path,
  value,
  readOnly = false,
  resetNonce = 0,
  onChange,
}: CodeEditorProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const onChangeRef = useRef(onChange);
  const latestValueRef = useRef(value);
  const readOnlyRef = useRef(readOnly);
  const applyingExternalRef = useRef(false);
  const editableCompartmentRef = useRef<Compartment | null>(null);
  if (editableCompartmentRef.current === null) {
    editableCompartmentRef.current = new Compartment();
  }

  useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);

  useEffect(() => {
    latestValueRef.current = value;
  }, [value]);

  useEffect(() => {
    readOnlyRef.current = readOnly;
  }, [readOnly]);

  // Recreate the view only when the open file changes; editability is
  // reconfigured through a Compartment so AI turns don't reset history/cursor.
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const editableCompartment = editableCompartmentRef.current;
    if (!editableCompartment) return;

    const view = new EditorView({
      parent: container,
      state: EditorState.create({
        doc: latestValueRef.current,
        extensions: [
          lineNumbers(),
          highlightActiveLineGutter(),
          highlightActiveLine(),
          history(),
          drawSelection(),
          dropCursor(),
          bracketMatching(),
          EditorView.lineWrapping,
          EditorState.tabSize.of(2),
          indentUnit.of("  "),
          keymap.of([...defaultKeymap, ...historyKeymap, indentWithTab]),
          languageForPath(path),
          blueprintTheme,
          syntaxHighlighting(blueprintHighlight),
          editableCompartment.of(editableExtensions(readOnlyRef.current)),
          EditorView.contentAttributes.of({
            "aria-label": `Code editor: ${path}`,
          }),
          EditorView.updateListener.of((update) => {
            if (update.docChanged && !applyingExternalRef.current) {
              onChangeRef.current(update.state.doc.toString());
            }
          }),
        ],
      }),
    });

    viewRef.current = view;
    return () => {
      viewRef.current = null;
      view.destroy();
    };
  }, [path]);

  // Reconfigure readOnly/editable in place (no view teardown).
  useEffect(() => {
    const view = viewRef.current;
    const editableCompartment = editableCompartmentRef.current;
    if (!view || !editableCompartment) return;
    view.dispatch({
      effects: editableCompartment.reconfigure(editableExtensions(readOnly)),
    });
  }, [readOnly]);

  // Push external content changes (AI edits, undo, file refresh, rejected
  // edits) into the doc.
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const current = view.state.doc.toString();
    if (current === value) return;
    applyingExternalRef.current = true;
    try {
      view.dispatch({
        changes: { from: 0, to: current.length, insert: value },
      });
    } finally {
      applyingExternalRef.current = false;
    }
  }, [value, resetNonce]);

  return (
    <div
      ref={containerRef}
      className="h-full w-full overflow-hidden [&_.cm-editor]:h-full"
    />
  );
}

export default CodeEditor;
