import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Trans, useTranslation } from "react-i18next";
import NiceModal from "@ebay/nice-modal-react";
import { useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/hooks/api/useAuth";
import {
  useMySubdomains,
  useMySubdomainLimit,
  useCreateSubdomain,
  useUpdateSubdomain,
  useDeleteSubdomain,
} from "@/hooks/api/useSubdomains";
import { useMyHostings, useDeleteHosting } from "@/hooks/api/useHosting";
import {
  aiProjectKeys,
  useMyAiProjects,
} from "@/hooks/api/useAiProjects";
import {
  AIBuilderModal,
  CreateSubdomainModal,
  DeployHostingModal,
  EditSubdomainModal,
  BugReportButton,
} from "@/components";
import Toast from "@/components/Toast";
import {
  AI_DAILY_MSG_LIMIT,
  DOMAIN_SUFFIX,
  DEFAULT_SUBDOMAIN_LIMIT,
  REGISTRAR_AT_CAPACITY,
  ROUTES,
} from "@/lib/constants";
import {
  Subdomain,
  CreateSubdomainRequest,
  UpdateSubdomainRequest,
  HostingStatus,
} from "@/types/api";
import { getErrorMessage } from "@/lib/validation";
import { BlueprintCard } from "@/components/blueprint";
import * as aiApi from "@/lib/aiApi";
import type { AiProjectList, AiProjectSummary } from "@/lib/aiApi";

/** One row in PART №02: a published site and/or an AI Builder draft. */
interface SiteRow {
  key: string;
  subdomain: string;
  hosting?: HostingStatus;
  draft?: AiProjectSummary;
}

function isMissingAiProjectError(error: unknown): boolean {
  return (
    error instanceof aiApi.AiApiError &&
    (error.status === 404 || error.code === "project_not_found")
  );
}

function cleanupErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return "Unknown error";
}

function aiProjectErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof aiApi.AiApiError && error.message) return error.message;
  if (error instanceof Error && error.message) return error.message;
  return fallback;
}

const SectionCard = ({
  partNumber,
  title,
  subtitle,
  action,
  children,
}: {
  partNumber: string;
  title: string;
  subtitle: string;
  action?: React.ReactNode;
  children: React.ReactNode;
}) => (
  <BlueprintCard className="p-6 mb-8">
    <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3 mb-5 pb-4 border-b border-dashed border-bp-ink/40">
      <div>
        <span className="font-mono text-[10px] tracking-tape text-bp-inkSoft">
          PART №{partNumber}
        </span>
        <h2 className="font-script font-bold text-bp-ink text-3xl leading-none mt-1">
          {title}
        </h2>
        <p className="text-bp-inkSoft text-sm mt-1">{subtitle}</p>
      </div>
      {action}
    </div>
    {children}
  </BlueprintCard>
);

const ItemRow = ({ children }: { children: React.ReactNode }) => (
  <div className="border border-dashed border-bp-ink/60 p-4 bg-white/50 hover:bg-white transition-colors">
    {children}
  </div>
);

