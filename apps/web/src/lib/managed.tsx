import { createContext, useContext, useMemo, type ReactNode } from 'react';
import { api } from './api';

interface Managed {
  /** Clínica administrada pelo Workspace; null = a clínica da sessão (Sistema). */
  clinicId: string | null;
  /** Início dos endereços de tela: '' no Sistema, '/workspace/clinicas/<id>' no Workspace. */
  base: string;
}

const Ctx = createContext<Managed>({ clinicId: null, base: '' });

/**
 * Gestão de UMA clínica pelo Workspace. As telas dentro daqui falam com a API em nome da clínica escolhida,
 * pelo cabeçalho x-fichaclin-clinic: o Master administra sem entrar no consultório, e a API confere em cada
 * chamada se a pessoa é Master da conta daquela clínica.
 */
export function ManagedClinic({ clinicId, children }: { clinicId: string; children: ReactNode }) {
  const value = useMemo(() => ({ clinicId, base: `/workspace/clinicas/${clinicId}` }), [clinicId]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/**
 * Chamadas à API da clínica "de onde a tela está": no Workspace, a clínica administrada; no Sistema, a da sessão
 * (sem cabeçalho a mais). Serve às telas de gestão e às que existem nas duas áreas, como o Suporte.
 */
export function useClinicApi() {
  const { clinicId, base } = useContext(Ctx);
  return useMemo(() => {
    const clinic = clinicId ?? undefined;
    function call<T = any>(path: string, opts: { method?: string; body?: unknown } = {}) {
      return api<T>(path, { ...opts, clinic });
    }
    function post<T = any>(path: string, body?: unknown) {
      return call<T>(path, { method: 'POST', body: body ?? {} });
    }
    function put<T = any>(path: string, body: unknown) {
      return call<T>(path, { method: 'PUT', body });
    }
    function del<T = any>(path: string) {
      return call<T>(path, { method: 'DELETE' });
    }
    return { clinicId, base, managed: clinicId !== null, api: call, post, put, del };
  }, [clinicId, base]);
}
