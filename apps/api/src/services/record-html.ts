import type { PatientRecord } from '../routes/export.js';

/**
 * Versão imprimível do prontuário (mesmo conteúdo da página de exportação da web), usada na exportação em lote.
 * HTML autocontido: sem scripts e sem recursos externos (o logotipo, se houver, vai embutido como data URL).
 */
const esc = (v: unknown) =>
  String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

const fmtDate = (v: unknown) => {
  if (!v) return '—';
  const s = v instanceof Date ? v.toISOString() : String(v);
  return s.length === 10
    ? new Date(s + 'T12:00:00').toLocaleDateString('pt-BR')
    : new Date(s).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Sao_Paulo' });
};

const CONSENT_LABEL: Record<string, string> = {
  marketing: 'Lembretes e novidades por WhatsApp e e-mail',
  image: 'Uso de fotos clínicas em redes sociais e portfólio',
  research: 'Uso dos dados em pesquisa ou estatística não anonimizada',
};
const TOOTH_STATUS: Record<string, string> = {
  higido: 'Hígido', carie: 'Cárie', restaurado: 'Restauração', tratamento_canal: 'Canal', coroa: 'Coroa', ausente: 'Ausente / extraído',
};
const CARIES_DEPTH: Record<string, string> = {
  esmalte: 'esmalte', dentina_superficial: 'dentina superficial', dentina_profunda: 'dentina profunda', polpa: 'atinge a polpa',
};
/** Faces do dente ("(OD)"); com a profundidade da cárie, cada face com até onde chegou ("(O: dentina profunda, D)"). */
function facesText(t: any) {
  if (!t.faces?.length) return '';
  if (!t.depth || !Object.keys(t.depth).length) return ` (${t.faces.join('')})`;
  return ` (${t.faces.map((f: string) => (t.depth[f] ? `${f}: ${CARIES_DEPTH[t.depth[f]] ?? t.depth[f]}` : f)).join(', ')})`;
}
/** Posição e marcação do dente: " — incluso, inclinado 45° para mesial, lesão no ápice". Vazio quando não há. */
function positionText(t: any) {
  const parts: string[] = [];
  if (t.eruption) parts.push(t.eruption === 'incluso' ? 'incluso' : 'semi-incluso');
  if (t.tilt) parts.push(`inclinado ${Math.abs(t.tilt)}° para ${t.tilt > 0 ? 'mesial' : 'distal'}`);
  if (t.periapical) parts.push('lesão no ápice');
  if (t.marks && Object.keys(t.marks).length) parts.push('cárie marcada à mão no Modelo 3D');
  return parts.length ? ` — ${parts.join(', ')}` : '';
}
const SIGNATURE_LABEL: Record<string, string> = {
  simples: 'Assinatura eletrônica simples',
  'simples-2fa': 'Assinatura eletrônica simples com 2FA',
  'icp-brasil': 'Assinatura ICP-Brasil',
};

/** Mesmo texto da tela (apps/web/src/lib/consent.ts). */
function consentText(c: any) {
  const status = !c.granted && c.isInitial ? 'Não autorizado (padrão do cadastro)' : c.granted ? 'Autorizado' : 'Não autorizado';
  const who = c.grantedByRelation === 'responsavel' ? `${c.grantedByName} (responsável legal)` : `${c.grantedByName} (paciente)`;
  const base = `Registrado por ${c.collectedBy} em ${fmtDate(c.createdAt)} · texto ${String(c.textVersion).replace(/^.*-/, '')}`;
  return `<strong>${esc(status)}</strong><br><span class="small">${esc(c.granted || !c.isInitial ? `Decisão de ${who} · ${base}` : base)}</span>`;
}

function address(a: any): string {
  if (!a || typeof a !== 'object') return '';
  const line = [a.street && `${a.street}${a.number ? `, ${a.number}` : ''}`, a.complement, a.district, a.city && `${a.city}${a.state ? `/${a.state}` : ''}`]
    .filter(Boolean)
    .join(' · ');
  return line;
}

