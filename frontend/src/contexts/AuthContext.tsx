"use client";

import {
  createContext,
  useContext,
  useEffect,
  useState,
  useCallback,
  useMemo,
  useRef,
  useSyncExternalStore,
} from "react";
import { api, getApiErrorMessage } from "@/lib/api";
import { safeSetItem, safeRemoveItem } from "@/lib/utils";
import {
  setAccessToken,
  getAccessToken,
  clearAccessToken,
  clearSessionState,
  USER_DISPLAY_CACHE_KEY,
} from "@/lib/session";
import {
  beginSessionLogout,
  blocksSessionRestore,
  confirmSessionLogout,
  isLogoutPending,
  markExplicitSignIn,
  readSessionIntent,
  runSessionRequest,
  subscribeToPeerSessionIntent,
  subscribeToSessionIntent,
} from "@/lib/session-intent";
import { useRouter } from "next/navigation";
import { OrganizationSelectModal } from "@/components/auth/OrganizationSelectModal";
import { useToast } from "@/contexts/ToastContext";
import { useQueryClient } from "@tanstack/react-query";
import type { AppRole } from "@/lib/auth";

export interface User {
  id: string;
  email: string;
  name: string;
  role: AppRole;
  active: boolean;
  isSuperAdmin?: boolean;
  organizationId?: string | null;
  organization?: Organization | null;
}

export interface Organization {
  id: string;
  plan: "BASIC" | "PRO";
  status: "TRIAL" | "ACTIVE" | "PAST_DUE" | "SUSPENDED";
  trialEndsAt: string | null;
  billingStatus: "PENDING" | "PAID" | "OVERDUE";
}

interface PendingOrganizationSelection {
  preAuthToken: string;
  organizations: Array<{ id: string; name: string; role: string; plan: string }>;
}

/**
 * Auth responses keep returning tokens in the JSON body (dual-mode backend)
 * while also setting httpOnly cookies. Only the access token is consumed and
 * it is stored in memory only — the refresh token is never kept client-side.
 */
interface AuthTokenResponse {
  accessToken?: string;
  /** Legacy alias still accepted by some endpoints. */
  token?: string;
  refreshToken?: string;
  user?: User;
}

function extractAccessToken(payload: {
  accessToken?: string;
  token?: string;
}): string | null {
  const token = payload.accessToken ?? payload.token ?? null;
  return token && token.trim() ? token : null;
}

interface AuthContextType {
  user: User | null;
  organization: Organization | null;
  loading: boolean;
  login: (email: string, password: string) => Promise<void>;
  logout: () => void;
  logoutPending: boolean;
  logoutInProgress: boolean;
  retryLogout: () => void;
  switchOrganization: (organizationId: string) => Promise<void>;
  isAuthenticated: boolean;
  needsOrganizationSelection: boolean;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [pendingSelection, setPendingSelection] =
    useState<PendingOrganizationSelection | null>(null);
  const router = useRouter();
  const queryClient = useQueryClient();
  const { error: showError } = useToast();
  const sessionIntent = useSyncExternalStore(subscribeToSessionIntent, readSessionIntent, () => null);
  const [logoutInProgress, setLogoutInProgress] = useState(false);
  const logoutRequest = useRef<string | null>(null);

  const leaveLocally = useCallback(() => {
    clearSessionState();
    queryClient.clear();
    setUser(null);
    setPendingSelection(null);
  }, [queryClient]);

  useEffect(() => subscribeToPeerSessionIntent(() => {
    if (!blocksSessionRestore(readSessionIntent())) return;
    const wasSignedIn = getAccessToken() !== null;
    leaveLocally();
    if (wasSignedIn) router.push("/login");
  }), [leaveLocally, router]);

