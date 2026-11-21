/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { createContext, useContext, useEffect, useState, useCallback } from 'react';
import {
  getSupabaseClient,
  getSupabaseCredentials,
  isSupabaseConfigured,
  saveSupabaseCredentials,
} from '../services/supabaseClient';
import {
  FlowtymAuthUser,
  signInWithSupabaseAuth,
  signUpWithSupabaseAuth,
  signInWithSupabaseGoogle,
  sendSupabasePasswordReset,
  signOutFromSupabaseAuth,
  restoreSupabaseSession,
  fetchUserAccessibleHotelIds,
} from '../services/supabaseDataService';

interface AuthContextValue {
  user: FlowtymAuthUser | null;
  loading: boolean;
  supabaseConfigured: boolean;
  allowedHotelIds: 'all' | string[] | null;
  signIn: (
    email: string,
    password: string
  ) => Promise<{ success: boolean; error?: string; unconfigured?: boolean }>;
  signUp: (
    email: string,
    password: string,
    fullName: string,
    role?: string
  ) => Promise<{ success: boolean; error?: string; confirmationRequired?: boolean }>;
  signInWithGoogle: () => Promise<{ success: boolean; error?: string; unconfigured?: boolean }>;
  sendPasswordReset: (email: string) => Promise<{ success: boolean; error?: string }>;
  signOut: () => Promise<void>;
  configureSupabase: (url: string, anonKey: string) => void;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

function mapSupabaseSessionUser(u: {
  id: string;
  email?: string | null;
  user_metadata?: Record<string, any>;
}): FlowtymAuthUser {
  const meta = u.user_metadata || {};
  return {
    id: u.id,
    name: String(meta.full_name || meta.name || u.email?.split('@')[0] || 'Revenue Manager'),
    email: u.email || '',
    role: String(meta.role || 'Revenue Manager'),
    authProvider: 'supabase',
  };
}

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<FlowtymAuthUser | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [supabaseConfigured, setSupabaseConfigured] = useState<boolean>(() => isSupabaseConfigured());
  const [allowedHotelIds, setAllowedHotelIds] = useState<'all' | string[] | null>(null);

  const hydrateUserAccess = useCallback(async (authUser: FlowtymAuthUser | null) => {
    if (!authUser?.id) {
      setAllowedHotelIds(null);
      return;
    }
    const access = await fetchUserAccessibleHotelIds(authUser.id);
    setAllowedHotelIds(access);
  }, []);

  useEffect(() => {
    let mounted = true;
    const client = getSupabaseClient();
    setSupabaseConfigured(isSupabaseConfigured());

    if (!client || !isSupabaseConfigured()) {
      setUser(null);
      setLoading(false);
      return;
    }

    restoreSupabaseSession()
      .then(async (sessionUser) => {
        if (!mounted) return;
        setUser(sessionUser);
        await hydrateUserAccess(sessionUser);
      })
      .finally(() => {
        if (mounted) setLoading(false);
      });

    const { data: subscription } = client.auth.onAuthStateChange((_event, session) => {
      if (!mounted) return;
      if (session?.user) {
        const mapped = mapSupabaseSessionUser(session.user);
        setUser(mapped);
        void hydrateUserAccess(mapped);
      } else {
        setUser(null);
        setAllowedHotelIds(null);
      }
      setLoading(false);
    });

    return () => {
      mounted = false;
      subscription?.subscription?.unsubscribe();
    };
  }, [supabaseConfigured, hydrateUserAccess]);

  const signIn = useCallback(
    async (email: string, password: string) => {
      const result = await signInWithSupabaseAuth(email, password);
      if (result.success && result.user) {
        setUser(result.user);
        await hydrateUserAccess(result.user);
      }
      return result;
    },
    [hydrateUserAccess]
  );

  const signUp = useCallback(
    async (email: string, password: string, fullName: string, role: string = 'revenue_manager') => {
      const result = await signUpWithSupabaseAuth(email, password, fullName, role);
      if (result.success && result.user && !result.confirmationRequired) {
        setUser(result.user);
        await hydrateUserAccess(result.user);
      }
      return result;
    },
    [hydrateUserAccess]
  );

  const signInWithGoogle = useCallback(async () => {
    return signInWithSupabaseGoogle();
  }, []);

  const sendPasswordReset = useCallback(async (email: string) => {
    return sendSupabasePasswordReset(email);
  }, []);

  const signOut = useCallback(async () => {
    await signOutFromSupabaseAuth();
    setUser(null);
    setAllowedHotelIds(null);
  }, []);

  const configureSupabase = useCallback((url: string, anonKey: string) => {
    const fallbackUrl = url.trim() || getSupabaseCredentials().url;
    saveSupabaseCredentials(fallbackUrl, anonKey.trim());
    setSupabaseConfigured(isSupabaseConfigured());
  }, []);

  return (
    <AuthContext.Provider
      value={{
        user,
        loading,
        supabaseConfigured,
        allowedHotelIds,
        signIn,
        signUp,
        signInWithGoogle,
        sendPasswordReset,
        signOut,
        configureSupabase,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth doit être utilisé à l’intérieur d’un AuthProvider.');
  }
  return ctx;
}
