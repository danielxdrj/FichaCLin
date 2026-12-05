import { useEffect, useState, type FormEvent } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import { ManagedClinic, useClinicApi } from '../../lib/managed';
import { useSession } from '../../lib/session';
import { deferFirstClinic } from '../../lib/area';
import { useWorkspace } from '../../components/WorkspaceLayout';
import { Button, Card, ErrorAlert, PageHead, Skeleton, useToast } from '../../components/ui';
import { ClinicFields } from './ClinicData';

/**
 * Workspace · Cadastre a sua clínica: logo depois de contratar o plano, o Master completa os dados da 1ª clínica
 * da conta (que nasceu no cadastro só com o nome). Pode adiar; o Workspace lembra com um aviso até completar.
 */
export function WorkspaceFirstClinicPage() {
  const { overview } = useWorkspace();
  const first = overview.clinics[0];
  if (!first) return <Navigate to="/workspace/unidades/nova" replace />;
  return (
    <ManagedClinic clinicId={first.id}>
      <FirstClinicForm key={first.id} />
    </ManagedClinic>
  );
}

function FirstClinicForm() {
  const { api, put, clinicId } = useClinicApi();
  const { overview, reload } = useWorkspace();
  const { refresh } = useSession();
  const navigate = useNavigate();
  const toast = useToast();
  const [c, setC] = useState<Record<string, any> | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const writable = overview.account.writable;

  useEffect(() => { api('/clinic').then(setC).catch(setError); }, [api]);
  // Abrir esta tela já conta como "visto": o Workspace não a abre sozinho de novo.
  useEffect(() => { if (clinicId) deferFirstClinic(clinicId); }, [clinicId]);

  if (!c) return error ? <ErrorAlert error={error} /> : <Skeleton lines={8} />;
  const set = (k: string, v: unknown) => setC({ ...c, [k]: v });
  const setAddr = (k: string, v: string) => setC({ ...c, address: { ...c.address, [k]: v } });

  async function save(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await put('/clinic', c);
      await Promise.all([reload(), refresh()]);
      toast.show(`Cadastro da unidade ${String(c!.name).trim()} salvo`);
      navigate('/workspace');
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  }

  return (
    <>
      <PageHead title="Cadastre a sua unidade"
        subtitle="O plano começa com uma unidade: a que você informou ao criar a conta. Complete os dados dela para usar nos documentos e prontuários exportados." />
      <form className="stack" onSubmit={save}>
        <Card title="Dados da unidade">
          {!writable && (
            <p className="subtle" style={{ marginBottom: 12 }}>
              A conta está em somente leitura: o cadastro poderá ser completado quando a assinatura estiver ativa.
            </p>
          )}
          <fieldset disabled={!writable} style={{ border: 0, padding: 0, margin: 0 }}>
            <ClinicFields c={c} set={set} setAddr={setAddr} autoFocus />
          </fieldset>
          <p className="subtle" style={{ marginTop: 12 }}>
            Tudo pode ser alterado depois em Unidades › Dados e identidade, onde também ficam o logotipo e a cor da marca.
          </p>
        </Card>
        <ErrorAlert error={error} />
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <Link className="btn" to="/workspace">Fazer depois</Link>
          {writable && <Button type="submit" variant="primary" busy={busy} busyLabel="Salvando…">Salvar e continuar</Button>}
        </div>
      </form>
    </>
  );
}
