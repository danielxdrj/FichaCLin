import { Link } from 'react-router-dom';
import { useSession } from '../lib/session';
import { lastAccount } from '../lib/area';
import { Icon } from './Icon';
import { Shell } from './Shell';
import { EmptyState, PageHead } from './ui';

/**
 * Sistema de quem é Master mas ainda não atende em nenhuma unidade. A troca "Workspace | Sistema" mostra o
 * Sistema selecionado (antes ela voltava para o Workspace sem trocar), e a página explica o que falta: definir a
 * própria função em uma unidade. Sem função, o Master não vê dados de pacientes.
 */
export function SystemWithoutRole() {
  const { me } = useSession();
  if (!me) return null;
  const account = me.masterOf.find((a) => a.accountId === lastAccount()) ?? me.masterOf[0];
  const name = account?.name ?? 'Fichaclin';
  return (
    <Shell area="sistema"
      brand={{
        name, subtitle: 'Sistema', home: '/',
        mark: <div className="clinic-mark" aria-hidden="true"><Icon name="tooth" size={18} /></div>,
      }}
      nav={[{ to: '/', icon: 'home', label: 'Início', end: true }]}
      personal={[
        { to: '/workspace/conta', icon: 'user', label: 'Minha conta' },
        { to: '/workspace/conta/aparencia', icon: 'palette', label: 'Aparência' },
      ]}
      user={{ name: me.user.name, detail: me.user.email, role: `Master · ${name}` }}>
      <PageHead title="Sistema" subtitle="O atendimento: pacientes, agenda e prontuário de cada unidade." />
      <div className="list-plain">
        <EmptyState title="Você ainda não atende em nenhuma unidade"
          action={<Link className="btn btn-primary" to={`/workspace/pessoas?pessoa=${me.user.id}`}>Definir minha função</Link>}>
          Como Master, você administra a conta pelo Workspace. Para entrar no atendimento, escolha a sua função
          (por exemplo, Dentista) em pelo menos uma unidade.
        </EmptyState>
      </div>
    </Shell>
  );
}
