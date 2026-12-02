import { z } from 'zod';

/** Regras de senha do cliente (tabela security_policies). */
export interface PasswordPolicy {
  minLength: number;
  requireUpperLower: boolean;
  requireDigit: boolean;
  requireSymbol: boolean;
  historyCount: number;
}

export type PasswordRule = 'length' | 'case' | 'digit' | 'symbol';

/** Quais regras a senha cumpre (a tela mostra a lista marcando cada uma enquanto a pessoa digita). */
export function passwordRules(p: PasswordPolicy, pwd: string): Record<PasswordRule, boolean> {
  return {
    length: [...pwd].length >= p.minLength,
    case: !p.requireUpperLower || (/\p{Lu}/u.test(pwd) && /\p{Ll}/u.test(pwd)),
    digit: !p.requireDigit || /\d/.test(pwd),
    symbol: !p.requireSymbol || /[^\p{L}\p{N}\s]/u.test(pwd),
  };
}
export const passwordOk = (p: PasswordPolicy, pwd: string) => Object.values(passwordRules(p, pwd)).every(Boolean) && pwd.length <= 200;

export const changePasswordSchema = z
  .object({
    currentPassword: z.string().min(1, 'validation.required').max(200),
    newPassword: z.string().min(1, 'validation.required').max(200, 'validation.tooLong'),
  })
  .strict();
