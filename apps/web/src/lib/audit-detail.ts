import { ACTION_LABEL, CANCEL_REASON_LABEL, formatDateTime, PLAN_LABEL, roleLabel } from './format';

/**
 * Regras de detalhamento da Auditoria: transforma um evento (ação + metadados gravados pela API) numa frase
 * em linguagem simples e em linhas de detalhe. Os metadados nunca trazem conteúdo clínico nem valores de
 * dados pessoais: só o que mudou (nomes dos campos), situações, motivos e números.
 *
 * Para detalhar uma ação nova: grave os metadados na rota da API (auditFor) e acrescente um caso em DESCRIBE.
 */
export interface AuditEvent {
  id: number;
  action: string;
  createdAt: string;
  userName: string | null;
  patientName: string | null;
  patientId: string | null;
  ip: string | null;
  metadata: Record<string, any> | null;
}

export interface AuditDetail {
  sentence: string;
  lines: [string, string][];
}

const AGENDA_STATUS: Record<string, string> = {
  agendado: 'Agendado', confirmado: 'Confirmado', concluido: 'Atendido', cancelado: 'Cancelado', faltou: 'Faltou',
};
const AGENDA_VERB: Record<string, string> = {
  cancelado: 'cancelou', confirmado: 'confirmou', concluido: 'registrou como atendido', faltou: 'registrou falta em', agendado: 'voltou para agendado',
};
const KIND: Record<string, string> = { consulta: 'consulta', retorno: 'retorno', compromisso: 'compromisso', lembrete: 'lembrete' };
const PATIENT_FIELD: Record<string, string> = {
  fullName: 'nome', socialName: 'nome social', birthDate: 'data de nascimento', cpf: 'CPF', sex: 'sexo', profession: 'profissão',
  maritalStatus: 'estado civil', phone: 'telefone', email: 'e-mail', address: 'endereço', notes: 'observações', guardian: 'responsável legal',
};
const CLINIC_FIELD: Record<string, string> = {
  name: 'nome fantasia', legalName: 'razão social', cnpj: 'CNPJ', techLeadName: 'responsável técnico', techLeadCro: 'CRO do responsável',
  phone: 'telefone', email: 'e-mail', address: 'endereço', reminderLegalBasis: 'base legal dos lembretes',
};
const CONSENT: Record<string, string> = {
  marketing: 'receber lembretes e novidades por WhatsApp e e-mail', image: 'uso de imagem', research: 'uso em pesquisa',
};
const CLINICAL_KIND: Record<string, string> = { evolution: 'evolução clínica', odontogram: 'odontograma' };

