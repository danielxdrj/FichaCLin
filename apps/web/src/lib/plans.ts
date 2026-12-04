import { useEffect, useState } from 'react';
import { api } from './api';

export type PlanKey = 'simples' | 'max';
export interface PlanInfo {
  key: PlanKey;
  label: string;
  monthlyPriceCents: number;
  /** `comingSoon`: o recurso faz parte do plano, mas ainda não está em operação (a tela mostra "em breve"). */
  features: { key: string; label: string; comingSoon: boolean }[];
}
/** Catálogo público dos planos (GET /api/plans). Os preços têm uma fonte só: a API (domain/entitlements.ts). */
export interface PlanCatalog {
  trialDays: number;
  includedClinics: number;
  /** null = valor ainda não definido ("consulte"). */
  additionalClinicPriceCents: number | null;
  essentials: string[];
  plans: PlanInfo[];
}

export const formatPrice = (cents: number) => (cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

/** Plano que veio escolhido no endereço: os botões do site mandam `?plano=simples` ou `?plano=max`. */
export function planFromSearch(search: string): PlanKey | null {
  const v = new URLSearchParams(search).get('plano');
  return v === 'simples' || v === 'max' ? v : null;
}

export function usePlanCatalog() {
  const [catalog, setCatalog] = useState<PlanCatalog | null>(null);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    let alive = true;
    api<PlanCatalog>('/plans')
      .then((c) => { if (alive) setCatalog(c); })
      .catch((e) => { if (alive) setError(e); });
    return () => { alive = false; };
  }, []);
  return { catalog, error };
}
