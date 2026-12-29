import { useCallback, useMemo, useState } from "react";
import NiceModal, { useModal } from "@ebay/nice-modal-react";
import { useQueryClient } from "@tanstack/react-query";
import {
  useMySubdomainLimit,
  useMySubdomains,
  useSubdomainAvailability,
} from "@/hooks/api/useSubdomains";
import { hostingKeys, useMyHostings } from "@/hooks/api/useHosting";
import {
  aiProjectKeys,
  useMyAiProjects,
} from "@/hooks/api/useAiProjects";
import * as aiApi from "@/lib/aiApi";
import {
  AI_DAILY_MSG_LIMIT,
  DEFAULT_SUBDOMAIN_LIMIT,
  DOMAIN_SUFFIX,
  HOSTING_CNAME_TARGET,
} from "@/lib/constants";
import { getErrorMessage } from "@/lib/validation";
import type { CreateSubdomainRequest, DNSRecord, Subdomain } from "@/types/api";
import { BlueprintCard } from "./blueprint";

interface AIBuilderModalProps {
  registrarAtCapacity: boolean;
  onCreateSubdomain: (data: CreateSubdomainRequest) => Promise<void>;
  onOpenBuilder: (
    subdomainName: string,
    options?: { newlyCreated?: boolean },
  ) => void;
}

function normalizeSiteName(name: string): string {
  return name.trim().toLowerCase();
}

function getSiteNameError(name: string): string | null {
  if (!name) return "Enter a subdomain name";
  if (name.startsWith("_")) {
    return "Vendor verification subdomains cannot be used as AI Builder sites";
  }
  if (name.length > 63) return "Subdomain must be 63 characters or fewer";
  if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(name)) {
    return "Use only letters, numbers, and hyphens (no leading or trailing hyphen)";
  }
  return null;
}

function recordPointsAtHostingTarget(record: DNSRecord): boolean {
  if (record.type !== "CNAME") return false;
  const target = HOSTING_CNAME_TARGET.toLowerCase();
  const values: unknown[] = Array.isArray(record.value)
    ? record.value
    : [record.value];
  return values.some(
    (value) =>
      typeof value === "string" &&
      value.trim().replace(/\.$/, "").toLowerCase().includes(target),
  );
}

/** Only subdomains already pointed at the static hosting target are safe to publish. */
function hasHostingCname(subdomain: Subdomain): boolean {
  return (
    Array.isArray(subdomain.record) &&
    subdomain.record.some(recordPointsAtHostingTarget)
  );
}

function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message) return error.message;
  return fallback;
}

