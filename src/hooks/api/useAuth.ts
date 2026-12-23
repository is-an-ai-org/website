import { useState, useEffect, useCallback } from "react";
import { useLocation } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { User, ApiError } from "@/types/api";
import apiClient from "@/lib/api";
import {
  API_BASE_URL,
  API_ENDPOINTS,
  AUTH_TOKEN_KEY,
  ROUTES,
  HTTP_STATUS,
} from "@/lib/constants";

interface UseAuthReturn {
  user: User | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  error: string | null;
  login: () => void;
  logout: () => void;
  clearError: () => void;
}

// The nonce of the login this tab started. The callback only accepts a token
// that comes back with it, so a link carrying someone else's token is refused.
const OAUTH_NONCE_KEY = "oauth_nonce";

const readStoredNonce = (): string | null => {
  try {
    return sessionStorage.getItem(OAUTH_NONCE_KEY);
  } catch {
    return null;
  }
};

const clearStoredNonce = (): void => {
  try {
    sessionStorage.removeItem(OAUTH_NONCE_KEY);
  } catch {
    // Storage unavailable: nothing to clear.
  }
};

const createNonce = (): string => {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
};

type OAuthCallbackResult = { user: User } | { error: string };

// Several components call useAuth at once, but the nonce can be spent only
// once, so each callback fragment is processed once and the result shared.
const oauthCallbackResults = new Map<string, OAuthCallbackResult>();

const consumeOAuthCallback = (hash: string): OAuthCallbackResult => {
  const cached = oauthCallbackResults.get(hash);
  if (cached) return cached;

  // The API puts the token in the fragment so it never reaches a server log
  // or a Referer header.
  const params = new URLSearchParams(hash.replace(/^#/, ""));
  const token = params.get("token");
  const encodedUser = params.get("user");
  const nonce = params.get("nonce");
  const expectedNonce = readStoredNonce();
  clearStoredNonce();
  window.history.replaceState({}, document.title, window.location.pathname);

  let result: OAuthCallbackResult;
  if (!token || !encodedUser) {
    result = { error: "Invalid OAuth callback - missing token or user data" };
  } else if (!nonce || !expectedNonce || nonce !== expectedNonce) {
    result = {
      error: "This sign-in link was not started from this browser. Please sign in again.",
    };
  } else {
    try {
      const user = JSON.parse(encodedUser) as User;
      localStorage.setItem(AUTH_TOKEN_KEY, token);
      result = { user };
    } catch (err) {
      result = { error: `Failed to process OAuth callback: ${err}` };
    }
  }

  oauthCallbackResults.set(hash, result);
  return result;
};

// Auth query key
const authKeys = {
  user: ["auth", "user"] as const,
};

export const useAuth = (): UseAuthReturn => {
  const [error, setError] = useState<string | null>(null);
  const location = useLocation();
  const queryClient = useQueryClient();

  // Use React Query for user data
  const {
    data: user,
    isLoading: isQueryLoading,
    error: queryError,
  } = useQuery({
    queryKey: authKeys.user,
    queryFn: async () => {
      if (!apiClient.isAuthenticated()) {
        return null;
      }

      try {
        // Verify auth by making an API call
        await apiClient.getMySubdomains();
        return { id: "current", name: "Authenticated User" } as User;
      } catch (error) {
        const apiError = error as unknown as ApiError;
        if (apiError.code === HTTP_STATUS.UNAUTHORIZED) {
          apiClient.logout();
          throw new Error("Authentication expired");
        }
        throw error;
      }
    },
    enabled: location.pathname !== "/auth/callback",
    retry: false,
    staleTime: 5 * 60 * 1000, // 5 minutes
  });

  const [isCallbackLoading, setIsCallbackLoading] = useState(false);

  const clearError = useCallback(() => {
    setError(null);
  }, []);

  const logout = useCallback(() => {
    apiClient.logout();
    queryClient.setQueryData(authKeys.user, null);
    queryClient.clear(); // Clear all cached data on logout
    setError(null);
  }, [queryClient]);

  const login = useCallback(() => {
    const nonce = createNonce();
    try {
      sessionStorage.setItem(OAUTH_NONCE_KEY, nonce);
    } catch {
      setError("Login needs session storage. Allow site data and try again.");
      return;
    }
    window.location.href = `${API_BASE_URL}${API_ENDPOINTS.GITHUB_AUTH}?nonce=${nonce}`;
  }, []);

  const handleOAuthCallback = useCallback(() => {
    if (new URLSearchParams(location.search).get("error")) {
      // Shown by the error effect below.
      return;
    }

    const result = consumeOAuthCallback(location.hash);
    if ("error" in result) {
      setError(result.error);
      setIsCallbackLoading(false);
      return;
    }

    queryClient.setQueryData(authKeys.user, result.user);
    window.history.replaceState({}, document.title, ROUTES.DASHBOARD);
    setIsCallbackLoading(false);
  }, [location.hash, location.search, queryClient]);

  useEffect(() => {
    if (location.pathname === "/auth/callback") {
      setIsCallbackLoading(true);
      handleOAuthCallback();
      return;
    }
  }, [location.pathname, handleOAuthCallback]);

  useEffect(() => {
    const urlParams = new URLSearchParams(location.search);
    const error = urlParams.get("error");

    if (error && location.pathname === "/auth/callback") {
      setError(`OAuth error: ${error}`);
      setIsCallbackLoading(false);
    }
  }, [location.search, location.pathname]);

  // Handle query errors
  useEffect(() => {
    if (queryError) {
      setError(queryError.message);
    }
  }, [queryError]);

  const isLoading = isQueryLoading || isCallbackLoading;

  return {
    user: user || null,
    isAuthenticated: !!user,
    isLoading,
    error,
    login,
    logout,
    clearError,
  };
};
