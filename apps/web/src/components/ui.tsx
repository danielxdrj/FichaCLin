import {
  cloneElement, createContext, isValidElement, useCallback, useContext, useEffect, useId, useRef, useState,
  type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactElement, type ReactNode, type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from 'react';
import { createPortal } from 'react-dom';
import { Icon } from './Icon';

/**
 * Campo com rótulo ligado ao controle (htmlFor/id), dica e erro anunciados por leitores de tela
 * (aria-describedby) e estado inválido (aria-invalid).
 */
export function Field({ label, hint, error, children, className }: { label: string; hint?: ReactNode; error?: string | null; children: ReactNode; className?: string }) {
  const autoId = useId();
  const noteId = `${autoId}-nota`;
  const hasNote = Boolean(error || hint);
  let control = children;
  let controlId: string | undefined;
  if (isValidElement(children)) {
    const props = children.props as { id?: string };
    controlId = props.id ?? autoId;
    control = cloneElement(children as ReactElement<Record<string, unknown>>, {
      id: controlId,
      'aria-invalid': error ? true : undefined,
      'aria-describedby': hasNote ? noteId : undefined,
    });
  }
  return (
    <div className={`field ${className ?? ''}`}>
      <label htmlFor={controlId}>{label}</label>
      {control}
      {error ? <span className="error" id={noteId} role="alert">{error}</span> : hint ? <span className="hint" id={noteId}>{hint}</span> : null}
    </div>
  );
}

export function Input(props: InputHTMLAttributes<HTMLInputElement>) {
  return <input className="input" {...props} />;
}

/** Senha com botão de mostrar/ocultar (o botão não sai do fluxo do formulário). */
export function PasswordInput(props: InputHTMLAttributes<HTMLInputElement>) {
  const [show, setShow] = useState(false);
  return (
    <div className="input-group">
      <input className="input" {...props} type={show ? 'text' : 'password'} />
      <button type="button" className="icon-btn reveal" onClick={() => setShow(!show)}
        aria-label={show ? 'Ocultar senha' : 'Mostrar senha'} aria-pressed={show} title={show ? 'Ocultar senha' : 'Mostrar senha'}>
        <Icon name={show ? 'eyeOff' : 'eye'} size={18} />
      </button>
    </div>
  );
}

export function Select({ options, ...props }: SelectHTMLAttributes<HTMLSelectElement> & { options: (string | [string, string])[] }) {
  return (
    <select className="select" {...props}>
      {options.map((o) => {
        const [value, label] = Array.isArray(o) ? o : [o, o];
        return <option key={value} value={value}>{label}</option>;
      })}
    </select>
  );
}

export function Textarea(props: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea className="textarea" {...props} />;
}

/**
 * Botão com estado "processando": desabilita durante a ação (evita clique duplo que duplicaria
 * registros imutáveis) e mostra o andamento sem mudar de tamanho de forma brusca.
 */
export function Button({
  variant = 'default', size, busy, busyLabel, icon, block, children, className, disabled, ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'default' | 'primary' | 'ghost' | 'danger' | 'link';
  size?: 'sm' | 'lg';
  busy?: boolean;
  busyLabel?: string;
  icon?: string;
  block?: boolean;
}) {
  const cls = ['btn', variant !== 'default' && `btn-${variant}`, size && `btn-${size}`, block && 'btn-block', className].filter(Boolean).join(' ');
  // type="button" por padrão: um botão dentro de um formulário (ex.: num diálogo) não o envia por acidente.
  // Botões de envio declaram type="submit".
  return (
    <button type="button" className={cls} disabled={disabled || busy} aria-busy={busy || undefined} {...rest}>
      {busy ? <span className="spinner" aria-hidden="true" /> : icon ? <Icon name={icon} size={16} /> : null}
      {busy && busyLabel ? busyLabel : children}
    </button>
  );
}

/**
 * Painel com título (padrão "Clean SaaS"): superfície branca com borda fina, cabeçalho com o título à esquerda e
 * a ação à direita. Não coloque um Card dentro de outro: subdivida com linhas finas.
 * bodyClass="" deixa o conteúdo encostar nas bordas (tabelas e listas de linhas).
 */
export function Card({ title, actions, children, bodyClass }: { title?: ReactNode; actions?: ReactNode; children: ReactNode; bodyClass?: string }) {
  const body = bodyClass === undefined || bodyClass === 'card-body' ? 'block-body' : bodyClass;
  return (
    <section className="block">
      {title !== undefined && (
        <div className="block-head">
          <h2>{title}</h2>
          {actions}
        </div>
      )}
      <div className={body}>{children}</div>
    </section>
  );
}

/** Interruptor. O rótulo é anunciado por leitores de tela e o foco aparece no trilho. */
export function Toggle({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <span className="toggle">
      <input type="checkbox" role="switch" aria-label={label} checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span aria-hidden="true" />
    </span>
  );
}

export function ErrorAlert({ error }: { error: unknown }) {
  if (!error) return null;
  return (
    <div className="alert danger" role="alert">
      <Icon name="alert" size={16} />
      <span>{error instanceof Error ? error.message : String(error)}</span>
    </div>
  );
}

export function PageHead({ crumb, title, subtitle, actions }: { crumb?: ReactNode; title: ReactNode; subtitle?: ReactNode; actions?: ReactNode }) {
  usePageTitle(typeof title === 'string' ? title : null);
  return (
    <>
      {crumb && <div className="breadcrumb">{crumb}</div>}
      <div className="page-head">
        <div>
          <h1>{title}</h1>
          {subtitle && <p>{subtitle}</p>}
        </div>
        {actions && <div className="row wrap">{actions}</div>}
      </div>
    </>
  );
}

/** Título da aba do navegador (ajuda quem usa várias abas e leitores de tela). */
export function usePageTitle(title: string | null) {
  useEffect(() => {
    if (title) document.title = `${title} · Fichaclin`;
  }, [title]);
}

/** Seção plana com título — use no lugar de Card quando não há necessidade de moldura. */
export function Section({ title, description, actions, children }: { title?: ReactNode; description?: ReactNode; actions?: ReactNode; children: ReactNode }) {
  return (
    <section className="section">
      {(title || actions) && (
        <div className="section-head">
          <div>
            {title && <h2>{title}</h2>}
            {description && <p>{description}</p>}
          </div>
          {actions && <div className="row wrap">{actions}</div>}
        </div>
      )}
      {children}
    </section>
  );
}

/** Filtro curto com poucas opções. */
export function Segmented<T extends string>({ value, onChange, options, label }: { value: T; onChange: (v: T) => void; options: [T, string][]; label: string }) {
  return (
    <div className="segmented" role="group" aria-label={label}>
      {options.map(([v, text]) => (
        <button key={v} type="button" aria-pressed={value === v} onClick={() => onChange(v)}>{text}</button>
      ))}
    </div>
  );
}

const STATUS_ICON = { ok: 'statusOk', warn: 'clock', bad: 'statusBad', info: 'info', off: 'statusOff' } as const;

/**
 * Situação: etiqueta com ícone + texto no tom do estado (nunca só pela cor). O ícone padrão vem do tom
 * (ok = círculo com visto, warn = relógio, bad = círculo com x, info = i, off = círculo com traço); `icon` troca
 * quando o significado pede outro (ex.: "Confirmado" com calendário, "Aguardando confirmação" com ampulheta).
 */
export function Status({ tone, icon, children }: { tone: 'ok' | 'warn' | 'bad' | 'info' | 'off'; icon?: string; children: ReactNode }) {
  return <span className={`status ${tone}`}><Icon name={icon ?? STATUS_ICON[tone]} size={14} />{children}</span>;
}

export function EmptyState({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty-state">
      <strong>{title}</strong>
      {children && <span>{children}</span>}
      {action}
    </div>
  );
}

export function Loading({ label = 'Carregando…' }: { label?: string }) {
  return (
    <div className="loading" role="status" aria-live="polite">
      <span className="spinner" aria-hidden="true" /> {label}
    </div>
  );
}

/** Esqueleto de carregamento: mostra a forma do conteúdo em vez de uma tela vazia ou "Nenhum…". */
export function Skeleton({ lines = 4, rows }: { lines?: number; rows?: boolean }) {
  return (
    <div className={`skeleton${rows ? ' rows' : ''}`} role="status" aria-live="polite" aria-label="Carregando">
      {Array.from({ length: lines }, (_, i) => <i key={i} />)}
    </div>
  );
}

// :disabled também cobre campos desativados por um <fieldset disabled>.
const FOCUSABLE = 'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';

/**
 * Diálogo modal acessível: prende o foco enquanto aberto, Esc fecha (só o de cima), devolve o foco ao sair.
 * Foco inicial: elemento com data-autofocus, senão o 1º campo, senão o botão de cancelar (nunca a ação destrutiva).
 * `closeOnBackdrop={false}` em formulários: um clique fora não descarta o que foi digitado.
 */
export function Modal({ title, onClose, children, footer, wide, closeOnBackdrop = true }: {
  title: string; onClose: () => void; children: ReactNode; footer?: ReactNode; wide?: boolean; closeOnBackdrop?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();
  // onClose muda a cada renderização do pai; guardar numa ref evita refocar o 1º campo a cada tecla.
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const root = ref.current;
    const first =
      root?.querySelector<HTMLElement>('[data-autofocus]') ??
      root?.querySelector<HTMLElement>('input:not(:disabled):not([type="hidden"]), select:not(:disabled), textarea:not(:disabled)') ??
      root?.querySelector<HTMLElement>('button[data-close]') ??
      root?.querySelector<HTMLElement>(FOCUSABLE) ??
      root;
    first?.focus();
    const onKey = (e: KeyboardEvent) => {
      const dialogs = document.querySelectorAll('[role="dialog"]');
      const isTop = dialogs[dialogs.length - 1] === ref.current;
      if (!isTop) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        closeRef.current();
      } else if (e.key === 'Tab' && ref.current) {
        const items = Array.from(ref.current.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => el.offsetParent !== null);
        if (!items.length) return;
        const firstEl = items[0];
        const lastEl = items[items.length - 1];
        if (!ref.current.contains(document.activeElement)) {
          // O foco escapou do diálogo (ex.: clique fora): volta para dentro.
          e.preventDefault();
          firstEl.focus();
        } else if (e.shiftKey && document.activeElement === firstEl) {
          e.preventDefault();
          lastEl.focus();
        } else if (!e.shiftKey && document.activeElement === lastEl) {
          e.preventDefault();
          firstEl.focus();
        }
      }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      previous?.focus();
    };
  }, []);
  // Portal no <body>: o diálogo não fica dentro de formulários nem de áreas animadas/roláveis da página.
  return createPortal(
    <div className="modal-backdrop" onMouseDown={(e) => { if (closeOnBackdrop && e.target === e.currentTarget) onClose(); }}>
      <div className={`modal${wide ? ' wide' : ''}`} role="dialog" aria-modal="true" aria-labelledby={titleId} ref={ref} tabIndex={-1}>
        <div className="modal-head">
          <h2 id={titleId}>{title}</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Fechar"><Icon name="x" size={18} /></button>
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}