const AIBuilderModal = NiceModal.create<AIBuilderModalProps>(
  ({ registrarAtCapacity, onCreateSubdomain, onOpenBuilder }) => {
    const modal = useModal();
    const queryClient = useQueryClient();

    const [name, setName] = useState("");
    const [checkingName, setCheckingName] = useState("");
    const [nameError, setNameError] = useState<string | null>(null);
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [createError, setCreateError] = useState<string | null>(null);

    const { data: subdomains = [], isLoading: subdomainsLoading } =
      useMySubdomains();
    const { data: subdomainQuota } = useMySubdomainLimit();
    const { data: hostings = [], isLoading: hostingsLoading } = useMyHostings();
    const { data: aiProjectsData, isLoading: aiProjectsLoading } =
      useMyAiProjects();

    const {
      data: availabilityResult,
      isLoading: isCheckingAvailability,
      error: availabilityError,
    } = useSubdomainAvailability(checkingName);

    const subdomainLimit = subdomainQuota?.limit ?? DEFAULT_SUBDOMAIN_LIMIT;
    const subdomainCount = useMemo(
      () =>
        subdomains.filter(
          ({ subdomainName }) => !subdomainName.startsWith("_"),
        ).length,
      [subdomains],
    );
    const hasReachedLimit = subdomainCount >= subdomainLimit;

    const aiProjects = useMemo(
      () => aiProjectsData?.projects ?? [],
      [aiProjectsData],
    );
    const aiProjectLimit = aiProjectsData?.limit ?? DEFAULT_SUBDOMAIN_LIMIT;
    const hasReachedAiLimit =
      aiProjectsData !== undefined && aiProjects.length >= aiProjectLimit;

    const hostedNames = useMemo(
      () => new Set(hostings.map((hosting) => hosting.subdomain.toLowerCase())),
      [hostings],
    );

    const { siteSubdomains, hiddenSiteCount } = useMemo(() => {
      const owned = subdomains.filter(
        (subdomain) => !subdomain.subdomainName.startsWith("_"),
      );
      const connected = owned
        .filter(hasHostingCname)
        .sort((a, b) =>
          a.subdomainName
            .toLowerCase()
            .localeCompare(b.subdomainName.toLowerCase()),
        );
      return {
        siteSubdomains: connected,
        hiddenSiteCount: owned.length - connected.length,
      };
    }, [subdomains]);

    const trimmedName = normalizeSiteName(name);
    const hasCheckedAvailability =
      checkingName.length > 0 && checkingName === trimmedName;

    const handleOpen = (subdomainName: string) => {
      modal.remove();
      onOpenBuilder(subdomainName.toLowerCase());
    };

    const handleNameChange = useCallback((value: string) => {
      setName(value.toLowerCase());
      setNameError(null);
      setCreateError(null);
    }, []);

    const handleCheckAvailability = useCallback(() => {
      const normalized = normalizeSiteName(name);
      const validationError = getSiteNameError(normalized);
      if (validationError) {
        setNameError(validationError);
        return;
      }
      setNameError(null);
      setCreateError(null);
      setCheckingName(normalized);
    }, [name]);

    const handleCreate = async () => {
      if (
        isSubmitting ||
        hasReachedLimit ||
        hasReachedAiLimit ||
        registrarAtCapacity
      ) {
        return;
      }
      const normalized = normalizeSiteName(name);
      const validationError = getSiteNameError(normalized);
      if (validationError) {
        setNameError(validationError);
        return;
      }
      if (!hasCheckedAvailability || availabilityResult?.available !== true) {
        return;
      }

      setIsSubmitting(true);
      setCreateError(null);

      // Check the AI worker's project limit fresh before creating a subdomain:
      // an AI Builder site cannot be opened if the user already hit the cap.
      let projectList: Awaited<ReturnType<typeof aiApi.listProjects>>;
      try {
        projectList = await aiApi.listProjects();
      } catch (error) {
        setCreateError(
          `Couldn't verify your AI Builder project limit: ${errorMessage(
            error,
            "unknown error",
          )}`,
        );
        setIsSubmitting(false);
        return;
      }
      queryClient.setQueryData(aiProjectKeys.all, projectList);
      if (projectList.projects.length >= projectList.limit) {
        setCreateError(
          `AI Builder limit reached (${projectList.projects.length}/${projectList.limit}). Delete an AI project before creating a new site.`,
        );
        setIsSubmitting(false);
        return;
      }

      try {
        await onCreateSubdomain({
          subdomainName: normalized,
          description: "AI Builder static site",
          record: [{ type: "CNAME", value: HOSTING_CNAME_TARGET }],
        });
        void queryClient.invalidateQueries({ queryKey: hostingKeys.my() });
        void queryClient.invalidateQueries({ queryKey: aiProjectKeys.all });
        setIsSubmitting(false);
        modal.remove();
        onOpenBuilder(normalized, { newlyCreated: true });
      } catch (error) {
        setCreateError(getErrorMessage(error));
        setIsSubmitting(false);
      }
    };

    const canCreate =
      !hasReachedLimit &&
      !hasReachedAiLimit &&
      !aiProjectsLoading &&
      !registrarAtCapacity &&
      hasCheckedAvailability &&
      !isCheckingAvailability &&
      availabilityResult?.available === true &&
      !isSubmitting;

    return (
      <div className="fixed inset-0 bg-bp-ink/30 flex items-center justify-center p-4 z-50">
        <BlueprintCard
          className="p-6 max-w-lg w-full max-h-[90vh] overflow-y-auto"
          tone="ink"
          bg="bg-bp-paper"
          noSnapCorners
        >
          <div className="flex items-start justify-between gap-4">
            <div>
              <span className="font-mono text-[10px] tracking-tape text-bp-inkSoft">
                AI BUILDER · {subdomainCount}/{subdomainLimit} SITES
              </span>
              <h3 className="font-script font-bold text-bp-ink text-3xl leading-none mt-1">
                Create with AI
              </h3>
              <p className="text-bp-inkSoft text-sm mt-2">
                Pick an existing site or create a new subdomain to open in the
                AI Builder.
              </p>
            </div>
            <button
              type="button"
              onClick={modal.remove}
              aria-label="Close"
              className="font-mono text-xs text-bp-inkSoft hover:text-bp-accent leading-none p-1"
            >
              ✕ CLOSE
            </button>
          </div>

          <div className="mt-5">
            <span className="font-mono text-[10px] tracking-tape text-bp-inkSoft">
              YOUR SITES
            </span>
            {subdomainsLoading || hostingsLoading ? (
              <p className="mt-2 text-bp-inkSoft text-sm border border-dashed border-bp-ink/50 p-3 bg-white/50">
                Loading your sites...
              </p>
            ) : siteSubdomains.length === 0 ? (
              <p className="mt-2 text-bp-inkSoft text-sm border border-dashed border-bp-ink/50 p-3 bg-white/50">
                No sites connected to static hosting yet. Create your first AI
                Builder site below.
              </p>
            ) : (
              <div className="mt-2 space-y-2 max-h-52 overflow-y-auto pr-1">
                {siteSubdomains.map((subdomain) => {
                  const displayName = subdomain.subdomainName.toLowerCase();
                  const isPublished = hostedNames.has(displayName);
                  return (
                    <button
                      key={subdomain.subdomainId}
                      type="button"
                      onClick={() => handleOpen(displayName)}
                      disabled={isSubmitting}
                      className="w-full flex items-center justify-between gap-3 text-left border border-dashed border-bp-ink/60 p-3 bg-white/50 hover:bg-white hover:border-bp-ink transition-colors disabled:opacity-50"
                    >
                      <span className="min-w-0 truncate font-bold text-bp-ink">
                        {displayName}
                        <span className="text-bp-inkSoft font-normal">
                          {DOMAIN_SUFFIX}
                        </span>
                      </span>
                      <span className="flex flex-shrink-0 items-center gap-2">
                        {isPublished && (
                          <span className="font-mono text-[9px] tracking-[0.05em] border border-bp-accent2 text-bp-accent2 bg-[#2f8c4d]/10 px-1.5 py-0.5">
                            ● PUBLISHED
                          </span>
                        )}
                        <span className="font-mono text-[10px] tracking-[0.05em] text-bp-accent whitespace-nowrap">
                          OPEN IN BUILDER →
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
            {!subdomainsLoading &&
              !hostingsLoading &&
              hiddenSiteCount > 0 && (
                <p className="mt-2 font-mono text-[10px] leading-relaxed text-bp-inkSoft">
                  {hiddenSiteCount} other subdomain
                  {hiddenSiteCount === 1 ? "" : "s"} not listed — their CNAME
                  doesn't point at{" "}
                  <span className="break-all">{HOSTING_CNAME_TARGET}</span> yet,
                  so they can't be published from AI Builder until you update
                  the DNS record.
                </p>
              )}
          </div>

          <div className="mt-5 pt-4 border-t border-dashed border-bp-ink/40">
            <span className="font-mono text-[10px] tracking-tape text-bp-inkSoft">
              CREATE A NEW SITE
            </span>

            {hasReachedLimit ? (
              <div className="mt-2 border-2 border-bp-accent bg-bp-paper px-3 py-2">
                <span className="font-mono text-[10px] tracking-tape text-bp-accent border border-bp-accent px-1.5 py-0.5 mr-2">
                  ⚠ LIMIT
                </span>
                <span className="text-bp-ink text-sm">
                  Site limit reached ({subdomainCount}/{subdomainLimit}). Delete
                  a site to create a new one.
                </span>
              </div>
            ) : hasReachedAiLimit ? (
              <div className="mt-2 border-2 border-bp-accent bg-bp-paper px-3 py-2">
                <span className="font-mono text-[10px] tracking-tape text-bp-accent border border-bp-accent px-1.5 py-0.5 mr-2">
                  ⚠ LIMIT
                </span>
                <span className="text-bp-ink text-sm">
                  AI Builder limit reached ({aiProjects.length}/{aiProjectLimit}
                  ). Delete an AI project to create a new one.
                </span>
              </div>
            ) : registrarAtCapacity ? (
              <div className="mt-2 border-2 border-bp-accent bg-bp-paper px-3 py-2">
                <span className="font-mono text-[10px] tracking-tape text-bp-accent border border-bp-accent px-1.5 py-0.5 mr-2">
                  ⚠ NOTE
                </span>
                <span className="text-bp-ink text-sm">
                  New subdomain registration is temporarily unavailable.
                </span>
              </div>
            ) : (
              <>
                <div className="flex flex-col sm:flex-row gap-2 mt-2">
                  <div className="relative flex-1">
                    <input
                      type="text"
                      value={name}
                      onChange={(e) => handleNameChange(e.target.value)}
                      placeholder="my-site"
                      disabled={isSubmitting}
                      className="w-full pl-3 pr-24 py-2.5 border border-dashed border-bp-ink/60 bg-white/60 text-bp-ink text-sm focus:outline-none focus:border-bp-ink focus:border-solid"
                    />
                    <span className="absolute right-3 top-1/2 -translate-y-1/2 font-mono text-[10px] text-bp-inkSoft">
                      {DOMAIN_SUFFIX}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={handleCheckAvailability}
                    disabled={
                      !trimmedName || isCheckingAvailability || isSubmitting
                    }
                    className="bp-btn font-bold flex-shrink-0"
                    style={{ fontSize: 13, padding: "8px 14px" }}
                  >
                    {isCheckingAvailability ? "Checking..." : "Check"}
                  </button>
                </div>

                {nameError && (
                  <p className="mt-2 font-mono text-[11px] text-bp-accent">
                    ✕ {nameError}
                  </p>
                )}

                {hasCheckedAvailability && !nameError && (
                  <div className="mt-2 font-mono text-[11px]">
                    {isCheckingAvailability ? (
                      <span className="text-bp-inkSoft">
                        Checking availability...
                      </span>
                    ) : availabilityError || !availabilityResult ? (
                      <span className="text-bp-accent">
                        ✕ Unable to check availability
                      </span>
                    ) : availabilityResult.available ? (
                      <span className="text-bp-accent2">
                        ✓ {trimmedName}
                        {DOMAIN_SUFFIX} is available
                      </span>
                    ) : (
                      <span className="text-bp-accent">
                        ✕ {availabilityResult.error || "Not available"}
                      </span>
                    )}
                  </div>
                )}

                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mt-3">
                  <p className="text-bp-inkSoft text-xs">
                    Static hosting site · {AI_DAILY_MSG_LIMIT} msgs/day
                  </p>
                  <button
                    type="button"
                    onClick={handleCreate}
                    disabled={!canCreate || isSubmitting}
                    className="bp-btn bp-btn-accent font-bold flex-shrink-0"
                    style={{ fontSize: 13, padding: "8px 14px" }}
                  >
                    {isSubmitting ? "Creating..." : "Create & Open Builder →"}
                  </button>
                </div>

                {createError && (
                  <p className="mt-2 font-mono text-[11px] text-bp-accent">
                    ✕ {createError}
                  </p>
                )}
              </>
            )}
          </div>
        </BlueprintCard>
      </div>
    );
  },
);

export default AIBuilderModal;
