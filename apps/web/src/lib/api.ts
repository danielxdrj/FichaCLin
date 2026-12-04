export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: unknown) {
    super(message);
  }
}

/** Mensagem para respostas sem corpo JSON (ex.: servidor fora do ar, proxy com erro 502). */
function fallbackMessage(status: number): string {
  if (status === 0) return 'Sem conexão com o servidor. Verifique a internet e tente de novo.';
  if (status === 413) return 'O arquivo enviado é grande demais.';
  if (status === 429) return 'Muitas tentativas em pouco tempo. Aguarde alguns minutos e tente de novo.';
  if (status >= 500) return 'O servidor não respondeu como esperado. Tente de novo em instantes.';
  return 'Não foi possível concluir a operação.';
}

/**
 * Cliente da API. O cabeçalho x-fichaclin é exigido pelo servidor em toda chamada (proteção CSRF).
 * `clinic`: usado só pelo Workspace, para o Master administrar uma clínica da conta sem entrar nela
 * (cabeçalho x-fichaclin-clinic; o servidor confere se a pessoa é Master da conta daquela clínica).
 */
export async function api<T = any>(path: string, opts: { method?: string; body?: unknown; clinic?: string } = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method: opts.method ?? 'GET',
      credentials: 'same-origin',
      headers: {
        'x-fichaclin': '1',
        ...(opts.clinic ? { 'x-fichaclin-clinic': opts.clinic } : {}),
        ...(opts.body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
  } catch {
    throw new ApiError(0, 'NETWORK', fallbackMessage(0));
  }
  const text = await res.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!res.ok) {
    const err = new ApiError(res.status, data?.code ?? 'ERROR', data?.message ?? fallbackMessage(res.status), data?.details);
    // Sessão expirou ou mudou durante o uso: recarrega o estado da sessão.
    // Rotas /auth/* ficam de fora — o próprio /auth/me responde 401 quando deslogado (evita loop).
    const sessionLost = res.status === 401 || data?.code === 'TERMS_REQUIRED' || data?.code === 'CLINIC_REQUIRED';
    if (sessionLost && !path.startsWith('/auth/')) {
      window.dispatchEvent(new CustomEvent('fichaclin:auth-changed'));
    }
    throw err;
  }
  return data as T;
}

export const post = <T = any>(path: string, body?: unknown, clinic?: string) => api<T>(path, { method: 'POST', body: body ?? {}, clinic });
export const put = <T = any>(path: string, body: unknown, clinic?: string) => api<T>(path, { method: 'PUT', body, clinic });
export const patch = <T = any>(path: string, body: unknown) => api<T>(path, { method: 'PATCH', body });
export const del = <T = any>(path: string) => api<T>(path, { method: 'DELETE' });
