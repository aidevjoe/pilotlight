import {
  type ReactNode,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { api } from "./api/client.js";

export interface AuthState {
  loaded: boolean;
  authRequired: boolean;
  authDisabled: boolean;
  hasAdmin: boolean;
  hasTokens: boolean;
  needsSetup: boolean;
  authenticated: boolean;
  username: string | null;
  error: string | null;
}

/**
 * 初始与异常态均遵循 Fail-Closed 原则：在未拿到合法鉴权响应前禁止放行受保护请求。
 */
const INITIAL_AUTH_STATE: AuthState = {
  loaded: false,
  authRequired: true,
  authDisabled: false,
  hasAdmin: false,
  hasTokens: false,
  needsSetup: false,
  authenticated: false,
  username: null,
  error: null,
};

function createFailClosedErrorState(err: unknown): AuthState {
  return {
    loaded: true,
    authRequired: true,
    authDisabled: false,
    hasAdmin: false,
    hasTokens: false,
    needsSetup: false,
    authenticated: false,
    username: null,
    error: err instanceof Error ? err.message : String(err),
  };
}

interface AuthContextValue {
  authState: AuthState;
  canFetchProtected: boolean;
  refreshAuthState: () => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [authState, setAuthState] = useState<AuthState>(INITIAL_AUTH_STATE);
  const authStateRef = useRef<AuthState>(INITIAL_AUTH_STATE);

  const refreshAuthState = useCallback(async () => {
    try {
      const res = await api.getAuthState();
      const isValidShape =
        res !== null &&
        typeof res === "object" &&
        typeof res.authRequired === "boolean" &&
        typeof res.authenticated === "boolean";
      if (!isValidShape) {
        const next = createFailClosedErrorState(new Error("Invalid /api/auth/state response"));
        authStateRef.current = next;
        setAuthState(next);
        return;
      }
      const next: AuthState = { ...res, loaded: true, error: null };
      authStateRef.current = next;
      setAuthState(next);
    } catch (err) {
      const next = createFailClosedErrorState(err);
      authStateRef.current = next;
      setAuthState(next);
    }
  }, []);

  useEffect(() => {
    void refreshAuthState();
  }, [refreshAuthState]);

  useEffect(() => {
    const onUnauth = () => {
      const cur = authStateRef.current;
      if (!cur.loaded) {
        return;
      }
      if (cur.authRequired) {
        setAuthState((prev) => {
          const next = { ...prev, authenticated: false };
          authStateRef.current = next;
          return next;
        });
        return;
      }
      void refreshAuthState();
    };
    window.addEventListener("pilot:unauthorized", onUnauth);
    return () => window.removeEventListener("pilot:unauthorized", onUnauth);
  }, [refreshAuthState]);

  const logout = useCallback(async () => {
    try {
      await api.logout();
    } catch {
      // 忽略网络错误并强制刷新鉴权状态
    }
    await refreshAuthState();
  }, [refreshAuthState]);

  const canFetchProtected =
    authState.loaded &&
    !authState.error &&
    !authState.needsSetup &&
    (!authState.authRequired || authState.authenticated);

  const value = useMemo(
    () => ({
      authState,
      canFetchProtected,
      refreshAuthState,
      logout,
    }),
    [authState, canFetchProtected, refreshAuthState, logout],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside AuthProvider");
  return ctx;
}
