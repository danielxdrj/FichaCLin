import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { put } from './api';
import { useSession } from './session';

/**
 * Aparência PESSOAL: modo (sistema, claro, escuro), paleta de cores e posição do menu.
 * É escolha de cada pessoa: não é permissão, não é recurso do plano e não é a identidade do consultório
 * (logotipo e cor da marca, em lib/clinic-identity.ts). Nada aqui muda a tela de outra pessoa.
 *
 * Onde fica guardada:
 * - Neste navegador (localStorage 'fichaclin-aparencia'): a aparência em uso. É aplicada antes de a página
 *   aparecer (public/aparencia.js) e é a que a tela de entrada mostra e altera.
 * - Na conta (/api/account/appearance): a escolha da pessoa, que vale em qualquer computador.
 * Ao entrar: a escolha feita na tela de entrada (nesta aba) é gravada na conta; senão vale a da conta; quem nunca
 * escolheu vê o padrão, e não a escolha de outra pessoa que usou o mesmo computador.
 *
 * Nova paleta: um bloco [data-palette='…'] em styles/tokens.css, uma linha em PALETTES e a chave na API
 * (apps/api/src/domain/appearance.ts). Nenhum componente muda.
 */
export type AppearanceMode = 'system' | 'light' | 'dark';
export type PaletteKey = 'verde' | 'classico' | 'azul' | 'rosa' | 'violeta';
export type MenuPosition = 'lateral' | 'superior';
export interface Appearance {
  mode: AppearanceMode;
  palette: PaletteKey;
  menu: MenuPosition;
}

/** Padrão do produto: acompanha o sistema, Verde Fichaclin (identidade da marca) e menu lateral. */
export const DEFAULT_APPEARANCE: Appearance = { mode: 'system', palette: 'verde', menu: 'lateral' };

export const MODE_OPTIONS: [AppearanceMode, string][] = [['system', 'Sistema'], ['light', 'Claro'], ['dark', 'Escuro']];

export const PALETTES: { key: PaletteKey; label: string; description: string }[] = [
  { key: 'verde', label: 'Verde Fichaclin', description: 'Verde-petróleo e menta. Padrão.' },
  { key: 'classico', label: 'Clássico', description: 'Grafite e cinzas, discreto.' },
  { key: 'azul', label: 'Azul', description: 'Tons de azul profissionais.' },
  { key: 'rosa', label: 'Rosa', description: 'Rosa queimado e rosé.' },
  { key: 'violeta', label: 'Violeta', description: 'Violeta e lavanda.' },
];

export const MENU_OPTIONS: { key: MenuPosition; label: string; description: string }[] = [
  { key: 'lateral', label: 'Lateral', description: 'Fixo à esquerda; pode ser recolhido para mostrar só os ícones.' },
  { key: 'superior', label: 'Superior', description: 'Uma barra no alto da tela; o conteúdo ganha a largura toda.' },
];

const MODES = MODE_OPTIONS.map(([k]) => k);
const PALETTE_KEYS = PALETTES.map((p) => p.key);
const MENUS = MENU_OPTIONS.map((m) => m.key);

export function isAppearance(v: unknown): v is Appearance {
  if (!v || typeof v !== 'object') return false;
  const a = v as Record<string, unknown>;
  return MODES.includes(a.mode as AppearanceMode) && PALETTE_KEYS.includes(a.palette as PaletteKey) && MENUS.includes(a.menu as MenuPosition);
}

export function sameAppearance(a: Appearance, b: Appearance) {
  return a.mode === b.mode && a.palette === b.palette && a.menu === b.menu;
}

// ---------------------------------------------------------------------------
// Neste navegador
// ---------------------------------------------------------------------------
/** De onde veio a aparência guardada neste navegador. */
type Origin = 'padrao' | 'entrada' | 'legado' | 'conta';
const DEVICE_KEY = 'fichaclin-aparencia';
const LEGACY_THEME_KEY = 'fichaclin-theme'; // versão anterior: só o tema
const CHOSEN_AT_ENTRY_KEY = 'fichaclin-aparencia-na-entrada'; // sessionStorage: vale só nesta aba

function readDevice(): { appearance: Appearance; origin: Origin } {
  try {
    const raw = localStorage.getItem(DEVICE_KEY);
    if (raw) {
      const v = JSON.parse(raw) as Partial<Appearance> & { origem?: Origin };
      const appearance: Appearance = {
        mode: MODES.includes(v?.mode as AppearanceMode) ? (v.mode as AppearanceMode) : DEFAULT_APPEARANCE.mode,
        palette: PALETTE_KEYS.includes(v?.palette as PaletteKey) ? (v.palette as PaletteKey) : DEFAULT_APPEARANCE.palette,
        menu: MENUS.includes(v?.menu as MenuPosition) ? (v.menu as MenuPosition) : DEFAULT_APPEARANCE.menu,
      };
      const origin = (['entrada', 'legado', 'conta'] as Origin[]).includes(v?.origem as Origin) ? (v.origem as Origin) : 'padrao';
      return { appearance, origin };
    }
    const legacy = localStorage.getItem(LEGACY_THEME_KEY);
    if (MODES.includes(legacy as AppearanceMode)) return { appearance: { ...DEFAULT_APPEARANCE, mode: legacy as AppearanceMode }, origin: 'legado' };
  } catch {
    /* armazenamento indisponível: vale o padrão */
  }
  return { appearance: { ...DEFAULT_APPEARANCE }, origin: 'padrao' };
}

