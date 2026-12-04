/**
 * Identidade INSTITUCIONAL do consultório: nome, logotipo e cor da marca, definidos por um Master da conta e iguais
 * para toda a equipe. A cor da marca aparece no monograma do consultório e nos prontuários exportados e
 * impressos; não muda as cores da interface (essas são escolha de cada pessoa, em lib/appearance.tsx).
 * Mesmos valores aceitos pela API (domain/appearance.ts).
 */
export const CLINIC_COLORS: { key: string; label: string; hex: string }[] = [
  { key: 'petroleo', label: 'Petróleo', hex: '#0e4a4f' },
  { key: 'oceano', label: 'Oceano', hex: '#1d4e89' },
  { key: 'esmeralda', label: 'Esmeralda', hex: '#13684a' },
  { key: 'ameixa', label: 'Ameixa', hex: '#6b2d5e' },
  { key: 'grafite', label: 'Grafite', hex: '#2f3b40' },
  { key: 'terracota', label: 'Terracota', hex: '#8e3b22' },
];

export function clinicColorHex(key: string | null | undefined): string | null {
  return CLINIC_COLORS.find((c) => c.key === key)?.hex ?? null;
}
