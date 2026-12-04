import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom';
import { post } from '../lib/api';
import { initials } from '../lib/format';
import { useSession } from '../lib/session';
import { useAppearance } from '../lib/appearance';
import { rememberArea, type Area } from '../lib/area';
import { BrandMark, Icon } from './Icon';
import { Segmented, useToast } from './ui';

const COLLAPSE_KEY = 'fichaclin-sidebar-collapsed';

function readCollapsed(): boolean {
  try {
    return localStorage.getItem(COLLAPSE_KEY) === '1';
  } catch {
    return false;
  }
}

export interface NavEntry {
  to: string;
  icon: string;
  label: string;
  end?: boolean;
}

export interface ShellAction {
  icon: string;
  label: string;
  onClick: () => void;
}

/** Primeiro nome, sem "Dr."/"Dra." (cabe no botão da conta). */
function firstName(name: string): string {
  return name.replace(/^(Dra?\.|Sra?\.)\s+/i, '').split(/\s+/)[0] ?? name;
}

/**
 * Troca de área para quem é Master: Workspace (gestão da conta) ou Sistema (atendimento).
 * Entrar no Sistema exige função em alguma clínica; sem função, a pessoa é levada a definir a própria.
 */
export function useGoToArea() {
  const { me } = useSession();
  const navigate = useNavigate();
  const toast = useToast();
  return (area: Area) => {
    if (area === 'sistema' && me && !me.current && me.clinics.length === 0) {
      toast.show('Você ainda não atende em nenhuma clínica. Defina a sua função para entrar no Sistema.', 'error');
      navigate(`/workspace/pessoas?pessoa=${me.user.id}`);
      return;
    }
    rememberArea(area);
    navigate(area === 'workspace' ? '/workspace' : '/');
  };
}

/** Menu da conta (layout com menu superior): dados da pessoa, atalhos pessoais, ações e sair. */
function AccountMenu({ name, detail, role, links, actions, onLogout }: {
  name: string; detail: string; role: string; links: NavEntry[]; actions: ShellAction[]; onLogout: () => void;
}) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const location = useLocation();

  useEffect(() => setOpen(false), [location.pathname]);
  useEffect(() => {
    if (!open) return;
    wrap.current?.querySelector<HTMLElement>('.popover .menu-link')?.focus();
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
    // Fecha quando o foco sai pelo teclado; clique fora é tratado pelo mousedown (ver AppearanceMenu).
    <div className="account-menu" ref={wrap}
      onBlur={(e) => { if (open && e.relatedTarget && !wrap.current?.contains(e.relatedTarget as Node)) setOpen(false); }}>
      <button ref={trigger} type="button" className="account-trigger" aria-expanded={open} aria-controls={panelId}
        aria-label={`Conta: ${name}`} onClick={() => setOpen((o) => !o)}>
        <span className="account-avatar" aria-hidden="true">{initials(name)}</span>
        <span className="account-name" aria-hidden="true">{firstName(name)}</span>
        <Icon name="chevronDown" size={14} />
      </button>
      {open && (
        <div id={panelId} className="popover account-popover">
          <div className="popover-head">
            <strong>{name}</strong>
            <small>{detail}</small>
            <small>{role}</small>
          </div>
          {links.map((l) => (
            <Link key={l.to} to={l.to} className="menu-link"><Icon name={l.icon} size={16} /> {l.label}</Link>
          ))}
          {actions.map((a) => (
            <button key={a.label} type="button" className="menu-link" onClick={() => { setOpen(false); a.onClick(); }}>
              <Icon name={a.icon} size={16} /> {a.label}
            </button>
          ))}
          <div className="divider" />
          <button type="button" className="menu-link" onClick={onLogout}><Icon name="logout" size={16} /> Sair</button>
          <div className="product-mark"><BrandMark size={16} /> <span>Fichaclin</span></div>
        </div>
      )}
    </div>
  );
}

