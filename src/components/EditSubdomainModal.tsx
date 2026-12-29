import { useState, useEffect } from "react";
import NiceModal, { useModal } from "@ebay/nice-modal-react";
import { useTranslation } from "react-i18next";
import { UpdateSubdomainRequest, DNSRecord, Subdomain } from "@/types/api";
import { DOMAIN_SUFFIX } from "@/lib/constants";
import {
  validateDNSRecords,
  validateSubdomainName,
  isVendorSubdomain,
} from "@/lib/validation";
import {
  detectPlatform,
  hasCnameRecord,
  isVercelTarget,
} from "@/lib/platformDetection";
import PlatformGuidanceModal from "./PlatformGuidanceModal";
import { PSL_WARNINGS } from "@/lib/pslWarnings";
import PSLWarning from "./PSLWarning";

interface EditSubdomainModalProps {
  onSubmit: (data: UpdateSubdomainRequest) => Promise<void>;
  onNavigateToDocs?: (section?: string) => void;
  subdomain: Subdomain;
  isHosted?: boolean;
  isLoading: boolean;
  error: string | null;
}

const DNS_RECORD_TYPES = [
  {
    value: "A",
    label: "A Record",
    description: "IPv4 address",
    placeholder: "192.168.1.1",
  },
  {
    value: "AAAA",
    label: "AAAA Record",
    description: "IPv6 address",
    placeholder: "2001:db8::1",
  },
  {
    value: "CNAME",
    label: "CNAME Record",
    description: "Canonical name",
    placeholder: "example.com",
  },
  {
    value: "TXT",
    label: "TXT Record",
    description: "Text record",
    placeholder: "v=spf1 include:_spf.google.com ~all",
  },
] as const;

