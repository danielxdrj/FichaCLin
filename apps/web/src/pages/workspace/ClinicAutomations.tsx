import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { formatDateTime } from '../../lib/format';
import { useClinicApi } from '../../lib/managed';
import { useWorkspace } from '../../components/WorkspaceLayout';
import { Icon } from '../../components/Icon';
import { ErrorAlert, Section, Skeleton, Status, Toggle, useToast } from '../../components/ui';

interface AutomationItem {
  automation: string; channel: 'email' | 'whatsapp'; enabled: boolean; updatedAt: string | null; providerReady: boolean;
  lastRunAt: string | null; sent30d: number; failed30d: number;
}
interface AutomationRun {
  id: number; status: 'enviado' | 'falhou' | 'ignorado'; recipient: string; detail: string | null; createdAt: string;
  patientId: string | null; patientName: string | null; eventId: string | null; eventTitle: string | null; eventStartsAt: string | null;
}
const CHANNEL_LABEL = { email: 'e-mail', whatsapp: 'WhatsApp' } as const;
const RUN_TONE = { enviado: 'ok', falhou: 'bad', ignorado: 'off' } as const;
const RUN_LABEL = { enviado: 'Enviado', falhou: 'Falhou', ignorado: 'Não enviado' } as const;

/**
 * Workspace · Clínica · Automações (plano Max): lembrete de consulta por e-mail e por WhatsApp, ligado ou desligado
 * para a clínica inteira. Só recebe quem autorizou "lembretes e novidades" na ficha. Cada canal mostra o histórico
 * de envios. Sem provedor de envio configurado, nada é enviado (e a tela diz isso).
 */
export function ClinicAutomationsTab() {
  const { api, put, base } = useClinicApi();
  const { overview } = useWorkspace();
  const writable = overview.account.writable;
  const toast = useToast();
  const [data, setData] = useState<{ available: boolean; items: AutomationItem[] } | null>(null);
  const [history, setHistory] = useState<string | null>(null);
  const [runs, setRuns] = useState<AutomationRun[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);

  const load = useCallback(() => { api('/automations').then(setData).catch(setError); }, [api]);
  useEffect(load, [load]);

  useEffect(() => {
    if (!history) return;
    setRuns(null);
    api(`/automations/lembrete_consulta/${history}/runs?limit=100`).then((r) => setRuns(r.runs)).catch(setError);
  }, [history, api]);

  async function toggle(item: AutomationItem, enabled: boolean) {
    setBusy(item.channel);
    setError(null);
    try {
      await put(`/automations/${item.automation}/${item.channel}`, { enabled });
      toast.show(`Lembrete por ${CHANNEL_LABEL[item.channel]} ${enabled ? 'ativado' : 'desativado'}`);
      load();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(null);
    }
  }

  if (!data) return error ? <ErrorAlert error={error} /> : <Skeleton lines={6} />;
  if (!data.available) {
    return (
      <Section title="Automações" description="Lembretes automáticos de consulta por e-mail e WhatsApp.">
        <div className="alert info" role="note">
          <span>As automações fazem parte do plano <strong>Max</strong>. Para contratar, <Link to={`${base}/suporte?novo=contratar`}>fale com o suporte</Link>.</span>
        </div>
      </Section>
    );
  }

  return (
    <div className="stack" style={{ gap: 28 }}>
      <Section title="Lembrete de consulta"
        description="Enviado antes de cada consulta ou retorno, só para pacientes que autorizaram receber lembretes e novidades na ficha. Desligar aqui para o envio para todos os pacientes desta unidade.">
        <div className="automation-list">
          {data.items.map((item) => (
            <div key={item.channel} className={`automation-card${history === item.channel ? ' open' : ''}`}>
              <div className="automation-head">
                <span className="automation-icon" aria-hidden="true"><Icon name={item.channel === 'email' ? 'message' : 'phone'} size={18} /></span>
                <div className="automation-text">
                  <strong>Por {CHANNEL_LABEL[item.channel]}</strong>
                  {item.providerReady
                    ? <Status tone={item.enabled ? 'ok' : 'off'}>{item.enabled ? 'Ativo' : 'Desativado'}</Status>
                    : <Status tone="warn">{item.enabled ? 'Ativo, aguardando o provedor de envio' : 'Provedor de envio ainda não configurado'}</Status>}
                  <small>
                    {item.lastRunAt ? `Último envio em ${formatDateTime(item.lastRunAt)}. ` : 'Nenhum envio ainda. '}
                    Nos últimos 30 dias: {item.sent30d} {item.sent30d === 1 ? 'enviado' : 'enviados'}{item.failed30d ? `, ${item.failed30d} com falha` : ''}.
                  </small>
                </div>
                <Toggle label={`Lembrete de consulta por ${CHANNEL_LABEL[item.channel]}`} checked={item.enabled}
                  disabled={!writable || busy === item.channel} onChange={(v) => toggle(item, v)} />
              </div>
              <button type="button" className="btn-link automation-history-btn" aria-expanded={history === item.channel}
                onClick={() => setHistory(history === item.channel ? null : item.channel)}>
                {history === item.channel ? 'Ocultar histórico' : 'Ver histórico de envios'}
              </button>
              {history === item.channel && (
                !runs ? <Skeleton rows lines={3} /> : runs.length === 0 ? <p className="muted">Nenhum envio registrado por {CHANNEL_LABEL[item.channel]}.</p> : (
                  <div className="table-wrap">
                    <table className="table">
                      {/* Paciente e consulta em texto: a ficha e a agenda são do atendimento (Sistema). */}
                      <thead><tr><th>Data e hora</th><th>Paciente</th><th>Destino</th><th>Consulta</th><th>Situação</th></tr></thead>
                      <tbody>
                        {runs.map((r) => (
                          <tr key={r.id}>
                            <td className="tnum" style={{ whiteSpace: 'nowrap' }}>{formatDateTime(r.createdAt)}</td>
                            <td>{r.patientName ?? '—'}</td>
                            <td className="subtle">{r.recipient}</td>
                            <td className="tnum">{r.eventStartsAt ? formatDateTime(r.eventStartsAt) : '—'}</td>
                            <td><Status tone={RUN_TONE[r.status]}>{RUN_LABEL[r.status]}</Status>{r.detail && <small className="subtle" style={{ display: 'block' }}>{r.detail}</small>}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )
              )}
            </div>
          ))}
        </div>
        <ErrorAlert error={error} />
      </Section>
    </div>
  );
}
