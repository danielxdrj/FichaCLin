import { useState, type FormEvent } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { post } from '../lib/api';
import { initials, ROLE_LABEL } from '../lib/format';
import { useSession } from '../lib/session';
import { rememberArea } from '../lib/area';
import { clinicColorHex } from '../lib/clinic-identity';
import { Icon } from './Icon';
import { Shell, type NavEntry } from './Shell';

/** Identidade do consultório: logotipo, ou monograma na cor da marca definida por quem administra a conta. */
function ClinicMark({ name, logoVersion, colorKey }: { name: string; logoVersion: string | null; colorKey: string | null }) {
  const brand = clinicColorHex(colorKey);
  return (
    <div className={`clinic-mark${logoVersion ? ' has-logo' : ''}`} aria-hidden="true"
      style={!logoVersion && brand ? { background: brand, color: '#ffffff' } : undefined}>
      {logoVersion ? <img src={`/api/clinic/logo?v=${logoVersion}`} alt="" /> : initials(name)}
    </div>
  );
}

/**
 * Sistema (atendimento) de um consultório: pacientes, agenda, prontuário, suporte e as configurações de cada pessoa.
 * A gestão (pessoas e acessos, dados da clínica, automações, auditoria, assinatura) fica no Workspace, só para
 * Masters. A visibilidade dos itens segue as permissões, mas a proteção real está na API.
 */
export function Layout() {
  const { me, can, refresh } = useSession();
  const navigate = useNavigate();
  const location = useLocation();
  const [quick, setQuick] = useState('');

  if (!me?.current) return null;
  const cur = me.current;
  const clinic = me.clinics.find((c) => c.id === cur.clinicId);
  const clinicName = clinic?.name ?? 'Fichaclin';
  const roleText = `${ROLE_LABEL[cur.role] ?? cur.role}${cur.master ? ' · Master' : ''}`;
  const suspended = cur.billingStatus === 'suspended';
  const trialEnded = suspended && cur.suspensionReason === 'trial_expired';
  const planRequired = suspended && cur.suspensionReason === 'plan_required';
  const canceled = suspended && cur.suspensionReason === 'canceled';
  const trialEnding = cur.billingStatus === 'trial' && cur.trialDaysLeft !== null && cur.trialDaysLeft <= 2;
  // Na própria lista de pacientes a busca da página já faz esse papel.
  const showSearch = can('patients:read') && location.pathname !== '/pacientes';

  const nav: NavEntry[] = [
    { to: '/', icon: 'home', label: 'Início', end: true },
    ...(can('patients:read') ? [{ to: '/pacientes', icon: 'users', label: 'Pacientes' }, { to: '/agenda', icon: 'calendar', label: 'Agenda' }] : []),
    { to: '/suporte', icon: 'lifebuoy', label: 'Suporte' },
  ];

  async function switchClinic() {
    // Quem é Master volta ao seletor de consultório, não ao Workspace.
    rememberArea('sistema');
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
  // A assinatura é da conta: quem cuida dela é o Master, no Workspace. Para os demais o aviso é só informativo.
  const trialClass = `trial-pill${trialEnded ? ' ended' : trialEnding ? ' ending' : ''}`;
  const trialContent = <><Icon name="clock" size={14} /> <span className="trial-text">{trialText}</span></>;
  const trialPill = (cur.billingStatus === 'trial' || trialEnded) && (
    cur.master ? <NavLink to="/workspace/plano" className={trialClass}>{trialContent}</NavLink> : <span className={trialClass}>{trialContent}</span>
  );

  return (
    <Shell area="sistema"
      brand={{
        name: clinicName, subtitle: roleText, home: '/',
        mark: <ClinicMark name={clinicName} logoVersion={cur.logoVersion} colorKey={cur.accentColor} />,
      }}
      nav={nav}
      personal={[
        { to: '/configuracoes', icon: 'settings', label: 'Configurações' },
        { to: '/configuracoes/aparencia', icon: 'palette', label: 'Aparência' },
      ]}
      actions={me.clinics.length > 1 ? [{ icon: 'swap', label: 'Trocar consultório', onClick: switchClinic }] : []}
      user={{ name: me.user.name, detail: me.user.cro ?? me.user.email, role: `${roleText} · ${clinicName}` }}
      search={showSearch ? (variant) => (variant === 'nav' ? searchForm(' topnav-search', 'Buscar paciente') : searchForm()) : undefined}
      searchShortcut={showSearch && (
        <Link to="/pacientes" className="icon-btn topnav-search-btn" aria-label="Buscar paciente" title="Buscar paciente">
          <Icon name="search" />
        </Link>
      )}
      pill={trialPill}
      notices={<>
        {planRequired && (
          <div className="notice-bar warning" role="status">
            <Icon name="info" size={16} />
            {cur.master
              ? <><span><strong>Escolha o plano da conta.</strong> Até lá, o consultório fica só para consulta.</span>
                  <span className="spacer" /><NavLink to="/workspace/plano">Escolher o plano</NavLink></>
              : <span><strong>A assinatura desta clínica não está ativa.</strong> Fale com o responsável.</span>}
          </div>
        )}
        {trialEnded && (
          <div className="notice-bar danger" role="alert">
            <Icon name="lock" size={16} />
            <span><strong>O período de teste terminou.</strong> Os dados continuam disponíveis para consulta e exportação.
              {!cur.master && ' Para continuar usando, fale com quem administra a conta.'}</span>
            {cur.master && <><span className="spacer" /><NavLink to="/workspace/plano">Assinar</NavLink></>}
          </div>
        )}
        {canceled && (
          <div className="notice-bar danger" role="alert">
            <Icon name="lock" size={16} />
            {cur.master
              ? <><span><strong>A assinatura foi cancelada.</strong> Os dados continuam disponíveis para consulta e exportação.</span>
                  <span className="spacer" /><NavLink to="/workspace/plano">Assinar de novo</NavLink></>
              : <span><strong>A assinatura desta clínica não está ativa.</strong> Fale com o responsável.</span>}
          </div>
        )}
        {suspended && !trialEnded && !planRequired && !canceled && (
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
            {cur.master && <><span className="spacer" /><NavLink to="/workspace/plano">Assinar</NavLink></>}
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
      </>}>
      <Outlet />
    </Shell>
  );
}
