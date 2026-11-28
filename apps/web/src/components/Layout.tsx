import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { post } from '../lib/api';
import { initials, ROLE_LABEL } from '../lib/format';
import { useSession } from '../lib/session';
import { useAppearance } from '../lib/appearance';
import { clinicColorHex } from '../lib/clinic-identity';
import { BrandMark, Icon } from './Icon';

const COLLAPSE_KEY = 'fichaclin-sidebar-collapsed';

function readCollapsed(): boolean {
  try {
    return localStorage.getItem(COLLAPSE_KEY) === '1';
  } catch {
    return false;
  }
}

interface NavEntry {
  to: string;
  icon: string;
  label: string;
  end?: boolean;
}

/** Primeiro nome, sem "Dr."/"Dra." (cabe no botão da conta). */
function firstName(name: string): string {
  return name.replace(/^(Dra?\.|Sra?\.)\s+/i, '').split(/\s+/)[0] ?? name;
}

/** Identidade do consultório: logotipo, ou monograma na cor da marca definida pelo proprietário. */
function ClinicMark({ name, logoVersion, colorKey }: { name: string; logoVersion: string | null; colorKey: string | null }) {
  const brand = clinicColorHex(colorKey);
  return (
    <div className={`clinic-mark${logoVersion ? ' has-logo' : ''}`} aria-hidden="true"
      style={!logoVersion && brand ? { background: brand, color: '#ffffff' } : undefined}>
      {logoVersion ? <img src={`/api/clinic/logo?v=${logoVersion}`} alt="" /> : initials(name)}
    </div>
  );
}

/** Menu da conta (layout com menu superior): dados da pessoa, configurações, troca de consultório e sair. */
function AccountMenu({ name, detail, role, canSwitch, onSwitch, onLogout }: {
  name: string; detail: string; role: string; canSwitch: boolean; onSwitch: () => void; onLogout: () => void;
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
          <Link to="/configuracoes" className="menu-link"><Icon name="settings" size={16} /> Configurações</Link>
          <Link to="/configuracoes/aparencia" className="menu-link"><Icon name="palette" size={16} /> Aparência</Link>
          {canSwitch && (
            <button type="button" className="menu-link" onClick={onSwitch}><Icon name="swap" size={16} /> Trocar consultório</button>
          )}
          <div className="divider" />
          <button type="button" className="menu-link" onClick={onLogout}><Icon name="logout" size={16} /> Sair</button>
          <div className="product-mark"><BrandMark size={16} /> <span>Fichaclin</span></div>
        </div>
      )}
    </div>
  );
}

/**
 * Estrutura da aplicação. A posição do menu é preferência pessoal (Configurações · Aparência):
 * - Lateral (padrão): identidade do consultório no topo do menu, módulos, e conta no rodapé; pode ser recolhido.
 * - Superior: uma barra com a identidade do consultório, os módulos, a busca e o menu da conta; o conteúdo
 *   fica centralizado e alinhado à barra.
 * Abaixo de 768px vale sempre a navegação de celular (barra com o botão de menu e gaveta), qualquer que seja a
 * preferência. A visibilidade dos itens segue as permissões, mas a proteção real está na API.
 */