export function recordToHtml(r: PatientRecord): string {
  const p: any = r.patient;
  const c: any = r.clinic;
  const rows = (pairs: [string, string][]) => pairs.map(([k, v]) => `<tr><th>${esc(k)}</th><td>${v}</td></tr>`).join('');
  const anamnesis = r.anamnesis
    .map((a: any) => `
      <div class="block">
        <p class="meta"><strong>${esc(fmtDate(a.createdAt))}</strong> · modelo v${esc(a.templateVersion)} · confirmada por ${esc(a.signedByName)} (${esc(a.signedByRelation)})</p>
        <table>${a.questions.map((q: any) => {
          const ans = a.answers[q.id];
          const val = ans == null || ans.value == null ? '—' : typeof ans.value === 'boolean' ? (ans.value ? 'Sim' : 'Não') : ans.value;
          const alert = q.alert && ans?.value === true ? ' <span class="tag">alerta</span>' : '';
          return `<tr><td>${esc(q.text)}</td><td>${esc(val)}${alert}${ans?.note ? ` — ${esc(ans.note)}` : ''}</td></tr>`;
        }).join('')}</table>
        <p class="hash">Hash de integridade: ${esc(a.contentHash)}</p>
      </div>`)
    .join('') || '<p class="muted">Nenhuma anamnese registrada.</p>';
  const entries = r.entries
    .map((e: any) => {
      let body = '';
      if (e.kind === 'evolution') body = `<strong>${esc(e.content.title)}</strong><br>${esc(e.content.text).replace(/\n/g, '<br>')}`;
      else if (e.kind === 'addendum') body = `<strong>Adendo</strong> <span class="small">(corrige registro anterior)</span><br>${esc(e.content.text).replace(/\n/g, '<br>')}`;
      else {
        const teeth = Object.entries(e.content.teeth ?? {})
          .map(([n, t]: [string, any]) => `${n}: ${TOOTH_STATUS[t.status] ?? t.status}${facesText(t)}${positionText(t)}`)
          .join(' · ');
        const procs = (e.content.procedures ?? [])
          .map((x: any) => esc(`${x.tooth} — ${x.description} (${x.status})`))
          .join('<br>');
        body = `<strong>Odontograma</strong><br>${esc(teeth) || '<span class="muted">Sem alterações marcadas</span>'}${procs ? `<br><span class="small">Procedimentos:</span><br>${procs}` : ''}`;
      }
      const sig = e.signedAt
        ? `${esc(SIGNATURE_LABEL[e.signatureMethod] ?? e.signatureMethod)}<br>${esc(fmtDate(e.signedAt))}<br><span class="hash">${esc(e.contentHash)}</span>`
        : '<strong>Rascunho</strong> (não assinado)';
      return `<tr><td class="nowrap">${esc(fmtDate(e.createdAt))}</td><td>${body}</td><td>${esc(e.authorName)}<br><span class="small">${esc(e.authorCro ?? '')}</span></td><td class="small">${sig}</td></tr>`;
    })
    .join('');

  const clinicLine = [c.cnpj && `CNPJ ${c.cnpj}`, c.phone, c.email].filter(Boolean).map(esc).join(' · ');
  const logo = typeof c.logo === 'string' && /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(c.logo)
    ? `<img class="logo" src="${c.logo}" alt="">`
    : '';
  // Cor da marca do consultório (identidade institucional); sem ela, o verde-petróleo do documento padrão.
  const brand = typeof c.brandColor === 'string' && /^#[0-9a-f]{6}$/i.test(c.brandColor) ? c.brandColor : '#0d5c5a';

  return `<!doctype html>
<html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Prontuário — ${esc(p.fullName)}</title>
<style>
  :root { --ink: #1b2a2e; --muted: #56656a; --line: #d9dfdf; --soft: #f3f6f5; --brand: ${brand}; }
  * { box-sizing: border-box; }
  body { font-family: system-ui, -apple-system, 'Segoe UI', Roboto, Arial, sans-serif; color: var(--ink); max-width: 860px; margin: 24px auto; padding: 0 20px; font-size: 13px; line-height: 1.45; }
  header { display: flex; gap: 16px; align-items: center; border-bottom: 2px solid var(--brand); padding-bottom: 12px; margin-bottom: 8px; }
  .logo { max-height: 56px; max-width: 160px; object-fit: contain; }
  h1 { font-size: 19px; margin: 0; } h2 { font-size: 14px; margin: 22px 0 8px; color: var(--brand); text-transform: uppercase; letter-spacing: .04em; }
  table { width: 100%; border-collapse: collapse; font-size: 12px; margin-bottom: 8px; }
  td, th { border: 1px solid var(--line); padding: 6px 8px; text-align: left; vertical-align: top; } th { width: 30%; background: var(--soft); font-weight: 600; }
  thead th { width: auto; }
  .small, .meta { font-size: 11px; color: var(--muted); } .muted { color: var(--muted); }
  .hash { font-family: ui-monospace, Consolas, monospace; font-size: 10px; color: var(--muted); word-break: break-all; }
  .tag { display: inline-block; font-size: 10px; padding: 0 6px; border-radius: 8px; background: #fde8e6; color: #8f1d14; }
  .block { margin-bottom: 14px; } .nowrap { white-space: nowrap; } p { margin: 4px 0; }
  footer { margin-top: 24px; border-top: 1px solid var(--line); padding-top: 8px; }
  @media print { body { margin: 0 auto; } h2 { break-after: avoid; } tr { break-inside: avoid; } }
</style></head><body>
<header>${logo}<div>
  <h1>Prontuário odontológico</h1>
  <p><strong>${esc(c.legalName || c.name)}</strong>${clinicLine ? ` · ${clinicLine}` : ''}</p>
  ${address(c.address) ? `<p class="small">${esc(address(c.address))}</p>` : ''}
  <p class="small">Responsável técnico: ${esc(c.techLeadName ?? '—')} ${esc(c.techLeadCro ?? '')}</p>
</div></header>
<p class="small">Gerado em ${esc(fmtDate(r.generatedAt))} · formato ${esc(r.format)}</p>
<h2>Paciente</h2>
<table>${rows([
  ['Nome', `${esc(p.fullName)}${p.socialName ? ` (nome social: ${esc(p.socialName)})` : ''}`],
  ['Nascimento', esc(fmtDate(p.birthDate))],
  ['CPF', esc(p.cpf ?? '—')],
  ['Contato', `${esc(p.phone)}${p.email ? ` · ${esc(p.email)}` : ''}`],
  ...(address(p.address) ? [['Endereço', esc(address(p.address))] as [string, string]] : []),
  ...(p.guardian ? [['Responsável legal', esc(`${p.guardian.name} (${p.guardian.relationship}) · CPF ${p.guardian.cpf} · ${p.guardian.phone}`)] as [string, string]] : []),
  ['Situação', p.active ? 'Ativo' : `Inativo desde ${esc(fmtDate(p.inactivatedAt))}`],
])}</table>
<h2>Consentimentos</h2>
<table>${r.consents.map((x: any) => `<tr><th>${esc(CONSENT_LABEL[x.purpose] ?? x.purpose)}</th><td>${consentText(x)}</td></tr>`).join('')}</table>
<h2>Anamneses</h2>${anamnesis}
<h2>Evolução clínica e odontograma (ordem cronológica)</h2>
<table><thead><tr><th>Data</th><th>Registro</th><th>Autor</th><th>Assinatura</th></tr></thead><tbody>${entries || '<tr><td colspan="4" class="muted">Nenhum registro.</td></tr>'}</tbody></table>
<footer><p class="small">${esc(r.notice)}</p></footer>
</body></html>`;
}
