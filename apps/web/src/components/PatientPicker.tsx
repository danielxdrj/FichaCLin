import { useEffect, useId, useRef, useState } from 'react';
import { api } from '../lib/api';
import { formatDate } from '../lib/format';

interface Option { id: string; fullName: string; socialName: string | null; birthDate: string; phone: string }

/**
 * Busca de paciente enquanto digita (combobox acessível): nome civil ou social, CPF ou telefone.
 * Substitui a lista com todos os pacientes, que não funciona bem com centenas de cadastros.
 */
export function PatientPicker({ value, label, onChange, disabled, inputId }: {
  value: { id: string; name: string } | null;
  label: string;
  onChange: (v: { id: string; name: string } | null) => void;
  disabled?: boolean;
  inputId?: string;
}) {
  const listId = useId();
  const [text, setText] = useState(value?.name ?? '');
  const [open, setOpen] = useState(false);
  const [options, setOptions] = useState<Option[]>([]);
  const [active, setActive] = useState(0);
  const boxRef = useRef<HTMLDivElement>(null);

  useEffect(() => setText(value?.name ?? ''), [value?.id, value?.name]);

  useEffect(() => {
    if (!open) return;
    const q = text.trim();
    const t = setTimeout(() => {
      api<{ patients: Option[] }>(`/patients?status=active&q=${encodeURIComponent(q)}`)
        .then((r) => { setOptions(r.patients.slice(0, 8)); setActive(0); })
        .catch(() => setOptions([]));
    }, 200);
    return () => clearTimeout(t);
  }, [text, open]);

  useEffect(() => {
    const onDoc = (e: MouseEvent) => { if (!boxRef.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, []);

  function pick(o: Option) {
    onChange({ id: o.id, name: o.socialName || o.fullName });
    setText(o.socialName || o.fullName);
    setOpen(false);
  }

  return (
    <div className="combo" ref={boxRef}>
      <input
        id={inputId}
        className="input"
        role="combobox"
        aria-label={label}
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={open && options[active] ? `${listId}-${active}` : undefined}
        placeholder="Buscar por nome, CPF ou telefone"
        value={text}
        disabled={disabled}
        onFocus={() => setOpen(true)}
        onChange={(e) => {
          setText(e.target.value);
          setOpen(true);
          if (value) onChange(null);
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); setActive((a) => Math.min(a + 1, options.length - 1)); }
          else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
          else if (e.key === 'Enter' && open && options[active]) { e.preventDefault(); pick(options[active]); }
          else if (e.key === 'Escape' && open) { e.stopPropagation(); setOpen(false); }
        }}
      />
      {open && options.length > 0 && (
        <ul className="combo-list" id={listId} role="listbox">
          {options.map((o, i) => (
            <li key={o.id} id={`${listId}-${i}`} role="option" aria-selected={i === active}
              onMouseDown={(e) => { e.preventDefault(); pick(o); }} onMouseEnter={() => setActive(i)}>
              {o.socialName || o.fullName}
              <small>{formatDate(o.birthDate)}, {o.phone}</small>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