/** Só "consulta" é feminino entre os tipos de compromisso. */
const fem = (kind: unknown) => kind === 'consulta';
const list = (items: string[]) => (items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} e ${items[items.length - 1]}`);
const time = (iso: string) => new Date(iso).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });

/** Justificativa do cancelamento: motivo escolhido, texto de "Outro" ou "Sem justificativa". */
export function cancelReasonText(m: Record<string, any>): string {
  if (!m.reason) return 'Sem justificativa';
  const label = CANCEL_REASON_LABEL[m.reason] ?? m.reason;
  return m.reasonText ? (m.reason === 'outro' ? m.reasonText : `${label}: ${m.reasonText}`) : label;
}

type Describe = (e: AuditEvent, who: string, patient: string) => AuditDetail;

const DESCRIBE: Record<string, Describe> = {
  // Agenda: o título do compromisso NÃO vai para a auditoria (texto livre); identifica-se por tipo e horário.
  'agenda.status': (e, who, patient) => {
    const m = e.metadata ?? {};
    const what = `${fem(m.kind) ? 'a' : 'o'} ${KIND[m.kind] ?? 'compromisso'}`;
    const whose = e.patientName ? ` de ${patient}` : '';
    const when = m.startsAt ? `, marcad${fem(m.kind) ? 'a' : 'o'} para ${formatDateTime(m.startsAt)}` : '';
    const lines: [string, string][] = [];
    if (m.from && m.to) lines.push(['Situação', `${AGENDA_STATUS[m.from] ?? m.from} → ${AGENDA_STATUS[m.to] ?? m.to}`]);
    if (m.to === 'cancelado') lines.push(['Justificativa', cancelReasonText(m)]);
    return { sentence: `${who} ${AGENDA_VERB[m.to] ?? 'alterou a situação de'} ${what}${whose}${when}, às ${time(e.createdAt)}.`, lines };
  },
  'agenda.create': (e, who, patient) => {
    const m = e.metadata ?? {};
    const kind = KIND[m.kind] ?? 'compromisso';
    return {
      sentence: `${who} agendou ${fem(m.kind) ? 'uma' : 'um'} ${kind}${e.patientName ? ` para ${patient}` : ''}${m.startsAt ? ` em ${formatDateTime(m.startsAt)}` : ''}.`,
      lines: [],
    };
  },
  'agenda.update': (e, who, patient) => {
    const m = e.metadata ?? {};
    const changed: string[] = Array.isArray(m.changed) ? m.changed : [];
    const lines: [string, string][] = [];
    if (changed.length) lines.push(['O que mudou', list(changed)]);
    if (m.startsAt && m.newStartsAt) lines.push(['Horário', `${formatDateTime(m.startsAt)} → ${formatDateTime(m.newStartsAt)}`]);
    const what = m.kind ? `${fem(m.kind) ? 'a' : 'o'} ${KIND[m.kind] ?? 'compromisso'}` : 'um compromisso';
    return { sentence: `${who} alterou ${what}${e.patientName ? ` de ${patient}` : ''}${m.startsAt && !m.newStartsAt ? ` de ${formatDateTime(m.startsAt)}` : ''}.`, lines };
  },
  'patient.update': (e, who, patient) => {
    const changed: string[] = Array.isArray(e.metadata?.changed) ? e.metadata!.changed : [];
    return {
      sentence: `${who} alterou o cadastro de ${patient}.`,
      lines: e.metadata?.changed ? [['Campos alterados', changed.length ? list(changed.map((c) => PATIENT_FIELD[c] ?? c)) : 'nenhum (salvo sem mudanças)']] : [],
    };
  },
  'consent.change': (e, who, patient) => {
    const m = e.metadata ?? {};
    return {
      sentence: `${who} registrou que ${patient} ${m.granted ? 'autorizou' : 'não autoriza'} ${CONSENT[m.purpose] ?? m.purpose}.`,
      lines: [],
    };
  },
  'clinical.create': (e, who, patient) => ({
    sentence: `${who} criou ${CLINICAL_KIND[e.metadata?.kind] ? `um registro de ${CLINICAL_KIND[e.metadata!.kind]}` : 'um registro clínico'} no prontuário de ${patient}.`,
    lines: [],
  }),
  'clinic.update': (_e, who) => {
    const changed: string[] = Array.isArray(_e.metadata?.changed) ? _e.metadata!.changed : [];
    return { sentence: `${who} alterou os dados do consultório.`, lines: changed.length ? [['Campos alterados', list(changed.map((c) => CLINIC_FIELD[c] ?? c))]] : [] };
  },
  'invitation.create': (e, who) => ({ sentence: `${who} convidou uma pessoa para a equipe como ${e.metadata?.role ? roleLabel(e.metadata.role) : 'membro'}.`, lines: [] }),
  'record.export_bulk': (e, who) => ({
    sentence: `${who} exportou ${e.metadata?.count ?? 'vários'} prontuários de uma vez.`,
    lines: [['Pacientes incluídos', ({ all: 'todos', active: 'ativos', inactive: 'inativos' } as Record<string, string>)[e.metadata?.status] ?? '—']],
  }),
  'clinic.branding': (e, who) => ({ sentence: `${who} ${e.metadata?.accentColor ? 'definiu' : 'removeu'} a cor da marca do consultório.`, lines: [] }),
  'automation.toggle': (e, who) => ({
    sentence: `${who} ${e.metadata?.enabled ? 'ativou' : 'desativou'} o envio de lembretes de consulta por ${e.metadata?.channel === 'whatsapp' ? 'WhatsApp' : 'e-mail'}.`,
    lines: [],
  }),
  'attachment.upload': (e, who, patient) => ({ sentence: `${who} anexou uma radiografia ao prontuário de ${patient}.`, lines: e.metadata?.title ? [['Descrição', e.metadata.title]] : [] }),
  'attachment.view': (e, who, patient) => ({
    sentence: `${who} abriu as radiografias de ${patient}.`,
    lines: e.metadata?.count ? [['Imagens na ficha', String(e.metadata.count)]] : [],
  }),
  'attachment.remove': (e, who, patient) => ({
    sentence: `${who} retirou uma radiografia da ficha de ${patient} (o arquivo continua guardado).`,
    lines: [['Justificativa', e.metadata?.reason || 'Sem justificativa']],
  }),
  'radiograph.read': (e, who, patient) => ({
    sentence: `${who} pediu a leitura por IA de uma radiografia de ${patient}. O resultado ficou como sugestão para revisão.`,
    lines: [
      ...(e.metadata?.model ? [['Modelo', String(e.metadata.model)] as [string, string]] : []),
      ...(e.metadata?.teeth !== undefined ? [['Dentes com achados', String(e.metadata.teeth)] as [string, string]] : []),
    ],
  }),
  'radiograph.reading.view': (e, who, patient) => ({
    sentence: `${who} abriu as leituras por IA das radiografias de ${patient}.`,
    lines: e.metadata?.count ? [['Leituras', String(e.metadata.count)]] : [],
  }),
  'radiograph.review': (e, who, patient) => ({
    sentence: e.metadata?.status === 'aplicada'
      ? `${who} revisou a leitura por IA de ${patient} e aplicou as sugestões escolhidas numa nova versão assinada do odontograma.`
      : `${who} revisou a leitura por IA de ${patient} e descartou as sugestões.`,
    lines: [],
  }),
};

for (const [prefix, verb] of [
  ['membership.granted', 'liberou o acesso de uma pessoa a esta clínica'],
  ['membership.role_changed', 'alterou a função de um usuário'],
  ['membership.active_changed', 'ativou ou desativou um usuário'],
  ['membership.permissions_changed', 'alterou permissões de um usuário'],
] as const) {
  DESCRIBE[prefix] = (e, who) => {
    const m = e.metadata ?? {};
    const lines: [string, string][] = [];
    if (m.after && !m.before) lines.push(['Função', roleLabel(m.after.role)]);
    if (m.before && m.after) {
      if (m.before.role !== m.after.role) lines.push(['Função', `${roleLabel(m.before.role)} → ${roleLabel(m.after.role)}`]);
      if (m.before.active !== m.after.active) lines.push(['Acesso', m.after.active ? 'reativado' : 'desativado']);
    }
    if (m.via === 'workspace') lines.push(['Onde', 'Workspace da conta']);
    return { sentence: `${who} ${verb}.`, lines };
  };
}

// Eventos da conta: aparecem na auditoria de cada clínica dela (quem ganha ou perde poder sobre a clínica).
DESCRIBE['clinic.created'] = (_e, who) => ({ sentence: `${who} criou esta clínica na conta.`, lines: [] });
DESCRIBE['account.plan_chosen'] = (e, who) => ({
  sentence: `${who} escolheu o plano ${PLAN_LABEL[e.metadata?.plan] ?? 'da conta'}. O plano vale para todas as clínicas da conta.`,
  lines: e.metadata?.trialEndsAt ? [['Teste grátis até', formatDateTime(e.metadata.trialEndsAt)]] : [],
});
DESCRIBE['account.subscription_requested'] = (e, who) => ({
  sentence: `${who} pediu a assinatura do plano ${PLAN_LABEL[e.metadata?.plan] ?? ''}. A equipe do Fichaclin combina o pagamento e ativa a conta.`.replace('  ', ' '),
  lines: [],
});
DESCRIBE['account.subscription_activated'] = (e) => ({
  sentence: `A equipe do Fichaclin ativou a assinatura da conta${e.metadata?.plan ? `, no plano ${PLAN_LABEL[e.metadata.plan] ?? e.metadata.plan}` : ''}.`,
  lines: e.metadata?.periodStart && e.metadata?.periodEnd
    ? [['Primeiro período', `${formatDateTime(e.metadata.periodStart)} a ${formatDateTime(e.metadata.periodEnd)}`]] : [],
});
DESCRIBE['account.plan_changed'] = (e, who) => {
  const m = e.metadata ?? {};
  const to = PLAN_LABEL[m.to] ?? m.to ?? '';
  const from = PLAN_LABEL[m.from] ?? m.from ?? '';
  if (m.effect === 'cycle') return { sentence: `Na virada do ciclo, a conta passou do plano ${from} para o ${to}, como estava agendado.`, lines: [] };
  if (m.effect === 'kept') return { sentence: `${who} desistiu da troca de plano agendada: a conta continua no ${to}.`, lines: [] };
  if (m.effect === 'next_cycle') return { sentence: `${who} agendou a mudança do plano ${from} para o ${to}, a partir do próximo ciclo.`, lines: [] };
  return {
    sentence: `${who} mudou o plano da conta de ${from} para ${to}. A troca valeu na hora.`,
    lines: typeof m.amountCents === 'number' ? [['Proporcional do ciclo', (m.amountCents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })]] : [],
  };
};
DESCRIBE['account.cancel_requested'] = (e, who) => ({
  sentence: `${who} pediu o cancelamento da assinatura. Ela continua ativa até o fim do período pago.`,
  lines: e.metadata?.endsAt ? [['Ativa até', formatDateTime(e.metadata.endsAt)]] : [],
});
DESCRIBE['account.cancel_undone'] = (_e, who) => ({ sentence: `${who} desistiu de cancelar: a assinatura continua.`, lines: [] });
DESCRIBE['account.subscription_canceled'] = () => ({
  sentence: 'A assinatura terminou, como pedido no cancelamento. A conta ficou somente leitura; nenhum dado foi apagado.', lines: [],
});
DESCRIBE['account.master_added'] = (_e, who) => ({
  sentence: `${who} tornou uma pessoa Master da conta: ela passa a administrar todas as clínicas da conta.`, lines: [],
});
DESCRIBE['account.master_removed'] = (_e, who) => ({
  sentence: `${who} tirou de uma pessoa a condição de Master da conta. A função dela nas clínicas não mudou.`, lines: [],
});
DESCRIBE['account.owner_transferred'] = (_e, who) => ({
  sentence: `${who} transferiu a responsabilidade pela assinatura para outro Master, confirmando com a senha.`, lines: [],
});
DESCRIBE['account.owner_transferred_cli'] = (e) => ({
  sentence: 'O suporte do Fichaclin trocou o responsável pela assinatura, com base em documentação.',
  lines: e.metadata?.reason ? [['Documento', String(e.metadata.reason)]] : [],
});

export function describeAuditEvent(e: AuditEvent): AuditDetail {
  const who = e.userName ?? 'O sistema';
  const patient = e.patientName ?? 'um paciente';
  const specific = DESCRIBE[e.action];
  if (specific) return specific(e, who, patient);
  const label = (ACTION_LABEL[e.action] ?? e.action).toLowerCase();
  return { sentence: `${who}: ${label}${e.patientName ? ` (${patient})` : ''}, às ${time(e.createdAt)}.`, lines: [] };
}