/** Confirmação de ação destrutiva/sensível. O foco começa em "Cancelar": um Enter acidental não confirma. */
export function ConfirmDialog({ title, message, confirmLabel, danger, busy, onConfirm, onCancel }: {
  title: string; message: ReactNode; confirmLabel: string; danger?: boolean; busy?: boolean; onConfirm: () => void; onCancel: () => void;
}) {
  return (
    <Modal title={title} onClose={onCancel} footer={<>
      <button type="button" className="btn" data-close data-autofocus onClick={onCancel}>Voltar</button>
      <Button variant={danger ? 'danger' : 'primary'} busy={busy} onClick={onConfirm}>{confirmLabel}</Button>
    </>}>
      <div className="muted">{message}</div>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Avisos temporários (feedback de ação): um só lugar na tela, para todas as páginas.
// ---------------------------------------------------------------------------
interface ToastMsg { id: number; text: string; tone: 'ok' | 'error' }
const ToastCtx = createContext<((text: string, tone?: 'ok' | 'error') => void) | null>(null);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [msg, setMsg] = useState<ToastMsg | null>(null);
  const show = useCallback((text: string, tone: 'ok' | 'error' = 'ok') => setMsg({ id: Date.now(), text, tone }), []);
  useEffect(() => {
    if (!msg) return;
    const t = setTimeout(() => setMsg(null), 4000);
    return () => clearTimeout(t);
  }, [msg]);
  return (
    <ToastCtx.Provider value={show}>
      {children}
      <div aria-live="polite" role="status">
        {msg && (
          <div key={msg.id} className={`toast${msg.tone === 'error' ? ' error' : ''}`}>
            <Icon name={msg.tone === 'error' ? 'alert' : 'check'} size={16} /> {msg.text}
          </div>
        )}
      </div>
    </ToastCtx.Provider>
  );
}

/** Mostra um aviso curto. `node` é mantido por compatibilidade (o aviso é desenhado pelo ToastProvider). */
export function useToast() {
  const show = useContext(ToastCtx);
  return { show: (text: string | null, tone?: 'ok' | 'error') => { if (text) show?.(text, tone); }, node: null as ReactNode };
}
