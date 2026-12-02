import {
  CanActivate,
  createParamDecorator,
  ExecutionContext,
  HttpStatus,
  Injectable,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { AppError } from './errors';
import { I18nService } from './i18n.service';
import type { RequestContext } from '../db/tenant-db.service';
import { AuthService, type Session } from '../auth/auth.service';
import { readSessionCookie } from '../auth/session-token';

const PUBLIC = 'docka:public';
const ALLOW_PENDING = 'docka:allowPending';
const PERMISSION = 'docka:permission';

/** Rota aberta, sem sessão (login, saúde). */
export const Public = () => SetMetadata(PUBLIC, true);
/** Rota que aceita sessão ainda sem instalação/perfil escolhidos (tela de escolha após o login). */
export const AllowPending = () => SetMetadata(ALLOW_PENDING, true);
/** Exige a permissão no perfil escolhido para a sessão (ex.: 'registry.manage'). */
export const RequirePermission = (code: string) => SetMetadata(PERMISSION, code);

export type AuthedRequest = Request & { ctx: RequestContext; session?: Session };

export function clientIp(req: Request): string | null {
  // req.ip respeita o "trust proxy" configurado em main.ts (Next/Nginx à frente)
  const ip = req.ip ?? req.socket.remoteAddress ?? null;
  return ip ? ip.replace(/^::ffff:/, '') : null;
}

/**
 * Guard global: toda rota exige sessão válida, salvo as marcadas com @Public().
 * Monta o RequestContext (cliente, usuário, IP, idioma) que o TenantDb usa para o RLS e a auditoria.
 */
@Injectable()
export class SessionGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly auth: AuthService,
    private readonly i18n: I18nService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<AuthedRequest>();
    const locale = this.i18n.resolve(req.headers['accept-language']);
    req.ctx = { tenantId: '', userId: null, clientIp: clientIp(req), locale };

    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(PUBLIC, targets)) return true;

    const token = readSessionCookie(req);
    const session = token ? await this.auth.resolve(token) : null;
    if (!session) throw new AppError('errors.sessionExpired', HttpStatus.UNAUTHORIZED);

    req.session = session;
    req.ctx = { tenantId: session.tenantId, userId: session.userId, clientIp: req.ctx.clientIp, locale };

    if (!session.role && !this.reflector.getAllAndOverride<boolean>(ALLOW_PENDING, targets)) {
      throw new AppError('errors.sessionExpired', HttpStatus.UNAUTHORIZED);
    }
    const needed = this.reflector.getAllAndOverride<string | undefined>(PERMISSION, targets);
    if (needed && !session.permissions.includes(needed)) {
      throw new AppError('errors.forbidden', HttpStatus.FORBIDDEN);
    }
    return true;
  }
}

export const Ctx = createParamDecorator((_: unknown, context: ExecutionContext): RequestContext => {
  return context.switchToHttp().getRequest<AuthedRequest>().ctx;
});

export const CurrentSession = createParamDecorator((_: unknown, context: ExecutionContext): Session | undefined => {
  return context.switchToHttp().getRequest<AuthedRequest>().session;
});
