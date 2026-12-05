import { useState } from 'react';
import { post } from '../lib/api';
import { maskCep, maskDocument, maskPhone } from '../lib/mask';
import { BRAND_LABEL, cardBrand, maskCardNumber, maskExpiry, type CardForm, type PaymentsConfig } from '../lib/payments';
import { Icon } from './Icon';
import { Button, Field, Input, Modal } from './ui';

/** Dados de cobrança (titular). */
export interface BillingProfile {
  name: string; document: string; email: string; phone: string;
  address: { cep?: string; street?: string; number?: string; complement?: string; district?: string; city?: string; state?: string };
}

export const emptyCard = (): CardForm => ({ number: '', holderName: '', expiry: '', cvc: '' });

/** "52998224725" → "529.982.247-25"; CNPJ com a máscara dele. */
export const formatDocument = (d: string) => maskDocument(d ?? '');

export function addressLine(a: BillingProfile['address'] | null | undefined): string {
  if (!a) return '';
  const street = [a.street, a.number].filter(Boolean).join(', ');
  return [street + (a.complement ? ` (${a.complement})` : ''), a.district, a.city && a.state ? `${a.city}/${a.state}` : a.city, a.cep]
    .filter(Boolean).join(' · ');
}

/** Campos dos dados de cobrança: nome completo, CPF ou CNPJ, contatos e endereço. */
export function BillingProfileFields({ p, onChange }: { p: BillingProfile; onChange: (p: BillingProfile) => void }) {
  const set = (k: keyof BillingProfile, v: string) => onChange({ ...p, [k]: v });
  const setAddr = (k: keyof BillingProfile['address'], v: string) => onChange({ ...p, address: { ...p.address, [k]: v } });
  return (
    <div className="form-grid">
      <Field className="col-8" label="Nome completo do titular *" hint="Pessoa ou empresa que paga. Aparece na fatura.">
        <Input value={p.name} onChange={(e) => set('name', e.target.value)} autoComplete="name" required maxLength={160} />
      </Field>
      <Field className="col-4" label="CPF ou CNPJ *">
        <Input value={formatDocument(p.document)} inputMode="numeric" onChange={(e) => set('document', maskDocument(e.target.value))} required />
      </Field>
      <Field className="col-6" label="E-mail para a cobrança *">
        <Input type="email" value={p.email} onChange={(e) => set('email', e.target.value)} autoComplete="email" required />
      </Field>
      <Field className="col-6" label="Telefone *">
        <Input value={p.phone} inputMode="tel" onChange={(e) => set('phone', maskPhone(e.target.value))} autoComplete="tel" required />
      </Field>
      <Field className="col-3" label="CEP *"><Input value={p.address.cep ?? ''} inputMode="numeric" onChange={(e) => setAddr('cep', maskCep(e.target.value))} autoComplete="postal-code" required /></Field>
      <Field className="col-6" label="Rua *"><Input value={p.address.street ?? ''} onChange={(e) => setAddr('street', e.target.value)} autoComplete="address-line1" required /></Field>
      <Field className="col-3" label="Número *"><Input value={p.address.number ?? ''} onChange={(e) => setAddr('number', e.target.value)} required /></Field>
      <Field className="col-4" label="Complemento"><Input value={p.address.complement ?? ''} onChange={(e) => setAddr('complement', e.target.value)} autoComplete="address-line2" /></Field>
      <Field className="col-4" label="Bairro *"><Input value={p.address.district ?? ''} onChange={(e) => setAddr('district', e.target.value)} required /></Field>
      <Field className="col-3" label="Cidade *"><Input value={p.address.city ?? ''} onChange={(e) => setAddr('city', e.target.value)} autoComplete="address-level2" required /></Field>
      <Field className="col-1" label="UF *"><Input value={p.address.state ?? ''} maxLength={2} onChange={(e) => setAddr('state', e.target.value.toUpperCase())} autoComplete="address-level1" required /></Field>
    </div>
  );
}

/**
 * Campos do cartão. Ficam só na tela: o número e o código de segurança vão para o tokenizador do provedor, nunca
 * para a API do Fichaclin. No provedor simulado, a lista de cartões de teste preenche o número com um clique.
 */
