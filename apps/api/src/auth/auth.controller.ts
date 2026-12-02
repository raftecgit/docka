import { Body, Controller, Get, HttpCode, HttpStatus, Logger, Patch, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import {
  changePasswordSchema,
  forgotSchema,
  localeSchema,
  loginSchema,
  selectSchema,
  tokenCheckSchema,
  tokenUseSchema,
  type AccessToken,
  type LoginResult,
  type Me,
  type PasswordPolicy,
} from '@docka/shared';
import { AllowPending, clientIp, CurrentSession, Public } from '../common/context';
import { parse } from '../common/errors';
import { AuthService, type Session } from './auth.service';
import { clearSessionCookie, readSessionCookie, setSessionCookie } from './session-token';

@Controller('auth')
export class AuthController {
  private readonly log = new Logger('Auth');
  constructor(private readonly auth: AuthService) {}

  /**
   * "Esqueci minha senha". Responde na hora e sempre igual, exista ou não a conta:
   * o trabalho (link e e-mail) segue em segundo plano, então nem o tempo de resposta revela quem tem conta.
   */
  @Public()
  @Post('forgot')
  @HttpCode(HttpStatus.NO_CONTENT)
  forgot(@Req() req: Request, @Body() body: unknown): void {
    const { email } = parse(forgotSchema, body);
    const ua = String(req.headers['user-agent'] ?? '').slice(0, 300) || null;
    void this.auth.forgot(email, clientIp(req), ua).catch((e) => this.log.error(`esqueci a senha: ${(e as Error).message}`));
  }

  /** Confere o link de convite / redefinição antes de mostrar a tela de criar senha. */
  @Public()
  @Post('access/check')
  @HttpCode(HttpStatus.OK)
  checkAccess(@Body() body: unknown): Promise<AccessToken> {
    return this.auth.checkToken(parse(tokenCheckSchema, body).token);
  }

  /** Cria a senha pelo link. Depois disso a pessoa entra normalmente. */
  @Public()
  @Post('access/use')
  @HttpCode(HttpStatus.NO_CONTENT)
  async useAccess(@Req() req: Request, @Body() body: unknown): Promise<void> {
    const x = parse(tokenUseSchema, body);
    const ua = String(req.headers['user-agent'] ?? '').slice(0, 300) || null;
    await this.auth.useToken(x.token, x.newPassword, clientIp(req), ua);
  }

  /** E-mail e senha. Responde com a sessão pronta, ou com o próximo passo (empresa / instalação e perfil). */
  @Public()
  @Post('login')
  @HttpCode(HttpStatus.OK)
  async login(@Req() req: Request, @Res({ passthrough: true }) res: Response, @Body() body: unknown): Promise<LoginResult> {
    const input = parse(loginSchema, body);
    const ua = String(req.headers['user-agent'] ?? '').slice(0, 300) || null;
    const out = await this.auth.login(input, clientIp(req), ua);
    if (out.token) setSessionCookie(res, out.token, out.maxAge);
    return out.result;
  }

  /** Escolhe (ou troca) a instalação e o perfil da sessão. */
  @AllowPending()
  @Post('select')
  @HttpCode(HttpStatus.OK)
  select(@CurrentSession() s: Session, @Body() body: unknown): Promise<Me> {
    const input = parse(selectSchema, body);
    return this.auth.select(s, input.facilityId, input.roleId);
  }

  /** Combinações de instalação/perfil disponíveis (tela "Trocar perfil"). */
  @AllowPending()
  @Get('options')
  options(@CurrentSession() s: Session) {
    return this.auth.switchOptions(s);
  }

  @AllowPending()
  @Get('me')
  me(@CurrentSession() s: Session): Promise<Me> {
    return this.auth.me(s);
  }

  /** Idioma preferido do usuário (e-mails, avisos e próxima entrada). */
  @AllowPending()
  @Patch('me/locale')
  @HttpCode(HttpStatus.NO_CONTENT)
  async locale(@CurrentSession() s: Session, @Body() body: unknown): Promise<void> {
    await this.auth.setLocale(s, parse(localeSchema, body).locale);
  }

  /** Regras de senha do cliente (a tela mostra a lista enquanto a pessoa digita). */
  @Get('password-policy')
  policy(@CurrentSession() s: Session): Promise<PasswordPolicy> {
    return this.auth.passwordPolicy(s);
  }

  @Post('password')
  @HttpCode(HttpStatus.NO_CONTENT)
  async changePassword(@Req() req: Request, @CurrentSession() s: Session, @Body() body: unknown): Promise<void> {
    const input = parse(changePasswordSchema, body);
    await this.auth.changePassword(s, input.currentPassword, input.newPassword, clientIp(req));
  }

  @Public()
  @Post('logout')
  @HttpCode(HttpStatus.NO_CONTENT)
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<void> {
    const token = readSessionCookie(req);
    if (token) {
      const s = await this.auth.resolve(token);
      if (s) await this.auth.revoke(s.id, 'logout');
    }
    clearSessionCookie(res);
  }
}
