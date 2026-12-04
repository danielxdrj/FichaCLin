import { NavLink, useParams } from 'react-router-dom';
import { PageHead } from '../../components/ui';
import { AccountTab, AppearanceTab, SecurityTab } from '../Settings';

const TABS = [
  { key: 'dados', label: 'Minha conta' },
  { key: 'seguranca', label: 'Segurança' },
  { key: 'aparencia', label: 'Aparência' },
];

/**
 * Workspace · Minha conta: os dados, a segurança e a aparência da PRÓPRIA pessoa (os mesmos do Sistema).
 * Ficam aqui também porque um Master que não atende em nenhuma clínica nunca abre o Sistema.
 */
export function WorkspaceAccountPage() {
  const { tab = 'dados' } = useParams();
  const current = TABS.some((t) => t.key === tab) ? tab : 'dados';
  return (
    <>
      <PageHead title="Minha conta" subtitle="Seus dados de acesso, a verificação em duas etapas e a aparência. Valem no Workspace e no Sistema." />
      <nav className="tabs" aria-label="Seções da minha conta">
        {TABS.map((t) => (
          <NavLink key={t.key} to={t.key === 'dados' ? '/workspace/conta' : `/workspace/conta/${t.key}`} end
            className={() => `tab ${current === t.key ? 'active' : ''}`} aria-current={current === t.key ? 'page' : undefined}>{t.label}</NavLink>
        ))}
      </nav>
      {current === 'dados' && <AccountTab />}
      {current === 'seguranca' && <SecurityTab personalOnly />}
      {current === 'aparencia' && <AppearanceTab personalOnly />}
    </>
  );
}