/**
 * Estrutura comum às duas áreas (Sistema e Workspace). A posição do menu é preferência pessoal (Aparência):
 * - Lateral (padrão): identidade no topo do menu, módulos, e conta no rodapé; pode ser recolhido.
 * - Superior: uma barra com a identidade, os módulos, as ferramentas e o menu da conta; o conteúdo fica
 *   centralizado e alinhado à barra.
 * Abaixo de 768px vale sempre a navegação de celular (barra com o botão de menu e gaveta), qualquer que seja a
 * preferência. Quem é Master vê a troca "Workspace | Sistema"; para os demais ela não existe.
 */
export function Shell({ area, brand, nav, personal, actions = [], user, search, searchShortcut, pill, notices, children }: {
  area: Area;
  /** Identidade no topo: o consultório (Sistema) ou a conta (Workspace). */
  brand: { name: string; subtitle: string; mark: ReactNode; home: string };
  nav: NavEntry[];
  /** Atalhos pessoais (rodapé do menu lateral e menu da conta). */
  personal: NavEntry[];
  /** Ações antes de "Sair" (ex.: trocar consultório). */
  actions?: ShellAction[];
  user: { name: string; detail: string; role: string };
  /** Busca da área: 'bar' na barra do menu lateral (e no celular), 'nav' no menu superior. */
  search?: (variant: 'bar' | 'nav') => ReactNode;
  searchShortcut?: ReactNode;
  pill?: ReactNode;
  notices?: ReactNode;
  children: ReactNode;
}) {
  const { me, refresh } = useSession();
  const { appearance } = useAppearance();
  const navigate = useNavigate();
  const location = useLocation();
  const goToArea = useGoToArea();
  const [collapsed, setCollapsed] = useState(readCollapsed);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const mainRef = useRef<HTMLElement>(null);
  const firstRender = useRef(true);

  // Ao navegar: fecha a gaveta e leva o foco ao conteúdo (leitores de tela anunciam a nova página).
  useEffect(() => {
    setDrawerOpen(false);
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    mainRef.current?.focus({ preventScroll: true });
    window.scrollTo({ top: 0 });
  }, [location.pathname]);

  useEffect(() => {
    if (!drawerOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setDrawerOpen(false); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [drawerOpen]);

  const top = appearance.menu === 'superior';
  const sideCollapsed = collapsed && !top;
  const isMaster = Boolean(me?.masterOf.length);
  const otherArea: Area = area === 'workspace' ? 'sistema' : 'workspace';
  const switchAction: ShellAction = {
    icon: otherArea === 'workspace' ? 'grid' : 'tooth',
    label: otherArea === 'workspace' ? 'Ir para o Workspace' : 'Ir para o Sistema',
    onClick: () => goToArea(otherArea),
  };
  const areaSwitch = isMaster && (
    <div className="area-switch">
      <Segmented<Area> label="Área" value={area} onChange={goToArea} options={[['workspace', 'Workspace'], ['sistema', 'Sistema']]} />
    </div>
  );

  function toggleCollapsed() {
    const next = !collapsed;
    setCollapsed(next);
    try {
      localStorage.setItem(COLLAPSE_KEY, next ? '1' : '0');
    } catch {
      /* preferência só nesta sessão */
    }
  }

  async function logout() {
    try {
      await post('/auth/logout');
    } finally {
      await refresh();
      navigate('/');
    }
  }

  // Um atalho mais específico aberto (ex.: Configurações › Aparência) marca só ele, não também o geral.
  const entries = [...nav, ...personal];
  const item = (n: NavEntry) => {
    const shadowed = entries.some((o) => o.to !== n.to && o.to.startsWith(`${n.to}/`) && location.pathname.startsWith(o.to));
    return (
      <NavLink key={n.to} to={n.to} end={n.end}
        className={({ isActive }) => `nav-item ${isActive && !shadowed ? 'active' : ''}`}
        title={sideCollapsed ? n.label : undefined} aria-label={sideCollapsed ? n.label : undefined}>
        <Icon name={n.icon} /> <span className="nav-label">{n.label}</span>
      </NavLink>
    );
  };
  const action = (a: ShellAction, extra = '') => (
    <button key={a.label} className={`nav-item${extra}`} onClick={a.onClick}
      title={sideCollapsed ? a.label : undefined} aria-label={sideCollapsed ? a.label : undefined}>
      <Icon name={a.icon} /> <span className="nav-label">{a.label}</span>
    </button>
  );
  const barSearch = search?.('bar');

  return (
    <div className={`shell ${top ? 'menu-top' : 'menu-side'}${sideCollapsed ? ' collapsed' : ''}${drawerOpen ? ' drawer-open' : ''}`}>
      <a href="#conteudo" className="skip-link">Pular para o conteúdo</a>
      {drawerOpen && <button className="drawer-backdrop" aria-label="Fechar menu" onClick={() => setDrawerOpen(false)} />}

      {/* Menu lateral; no celular é a gaveta (também no layout com menu superior). */}
      <aside className="sidebar" aria-label="Menu principal">
        <div className="sidebar-head">
          <div className="clinic-id" title={sideCollapsed ? brand.name : undefined}>
            {brand.mark}
            <div className="clinic-id-text">
              <strong>{brand.name}</strong>
              <span>{brand.subtitle}</span>
            </div>
          </div>
          <button className="icon-btn collapse-btn" onClick={toggleCollapsed}
            aria-label={sideCollapsed ? 'Expandir menu' : 'Recolher menu'} title={sideCollapsed ? 'Expandir menu' : 'Recolher menu'}>
            <Icon name={sideCollapsed ? 'expand' : 'collapse'} size={16} />
          </button>
        </div>
        {areaSwitch}

        <nav className="sidebar-nav">{nav.map(item)}</nav>

        <div className="sidebar-footer">
          <div className="user" title={sideCollapsed ? `${user.name} · ${brand.subtitle}` : undefined}>
            <div className="user-text" style={{ minWidth: 0 }}>
              <strong>{user.name}</strong>
              <small>{user.detail}</small>
            </div>
          </div>
          {personal.map(item)}
          {/* Com o menu recolhido a troca de área vira um botão (o controle "Workspace | Sistema" não cabe). */}
          {isMaster && action(switchAction, ' only-collapsed')}
          {actions.map((a) => action(a))}
          {action({ icon: 'logout', label: 'Sair', onClick: logout })}
          <div className="product-mark"><BrandMark size={16} /> <span>Fichaclin</span></div>
        </div>
      </aside>

      <div className="main">
        {top && (
          <header className="topnav">
            <div className="topnav-inner">
              <Link to={brand.home} className="topnav-brand" title={brand.name}>
                {brand.mark}
                <span className="topnav-brand-text">
                  <strong>{brand.name}</strong>
                  <span>{brand.subtitle}</span>
                </span>
              </Link>
              <nav className="topnav-nav" aria-label="Menu principal">
                {nav.map((n) => (
                  <NavLink key={n.to} to={n.to} end={n.end} className={({ isActive }) => `topnav-item${isActive ? ' active' : ''}`}>
                    {n.label}
                  </NavLink>
                ))}
              </nav>
              <div className="topnav-tools">
                {areaSwitch}
                {search?.('nav')}
                {searchShortcut}
                {pill}
                <AccountMenu name={user.name} detail={user.detail} role={user.role} links={personal}
                  actions={[...(isMaster ? [switchAction] : []), ...actions]} onLogout={logout} />
              </div>
            </div>
          </header>
        )}
        {/* Barra superior do layout com menu lateral; no celular, a barra de qualquer layout. */}
        <header className={`topbar${area === 'workspace' && !pill ? ' empty' : ''}`}>
          <button className="icon-btn menu-btn" onClick={() => setDrawerOpen(true)} aria-label="Abrir menu" aria-expanded={drawerOpen}>
            <Icon name="menu" />
          </button>
          {barSearch}
          <div className="topbar-right">{pill}</div>
        </header>
        {notices}
        <main className="content" id="conteudo" ref={mainRef} tabIndex={-1}>
          {children}
        </main>
      </div>
    </div>
  );
}
