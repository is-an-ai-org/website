import { useCallback, useMemo, useState } from "react";
import NiceModal, { useModal } from "@ebay/nice-modal-react";
import { useQueryClient } from "@tanstack/react-query";
import { useSubdomainAvailability } from "@/hooks/api/useSubdomains";
import { hostingKeys } from "@/hooks/api/useHosting";
import {
  AI_DAILY_MSG_LIMIT,
  DOMAIN_SUFFIX,
  HOSTING_CNAME_TARGET,
} from "@/lib/constants";
import { getErrorMessage } from "@/lib/validation";
import { CreateSubdomainRequest, Subdomain } from "@/types/api";
import { BlueprintCard } from "./blueprint";

interface AIBuilderModalProps {
  subdomains: Subdomain[];
  subdomainCount: number;
  subdomainLimit: number;
  registrarAtCapacity: boolean;
  onCreateSubdomain: (data: CreateSubdomainRequest) => Promise<void>;
  onOpenBuilder: (subdomainName: string) => void;
}

function getSiteNameError(name: string): string | null {
  if (!name) return "Enter a subdomain name";
  if (name.startsWith("_")) {
    return "Vendor verification subdomains cannot be used as AI Builder sites";
  }
  if (name.length > 63) return "Subdomain must be 63 characters or fewer";
  if (!/^[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?$/.test(name)) {
    return "Use only letters, numbers, and hyphens (no leading or trailing hyphen)";
  }
  return null;
}

const AIBuilderModal = NiceModal.create<AIBuilderModalProps>(
  ({
    subdomains,
    subdomainCount,
    subdomainLimit,
    registrarAtCapacity,
    onCreateSubdomain,
    onOpenBuilder,
  }) => {
    const modal = useModal();
    const queryClient = useQueryClient();

    const [name, setName] = useState("");
    const [checkingName, setCheckingName] = useState("");
    const [nameError, setNameError] = useState<string | null>(null);
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [createError, setCreateError] = useState<string | null>(null);

    const {
      data: availabilityResult,
      isLoading: isCheckingAvailability,
      error: availabilityError,
    } = useSubdomainAvailability(checkingName);

    const hasReachedLimit = subdomainCount >= subdomainLimit;

    const siteSubdomains = useMemo(
      () =>
        subdomains
          .filter(({ subdomainName }) => !subdomainName.startsWith("_"))
          .sort((a, b) => a.subdomainName.localeCompare(b.subdomainName)),
      [subdomains],
    );

    const trimmedName = name.trim();
    const hasCheckedAvailability =
      checkingName.length > 0 && checkingName === trimmedName;

    const handleOpen = (subdomainName: string) => {
      modal.remove();
      onOpenBuilder(subdomainName);
    };

    const handleNameChange = useCallback((value: string) => {
      setName(value);
      setNameError(null);
      setCreateError(null);
    }, []);

    const handleCheckAvailability = useCallback(() => {
      const trimmed = name.trim();
      const validationError = getSiteNameError(trimmed);
      if (validationError) {
        setNameError(validationError);
        return;
      }
      setNameError(null);
      setCreateError(null);
      setCheckingName(trimmed);
    }, [name]);

    const handleCreate = async () => {
      if (isSubmitting || hasReachedLimit || registrarAtCapacity) return;
      const trimmed = name.trim();
      const validationError = getSiteNameError(trimmed);
      if (validationError) {
        setNameError(validationError);
        return;
      }
      if (!hasCheckedAvailability || availabilityResult?.available !== true) {
        return;
      }

      setIsSubmitting(true);
      setCreateError(null);
      try {
        await onCreateSubdomain({
          subdomainName: trimmed,
          description: "AI Builder static site",
          record: [{ type: "CNAME", value: HOSTING_CNAME_TARGET }],
        });
        void queryClient.invalidateQueries({ queryKey: hostingKeys.my() });
        modal.remove();
        onOpenBuilder(trimmed);
      } catch (error) {
        setCreateError(getErrorMessage(error));
        setIsSubmitting(false);
      }
    };

    const canCreate =
      !hasReachedLimit &&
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
            {siteSubdomains.length === 0 ? (
              <p className="mt-2 text-bp-inkSoft text-sm border border-dashed border-bp-ink/50 p-3 bg-white/50">
                No sites yet. Create your first AI Builder site below.
              </p>
            ) : (
              <div className="mt-2 space-y-2 max-h-52 overflow-y-auto pr-1">
                {siteSubdomains.map((subdomain) => (
                  <button
                    key={subdomain.subdomainId}
                    type="button"
                    onClick={() => handleOpen(subdomain.subdomainName)}
                    disabled={isSubmitting}
                    className="w-full flex items-center justify-between gap-3 text-left border border-dashed border-bp-ink/60 p-3 bg-white/50 hover:bg-white hover:border-bp-ink transition-colors disabled:opacity-50"
                  >
                    <span className="font-bold text-bp-ink truncate">
                      {subdomain.subdomainName}
                      <span className="text-bp-inkSoft font-normal">
                        {DOMAIN_SUFFIX}
                      </span>
                    </span>
                    <span className="font-mono text-[10px] tracking-[0.05em] text-bp-accent whitespace-nowrap">
                      OPEN IN BUILDER →
                    </span>
                  </button>
                ))}
              </div>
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