const DashboardPage = () => {
  const navigate = useNavigate();
  const { t } = useTranslation();
  const { user, isAuthenticated, logout, isLoading: authLoading } = useAuth();

  const queryClient = useQueryClient();
  const {
    data: subdomains = [],
    isLoading,
    error,
    isSuccess: subdomainsLoaded,
  } = useMySubdomains();
  const { data: subdomainQuota } = useMySubdomainLimit();
  const createMutation = useCreateSubdomain();
  const updateMutation = useUpdateSubdomain();
  const deleteMutation = useDeleteSubdomain();

  const { data: hostings = [], isLoading: hostingsLoading } = useMyHostings();
  const deleteHostingMutation = useDeleteHosting();
  const { data: aiProjectsData } = useMyAiProjects();
  const aiProjects = useMemo(
    () => aiProjectsData?.projects ?? [],
    [aiProjectsData],
  );
  const aiProjectLimit = aiProjectsData?.limit ?? DEFAULT_SUBDOMAIN_LIMIT;
  const aiProjectUsage = aiProjectsData
    ? `${aiProjects.length}/${aiProjectLimit} AI projects`
    : `up to ${aiProjectLimit} AI projects`;

  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [deletingSubdomain, setDeletingSubdomain] = useState<Subdomain | null>(
    null,
  );
  const [showDeleteHostingConfirm, setShowDeleteHostingConfirm] =
    useState(false);
  const [deletingHosting, setDeletingHosting] = useState<HostingStatus | null>(
    null,
  );
  const [showDeleteAiProjectConfirm, setShowDeleteAiProjectConfirm] =
    useState(false);
  const [deletingAiProject, setDeletingAiProject] =
    useState<AiProjectSummary | null>(null);
  const [aiProjectDeletePending, setAiProjectDeletePending] = useState(false);
  const [toast, setToast] = useState<{
    message: string;
    type: "success" | "error" | "info";
    isVisible: boolean;
  }>({ message: "", type: "success", isVisible: false });

  const ownedSubdomainNames = useMemo(
    () =>
      new Set(
        subdomains
          .filter(({ subdomainName }) => !subdomainName.startsWith("_"))
          .map(({ subdomainName }) => subdomainName.toLowerCase()),
      ),
    [subdomains],
  );

  // Merge published hostings + AI Builder drafts, keyed by lowercased
  // subdomain. Published rows always win the badge when both exist. Rows for
  // subdomains the user no longer owns are hidden (e.g. orphaned drafts).
  const mergedSites = useMemo<SiteRow[]>(() => {
    const byKey = new Map<string, SiteRow>();
    for (const hosting of hostings) {
      const key = hosting.subdomain.toLowerCase();
      if (subdomainsLoaded && !ownedSubdomainNames.has(key)) continue;
      byKey.set(key, { key, subdomain: hosting.subdomain, hosting });
    }
    for (const draft of aiProjects) {
      const key = draft.subdomain.toLowerCase();
      if (subdomainsLoaded && !ownedSubdomainNames.has(key)) continue;
      const existing = byKey.get(key);
      if (existing) {
        byKey.set(key, { ...existing, draft });
      } else {
        byKey.set(key, { key, subdomain: draft.subdomain, draft });
      }
    }
    return Array.from(byKey.values());
  }, [hostings, aiProjects, subdomainsLoaded, ownedSubdomainNames]);

  if (!authLoading && !isAuthenticated) {
    navigate("/");
    return null;
  }

  const showToast = (
    message: string,
    type: "success" | "error" | "info" = "success",
  ) => {
    setToast({ message, type, isVisible: true });
  };

  const hideToast = () => {
    setToast((prev) => ({ ...prev, isVisible: false }));
  };

  const subdomainLimit = subdomainQuota?.limit ?? DEFAULT_SUBDOMAIN_LIMIT;
  const subdomainCount = subdomains.filter(
    ({ subdomainName }) => !subdomainName.startsWith("_"),
  ).length;
  const hasReachedLimit = subdomainCount >= subdomainLimit;
  const registrarAtCapacity = REGISTRAR_AT_CAPACITY === true;
  const isLegacyUser = subdomainCount > subdomainLimit;

  const handleCreateSubdomain = async (data: CreateSubdomainRequest) => {
    if (registrarAtCapacity) {
      showToast(t("dashboard.registrarUnavailable"), "error");
      return;
    }
    if (hasReachedLimit) {
      showToast(
        t("dashboard.maxSubdomains", { max: subdomainLimit }),
        "error",
      );
      return;
    }
    try {
      await createMutation.mutateAsync(data);
      showToast(t("dashboard.createdSuccess"));
    } catch (error) {
      showToast(getErrorMessage(error), "error");
      throw error;
    }
  };

  const handleUpdateSubdomain = async (
    data: UpdateSubdomainRequest,
    subdomainName: string,
  ) => {
    try {
      await updateMutation.mutateAsync({ name: subdomainName, data });
      showToast(t("dashboard.updatedSuccess"));
    } catch (error) {
      showToast(getErrorMessage(error), "error");
      throw error;
    }
  };

  const handleDeleteSubdomain = async () => {
    if (!deletingSubdomain) return;
    const name = deletingSubdomain.subdomainName;
    try {
      await deleteMutation.mutateAsync(name);
    } catch (error) {
      showToast(getErrorMessage(error), "error");
      return;
    }

    // Also remove the AI Builder draft for this subdomain. Missing drafts are
    // expected; any other cleanup failure is surfaced without hiding that the
    // subdomain deletion itself succeeded.
    let cleanupError: string | null = null;
    try {
      await aiApi.deleteProject(name);
    } catch (error) {
      if (!isMissingAiProjectError(error)) {
        cleanupError = cleanupErrorMessage(error);
      }
    }
    void queryClient.invalidateQueries({ queryKey: aiProjectKeys.all });

    if (cleanupError) {
      showToast(
        `Subdomain deleted, but its AI draft couldn't be removed: ${cleanupError}`,
        "error",
      );
    } else {
      showToast(t("dashboard.deletedSuccess"));
    }
    setShowDeleteConfirm(false);
    setDeletingSubdomain(null);
  };

  const handleCopySubdomain = async (subdomainName: string) => {
    try {
      await navigator.clipboard.writeText(`${subdomainName}${DOMAIN_SUFFIX}`);
      showToast(t("dashboard.copiedSuccess"));
    } catch {
      showToast(t("dashboard.copyFailed"), "error");
    }
  };

  const handleNavigateToDocs = (section?: string) => {
    const docsPath = section ? `/docs#${section}` : "/docs";
    navigate(docsPath);
  };

  const handleDeleteHosting = async () => {
    if (!deletingHosting) return;
    const name = deletingHosting.subdomain;
    try {
      await deleteHostingMutation.mutateAsync(name);
    } catch (error) {
      showToast(getErrorMessage(error), "error");
      return;
    }

    // Deleting the hosted site also removes the AI Builder draft so a stale
    // draft isn't left behind for the next visit.
    let cleanupError: string | null = null;
    try {
      await aiApi.deleteProject(name);
    } catch (error) {
      if (!isMissingAiProjectError(error)) {
        cleanupError = cleanupErrorMessage(error);
      }
    }
    void queryClient.invalidateQueries({ queryKey: aiProjectKeys.all });

    if (cleanupError) {
      showToast(
        `Hosted site deleted, but its AI draft couldn't be removed: ${cleanupError}`,
        "error",
      );
    } else {
      showToast("Hosted site deleted successfully");
    }
    setShowDeleteHostingConfirm(false);
    setDeletingHosting(null);
  };

  const handleDeleteAiProject = async () => {
    if (!deletingAiProject || aiProjectDeletePending) return;
    const target = deletingAiProject;
    setAiProjectDeletePending(true);
    try {
      try {
        await aiApi.deleteProject(target.subdomain);
      } catch (error) {
        if (!isMissingAiProjectError(error)) throw error;
      }
      queryClient.setQueryData<AiProjectList>(aiProjectKeys.all, (prev) =>
        prev
          ? {
              ...prev,
              projects: prev.projects.filter(
                (p) =>
                  p.subdomain.toLowerCase() !== target.subdomain.toLowerCase(),
              ),
            }
          : prev,
      );
      void queryClient.invalidateQueries({ queryKey: aiProjectKeys.all });
      showToast("Draft project deleted");
      setShowDeleteAiProjectConfirm(false);
      setDeletingAiProject(null);
    } catch (error) {
      showToast(
        aiProjectErrorMessage(error, "Couldn't delete that draft project."),
        "error",
      );
    } finally {
      setAiProjectDeletePending(false);
    }
  };

  const showDeployModal = () => {
    NiceModal.show(DeployHostingModal, {
      onSuccess: () => showToast("Site deployed successfully"),
    });
  };

  const showRedeployModal = (hosting: HostingStatus) => {
    NiceModal.show(DeployHostingModal, {
      onSuccess: () =>
        showToast(
          `${hosting.subdomain}${DOMAIN_SUFFIX} re-deployed successfully`,
        ),
    });
  };

  const handleOpenBuilder = (
    subdomainName: string,
    options?: { newlyCreated?: boolean },
  ) => {
    navigate(`${ROUTES.AI_BUILDER}/${encodeURIComponent(subdomainName)}`, {
      state: options?.newlyCreated ? { newlyCreated: true } : undefined,
    });
  };

  const showAIBuilderModal = () => {
    // The modal reads subdomains, hostings, and AI projects through hooks so
    // it never operates on a stale snapshot captured when it was opened.
    NiceModal.show(AIBuilderModal, {
      registrarAtCapacity,
      onCreateSubdomain: handleCreateSubdomain,
      onOpenBuilder: handleOpenBuilder,
    });
  };

  const showCreateModal = () => {
    if (hasReachedLimit) {
      showToast(
        t("dashboard.maxSubdomains", { max: subdomainLimit }),
        "error",
      );
      return;
    }
    if (registrarAtCapacity) {
      showToast(t("dashboard.registrarUnavailable"), "error");
      return;
    }
    NiceModal.show(CreateSubdomainModal, {
      onSubmit: handleCreateSubdomain,
      onNavigateToDocs: handleNavigateToDocs,
      isLoading: createMutation.isPending,
      error: createMutation.error?.message || null,
    });
  };

  const showEditModal = (subdomain: Subdomain) => {
    NiceModal.show(EditSubdomainModal, {
      onSubmit: (data: UpdateSubdomainRequest) =>
        handleUpdateSubdomain(data, subdomain.subdomainName),
      onNavigateToDocs: handleNavigateToDocs,
      subdomain,
      // Only an actually hosted (deployed) site locks DNS records; an
      // unpublished AI draft does not.
      isHosted: hostings.some(
        (h) =>
          h.subdomain.toLowerCase() === subdomain.subdomainName.toLowerCase(),
      ),
      isLoading: updateMutation.isPending,
      error: updateMutation.error?.message || null,
    });
  };

  if (authLoading) {
    return (
      <div className="min-h-screen bg-bp-bg bp-paper flex items-center justify-center">
        <div className="text-center text-bp-ink">
          <span className="bp-cursor inline-block h-4 mr-1" />
          {t("dashboard.loading")}
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-bp-bg bp-paper">
      {/* Header */}
      <header className="bg-bp-paper border-b-[1.5px] border-bp-ink">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center py-5 gap-3 sm:gap-0">
            <div>
              <span className="bp-tape">SHEET A-200 · DASHBOARD</span>
              <h1 className="font-script font-bold text-bp-ink text-3xl sm:text-4xl leading-none mt-3">
                {t("dashboard.title")}
              </h1>
              <p className="text-bp-inkSoft text-sm mt-1">
                {t("dashboard.welcomeBack", { name: user?.name })}
              </p>
            </div>
            <button
              onClick={logout}
              className="text-bp-inkSoft hover:text-bp-accent text-sm"
            >
              {t("dashboard.signOut")} ↗
            </button>
          </div>
        </div>
      </header>

      <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        {error && (
          <div className="mb-6 border-2 border-bp-accent bg-bp-paper px-4 py-3">
            <span className="font-mono text-[10px] tracking-tape text-bp-accent border border-bp-accent px-1.5 py-0.5 mr-2">
              ✕ ERR
            </span>
            <span className="text-bp-ink text-sm">{error.message}</span>
          </div>
        )}

        {hasReachedLimit && (
          <div className="mb-6 border-2 border-bp-accent bg-bp-paper px-4 py-3">
            <span className="font-mono text-[10px] tracking-tape text-bp-accent border border-bp-accent px-1.5 py-0.5 mr-2">
              ⚠ NOTE
            </span>
            {isLegacyUser ? (
              <span className="text-bp-ink text-sm">
                <span className="font-bold">{t("dashboard.legacyNotice")}</span>
                {""}—{" "}
                {t("dashboard.legacyDesc", {
                  count: subdomainCount,
                  max: subdomainLimit,
                })}
              </span>
            ) : (
              <span className="text-bp-ink text-sm">
                {t("dashboard.limitReached", { max: subdomainLimit })}
              </span>
            )}
          </div>
        )}

        <SectionCard
          partNumber="01"
          title={t("dashboard.yourSubdomains")}
          subtitle={
            isLegacyUser
              ? t("dashboard.manageSubdomainsLegacy", {
                  count: subdomainCount,
                  max: subdomainLimit,
                })
              : t("dashboard.manageSubdomains", {
                  count: subdomainCount,
                  max: subdomainLimit,
                })
          }
          action={
            <button
              onClick={showCreateModal}
              disabled={hasReachedLimit || registrarAtCapacity}
              className="bp-btn bp-btn-accent font-bold"
              style={{ fontSize: 14 }}
              title={
                registrarAtCapacity
                  ? t("dashboard.registrarUnavailable")
                  : hasReachedLimit
                    ? t("dashboard.maxSubdomains", {
                        max: subdomainLimit,
                      })
                    : undefined
              }
            >
              + {t("dashboard.createSubdomain")}
            </button>
          }
        >
          {isLoading ? (
            <div className="text-center py-8 text-bp-inkSoft text-sm">
              <span className="bp-cursor inline-block h-3 mr-1" />
              {t("dashboard.loadingSubdomains")}
            </div>
          ) : subdomains.length === 0 ? (
            <div className="text-center py-8">
              <p className="text-bp-inkSoft mb-3">
                {t("dashboard.noSubdomains")}
              </p>
              <button
                onClick={showCreateModal}
                disabled={registrarAtCapacity}
                className="text-bp-accent hover:underline text-sm font-bold disabled:text-bp-inkFaint"
              >
                → {t("dashboard.createFirst")}
              </button>
            </div>
          ) : (
            <div className="space-y-3">
              {subdomains.map((subdomain: Subdomain) => (
                <ItemRow key={subdomain.subdomainId}>
                  <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3">
                    <div className="flex-1">
                      <div className="flex items-center gap-2 mb-1">
                        <h3 className="font-bold text-bp-ink text-lg">
                          {subdomain.subdomainName}
                          <span className="text-bp-inkSoft">
                            {DOMAIN_SUFFIX}
                          </span>
                        </h3>
                        <button
                          onClick={() =>
                            handleCopySubdomain(subdomain.subdomainName)
                          }
                          className="text-bp-inkSoft hover:text-bp-accent"
                          title={t("dashboard.copyToClipboard")}
                        >
                          <svg
                            className="w-4 h-4"
                            fill="none"
                            stroke="currentColor"
                            viewBox="0 0 24 24"
                          >
                            <path
                              strokeLinecap="round"
                              strokeLinejoin="round"
                              strokeWidth={2}
                              d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z"
                            />
                          </svg>
                        </button>
                      </div>
                      <p className="text-bp-ink text-sm mb-1">
                        {subdomain.description}
                      </p>
                      <div className="font-mono text-[10px] tracking-[0.05em] text-bp-inkSoft">
                        {t("dashboard.created").toUpperCase()}
                        {""}
                        {new Date(subdomain.createdAt).toLocaleDateString()}
                      </div>
                    </div>
                    <div className="flex gap-2 flex-shrink-0">
                      <button
                        onClick={() => showEditModal(subdomain)}
                        className="text-bp-ink hover:text-bp-accent text-sm font-bold"
                      >
                        {t("dashboard.edit")}
                      </button>
                      <button
                        onClick={() => {
                          setDeletingSubdomain(subdomain);
                          setShowDeleteConfirm(true);
                        }}
                        className="text-bp-accent hover:underline text-sm font-bold"
                      >
                        {t("dashboard.delete")}
                      </button>
                    </div>
                  </div>
                </ItemRow>
              ))}
            </div>
          )}
        </SectionCard>

        <SectionCard
          partNumber="02"
          title="Hosted Sites & AI Builder"
          subtitle={`Build & deploy static HTML/CSS/JS sites with AI (${aiProjectUsage} · ${AI_DAILY_MSG_LIMIT} msgs/day)`}
          action={
            <div className="flex flex-wrap items-center gap-3">
              <button
                onClick={showDeployModal}
                className="bp-btn font-bold"
                style={{ fontSize: 14 }}
              >
                + Upload Folder
              </button>
              <button
                onClick={showAIBuilderModal}
                className="bp-btn bp-btn-accent font-bold"
                style={{ fontSize: 14 }}
              >
                + Create with AI
              </button>
            </div>
          }
        >
          <div className="mb-4 flex items-center gap-2.5 border border-bp-ink/50 bg-bp-yellow/60 px-3.5 py-2.5 text-sm leading-snug text-[#4a3d0d]">
            <span className="inline-flex flex-shrink-0 items-center justify-center border border-bp-accent bg-bp-paper px-1.5 py-0.5 font-mono text-[10px] leading-none tracking-tape text-bp-accent">
              NOTE
            </span>
            <span>
              New sites don&apos;t go online instantly — please wait at least{" "}
              <strong>5–10 minutes</strong> for DNS propagation after
              publishing.
            </span>
          </div>

          {hostingsLoading ? (
            <div className="text-center py-8 text-bp-inkSoft text-sm">
              <span className="bp-cursor inline-block h-3 mr-1" />
              Loading hosted sites...
            </div>
          ) : mergedSites.length === 0 ? (
            <div className="text-center py-8">
              <p className="text-bp-inkSoft mb-3">
                You haven't deployed any sites yet.
              </p>
              <div className="flex flex-wrap items-center justify-center gap-4">
                <button
                  onClick={showDeployModal}
                  className="text-bp-accent hover:underline text-sm font-bold"
                >
                  → Upload your first site
                </button>
                <button
                  onClick={showAIBuilderModal}
                  className="text-bp-accent hover:underline text-sm font-bold"
                >
                  → Create one with AI
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              {mergedSites.map((row) => {
                const hosting = row.hosting;
                const draft = row.draft;
                const siteUrl = `https://${row.subdomain}${DOMAIN_SUFFIX}`;
                const isPublished = Boolean(hosting);
                return (
                  <ItemRow key={row.key}>
                    <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3">
                      <div className="flex-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-2 mb-1">
                          <h3 className="font-bold text-bp-ink text-lg">
                            {row.subdomain}
                            <span className="text-bp-inkSoft">
                              {DOMAIN_SUFFIX}
                            </span>
                          </h3>
                          {isPublished ? (
                            <span className="font-mono text-[10px] tracking-[0.05em] border border-bp-accent2 text-bp-accent2 bg-[#2f8c4d]/10 px-1.5 py-0.5">
                              ● PUBLISHED
                            </span>
                          ) : (
                            <span className="font-mono text-[10px] tracking-[0.05em] border border-bp-accent text-bp-accent bg-[#d9542a]/10 px-1.5 py-0.5">
                              ● UNPUBLISHED
                            </span>
                          )}
                          <span className="font-mono text-[10px] tracking-[0.05em] text-bp-inkSoft border border-dashed border-bp-ink/50 px-1.5 py-0.5 bg-bp-paper">
                            STATIC · HTML/CSS/JS
                          </span>
                        </div>
                        {hosting ? (
                          <>
                            <a
                              href={siteUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="font-mono text-xs text-bp-accent hover:underline break-all"
                            >
                              {siteUrl}
                            </a>
                            <div className="flex flex-wrap items-center gap-3 mt-2 font-mono text-[10px] tracking-[0.05em] text-bp-inkSoft">
                              <span>{hosting.fileCount} FILES</span>
                              <span>
                                {hosting.totalSize < 1024 * 1024
                                  ? `${(hosting.totalSize / 1024).toFixed(1)} KB`
                                  : `${(hosting.totalSize / (1024 * 1024)).toFixed(1)} MB`}
                              </span>
                              <span>
                                {`DEPLOYED ${new Date(
                                  hosting.lastDeployedAt,
                                ).toLocaleDateString()}`}
                              </span>
                            </div>
                            {!draft && (
                              <p className="mt-2 font-mono text-[10px] leading-relaxed tracking-[0.05em] text-bp-accent">
                                ⚠ NO AI DRAFT YET — the first Publish in AI
                                Builder will overwrite the live index.html.
                              </p>
                            )}
                          </>
                        ) : (
                          <div className="flex flex-wrap items-center gap-3 mt-1">
                            <p className="font-mono text-xs text-bp-inkSoft">
                              Draft saved · Not published yet
                            </p>
                            {draft && (
                              <span className="font-mono text-[10px] tracking-[0.05em] text-bp-inkSoft">
                                {`UPDATED ${new Date(
                                  draft.updatedAt,
                                ).toLocaleDateString()}`}
                              </span>
                            )}
                          </div>
                        )}
                      </div>
                      <div className="flex flex-col items-start sm:items-end gap-2 flex-shrink-0">
                        <button
                          onClick={() => handleOpenBuilder(row.subdomain)}
                          className="bp-btn bp-btn-accent font-bold"
                          style={{ fontSize: 13, padding: "7px 14px" }}
                        >
                          Open in AI Builder
                        </button>
                        <div className="flex gap-3">
                          {hosting && (
                            <button
                              onClick={() => showRedeployModal(hosting)}
                              className="text-bp-ink hover:text-bp-accent text-sm font-bold"
                            >
                              Re-deploy
                            </button>
                          )}
                          {hosting ? (
                            <button
                              onClick={() => {
                                setDeletingHosting(hosting);
                                setShowDeleteHostingConfirm(true);
                              }}
                              className="text-bp-accent hover:underline text-sm font-bold"
                            >
                              Delete
                            </button>
                          ) : draft ? (
                            <button
                              onClick={() => {
                                setDeletingAiProject(draft);
                                setShowDeleteAiProjectConfirm(true);
                              }}
                              className="text-bp-accent hover:underline text-sm font-bold"
                            >
                              Delete
                            </button>
                          ) : null}
                        </div>
                      </div>
                    </div>
                  </ItemRow>
                );
              })}
            </div>
          )}
        </SectionCard>
      </main>

      {/* Delete subdomain confirmation */}
      {showDeleteConfirm && (
        <div className="fixed inset-0 bg-bp-ink/30 flex items-center justify-center p-4 z-50">
          <BlueprintCard
            className="p-6 max-w-md w-full"
            tone="accent"
            bg="bg-bp-paper"
            noSnapCorners
          >
            <span className="font-mono text-[10px] tracking-tape text-bp-accent border border-bp-accent px-1.5 py-0.5">
              ✕ DELETE
            </span>
            <h3 className="font-bold text-bp-ink text-xl tracking-tight mt-3">
              {t("dashboard.deleteTitle")}
            </h3>
            <p className="text-bp-ink text-sm mt-3">
              <Trans
                i18nKey="dashboard.deleteConfirm"
                values={{
                  name: deletingSubdomain?.subdomainName,
                  domain: DOMAIN_SUFFIX,
                }}
                components={{
                  mono: <span className="font-mono font-bold text-bp-ink" />,
                }}
              />
            </p>
            <div className="flex gap-3 justify-end mt-5">
              <button
                onClick={() => {
                  setShowDeleteConfirm(false);
                  setDeletingSubdomain(null);
                }}
                className="bp-btn"
                style={{ fontSize: 14 }}
                disabled={deleteMutation.isPending}
              >
                {t("dashboard.cancel")}
              </button>
              <button
                onClick={handleDeleteSubdomain}
                disabled={deleteMutation.isPending}
                className="bp-btn bp-btn-accent font-bold"
                style={{ fontSize: 14 }}
              >
                {deleteMutation.isPending
                  ? t("dashboard.deleting")
                  : t("dashboard.delete")}
              </button>
            </div>
          </BlueprintCard>
        </div>
      )}

      {/* Delete hosting confirmation */}
      {showDeleteHostingConfirm && (
        <div className="fixed inset-0 bg-bp-ink/30 flex items-center justify-center p-4 z-50">
          <BlueprintCard
            className="p-6 max-w-md w-full"
            tone="accent"
            bg="bg-bp-paper"
            noSnapCorners
          >
            <span className="font-mono text-[10px] tracking-tape text-bp-accent border border-bp-accent px-1.5 py-0.5">
              ✕ DELETE
            </span>
            <h3 className="font-bold text-bp-ink text-xl tracking-tight mt-3">
              Delete hosted site
            </h3>
            <p className="text-bp-ink text-sm mt-3">
              Are you sure you want to delete{" "}
              <span className="font-mono font-bold text-bp-ink">
                {deletingHosting?.subdomain}
                {DOMAIN_SUFFIX}
              </span>
              ? This will remove all hosted files and cannot be undone.
            </p>
            <div className="flex gap-3 justify-end mt-5">
              <button
                onClick={() => {
                  setShowDeleteHostingConfirm(false);
                  setDeletingHosting(null);
                }}
                className="bp-btn"
                style={{ fontSize: 14 }}
                disabled={deleteHostingMutation.isPending}
              >
                {t("dashboard.cancel")}
              </button>
              <button
                onClick={handleDeleteHosting}
                disabled={deleteHostingMutation.isPending}
                className="bp-btn bp-btn-accent font-bold"
                style={{ fontSize: 14 }}
              >
                {deleteHostingMutation.isPending ? "Deleting..." : "Delete"}
              </button>
            </div>
          </BlueprintCard>
        </div>
      )}

      {/* Delete AI Builder draft confirmation */}
      {showDeleteAiProjectConfirm && (
        <div className="fixed inset-0 bg-bp-ink/30 flex items-center justify-center p-4 z-50">
          <BlueprintCard
            className="p-6 max-w-md w-full"
            tone="accent"
            bg="bg-bp-paper"
            noSnapCorners
          >
            <span className="font-mono text-[10px] tracking-tape text-bp-accent border border-bp-accent px-1.5 py-0.5">
              ✕ DELETE
            </span>
            <h3 className="font-bold text-bp-ink text-xl tracking-tight mt-3">
              Delete draft project
            </h3>
            <p className="text-bp-ink text-sm mt-3">
              Are you sure you want to delete the unpublished draft{" "}
              <span className="font-mono font-bold text-bp-ink">
                {deletingAiProject?.subdomain}
                {DOMAIN_SUFFIX}
              </span>
              ? Its draft files and chat history will be removed and cannot be
              undone.
            </p>
            <div className="flex gap-3 justify-end mt-5">
              <button
                onClick={() => {
                  setShowDeleteAiProjectConfirm(false);
                  setDeletingAiProject(null);
                }}
                className="bp-btn"
                style={{ fontSize: 14 }}
                disabled={aiProjectDeletePending}
              >
                {t("dashboard.cancel")}
              </button>
              <button
                onClick={() => void handleDeleteAiProject()}
                disabled={aiProjectDeletePending}
                className="bp-btn bp-btn-accent font-bold"
                style={{ fontSize: 14 }}
              >
                {aiProjectDeletePending ? "Deleting..." : "Delete"}
              </button>
            </div>
          </BlueprintCard>
        </div>
      )}

      <Toast
        message={toast.message}
        type={toast.type}
        isVisible={toast.isVisible}
        onClose={hideToast}
      />

      <BugReportButton />
    </div>
  );
};

export default DashboardPage;
