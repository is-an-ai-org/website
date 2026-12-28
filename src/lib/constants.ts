// API Configuration
export const API_BASE_URL =
  import.meta.env.VITE_API_URL ||
  (import.meta.env.DEV ? "/api" : "https://api.is-an.ai");

// GitHub Configuration
export const GITHUB_REPOSITORY_URL = "https://github.com/is-an-ai-org";

export const DISCORD_INVITE_URL = "https://discord.gg/gK769bxq3x";

// Domain Configuration
export const DOMAIN_SUFFIX = ".is-an.ai";
export const BASE_DOMAIN = "is-an.ai";
export const DEFAULT_SUBDOMAIN_LIMIT = 5;
// Hosting target for static sites created by the AI builder
export const HOSTING_CNAME_TARGET = "is-an-ai-hosting.doridori.workers.dev";
// Global service state
export const REGISTRAR_AT_CAPACITY: boolean = false; // Toggle to disable new registrations globally

// AI Builder Configuration
export const AI_WORKER_URL =
  import.meta.env.VITE_AI_WORKER_URL ||
  "https://is-an-ai-builder-worker.doridori.workers.dev";
export const AI_DAILY_MSG_LIMIT = 50;

// Local Storage Keys
export const AUTH_TOKEN_KEY = "auth_token";

// API Endpoints
export const API_ENDPOINTS = {
  // Auth
  DEV_LOGIN: "/v1/dev/login",
  GITHUB_AUTH: "/v1/user/auth/github",

  // Domain
  DOMAINS: "/v3/domain",
  MY_DOMAINS: "/v3/domain/my",
  MY_DOMAIN_LIMIT: "/v3/domain/my/limit",
  DOMAIN_BY_ID: (id: string) => `/v3/domain/id/${id}`,
  DOMAIN_BY_NAME: (name: string) => `/v3/domain/name/${name}`,
  UPDATE_DOMAIN: (name: string) => `/v3/domain/${name}`,
  DELETE_DOMAIN: (name: string) => `/v3/domain/${name}`,
  CREATE_DOMAIN: "/v3/domain",
  DOMAIN_AVAILABILITY_V2: (name: string) => `/v2/domain/available/${name}`,

  // Hosting
  HOSTING: "/v3/hosting",
  MY_HOSTINGS: "/v3/hosting/my",
  HOSTING_BY_NAME: (name: string) => `/v3/hosting/${name}`,
  HOSTING_PREPARE: (name: string) => `/v3/hosting/${name}/prepare`,
  HOSTING_CONFIRM: (name: string) => `/v3/hosting/${name}/confirm`,
} as const;

// Toast Configuration
export const TOAST_DURATION = 3000; // milliseconds

// Development Configuration
export const DEV_PORT = 3000;

// Route Paths
export const ROUTES = {
  HOME: "/",
  DASHBOARD: "/dashboard",
  DOCS: "/docs",
  EXAMPLES: "/examples",
  AUTH_CALLBACK: "/auth/callback",
  AI_BUILDER: "/builder",
} as const;

// HTTP Status Codes
export const HTTP_STATUS = {
  UNAUTHORIZED: 401,
  NOT_FOUND: 404,
} as const;
