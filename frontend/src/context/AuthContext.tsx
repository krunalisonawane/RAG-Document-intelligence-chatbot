import {createContext, useCallback, useContext, useEffect, useState, type ReactNode} from 'react';
import {
  apiRequest,
  getStoredOrgId,
  getStoredToken,
  setStoredOrgId,
  setStoredToken,
  type AuthUser,
  type MembershipSummary,
  type TokenPayload,
} from '../api/client';

interface AuthContextValue {
  user: AuthUser | null;
  loading: boolean;
  activeOrg: MembershipSummary | null;
  activeOrgs: MembershipSummary[];
  setActiveOrgId: (orgId: string) => void;
  hasPermission: (code: string) => boolean;
  refreshUser: () => Promise<AuthUser | null>;
  login: (email: string, password: string) => Promise<AuthUser>;
  register: (fullName: string, email: string, password: string) => Promise<AuthUser>;
  applyTokenPayload: (payload: TokenPayload) => AuthUser;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({children}: {children: ReactNode}) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [selectedOrgId, setSelectedOrgId] = useState<string>(() => getStoredOrgId());

  const activeOrgs = (user?.memberships || []).filter(
    (m) => m.status === 'Active' && m.organization_status === 'active',
  );

  const activeOrg =
    activeOrgs.find((m) => m.organization_id === selectedOrgId) || activeOrgs[0] || null;

  useEffect(() => {
    if (activeOrg && activeOrg.organization_id !== selectedOrgId) {
      setSelectedOrgId(activeOrg.organization_id);
      setStoredOrgId(activeOrg.organization_id);
    } else if (!activeOrg && selectedOrgId && !loading) {
      setSelectedOrgId('');
      setStoredOrgId('');
    }
  }, [activeOrg, selectedOrgId, loading]);

  const refreshUser = useCallback(async (): Promise<AuthUser | null> => {
    const token = getStoredToken();
    if (!token) {
      setUser(null);
      setLoading(false);
      return null;
    }
    try {
      const me = await apiRequest<AuthUser>('/auth/me');
      setUser(me);
      const validOrgs = me.memberships.filter(
        (m) => m.status === 'Active' && m.organization_status === 'active',
      );
      const stored = getStoredOrgId();
      if (validOrgs.length && !validOrgs.some((m) => m.organization_id === stored)) {
        setSelectedOrgId(validOrgs[0].organization_id);
        setStoredOrgId(validOrgs[0].organization_id);
      }
      return me;
    } catch {
      setStoredToken('');
      setStoredOrgId('');
      setUser(null);
      return null;
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshUser();
  }, [refreshUser]);

  const applyTokenPayload = useCallback((payload: TokenPayload): AuthUser => {
    setStoredToken(payload.access_token);
    const validOrgs = payload.user.memberships.filter(
      (m) => m.status === 'Active' && m.organization_status === 'active',
    );
    const stored = getStoredOrgId();
    const targetOrg =
      validOrgs.find((m) => m.organization_id === stored)?.organization_id ||
      validOrgs[0]?.organization_id ||
      '';
    setSelectedOrgId(targetOrg);
    setStoredOrgId(targetOrg);
    setUser(payload.user);
    setLoading(false);
    return payload.user;
  }, []);

  const login = useCallback(
    async (email: string, password: string): Promise<AuthUser> => {
      const payload = await apiRequest<TokenPayload>('/auth/login', {
        method: 'POST',
        body: JSON.stringify({email, password}),
      });
      return applyTokenPayload(payload);
    },
    [applyTokenPayload],
  );

  const register = useCallback(
    async (fullName: string, email: string, password: string): Promise<AuthUser> => {
      const payload = await apiRequest<TokenPayload>('/auth/register', {
        method: 'POST',
        body: JSON.stringify({full_name: fullName, email, password}),
      });
      return applyTokenPayload(payload);
    },
    [applyTokenPayload],
  );

  const logout = useCallback(async () => {
    try {
      if (getStoredToken()) {
        await apiRequest('/auth/logout', {method: 'POST'});
      }
    } catch {
      // ignore session already expired
    } finally {
      setStoredToken('');
      setStoredOrgId('');
      setSelectedOrgId('');
      setUser(null);
    }
  }, []);

  const setActiveOrgId = useCallback((orgId: string) => {
    setSelectedOrgId(orgId);
    setStoredOrgId(orgId);
  }, []);

  const hasPermission = useCallback(
    (code: string): boolean => {
      if (!user) return false;
      if (user.is_super_admin) return true;
      if (!activeOrg) return false;
      return activeOrg.permissions.includes(code);
    },
    [user, activeOrg],
  );

  return (
    <AuthContext.Provider
      value={{
        user,
        loading,
        activeOrg,
        activeOrgs,
        setActiveOrgId,
        hasPermission,
        refreshUser,
        login,
        register,
        applyTokenPayload,
        logout,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
