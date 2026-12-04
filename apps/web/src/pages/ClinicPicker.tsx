import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { post } from '../lib/api';
import { rememberArea } from '../lib/area';
import { initials, roleLabel } from '../lib/format';
import { useSession } from '../lib/session';
import { BrandMark } from '../components/Icon';
import { ErrorAlert, Loading, usePageTitle } from '../components/ui';

/**
 * 09 — Seletor de consultório. Só aparecem consultórios com vínculo ativo (REQ-26).
 * Quem tem um consultório só entra direto (sem etapa extra).
 */
export function ClinicPickerPage() {
  usePageTitle('Selecionar consultório');
  const { me, refresh } = useSession();
  const navigate = useNavigate();
  const [error, setError] = useState<unknown>(null);
  const [choosing, setChoosing] = useState<string | null>(null);
  const auto = useRef(false);

  async function choose(clinicId: string) {
    setChoosing(clinicId);
    setError(null);
    try {
      await post('/auth/select-clinic', { clinicId });
      await refresh();
    } catch (err) {
      setError(err);
      setChoosing(null);
    }
  }

  useEffect(() => {
    if (!auto.current && me?.clinics.length === 1) {
      auto.current = true;
      choose(me.clinics[0].id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [me?.clinics.length]);

  async function logout() {
    await post('/auth/logout').catch(() => {});
    await refresh();
  }

  if (me?.clinics.length === 1 && !error) return <div className="full-loading"><Loading label="Abrindo o consultório…" /></div>;

  return (
    <div className="picker">
      <div className="card">
        <div className="card-head">
          <div className="row"><BrandMark size={26} /><h2>Escolha o consultório</h2></div>
          <div className="row">
            {Boolean(me?.masterOf.length) && (
              <button className="btn btn-sm" onClick={() => { rememberArea('workspace'); navigate('/workspace'); }}>Workspace</button>
            )}
            <button className="btn btn-sm btn-ghost" onClick={logout}>Sair</button>
          </div>
        </div>
        <div className="card-body stack">
          <p className="muted">Olá, {me?.user.name}. Em qual consultório você vai trabalhar agora?</p>
          {me?.clinics.length === 0 && (
            <div className="alert warning" role="note">
              <span>Você ainda não faz parte de nenhum consultório. Peça um link de convite a quem administra a clínica.</span>
            </div>
          )}
          {me?.clinics.map((c) => (
            <button key={c.id} className="clinic-option" onClick={() => choose(c.id)} disabled={choosing !== null}>
              <div className="clinic-mark" aria-hidden="true">{initials(c.name)}</div>
              <div style={{ flex: 1, minWidth: 0 }}>
                <span style={{ fontWeight: 600 }}>{c.name}</span>
                <div className="subtle">{roleLabel(c.role)}{c.city ? `, ${c.city}` : ''}</div>
              </div>
              {choosing === c.id ? <span className="spinner" aria-label="Abrindo" /> :
                c.billingStatus === 'suspended' ? <span className="status bad">Somente leitura</span> :
                c.billingStatus === 'trial' ? <span className="tag brand">Teste grátis</span> : null}
            </button>
          ))}
          <ErrorAlert error={error} />
          <p className="subtle">Os dados de cada consultório ficam isolados: nada de um aparece no outro.</p>
        </div>
      </div>
    </div>
  );
}