  useEffect(() => {
    const intent = readSessionIntent();
    let cancelled = false;
    const isCurrent = () => !cancelled && readSessionIntent() === intent;
    const restoreSession = async () => {
      // Scrub tokens left by versions that persisted them.
      safeRemoveItem("token");
      safeRemoveItem("refreshToken");
      try {
        if (blocksSessionRestore(intent)) {
          clearSessionState();
          return;
        }
        const response = await runSessionRequest(async () => isCurrent()
          ? api.post<AuthTokenResponse>("/auth/refresh", {})
          : null);
        if (!response || !isCurrent()) return;
        const accessToken = extractAccessToken(response.data);
        if (!accessToken) throw new Error("No access token in refresh response");
        setAccessToken(accessToken);

        const profileResponse = await api.get<User>("/auth/profile");
        if (!isCurrent()) return;
        setUser(profileResponse.data);
        safeSetItem(USER_DISPLAY_CACHE_KEY, JSON.stringify(profileResponse.data));
      } catch {
        if (isCurrent()) {
          clearAccessToken();
          safeRemoveItem(USER_DISPLAY_CACHE_KEY);
          setUser(null);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    void restoreSession();
    return () => { cancelled = true; };
  }, []);

  // The query cache belongs to the authenticated identity. No query key is
  // identity-scoped, so any transition to a different user or organization must
  // drop every entry, or the incoming identity is served the outgoing one's
  // data. Expressing the invariant here rather than at each transition covers
  // login, an in-app organization switch, and any path not written yet, so a
  // future call site cannot forget to clean up.
  const identityKey = user
    ? `${user.id}:${user.organizationId ?? "none"}`
    : null;
  // The last non-null identity observed, or null while none has been seen yet.
  // Boot and the null that follows a teardown are not the same thing, so this
  // deliberately keeps a stale value through a teardown instead of resetting.
  const lastIdentityRef = useRef<string | null>(null);

  useEffect(() => {
    const lastIdentity = lastIdentityRef.current;
    if (identityKey !== null) {
      lastIdentityRef.current = identityKey;
    }

    // No identity has been seen yet: this is boot/restore, not a transition, so
    // clearing here would only discard a legitimately warmed cache.
    if (lastIdentity === null) return;

    if (identityKey !== lastIdentity) {
      queryClient.clear();
    }
  }, [identityKey, queryClient]);

  const login = useCallback(
    (email: string, password: string) => runSessionRequest(async () => {
      try {
        const response = await api.post<
          | AuthTokenResponse
          | {
              requiresOrganizationSelection: true;
              preAuthToken: string;
              organizations: Array<{
                id: string;
                name: string;
                role: string;
                plan: string;
              }>;
            }
        >("/auth/login", {
          email,
          password,
        });

        const data = response.data;

        if ("requiresOrganizationSelection" in data) {
          setPendingSelection({
            preAuthToken: data.preAuthToken,
            organizations: data.organizations,
          });
          return;
        }

        // Access token in memory only — never persisted.
        const accessToken = extractAccessToken(data);
        const authenticatedUser = data.user;
        if (!accessToken || !authenticatedUser) {
          throw new Error("Invalid login response");
        }
        markExplicitSignIn();
        setAccessToken(accessToken);

        setUser(authenticatedUser);
        safeSetItem(USER_DISPLAY_CACHE_KEY, JSON.stringify(authenticatedUser));

        if (authenticatedUser.role === "SUPER_ADMIN") {
          router.push("/admin");
        } else {
          router.push("/dashboard");
        }
      } catch (error) {
        console.error("Login error:", error);
        throw error;
      }
    }),
    [router]
  );

  const selectOrganization = useCallback(
    (organizationId: string) => runSessionRequest(async () => {
      if (!pendingSelection) return;

      const response = await api.post<AuthTokenResponse>(
        "/auth/select-organization",
        {
          preAuthToken: pendingSelection.preAuthToken,
          organizationId,
        }
      );

      // New token pair goes to memory only — never persisted.
      const accessToken = extractAccessToken(response.data);
      const selectedUser = response.data.user;
      if (!accessToken || !selectedUser) {
        throw new Error("Invalid select-organization response");
      }
      markExplicitSignIn();
      setAccessToken(accessToken);
      setUser(selectedUser);
      safeSetItem(USER_DISPLAY_CACHE_KEY, JSON.stringify(selectedUser));
      setPendingSelection(null);

      if (selectedUser.role === "SUPER_ADMIN") {
        router.push("/admin");
      } else {
        router.push("/dashboard");
      }
    }),
    [pendingSelection, router]
  );

  const switchOrganization = useCallback(
    async (organizationId: string) => {
      const intent = readSessionIntent();
      try {
        const response = await api.post<AuthTokenResponse>("/auth/select-org", {
          organizationId,
        });
        if (blocksSessionRestore(intent) || readSessionIntent() !== intent) return;

        // New token pair goes to memory only — never persisted.
        const accessToken = extractAccessToken(response.data);
        const switchedUser = response.data.user;
        if (!accessToken || !switchedUser) {
          throw new Error("Invalid select-org response");
        }
        setAccessToken(accessToken);
        safeSetItem(USER_DISPLAY_CACHE_KEY, JSON.stringify(switchedUser));
        setUser(switchedUser);

        queryClient.invalidateQueries({
          predicate: (query) => !query.queryKey.includes("admin"),
        });

        router.push("/dashboard");
      } catch (error) {
        showError(
          getApiErrorMessage(
            error,
            "No se pudo cambiar de organizacion. Intenta de nuevo."
          )
        );
        throw error;
      }
    },
    [queryClient, router, showError]
  );

  const sendLogout = useCallback((intent: string) => {
    if (logoutRequest.current === intent) return;
    logoutRequest.current = intent;
    setLogoutInProgress(true);
    void runSessionRequest(async () => {
      // A queued retry must not send the cookies from a subsequent sign-in.
      if (readSessionIntent() !== intent) return;
      await api.post("/auth/logout");
      confirmSessionLogout(intent);
    }).catch(() => {
      // Unconfirmed: keep the persisted intent and let the operator retry.
    }).finally(() => {
      if (logoutRequest.current === intent) {
        logoutRequest.current = null;
        setLogoutInProgress(false);
      }
    });
  }, []);

  const logout = useCallback(() => {
    const intent = beginSessionLogout();
    leaveLocally();
    router.push("/login");
    sendLogout(intent);
  }, [leaveLocally, router, sendLogout]);

  const retryLogout = useCallback(() => {
    const intent = readSessionIntent();
    if (intent && isLogoutPending(intent)) sendLogout(intent);
  }, [sendLogout]);

  const visibleUser = blocksSessionRestore(sessionIntent) ? null : user;
  const value = useMemo(
    () => ({
      user: visibleUser,
      organization: visibleUser?.organization ?? null,
      loading,
      login,
      logout,
      logoutPending: isLogoutPending(sessionIntent),
      logoutInProgress,
      retryLogout,
      switchOrganization,
      isAuthenticated: !!visibleUser,
      needsOrganizationSelection: !!pendingSelection,
    }),
    [visibleUser, loading, login, logout, sessionIntent, logoutInProgress,
      retryLogout, switchOrganization, pendingSelection]
  );

  return (
    <AuthContext.Provider value={value}>
      {children}
      {pendingSelection && (
        <OrganizationSelectModal
          organizations={pendingSelection.organizations}
          onSelect={selectOrganization}
        />
      )}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error("useAuth must be used within AuthProvider");
  }
  return context;
}
