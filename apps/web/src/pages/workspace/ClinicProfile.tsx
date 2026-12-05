import { useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { api, put } from '../../lib/api';
import { useSession } from '../../lib/session';
import { useWorkspace } from '../../components/WorkspaceLayout';
import { Button, Card, ErrorAlert, PageHead, Skeleton, useToast } from '../../components/ui';
import { ClinicFields } from './ClinicData';

/**
 * Workspace · Dados da clínica: a CLÍNICA é a conta (a empresa). Aqui ficam o nome, a razão social, o CNPJ, os
 * contatos, o endereço e o responsável técnico. Cada unidade tem os próprios dados em Unidades › Dados.
 */
export function WorkspaceClinicProfilePage() {
  const { accountId, overview, reload } = useWorkspace();
  const { refresh } = useSession();
  const toast = useToast();
  const [c, setC] = useState<Record<string, any> | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const writable = overview.account.writable;

  useEffect(() => {
    setC(null);
    api(`/workspace/accounts/${accountId}/clinic`).then(setC).catch(setError);
  }, [accountId]);

  if (!c) return error ? <ErrorAlert error={error} /> : <Skeleton lines={8} />;
  const set = (k: string, v: unknown) => setC({ ...c, [k]: v });
  const setAddr = (k: string, v: string) => setC({ ...c, address: { ...c.address, [k]: v } });

  async function save(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await put(`/workspace/accounts/${accountId}/clinic`, c);
      // O nome da clínica aparece no menu do Workspace e na lista de contas de quem administra mais de uma.
      await Promise.all([reload(), refresh()]);
      toast.show('Dados da clínica salvos');
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <PageHead title="Dados da clínica"
        subtitle={<>A empresa: vale para todas as unidades. Os dados de cada unidade (endereço, telefone, logotipo) ficam em <Link to="/workspace/unidades">Unidades</Link>.</>} />
      <form className="stack" onSubmit={save}>
        <Card title="Clínica">
          {!writable && <p className="subtle" style={{ marginBottom: 12 }}>A conta está em somente leitura: os dados não podem ser alterados agora.</p>}
          <fieldset disabled={!writable} style={{ border: 0, padding: 0, margin: 0 }}>
            <ClinicFields c={c} set={set} setAddr={setAddr} kind="clinica" />
          </fieldset>
          {writable && (
            <div className="row" style={{ marginTop: 16, justifyContent: 'flex-end' }}>
              <Button type="submit" variant="primary" busy={busy} busyLabel="Salvando…">Salvar alterações</Button>
            </div>
          )}
          <div style={{ marginTop: 12 }}><ErrorAlert error={error} /></div>
        </Card>
      </form>
    </>
  );
}