const EditSubdomainModal = NiceModal.create<EditSubdomainModalProps>(
  ({
    onSubmit,
    onNavigateToDocs,
    subdomain,
    isHosted = false,
    isLoading,
    error,
  }) => {
    const modal = useModal();
    const { t } = useTranslation();

    const [formData, setFormData] = useState({
      description: "",
    });

    const [records, setRecords] = useState<DNSRecord[]>([
      { type: "A", value: "" },
    ]);
    const [validationErrors, setValidationErrors] = useState<string[]>([]);
    const [subdomainNameError, setSubdomainNameError] = useState<string | null>(
      null,
    );
    const [vendorWarning, setVendorWarning] = useState<string | null>(null);
    const [isVendorMode, setIsVendorMode] = useState(false);

    // Initialize form data when subdomain changes
    useEffect(() => {
      if (subdomain) {
        setFormData({
          description: subdomain.description,
        });

        const isVendor = isVendorSubdomain(subdomain.subdomainName);
        setIsVendorMode(isVendor);

        // For vendor subdomains, ensure only TXT records
        if (isVendor) {
          const txtRecords = subdomain.record.filter((r) => r.type === "TXT");
          setRecords(
            txtRecords.length > 0
              ? [...txtRecords]
              : [{ type: "TXT", value: "" }],
          );
        } else {
          setRecords(
            subdomain.record.length > 0
              ? [...subdomain.record]
              : [{ type: "A", value: "" }],
          );
        }

        // Validate subdomain name (supports _{vendor}.{subdomain} format)
        const validation = validateSubdomainName(subdomain.subdomainName);
        if (!validation.isValid) {
          setSubdomainNameError(validation.error || "Invalid subdomain name");
        } else {
          setSubdomainNameError(null);
        }
      }
    }, [subdomain]);

    const addRecord = () => {
      // Vendor mode only allows TXT records
      const newRecordType = isVendorMode ? "TXT" : "A";
      setRecords([...records, { type: newRecordType, value: "" }]);
    };

    const removeRecord = (index: number) => {
      if (records.length > 1) {
        setRecords(records.filter((_, i) => i !== index));
      }
    };

    const updateRecord = (
      index: number,
      field: keyof DNSRecord,
      value: string,
    ) => {
      const updatedRecords = [...records];
      if (field === "type") {
        updatedRecords[index] = {
          ...updatedRecords[index],
          type: value as DNSRecord["type"],
        };
      } else {
        updatedRecords[index] = { ...updatedRecords[index], value };

        // Check for Vercel CNAME target and show setup guidance
        if (
          field === "value" &&
          updatedRecords[index].type === "CNAME" &&
          value.trim()
        ) {
          if (isVercelTarget(value)) {
            setVendorWarning(PSL_WARNINGS.VERCEL_SETUP);
          } else {
            setVendorWarning(null);
          }
        }
      }
      setRecords(updatedRecords);

      // Clear validation errors when user starts typing
      if (validationErrors.length > 0) {
        setValidationErrors([]);
      }
    };

    const handleSubmit = async (e: React.FormEvent) => {
      e.preventDefault();

      let validRecords: DNSRecord[];

      if (isHosted) {
        // DNS records are locked for hosted sites. Send the original
        // unmodified records and only update the description.
        validRecords = subdomain.record;
      } else {
        // Filter out empty records and trim values
        validRecords = records
          .filter((record) => {
            if (typeof record.value === "string") {
              return record.value.trim() !== "";
            }
            return Array.isArray(record.value) ? record.value.length > 0 : true;
          })
          .map((record) => ({
            ...record,
            value:
              typeof record.value === "string"
                ? record.value.trim()
                : record.value,
          }));

        if (validRecords.length === 0) {
          return; // Need at least one valid record
        }

        // Validate subdomain name with records (supports _{vendor}.{subdomain} format)
        const nameValidation = validateSubdomainName(
          subdomain.subdomainName,
          validRecords,
        );
        if (!nameValidation.isValid) {
          setSubdomainNameError(
            nameValidation.error || "Invalid subdomain name",
          );
          return;
        }

        // Client-side validation
        const validation = validateDNSRecords(validRecords);
        if (!validation.isValid) {
          setValidationErrors(validation.errors);
          return;
        }
      }

      const requestData: UpdateSubdomainRequest = {
        description: formData.description.trim(),
        record: validRecords,
      };

      try {
        await onSubmit(requestData);

        // Check for platform guidance after successful update
        if (!isHosted && hasCnameRecord(validRecords)) {
          const cnameRecord = validRecords.find(
            (record) => record.type === "CNAME",
          );
          if (cnameRecord && typeof cnameRecord.value === "string") {
            const guidance = detectPlatform(cnameRecord.value);
            if (guidance) {
              // Show platform guidance modal
              NiceModal.show(PlatformGuidanceModal, {
                guidance,
                subdomainName: subdomain.subdomainName,
                onViewDocs: onNavigateToDocs
                  ? () => onNavigateToDocs(guidance.docsSection)
                  : undefined,
              });
            }
          }
        }

        // Close modal on success
        setValidationErrors([]);
        modal.remove();
      } catch (err) {
        console.error(err);
      }
    };

    const isFormValid =
      !subdomainNameError &&
      (isHosted ||
        records.some((record) =>
          typeof record.value === "string"
            ? record.value.trim() !== ""
            : Array.isArray(record.value)
              ? record.value.length > 0
              : true,
        ));

    return (
      <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center p-4 z-50">
        <div className="bg-white p-6 max-w-lg w-full max-h-[90vh] overflow-y-auto">
          <div className="flex items-center justify-between mb-6">
            <h3 className="text-xl font-bold text-bp-ink">
              {t("editModal.title")}
            </h3>
            <button
              onClick={modal.remove}
              className="text-bp-inkFaint hover:text-bp-inkSoft transition-colors"
              disabled={isLoading}
            >
              <svg
                className="w-6 h-6"
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M6 18L18 6M6 6l12 12"
                />
              </svg>
            </button>
          </div>

          <form onSubmit={handleSubmit} className="space-y-5">
            {/* Subdomain Name (Read-only) */}
            <div>
              <label className="block text-sm font-semibold text-bp-ink mb-2">
                {t("editModal.subdomainName")}
              </label>
              <div className="relative">
                <input
                  type="text"
                  value={subdomain.subdomainName}
                  readOnly
                  className="w-full px-4 py-3 border border-bp-ink/60 bg-bp-paper text-bp-inkSoft cursor-not-allowed"
                />
                <span className="absolute right-3 top-1/2 -translate-y-1/2 text-bp-inkSoft text-sm">
                  {DOMAIN_SUFFIX}
                </span>
              </div>
              <p className="mt-1 text-xs text-bp-inkSoft">
                {t("editModal.cannotChange")}
              </p>
              {/* Subdomain Name Validation Error */}
              {subdomainNameError && (
                <div className="mt-2">
                  <div className="flex items-center text-bp-accent text-sm">
                    <svg
                      className="w-4 h-4 mr-1"
                      fill="currentColor"
                      viewBox="0 0 20 20"
                    >
                      <path
                        fillRule="evenodd"
                        d="M10 18a8 8 0 100-16 8 8 0 000 16zM8.707 7.293a1 1 0 00-1.414 1.414L8.586 10l-1.293 1.293a1 1 0 101.414 1.414L10 11.414l1.293 1.293a1 1 0 001.414-1.414L11.414 10l1.293-1.293a1 1 0 00-1.414-1.414L10 8.586 8.707 7.293z"
                        clipRule="evenodd"
                      />
                    </svg>
                    {subdomainNameError}
                  </div>
                </div>
              )}
            </div>

            {/* Description */}
            <div>
              <label className="block text-sm font-semibold text-bp-ink mb-2">
                {t("editModal.description")}
              </label>
              <textarea
                value={formData.description}
                onChange={(e) =>
                  setFormData((prev) => ({
                    ...prev,
                    description: e.target.value,
                  }))
                }
                placeholder={t("editModal.descriptionPlaceholder")}
                rows={3}
                className="w-full px-4 py-3 border border-bp-ink/60 focus:ring-2 focus:ring-blue-500 focus:border-transparent transition-all resize-none"
                disabled={isLoading}
              />
            </div>

            {/* DNS Records */}
            <div>
              <div className="flex items-center justify-between mb-3">
                <label
                  className={`block text-sm font-semibold ${
                    isHosted ? "text-bp-inkSoft" : "text-bp-ink"
                  }`}
                >
                  {t("editModal.dnsRecords")}
                </label>
                {!isHosted && (
                  <button
                    type="button"
                    onClick={addRecord}
                    className="text-bp-ink hover:text-bp-ink text-sm font-medium"
                    disabled={isLoading}
                  >
                    {t("editModal.addRecord")}
                  </button>
                )}
              </div>

              {/* Vendor mode info */}
              {isVendorMode && (
                <div className="mb-3 bg-white/60 border border-bp-ink/40 p-3">
                  <div className="flex items-start">
                    <svg
                      className="w-4 h-4 text-blue-500 mr-2 mt-0.5 flex-shrink-0"
                      fill="currentColor"
                      viewBox="0 0 20 20"
                    >
                      <path
                        fillRule="evenodd"
                        d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7-4a1 1 0 11-2 0 1 1 0 012 0zM9 9a1 1 0 000 2v3a1 1 0 001 1h1a1 1 0 100-2v-3a1 1 0 00-1-1H9z"
                        clipRule="evenodd"
                      />
                    </svg>
                    <div className="text-sm text-bp-ink">
                      <p className="font-medium">
                        {t("editModal.vendorTitle")}
                      </p>
                      <p className="mt-1 text-bp-ink">
                        {t("editModal.vendorDesc")}
                      </p>
                    </div>
                  </div>
                </div>
              )}

              <div className="space-y-3">
                {records.map((record, index) => (
                  <div key={index} className="flex gap-2 items-start">
                    <select
                      value={record.type}
                      onChange={(e) =>
                        updateRecord(index, "type", e.target.value)
                      }
                      className={`px-3 py-2 border border-bp-ink/60 text-sm ${
                        isHosted
                          ? "bg-bp-paper text-bp-inkSoft cursor-not-allowed"
                          : "focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                      }`}
                      disabled={isLoading || isVendorMode || isHosted}
                    >
                      {isVendorMode ? (
                        <option value="TXT">TXT Record</option>
                      ) : (
                        DNS_RECORD_TYPES.map((type) => (
                          <option key={type.value} value={type.value}>
                            {type.label}
                          </option>
                        ))
                      )}
                    </select>
                    <input
                      type="text"
                      value={
                        typeof record.value === "string" ? record.value : ""
                      }
                      onChange={(e) =>
                        updateRecord(index, "value", e.target.value)
                      }
                      placeholder={
                        DNS_RECORD_TYPES.find(
                          (type) => type.value === record.type,
                        )?.placeholder || "Enter value"
                      }
                      className={`flex-1 px-3 py-2 border border-bp-ink/60 text-sm ${
                        isHosted
                          ? "bg-bp-paper text-bp-inkSoft cursor-not-allowed"
                          : "focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                      }`}
                      disabled={isLoading || isHosted}
                    />
                    {records.length > 1 && (
                      <button
                        type="button"
                        onClick={() => removeRecord(index)}
                        className={`p-2 ${
                          isHosted
                            ? "text-bp-inkSoft cursor-not-allowed opacity-50"
                            : "text-bp-accent hover:text-bp-accent"
                        }`}
                        disabled={isLoading || isHosted}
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
                            d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"
                          />
                        </svg>
                      </button>
                    )}
                  </div>
                ))}
              </div>

              {isHosted && (
                <p className="mt-2 text-xs text-bp-inkSoft">
                  DNS records are locked while this subdomain is connected to a
                  Hosted Site. Deleting the hosted site removes the ENTIRE
                  subdomain — its DNS/vendor records and its GitHub record file
                  too, not just the hosted files — so those records stay locked
                  until you delete it. This cannot be undone.
                </p>
              )}
            </div>

            {/* Validation Errors */}
            {validationErrors.length > 0 && (
              <div className="bg-white/60 border border-bp-accent/60 p-3">
                <div className="flex items-start">
                  <svg
                    className="w-4 h-4 text-bp-accent mr-2 mt-0.5 flex-shrink-0"
                    fill="currentColor"
                    viewBox="0 0 20 20"
                  >
                    <path
                      fillRule="evenodd"
                      d="M8.257 3.099c.765-1.36 2.722-1.36 3.486 0l5.58 9.92c.75 1.334-.213 2.98-1.742 2.98H4.42c-1.53 0-2.493-1.646-1.743-2.98l5.58-9.92zM11 13a1 1 0 11-2 0 1 1 0 012 0zm-1-8a1 1 0 00-1 1v4a1 1 0 102 0V6a1 1 0 00-1-1z"
                      clipRule="evenodd"
                    />
                  </svg>
                  <div className="flex-1">
                    <h4 className="text-bp-ink text-sm font-medium mb-1">
                      {t("editModal.validationTitle")}
                    </h4>
                    <ul className="text-bp-accent text-sm space-y-1">
                      {validationErrors.map((error, index) => (
                        <li key={index} className="list-disc list-inside">
                          {error}
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>
              </div>
            )}

            {/* Vercel setup guidance (Vercel CNAME) */}
            {vendorWarning && <PSLWarning message={vendorWarning} />}

            {/* Error Display */}
            {error && (
              <div className="bg-white/60 border border-bp-accent/60 p-3">
                <div className="flex items-center">
                  <svg
                    className="w-4 h-4 text-bp-accent mr-2"
                    fill="none"
                    stroke="currentColor"
                    viewBox="0 0 24 24"
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeWidth={2}
                      d="M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z"
                    />
                  </svg>
                  <span className="text-bp-accent text-sm">{error}</span>
                </div>
              </div>
            )}

            {/* Submit Button */}
            <div className="flex gap-3 pt-4">
              <button
                type="button"
                onClick={modal.remove}
                className="flex-1 px-4 py-3 border border-bp-ink/60 text-bp-ink hover:bg-bp-paper transition-colors font-medium"
                disabled={isLoading}
              >
                {t("editModal.cancel")}
              </button>
              <button
                type="submit"
                disabled={!isFormValid || isLoading}
                className="flex-1 px-4 py-3 bg-blue-600 text-white hover:bg-blue-700 disabled:bg-gray-300 disabled:cursor-not-allowed transition-colors font-medium"
              >
                {isLoading ? (
                  <div className="flex items-center justify-center">
                    <div className="w-4 h-4 border-2 border-white border-t-transparent animate-spin mr-2"></div>
                    {t("editModal.updating")}
                  </div>
                ) : (
                  t("editModal.update")
                )}
              </button>
            </div>
          </form>
        </div>
      </div>
    );
  },
);

export default EditSubdomainModal;
