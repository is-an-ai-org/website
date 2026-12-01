export const PSL_WARNINGS = {
  VERCEL_SETUP:
    "Vercel works with is-an.ai, but a *.vercel.app CNAME alone will not serve your site. Add the domain in your Vercel project, point this record at the DNS target Vercel shows (e.g. xxxx.vercel-dns-017.com), and if Vercel asks you to verify ownership, register its vc-domain-verify value as a TXT record on _vercel.{your-subdomain}.",
  VERCEL_TITLE: "Vercel setup",
  ADDITIONAL_SETUP_REQUIRED: "Additional setup required",
  GOT_IT: "Got it",
  VIEW_DETAILED_GUIDE: "View detailed guide",
} as const;

export const PSL_GUIDANCE_MESSAGES = {
  VERCEL_SETUP:
    "Vercel then shows a DNS target and may ask you to verify ownership. Update this subdomain's CNAME to the target Vercel shows (not *.vercel.app), and register the vc-domain-verify value as a TXT record on _vercel.{your-subdomain}.",
  VERCEL_STEPS: [
    "Open your Vercel project → Settings → Domains → Add",
  ],
} as const;
