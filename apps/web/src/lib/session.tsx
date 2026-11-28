import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { api, ApiError } from './api';
import type { Appearance } from './appearance';

export interface CurrentClinic {
  clinicId: string;
  role: string;
  permissions: string[];
  /** Situação efetiva: teste vencido já aparece como 'suspended' (motivo 'trial_expired'). */
  billingStatus: 'trial' | 'active' | 'suspended' | null;
  suspensionReason: 'trial_expired' | 'nonpayment' | 'manual' | null;
  trialEndsAt: string | null;
  trialDaysLeft: number | null;
  plan: string | null;
  features: string[];
  limits: { maxUsers: number | null };
  /** Cor da marca do consultório (identidade institucional): monograma e documentos, não a interface. */
  accentColor: string | null;
  logoVersion: string | null;
}

export interface Me {
  /** appearance: escolha pessoal de modo, paleta e menu (null = nunca escolheu; vale o padrão). */
  user: { id: string; name: string; email: string; cro: string | null; appearance: Appearance | null };
  mfa: { required: boolean; verified: boolean; enabled: boolean; trustedDevices: number };
  pendingLegal: { id: string; kind: string; version: number; title: string }[];
  clinics: { id: string; name: string; role: string; billingStatus: string; city: string | null }[];
  current: CurrentClinic | null;
}

interface SessionValue {
  me: Me | null;
  loading: boolean;
  /** Falha ao carregar a sessão por motivo que não é "deslogado" (ex.: servidor fora do ar). */
  error: string | null;
  refresh: () => Promise<void>;
  can: (perm: string) => boolean;
  writable: boolean;
}

const Ctx = createContext<SessionValue | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<Me | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      setMe(await api<Me>('/auth/me'));
      setError(null);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setMe(null);
        setError(null);
      } else {
        setError(err instanceof Error ? err.message : 'Falha ao carregar a sessão');
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh();
    const onChange = () => refresh();
    window.addEventListener('fichaclin:auth-changed', onChange);
    return () => window.removeEventListener('fichaclin:auth-changed', onChange);
  }, [refresh]);

  const can = useCallback((perm: string) => Boolean(me?.current?.permissions.includes(perm)), [me]);
  const status = me?.current?.billingStatus;
  const writable = status === 'trial' || status === 'active';

  return <Ctx.Provider value={{ me, loading, error, refresh, can, writable }}>{children}</Ctx.Provider>;
}

export function useSession(): SessionValue {
  const v = useContext(Ctx);
  if (!v) throw new Error('useSession fora do SessionProvider');
  return v;
}
