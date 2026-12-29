import { Suspense, lazy } from "react";
import { Routes, Route } from "react-router-dom";
import { MainLayout } from "./components";
import HomePage from "./pages/HomePage";
import DashboardPage from "./pages/DashboardPage";
import AuthCallbackPage from "./pages/AuthCallbackPage";
import DocsPage from "./pages/DocsPage";
import ExamplesPage from "./pages/ExamplesPage";
import TermsPage from "./pages/TermsPage";
import BlogIndex from "./pages/blog";
import BlogPost from "./pages/blog/[slug]";

const BuilderPage = lazy(() => import("./pages/BuilderPage"));

function BuilderFallback() {
  return (
    <div className="flex min-h-[calc(100vh-3.5rem)] items-center justify-center bg-bp-bg bp-paper p-6">
      <div className="flex items-center gap-3 border-2 border-bp-ink bg-bp-paper px-5 py-4 shadow-[4px_4px_0_var(--bp-ink)]">
        <span className="bp-cursor inline-block h-4 w-1" aria-hidden="true" />
        <div>
          <p className="font-mono text-[10px] uppercase tracking-tape text-bp-inkSoft">
            AI BUILDER
          </p>
          <p className="mt-0.5 font-mono text-xs text-bp-ink">
            Loading builder…
          </p>
        </div>
      </div>
    </div>
  );
}

function App() {
  return (
    <MainLayout>
      <Suspense fallback={<BuilderFallback />}>
        <Routes>
          <Route path="/" element={<HomePage />} />
          <Route path="/dashboard" element={<DashboardPage />} />
          <Route path="/builder/:subdomain" element={<BuilderPage />} />
          <Route path="/auth/callback" element={<AuthCallbackPage />} />
          <Route path="/docs" element={<DocsPage />} />
          <Route path="/examples" element={<ExamplesPage />} />
          <Route path="/terms" element={<TermsPage />} />
          <Route path="/blog" element={<BlogIndex />} />
          <Route path="/blog/:slug" element={<BlogPost />} />
        </Routes>
      </Suspense>
    </MainLayout>
  );
}

export default App;
