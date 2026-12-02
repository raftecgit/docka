import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
} from '@nestjs/common';
import { Request, Response } from 'express';
import { z, ZodError } from 'zod';
import type { ApiError } from '@docka/shared';
import { I18nService } from './i18n.service';

/** Erro de negócio: `code` é uma chave dos catálogos (ex.: "companies.duplicate"). */
export class AppError extends Error {
  constructor(
    public readonly code: string,
    public readonly status: number = HttpStatus.BAD_REQUEST,
    public readonly fields?: Record<string, string>,
    public readonly values?: Record<string, unknown>,
  ) {
    super(code);
  }
}

/** Valida o corpo da requisição com o schema compartilhado com a tela. */
export function parse<S extends z.ZodTypeAny>(schema: S, body: unknown): z.output<S> {
  const r = schema.safeParse(body ?? {});
  if (!r.success) throw r.error;
  return r.data;
}

/**
 * Todas as respostas de erro saem no mesmo formato, já traduzidas:
 * { code, message, fields? }  — a tela pode usar `code`/`fields` (chaves) ou mostrar `message`.
 */
@Catch()
@Injectable()
export class AllErrorsFilter implements ExceptionFilter {
  private readonly log = new Logger('Errors');
  constructor(private readonly i18n: I18nService) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const req = http.getRequest<Request & { ctx?: { locale: string } }>();
    const res = http.getResponse<Response>();
    const locale = req.ctx?.locale ?? this.i18n.resolve(req.headers['accept-language']);

    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    let code = 'errors.generic';
    let fields: Record<string, string> | undefined;
    let values: Record<string, unknown> | undefined;

    if (exception instanceof AppError) {
      ({ status, code, fields, values } = exception);
    } else if (exception instanceof ZodError) {
      status = HttpStatus.BAD_REQUEST;
      code = 'errors.validation';
      fields = {};
      for (const issue of exception.issues) {
        const field = issue.path.join('.') || '_';
        if (!fields[field]) fields[field] = issue.message.includes('.') ? issue.message : 'validation.required';
      }
    } else if (isPgError(exception)) {
      if (exception.code === '23505') {
        status = HttpStatus.CONFLICT;
        code = duplicateCode(exception.constraint);
        const field = DUPLICATE_FIELD[exception.constraint ?? ''];
        if (field) fields = { [field]: code };
      } else if (exception.code === '22P02') {
        status = HttpStatus.NOT_FOUND;
        code = 'errors.notFound';
      } else if (exception.code === '42501') {
        status = HttpStatus.FORBIDDEN;
        code = 'errors.forbidden';
      } else {
        this.log.error(`${exception.code} ${exception.message}`);
      }
    } else if (exception instanceof HttpException) {
      status = exception.getStatus();
      if (status === HttpStatus.PAYLOAD_TOO_LARGE) {
        code = 'files.tooLarge';
        fields = { file: 'files.tooLarge' };
      } else if (status === HttpStatus.NOT_FOUND) code = 'errors.notFound';
      else if (status === HttpStatus.BAD_REQUEST) code = 'errors.validation';
    } else {
      this.log.error(exception instanceof Error ? exception.stack : String(exception));
    }

    const { details, ...msgValues } = values ?? {};
    const body: ApiError = { code, message: this.i18n.t(locale, code, msgValues) };
    if (details !== undefined) body.details = details;
    if (fields && Object.keys(fields).length) {
      body.fields = Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, v]));
    }
    res.status(status).json(body);
  }
}

/** Restrição de unicidade violada → mensagem (chave do catálogo) e campo destacado na tela. */
function duplicateCode(constraint?: string): string {
  if (!constraint) return 'errors.validation';
  if (constraint.startsWith('companies_')) return 'companies.duplicate';
  if (constraint.startsWith('drivers_') || constraint === 'ux_drivers_id_document') return 'drivers.duplicate';
  if (constraint.startsWith('vehicles_') || constraint.startsWith('trailers_')) return 'vehicles.duplicate';
  if (constraint.startsWith('users_') || constraint === 'ux_users_tenant_email_lower') return 'users.duplicate';
  if (constraint === 'ux_roles_code') return 'roles.duplicate';
  if (constraint.startsWith('facilities_')) return 'facilities.duplicate';
  return 'errors.validation';
}
const DUPLICATE_FIELD: Record<string, string> = {
  drivers_tenant_id_cpf_key: 'cpf',
  ux_drivers_id_document: 'idDocumentNumber',
  vehicles_tenant_id_plate_key: 'plate',
  trailers_tenant_id_plate_key: 'plate',
  users_tenant_id_email_key: 'email',
  ux_users_tenant_email_lower: 'email',
  ux_roles_code: 'name',
  facilities_tenant_id_code_key: 'code',
};

interface PgError {
  code: string;
  message: string;
  constraint?: string;
}
function isPgError(e: unknown): e is PgError {
  return typeof e === 'object' && e !== null && typeof (e as PgError).code === 'string' && 'severity' in (e as object);
}
