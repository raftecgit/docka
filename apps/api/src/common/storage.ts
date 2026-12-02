import { HttpStatus, Injectable } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import type { ReadStream } from 'node:fs';
import { UPLOAD_MAX_BYTES } from '@docka/shared';
import { AppError } from './errors';

export interface UploadedFile {
  originalname: string;
  mimetype: string;
  size: number;
  buffer: Buffer;
}

export interface StoredFile {
  key: string;
  fileName: string;
  contentType: string;
  sizeBytes: number;
  sha256: string;
}

/** Tipo real do arquivo pelos primeiros bytes (não confia na extensão nem no que o navegador diz). */
function sniff(buf: Buffer): string | null {
  if (buf.subarray(0, 5).toString('latin1') === '%PDF-') return 'application/pdf';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  return null;
}
const EXT: Record<string, string> = { 'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };

/**
 * Arquivos enviados (CNH, CRLV…). Ficam em disco, numa pasta por cliente, fora da pasta pública.
 * Só a API entrega o arquivo, depois de conferir sessão, permissão e cliente.
 * Em produção, STORAGE_DIR deve ficar fora da pasta do código e entrar no backup.
 */
@Injectable()
export class FileStorage {
  private readonly root = resolve(process.env.STORAGE_DIR ?? join(__dirname, '..', '..', 'storage'));

  async save(tenantId: string, folder: string, file: UploadedFile | undefined): Promise<StoredFile> {
    if (!file || !file.buffer?.length) throw new AppError('files.required', HttpStatus.BAD_REQUEST, { file: 'files.required' });
    if (file.size > UPLOAD_MAX_BYTES) throw new AppError('files.tooLarge', HttpStatus.PAYLOAD_TOO_LARGE, { file: 'files.tooLarge' });
    const type = sniff(file.buffer);
    if (!type) throw new AppError('files.badType', HttpStatus.UNSUPPORTED_MEDIA_TYPE, { file: 'files.badType' });

    const key = [tenantId, folder, `${randomUUID()}.${EXT[type]}`].join('/');
    const path = this.path(key);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, file.buffer, { flag: 'wx', mode: 0o640 });
    return {
      key,
      fileName: file.originalname.replace(/[\r\n"\\/]/g, '_').slice(0, 200),
      contentType: type,
      sizeBytes: file.size,
      sha256: createHash('sha256').update(file.buffer).digest('hex'),
    };
  }

  /** Guarda um arquivo de texto/troca (EDI) sem checar o tipo; o nome vira só referência. */
  async saveRaw(tenantId: string, folder: string, ext: string, buffer: Buffer): Promise<{ key: string; sha256: string; sizeBytes: number }> {
    const key = [tenantId, folder, `${randomUUID()}.${ext.replace(/[^a-z0-9]/gi, '').slice(0, 5) || 'bin'}`].join('/');
    const path = this.path(key);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, buffer, { flag: 'wx', mode: 0o640 });
    return { key, sha256: createHash('sha256').update(buffer).digest('hex'), sizeBytes: buffer.length };
  }

  async readRaw(tenantId: string, key: string): Promise<Buffer> {
    if (!key.startsWith(tenantId + '/')) throw new AppError('files.notFound', HttpStatus.NOT_FOUND);
    const path = this.path(key);
    if (!existsSync(path)) throw new AppError('files.notFound', HttpStatus.NOT_FOUND);
    return readFile(path);
  }

  /** Abre o arquivo; confere que a chave é do cliente da sessão. */
  open(tenantId: string, key: string): ReadStream {
    if (!key.startsWith(tenantId + '/')) throw new AppError('files.notFound', HttpStatus.NOT_FOUND);
    const path = this.path(key);
    if (!existsSync(path)) throw new AppError('files.notFound', HttpStatus.NOT_FOUND);
    return createReadStream(path);
  }

  private path(key: string): string {
    const p = resolve(this.root, key);
    if (!p.startsWith(this.root + sep)) throw new AppError('files.notFound', HttpStatus.NOT_FOUND);
    return p;
  }
}

/** Valor gravado em file_url: "storage:<chave>". */
export const toFileUrl = (key: string) => `storage:${key}`;
export const fromFileUrl = (url: string | null) => (url?.startsWith('storage:') ? url.slice(8) : null);