export function Layout() {
  const { me, can, refresh } = useSession();
  const { appearance } = useAppearance();
  const navigate = useNavigate();
  const location = useLocation();
  const [collapsed, setCollapsed] = useState(readCollapsed);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [quick, setQuick] = useState('');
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

  if (!me?.current) return null;
  const cur = me.current;
  const clinic = me.clinics.find((c) => c.id === cur.clinicId);
  const clinicName = clinic?.name ?? 'Fichaclin';
  const top = appearance.menu === 'superior';
  const sideCollapsed = collapsed && !top;
  const suspended = cur.billingStatus === 'suspended';
  const trialEnded = suspended && cur.suspensionReason === 'trial_expired';
  const trialEnding = cur.billingStatus === 'trial' && cur.trialDaysLeft !== null && cur.trialDaysLeft <= 2;
  // Na própria lista de pacientes a busca da página já faz esse papel.
  const showSearch = can('patients:read') && location.pathname !== '/pacientes';

  const nav: NavEntry[] = [
    { to: '/', icon: 'home', label: 'Início', end: true },
    ...(can('patients:read') ? [{ to: '/pacientes', icon: 'users', label: 'Pacientes' }, { to: '/agenda', icon: 'calendar', label: 'Agenda' }] : []),
    { to: '/suporte', icon: 'lifebuoy', label: 'Suporte' },
    ...(can('audit:read') ? [{ to: '/auditoria', icon: 'eye', label: 'Auditoria' }] : []),
  ];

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

  async function switchClinic() {
    try {
      await post('/auth/leave-clinic');
    } finally {
      await refresh();
      navigate('/');
    }
  }

  function search(e: FormEvent) {
    e.preventDefault();
    const q = quick.trim();
    navigate(q ? `/pacientes?q=${encodeURIComponent(q)}` : '/pacientes');
    setQuick('');
  }

  // Em Configurações › Aparência, só o atalho "Aparência" fica marcado (não os dois).
  const onAppearance = location.pathname.startsWith('/configuracoes/aparencia');
  const item = (n: NavEntry) => (
    <NavLink key={n.to} to={n.to} end={n.end}
      className={({ isActive }) => `nav-item ${isActive && !(n.to === '/configuracoes' && onAppearance) ? 'active' : ''}`}
      title={sideCollapsed ? n.label : undefined} aria-label={sideCollapsed ? n.label : undefined}>
      <Icon name={n.icon} /> <span className="nav-label">{n.label}</span>
    </NavLink>
  );

  const searchForm = (extra = '', placeholder = 'Buscar paciente por nome, CPF ou telefone') => (
    <form className={`topbar-search${extra}`} role="search" onSubmit={search}>
      <Icon name="search" size={16} />
      <input className="input" type="search" value={quick} onChange={(e) => setQuick(e.target.value)}
        placeholder={placeholder} aria-label="Buscar paciente por nome, CPF ou telefone" />
    </form>
  );

  const trialText = trialEnded
    ? 'Teste encerrado'
    : cur.trialDaysLeft === null
      ? 'Teste grátis'
      : cur.trialDaysLeft === 0
        ? 'Teste termina hoje'
        : `Teste grátis · ${cur.trialDaysLeft} ${cur.trialDaysLeft === 1 ? 'dia' : 'dias'}`;
  const trialPill = (cur.billingStatus === 'trial' || trialEnded) && (
    <NavLink to="/configuracoes/plano" className={`trial-pill${trialEnded ? ' ended' : trialEnding ? ' ending' : ''}`}>
      <Icon name="clock" size={14} /> <span className="trial-text">{trialText}</span>
    </NavLink>
  );

  return (
    <div className={`shell ${top ? 'menu-top' : 'menu-side'}${sideCollapsed ? ' collapsed' : ''}${drawerOpen ? ' drawer-open' : ''}`}>
      <a href="#conteudo" className="skip-link">Pular para o conteúdo</a>
      {drawerOpen && <button className="drawer-backdrop" aria-label="Fechar menu" onClick={() => setDrawerOpen(false)} />}

      {/* Menu lateral; no celular é a gaveta (também no layout com menu superior). */}
      <aside className="sidebar" aria-label="Menu principal">
        <div className="sidebar-head">
          <div className="clinic-id" title={sideCollapsed ? clinicName : undefined}>
            <ClinicMark name={clinicName} logoVersion={cur.logoVersion} colorKey={cur.accentColor} />
            <div className="clinic-id-text">
              <strong>{clinicName}</strong>
              <span>{ROLE_LABEL[cur.role]}</span>
            </div>
          </div>
          <button className="icon-btn collapse-btn" onClick={toggleCollapsed}
            aria-label={sideCollapsed ? 'Expandir menu' : 'Recolher menu'} title={sideCollapsed ? 'Expandir menu' : 'Recolher menu'}>
            <Icon name={sideCollapsed ? 'expand' : 'collapse'} size={16} />
          </button>
        </div>

        <nav className="sidebar-nav">{nav.map(item)}</nav>

        <div className="sidebar-footer">
          <div className="user" title={sideCollapsed ? `${me.user.name} · ${ROLE_LABEL[cur.role]}` : undefined}>
            <div className="user-text" style={{ minWidth: 0 }}>
              <strong>{me.user.name}</strong>
              <small>{me.user.cro ?? me.user.email}</small>
            </div>
          </div>
          {item({ to: '/configuracoes', icon: 'settings', label: 'Configurações' })}
          {/* Atalho para a aparência pessoal (o menu superior tem o mesmo, no menu da conta). */}
          {item({ to: '/configuracoes/aparencia', icon: 'palette', label: 'Aparência' })}
          {me.clinics.length > 1 && (
            <button className="nav-item" onClick={switchClinic} title={sideCollapsed ? 'Trocar consultório' : undefined} aria-label={sideCollapsed ? 'Trocar consultório' : undefined}>
              <Icon name="swap" /> <span className="nav-label">Trocar consultório</span>
            </button>
          )}
          <button className="nav-item" onClick={logout} title={sideCollapsed ? 'Sair' : undefined} aria-label={sideCollapsed ? 'Sair' : undefined}>
            <Icon name="logout" /> <span className="nav-label">Sair</span>
          </button>
          <div className="product-mark"><BrandMark size={16} /> <span>Fichaclin</span></div>
        </div>
      </aside>

      <div className="main">
        {top && (
          <header className="topnav">
            <div className="topnav-inner">
              <Link to="/" className="topnav-brand" title={clinicName}>
                <ClinicMark name={clinicName} logoVersion={cur.logoVersion} colorKey={cur.accentColor} />
                <span className="topnav-brand-text">
                  <strong>{clinicName}</strong>
                  <span>{ROLE_LABEL[cur.role]}</span>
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
                {showSearch && searchForm(' topnav-search', 'Buscar paciente')}
                {showSearch && (
                  <Link to="/pacientes" className="icon-btn topnav-search-btn" aria-label="Buscar paciente" title="Buscar paciente">
                    <Icon name="search" />
                  </Link>
                )}
                {trialPill}
                <AccountMenu name={me.user.name} detail={me.user.cro ?? me.user.email} role={`${ROLE_LABEL[cur.role]} · ${clinicName}`}
                  canSwitch={me.clinics.length > 1} onSwitch={switchClinic} onLogout={logout} />
              </div>
            </div>
          </header>
        )}
        {/* Barra superior do layout com menu lateral; no celular, a barra de qualquer layout. */}
        <header className="topbar">
          <button className="icon-btn menu-btn" onClick={() => setDrawerOpen(true)} aria-label="Abrir menu" aria-expanded={drawerOpen}>
            <Icon name="menu" />
          </button>
          {showSearch && searchForm()}
          <div className="topbar-right">{trialPill}</div>
        </header>
        {trialEnded && (
          <div className="notice-bar danger" role="alert">
            <Icon name="lock" size={16} />
            <span><strong>O período de teste terminou.</strong> Os dados continuam disponíveis para consulta e exportação.</span>
            <span className="spacer" />
            <NavLink to="/configuracoes/plano">Contratar</NavLink>
          </div>
        )}
        {suspended && !trialEnded && (
          <div className="notice-bar danger" role="alert">
            <Icon name="lock" size={16} />
            <span><strong>Consultório suspenso por inadimplência.</strong> Acesso somente leitura; a exportação e o suporte continuam disponíveis.</span>
          </div>
        )}
        {trialEnding && (
          <div className="notice-bar warning" role="status">
            <Icon name="clock" size={16} />
            <span><strong>{cur.trialDaysLeft === 0 ? 'O teste grátis termina hoje.' : `Faltam ${cur.trialDaysLeft} ${cur.trialDaysLeft === 1 ? 'dia' : 'dias'} de teste grátis.`}</strong>{' '}
              Depois disso, os dados ficam disponíveis só para consulta e exportação.</span>
            <span className="spacer" />
            <NavLink to="/configuracoes/plano">Ver como contratar</NavLink>
          </div>
        )}
        {!me.mfa.enabled && !suspended && (
          <div className="notice-bar" role="note">
            <Icon name="shield" size={16} />
            <span>Proteja sua conta com a verificação em duas etapas.</span>
            <span className="spacer" />
            <NavLink to="/configuracoes/seguranca">Ativar</NavLink>
          </div>
        )}
        <main className="content" id="conteudo" ref={mainRef} tabIndex={-1}>
          <Outlet />
        </main>
      </div>
    </div>
  );
}
