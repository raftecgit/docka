'use client';

import { useTranslations } from 'next-intl';
import { passwordRules, type PasswordPolicy } from '@docka/shared';

/** Lista de regras da senha, marcando cada uma enquanto a pessoa digita. */
export default function PasswordRules({ policy, value }: { policy: PasswordPolicy; value: string }) {
  const t = useTranslations('login.reset.rule');
  const ok = passwordRules(policy, value);
  const items: [string, boolean, string][] = [
    ['length', ok.length, t('length', { min: policy.minLength })],
    ...(policy.requireUpperLower ? [['case', ok.case, t('case')] as [string, boolean, string]] : []),
    ...(policy.requireDigit ? [['digit', ok.digit, t('digit')] as [string, boolean, string]] : []),
    ...(policy.requireSymbol ? [['symbol', ok.symbol, t('symbol')] as [string, boolean, string]] : []),
  ];
  return (
    <ul className="pwd-rules" aria-live="polite">
      {items.map(([k, pass, label]) => (
        <li key={k} className={pass ? 'pwd-rules__ok' : undefined}>
          <span aria-hidden>{pass ? '✓' : '○'}</span> {label}
        </li>
      ))}
      {policy.historyCount > 0 && (
        <li className="pwd-rules__info">
          <span aria-hidden>ⓘ</span> {t('history', { n: policy.historyCount })}
        </li>
      )}
    </ul>
  );
}
