import { useEffect, useId, useRef, useState } from 'react';
import { MENU_OPTIONS, MODE_OPTIONS, PALETTES, useAppearance, type MenuPosition, type PaletteKey } from '../lib/appearance';
import { Icon } from './Icon';
import { Segmented } from './ui';

/**
 * Escolha de paleta. Cada opção tem data-palette, então a amostra é desenhada com os tokens da própria
 * paleta, no modo em uso (é o mesmo CSS da interface, não uma imagem).
 */
export function PalettePicker({ value, onChange, compact = false }: { value: PaletteKey; onChange: (p: PaletteKey) => void; compact?: boolean }) {
  const name = useId();
  return (
    <div className={`palette-picker${compact ? ' compact' : ''}`} role="radiogroup" aria-label="Paleta de cores">
      {PALETTES.map((p) => (
        <label key={p.key} className={`choice palette-option${value === p.key ? ' checked' : ''}`} data-palette={p.key}>
          <input type="radio" className="sr-only" name={name} value={p.key} checked={value === p.key} onChange={() => onChange(p.key)} />
          {compact ? (
            <span className="palette-dot" aria-hidden="true" />
          ) : (
            <span className="palette-sample" aria-hidden="true">
              <span className="ps-nav"><i className="on" /><i /><i /></span>
              <span className="ps-main">
                <i className="ps-title" />
                <i className="ps-line" />
                <span className="ps-row"><i className="ps-btn" /><i className="ps-chip" /><i className="ps-link" /></span>
              </span>
            </span>
          )}
          <span className="choice-text">
            <strong>{p.label}</strong>
            {!compact && <small>{p.description}</small>}
          </span>
        </label>
      ))}
    </div>
  );
}

/** Posição do menu em telas grandes (no celular, a navegação vira gaveta automaticamente). */
export function MenuPicker({ value, onChange }: { value: MenuPosition; onChange: (m: MenuPosition) => void }) {
  const name = useId();
  return (
    <div className="menu-picker" role="radiogroup" aria-label="Posição do menu">
      {MENU_OPTIONS.map((m) => (
        <label key={m.key} className={`choice menu-option${value === m.key ? ' checked' : ''}`}>
          <input type="radio" className="sr-only" name={name} value={m.key} checked={value === m.key} onChange={() => onChange(m.key)} />
          <span className={`menu-diagram ${m.key}`} aria-hidden="true"><i /><b /><b /></span>
          <span className="choice-text">
            <strong>{m.label}{m.key === 'lateral' ? ' (padrão)' : ''}</strong>
            <small>{m.description}</small>
          </span>
        </label>
      ))}
    </div>
  );
}

export function ModePicker({ value, onChange }: { value: (typeof MODE_OPTIONS)[number][0]; onChange: (m: (typeof MODE_OPTIONS)[number][0]) => void }) {
  return <Segmented label="Modo de aparência" value={value} onChange={onChange} options={MODE_OPTIONS} />;
}

/**
 * Botão discreto de aparência das telas de entrada (antes de autenticar): modo e paleta, com efeito imediato.
 * A escolha vale neste navegador e continua depois que a pessoa entrar.
 */
export function AppearanceMenu() {
  const { appearance, theme, update } = useAppearance();
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panelId = useId();

  useEffect(() => {
    if (!open) return;
    // Foco no primeiro controle ao abrir; Esc fecha e devolve o foco ao botão; clique fora fecha.
    wrap.current?.querySelector<HTMLElement>('.popover button, .popover input')?.focus();
    const onDown = (e: MouseEvent) => { if (!wrap.current?.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        trigger.current?.focus();
      }
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    // Fecha quando o foco vai (pelo teclado) para fora do painel. Sem relatedTarget (clique numa parte do painel
    // que não recebe foco, como o texto de uma opção) não fecha: o clique fora é tratado pelo mousedown acima.
    <div className="appearance-menu" ref={wrap}
      onBlur={(e) => { if (open && e.relatedTarget && !wrap.current?.contains(e.relatedTarget as Node)) setOpen(false); }}>
      {/* aria-label: no celular o texto do botão fica escondido e só o ícone aparece. */}
      <button ref={trigger} type="button" className="appearance-trigger" aria-label="Aparência" aria-expanded={open} aria-controls={panelId}
        onClick={() => setOpen((o) => !o)}>
        <Icon name="palette" size={16} /> <span className="label" aria-hidden="true">Aparência</span>
      </button>
      {open && (
        <div id={panelId} className="popover appearance-popover" role="group" aria-label="Aparência">
          <div className="field">
            <span className="field-label">Modo</span>
            <ModePicker value={appearance.mode} onChange={(mode) => update({ mode }).catch(() => undefined)} />
          </div>
          <div className="field">
            <span className="field-label">Paleta</span>
            <PalettePicker compact value={appearance.palette} onChange={(palette) => update({ palette }).catch(() => undefined)} />
          </div>
          <p className="subtle">
            {appearance.mode === 'system' && `Seguindo o sistema: ${theme === 'dark' ? 'escuro' : 'claro'} agora. `}
            Vale neste navegador e continua depois que você entrar.
          </p>
        </div>
      )}
    </div>
  );
}