export function CardFields({ value, onChange, config }: { value: CardForm; onChange: (c: CardForm) => void; config: PaymentsConfig | null }) {
  const set = (k: keyof CardForm, v: string) => onChange({ ...value, [k]: v });
  const brand = value.number ? cardBrand(value.number) : null;
  const [showCards, setShowCards] = useState(false);
  return (
    <div className="stack" style={{ gap: 12 }}>
      <div className="form-grid">
        {/* A bandeira fica por cima do campo, fora do Field: o rótulo continua ligado ao próprio campo. */}
        <div className="col-8 card-number">
          <Field label="Número do cartão *">
            <Input value={value.number} inputMode="numeric" autoComplete="cc-number" placeholder="0000 0000 0000 0000"
              onChange={(e) => set('number', maskCardNumber(e.target.value))} required />
          </Field>
          {brand && brand !== 'outra' && <span className="card-brand" aria-live="polite">{BRAND_LABEL[brand]}</span>}
        </div>
        <Field className="col-2" label="Validade *">
          <Input value={value.expiry} inputMode="numeric" autoComplete="cc-exp" placeholder="MM/AA" onChange={(e) => set('expiry', maskExpiry(e.target.value))} required />
        </Field>
        <Field className="col-2" label="CVV *">
          <Input value={value.cvc} inputMode="numeric" autoComplete="cc-csc" maxLength={4} onChange={(e) => set('cvc', e.target.value.replace(/\D/g, ''))} required />
        </Field>
        <Field className="col-12" label="Nome impresso no cartão *">
          <Input value={value.holderName} autoComplete="cc-name" onChange={(e) => set('holderName', e.target.value.toUpperCase())} required maxLength={120} />
        </Field>
      </div>
      <p className="subtle card-safe"><Icon name="lock" size={14} /> Os dados do cartão vão direto para o provedor de pagamento. O Fichaclin guarda só a bandeira, o final e a validade.</p>
      {config?.provider === 'simulated' && config.testCards && (
        <div className="alert info" role="note">
          <Icon name="info" size={16} />
          <div className="stack" style={{ gap: 6 }}>
            <span><strong>Ambiente de teste:</strong> nenhuma cobrança é real. Use um cartão de teste, com qualquer validade futura e CVV.{' '}
              <button type="button" className="btn-link" onClick={() => setShowCards((v) => !v)} aria-expanded={showCards}>
                {showCards ? 'Esconder os cartões de teste' : 'Ver os cartões de teste'}
              </button>
            </span>
            {showCards && (
              <ul className="test-cards">
                {config.testCards.map((t) => (
                  <li key={t.number}>
                    <button type="button" className="btn-link" onClick={() => onChange({ ...value, number: t.number, expiry: value.expiry || '12/30', cvc: value.cvc || '123' })}>
                      {t.number}
                    </button>{' '}
                    <span className="subtle">{BRAND_LABEL[t.brand] ?? t.brand} · {t.label}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * Autenticação do banco (3DS). No provedor simulado, a própria tela faz o papel do banco: aprovar ou recusar.
 * Num provedor real, aqui abre a página (ou o quadro) do banco indicada pelo provedor.
 */
export function ChallengeDialog({ challenge, busy, onApprove, onReject }: {
  challenge: { kind: string; message?: string; url?: string }; busy: boolean; onApprove: () => void; onReject: () => void;
}) {
  return (
    <Modal title="Confirmação do banco" onClose={onReject} closeOnBackdrop={false}
      footer={<>
        <button type="button" className="btn" onClick={onReject} disabled={busy}>Recusar</button>
        <Button variant="primary" busy={busy} busyLabel="Confirmando…" onClick={onApprove}>Aprovar</Button>
      </>}>
      <div className="stack" style={{ gap: 10 }}>
        <p>{challenge.message ?? 'O banco emissor pede a confirmação desta compra.'}</p>
        {challenge.kind === 'simulated' && (
          <p className="subtle">Simulação: num banco de verdade, aqui aparece a tela do banco (aplicativo, SMS ou senha). Escolha o resultado.</p>
        )}
      </div>
    </Modal>
  );
}

export interface ChallengeInfo { kind: string; message?: string; url?: string }

/**
 * Envia o cartão já tokenizado (checkout ou troca de cartão) e cuida da autenticação do banco quando ela vem:
 * `send` só termina depois que a pessoa aprova ou recusa no diálogo (`dialog`, que a tela precisa mostrar).
 */
export function useBankChallenge(base: string) {
  const [state, setState] = useState<{ checkoutId: string; challenge: ChallengeInfo; resolve: (v: unknown) => void; reject: (e: unknown) => void } | null>(null);
  const [busy, setBusy] = useState(false);
  async function send<T>(path: string, body: unknown): Promise<T> {
    const r = await post<any>(path, body);
    if (r?.status !== 'requires_action') return r as T;
    return new Promise<T>((resolve, reject) => setState({ checkoutId: r.checkoutId, challenge: r.challenge, resolve: resolve as (v: unknown) => void, reject }));
  }
  async function answer(approved: boolean) {
    if (!state || busy) return;
    setBusy(true);
    try {
      state.resolve(await post(`${base}/checkout/${state.checkoutId}/confirm`, { approved }));
    } catch (err) {
      state.reject(err);
    } finally {
      setBusy(false);
      setState(null);
    }
  }
  const dialog = state
    ? <ChallengeDialog challenge={state.challenge} busy={busy} onApprove={() => answer(true)} onReject={() => answer(false)} />
    : null;
  return { send, dialog };
}
