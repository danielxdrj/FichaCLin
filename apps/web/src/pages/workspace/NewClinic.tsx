import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { post } from '../../lib/api';
import { formatPrice } from '../../lib/plans';
import { useWorkspace } from '../../components/WorkspaceLayout';
import { Button, Card, ErrorAlert, PageHead, useToast } from '../../components/ui';
import { ClinicFields } from './ClinicData';

/** Regras para criar mais uma clínica na conta (a API confere de novo). */
export function useClinicCreation() {
  const { overview } = useWorkspace();
  const { account, clinics } = overview;
  // O plano inclui uma clínica. As demais são adicionais (têm valor mensal próprio): exigem assinatura ativa e só
  // quem responde por ela cria.
  const extra = clinics.length >= account.includedClinics;
  const allowed = account.writable && (!extra || (account.billingStatus === 'active' && account.responsible));
  const reason = !account.writable ? 'A conta está em somente leitura: não é possível cadastrar unidades agora.'
    : allowed ? null
    : account.billingStatus === 'active' ? 'Uma unidade adicional muda o valor da assinatura: só quem responde por ela pode cadastrar.'
    : 'Durante o teste grátis a clínica tem uma unidade. Outras unidades ficam disponíveis com a assinatura ativa.';
  return { extra, allowed, reason };
}

/**
 * Workspace · Cadastrar clínica: o único lugar onde uma clínica nova entra na conta, já com os dados cadastrais
 * completos (controlador, responsável técnico e endereço). Clínica além das incluídas no plano tem valor mensal
 * próprio: a página mostra o valor e pede a confirmação antes de criar.
 */
export function WorkspaceNewClinicPage() {
  const { accountId, overview, reload } = useWorkspace();
  const { extra, allowed, reason } = useClinicCreation();
  const navigate = useNavigate();
  const toast = useToast();
  const [c, setC] = useState<Record<string, any>>({ name: '', address: {} });
  const [accept, setAccept] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const unitPriceCents = overview.account.additionalClinicPriceCents;
  const set = (k: string, v: unknown) => setC({ ...c, [k]: v });
  const setAddr = (k: string, v: string) => setC({ ...c, address: { ...c.address, [k]: v } });

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const r = await post<{ id: string }>(`/workspace/accounts/${accountId}/clinics`, { ...c, ...(extra ? { acceptExtraCost: accept } : {}) });
      await reload();
      toast.show(`Unidade ${String(c.name).trim()} cadastrada`);
      navigate(`/workspace/unidades/${r.id}`);
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  }

  return (
    <>
      <PageHead
        crumb={<><Link to="/workspace">Visão geral</Link> <span aria-hidden="true">/</span> Unidades</>}
        title="Cadastrar unidade"
        subtitle="Os dados de cada unidade ficam isolados: pacientes e prontuários de uma não aparecem na outra." />
      {!allowed ? (
        <Card>
          <p className="muted">{reason}</p>
          <div className="row" style={{ marginTop: 12 }}>
            <Link className="btn" to="/workspace">Voltar para a Visão geral</Link>
            {overview.account.responsible && overview.account.billingStatus !== 'active' && overview.account.writable && (
              <Link className="btn btn-primary" to="/workspace/plano">Plano e assinatura</Link>
            )}
          </div>
        </Card>
      ) : (
        <form className="stack" onSubmit={submit}>
          <Card title="Dados da unidade">
            <ClinicFields c={c} set={set} setAddr={setAddr} autoFocus />
            <p className="subtle" style={{ marginTop: 12 }}>
              Só o nome é obrigatório agora; o resto pode ser completado depois em Unidades › Dados e identidade, onde
              também ficam o logotipo e a cor da marca.
            </p>
          </Card>
          {extra && (
            <Card>
              <div className="alert info" role="note">
                <span>
                  <strong>Esta é uma unidade adicional.</strong> O plano inclui {overview.account.includedClinics === 1 ? 'uma unidade' : `${overview.account.includedClinics} unidades`};
                  {' '}cada adicional tem valor mensal próprio:{' '}
                  {unitPriceCents === null
                    ? 'o valor é sob consulta, e a equipe do Fichaclin informa antes de qualquer cobrança.'
                    : `${formatPrice(unitPriceCents)} por mês.`}{' '}
                  No meio do ciclo, entra só o proporcional aos dias que faltam.
                </span>
              </div>
              <label className="check" style={{ marginTop: 12 }}>
                <input type="checkbox" checked={accept} onChange={(e) => setAccept(e.target.checked)} required />
                <span>Entendi que esta unidade aumenta o valor mensal da assinatura.</span>
              </label>
            </Card>
          )}
          <ErrorAlert error={error} />
          <p className="subtle">Depois de cadastrar, libere a unidade para as pessoas em Usuários e acessos.</p>
          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <Link className="btn" to="/workspace">Cancelar</Link>
            <Button type="submit" variant="primary" busy={busy} busyLabel="Cadastrando…">Cadastrar unidade</Button>
          </div>
        </form>
      )}
    </>
  );
}
