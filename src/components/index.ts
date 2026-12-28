// Layout components
export { default as Header } from "./layout/Header";
export { default as Footer } from "./layout/Footer";
export { default as MainLayout } from "./layout/MainLayout";

// Page components
export { default as HeroSection } from "./HeroSection";
export { default as HowItWorksSection } from "./HowItWorksSection";
export { default as ExamplesSection } from "./ExamplesSection";
export { default as CommunityCTASection } from "./CommunityCTASection";

// Reusable components
export { default as SubdomainChecker } from "./SubdomainChecker";
export { default as ExampleCard } from "./ExampleCard";

// Modal components
export { default as CreateSubdomainModal } from "./CreateSubdomainModal";
export { default as DeployHostingModal } from "./DeployHostingModal";
export { default as AIBuilderModal } from "./AIBuilderModal";
export { default as EditSubdomainModal } from "./EditSubdomainModal";
export { default as PlatformGuidanceModal } from "./PlatformGuidanceModal";
export { default as PSLWarning } from "./PSLWarning";

// AI Builder components
export {
  AiTrace,
  AiReasoning,
  AiMarkdown,
  AiDiffBlock,
  UndoConfirmDialog,
  CodeEditor,
  FileExplorer,
} from "./builder";
export type {
  AiTraceProps,
  AiReasoningProps,
  AiMarkdownProps,
  AiDiffBlockProps,
  UndoConfirmDialogProps,
  CodeEditorProps,
  FileExplorerProps,
} from "./builder";

// Utility components
export { default as BugReportButton } from "./BugReportButton";
export { default as ServiceBanner } from "./ServiceBanner";
export { default as Toast } from "./Toast";
export { default as TypingAnimation } from "./TypingAnimation";
export { default as SEO } from "./SEO";
