'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { formatNcm, type NcmCode } from '@docka/shared';
import { apiRequest } from '@/lib/api';

/**
 * Campo NCM com busca na tabela oficial: digite o código (com ou sem pontos) ou palavras
 * ("café torrado") e escolha um subitem. Embaixo aparece o caminho completo do código escolhido.
 */
export default function NcmPicker({
  value,
  label,
  disabled,
  className,
  onChange,
}: {
  value: string;
  /** Caminho do código atual (vem da API junto com o registro). */
  label: string | null;
  disabled?: boolean;
  className?: string;
  onChange: (v: string) => void;
}) {
  const t = useTranslations('ncm');
  const locale = useLocale();
  const listId = useId();
  const [text, setText] = useState(value ? formatNcm(value) : '');
  const [chosen, setChosen] = useState<string | null>(label);
  const [items, setItems] = useState<NcmCode[]>([]);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [loading, setLoading] = useState(false);
  const seq = useRef(0);
  // o que este campo mandou por último: mudança de valor diferente disso veio de fora (outro registro)
  const emitted = useRef<string | null>(null);

  useEffect(() => {
    if (value === emitted.current) return;
    setText(value ? formatNcm(value) : '');
    setChosen(label);
  }, [value, label]);

  const emit = (v: string) => {
    emitted.current = v;
    onChange(v);
  };

  useEffect(() => {
    if (!open) return;
    const q = text.trim();
    if (q.replace(/\D/g, '').length === 8 && formatNcm(q) === formatNcm(value)) return;
    if (q.length < 2) {
      setItems([]);
      return;
    }
    const my = ++seq.current;
    setLoading(true);
    const h = setTimeout(() => {
      apiRequest<NcmCode[]>(locale, `/ncm?q=${encodeURIComponent(q)}&leaves=1&limit=30`)
        .then((r) => my === seq.current && (setItems(r), setActive(0)))
        .catch(() => my === seq.current && setItems([]))
        .finally(() => my === seq.current && setLoading(false));
    }, 250);
    return () => clearTimeout(h);
  }, [text, open, locale, value]);

  const pick = (n: NcmCode) => {
    setText(formatNcm(n.code));
    setChosen(n.fullText);
    setOpen(false);
    emit(n.code);
  };

  return (
    <div className="ncm-picker">
      <input
        className={`${className ?? 'input'} mono`}
        role="combobox"
        aria-expanded={open && items.length > 0}
        aria-controls={listId}
        aria-autocomplete="list"
        placeholder={t('picker.placeholder')}
        value={text}
        disabled={disabled}
        maxLength={80}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        onChange={(e) => {
          const v = e.target.value;
          setText(v);
          setOpen(true);
          setChosen(null);
          // digitou os 8 dígitos direto: já vale (a API confere se existe)
          const d = v.replace(/\D/g, '');
          emit(/^[\d.\s]*$/.test(v) ? d : v);
        }}
        onKeyDown={(e) => {
          if (!open || !items.length) return;
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            setActive((a) => Math.min(items.length - 1, a + 1));
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setActive((a) => Math.max(0, a - 1));
          } else if (e.key === 'Enter') {
            e.preventDefault();
            pick(items[active]);
          } else if (e.key === 'Escape') setOpen(false);
        }}
      />
      {open && (items.length > 0 || loading) && (
        <ul className="ncm-picker__list" id={listId} role="listbox">
          {loading && !items.length && <li className="muted small">{t('picker.searching')}</li>}
          {items.map((n, i) => (
            <li
              key={n.code}
              role="option"
              aria-selected={i === active}
              className={i === active ? 'ncm-picker__opt ncm-picker__opt--on' : 'ncm-picker__opt'}
              onMouseDown={(e) => (e.preventDefault(), pick(n))}
              onMouseEnter={() => setActive(i)}
            >
              <b className="mono">{formatNcm(n.code)}</b>
              <span>
                {n.description}
                {n.expired && <em className="ncm-tag ncm-tag--old">{t('expired')}</em>}
              </span>
              <small className="muted">{n.fullText}</small>
            </li>
          ))}
        </ul>
      )}
      {chosen ? <small className="ncm-picker__path">{chosen}</small> : null}
    </div>
  );
}