function writeDevice(a: Appearance, origin: Origin) {
  try {
    localStorage.setItem(DEVICE_KEY, JSON.stringify({ ...a, origem: origin }));
    localStorage.removeItem(LEGACY_THEME_KEY);
  } catch {
    /* fica só nesta página */
  }
}

function markChosenAtEntry() {
  try {
    sessionStorage.setItem(CHOSEN_AT_ENTRY_KEY, '1');
  } catch {
    /* ignora */
  }
}

function takeChosenAtEntry(): boolean {
  try {
    const chosen = sessionStorage.getItem(CHOSEN_AT_ENTRY_KEY) === '1';
    sessionStorage.removeItem(CHOSEN_AT_ENTRY_KEY);
    return chosen;
  } catch {
    return false;
  }
}

const darkQuery = () => window.matchMedia('(prefers-color-scheme: dark)');

export function resolveTheme(mode: AppearanceMode): 'light' | 'dark' {
  return mode === 'dark' || (mode === 'system' && darkQuery().matches) ? 'dark' : 'light';
}

/** Aplica no documento: atributos no <html>; os tokens do CSS fazem o resto (nenhum componente testa o tema). */
export function applyAppearance(a: Appearance) {
  const root = document.documentElement;
  const theme = resolveTheme(a.mode);
  root.dataset.theme = theme;
  root.dataset.mode = a.mode;
  root.dataset.palette = a.palette;
  root.dataset.menu = a.menu;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'dark' ? '#121416' : '#faf9f6');
}

// ---------------------------------------------------------------------------
// Estado compartilhado
// ---------------------------------------------------------------------------
interface AppearanceValue {
  appearance: Appearance;
  /** Tema efetivo agora (o modo "Sistema" vira claro ou escuro conforme o sistema operacional). */
  theme: 'light' | 'dark';
  /** Aplica na hora. Com a sessão completa, grava também na conta; rejeita se a conta não pôde ser gravada. */
  update: (patch: Partial<Appearance>) => Promise<void>;
  /** true quando as escolhas vão para a conta da pessoa (sessão completa); false na tela de entrada. */
  personal: boolean;
}

const Ctx = createContext<AppearanceValue | null>(null);

export function AppearanceProvider({ children }: { children: ReactNode }) {
  const { me } = useSession();
  const [appearance, setAppearance] = useState<Appearance>(() => readDevice().appearance);
  const [systemDark, setSystemDark] = useState(() => darkQuery().matches);
  const latest = useRef(appearance);
  latest.current = appearance;
  const synced = useRef<string | null>(null);
  const userId = me && (!me.mfa.required || me.mfa.verified) ? me.user.id : null;

  // Antes de pintar: o documento sempre reflete a aparência em uso.
  useLayoutEffect(() => applyAppearance(appearance), [appearance, systemDark]);

  // Modo "Sistema": acompanha a troca de claro/escuro no sistema operacional, sem recarregar.
  useEffect(() => {
    const mq = darkQuery();
    const onChange = () => setSystemDark(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  // Outra aba deste navegador mudou a aparência.
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === DEVICE_KEY) setAppearance(readDevice().appearance);
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  // Ao entrar (sessão completa): escolha feita na tela de entrada, senão a da conta, senão o padrão.
  useLayoutEffect(() => {
    if (!userId) {
      synced.current = null;
      return;
    }
    if (synced.current === userId) return;
    synced.current = userId;
    const device = readDevice();
    const account = me?.user.appearance;
    let next: Appearance;
    if (takeChosenAtEntry() || (!isAppearance(account) && device.origin === 'legado')) {
      // Escolhida agora na tela de entrada, ou o tema que este navegador já tinha antes desta versão.
      next = device.appearance;
      put('/account/appearance', next).catch(() => {
        /* fica neste navegador; vai para a conta na próxima escolha */
      });
    } else if (isAppearance(account)) {
      next = account;
    } else {
      next = DEFAULT_APPEARANCE;
    }
    writeDevice(next, 'conta');
    setAppearance(next);
    // Só reage à troca de pessoa; `me` também muda por outros motivos (ex.: trocar de consultório).
  }, [userId]);

  const update = useCallback(
    async (patch: Partial<Appearance>) => {
      const next = { ...latest.current, ...patch };
      setAppearance(next);
      if (userId) {
        writeDevice(next, 'conta');
        await put('/account/appearance', next);
      } else {
        writeDevice(next, 'entrada');
        markChosenAtEntry();
      }
    },
    [userId],
  );

  const theme = useMemo(() => resolveTheme(appearance.mode), [appearance.mode, systemDark]);
  const value = useMemo(() => ({ appearance, theme, update, personal: Boolean(userId) }), [appearance, theme, update, userId]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAppearance(): AppearanceValue {
  const v = useContext(Ctx);
  if (!v) throw new Error('useAppearance fora do AppearanceProvider');
  return v;
}
