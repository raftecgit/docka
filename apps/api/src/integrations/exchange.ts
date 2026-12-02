import { HttpStatus } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { constants, existsSync } from 'node:fs';
import { access, mkdir, readdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { AppError } from '../common/errors';

/**
 * Pasta de troca de EDI no servidor. O SFTP do terminal (OpenSSH com chroot, por exemplo) expõe a cada
 * parceiro a sua pasta: o armador grava em "entrada" e busca em "saída". O Docka lê e grava aqui.
 *
 *   <EDI_DIR>/<cliente>/<caminho do parceiro>/                arquivos novos
 *   <EDI_DIR>/<cliente>/<caminho do parceiro>/processados/    lidos (o original também fica guardado no banco de arquivos)
 *   <EDI_DIR>/<cliente>/<caminho do parceiro>/duplicados/     já recebidos antes (mesmo conteúdo)
 *
 * Cada cliente tem a sua pasta: o caminho do parceiro é sempre relativo a ela, sem "..".
 */
export class EdiExchange {
  readonly root = resolve(process.env.EDI_DIR ?? join(process.env.STORAGE_DIR ?? join(__dirname, '..', '..', 'storage'), 'edi-troca'));

  tenantDir(tenantId: string): string {
    return join(this.root, tenantId);
  }

  dir(tenantId: string, rel: string): string {
    const base = this.tenantDir(tenantId);
    const p = resolve(base, rel);
    if (!p.startsWith(base + sep)) throw new AppError('integrations.errors.path', HttpStatus.BAD_REQUEST, { path: 'integrations.errors.path' });
    return p;
  }

  async ensure(tenantId: string, rel: string | null): Promise<void> {
    if (rel) await mkdir(this.dir(tenantId, rel), { recursive: true });
  }

  /** Arquivos esperando na pasta (ignora subpastas e arquivos ocultos/em gravação). */
  async waiting(tenantId: string, rel: string): Promise<string[]> {
    const d = this.dir(tenantId, rel);
    if (!existsSync(d)) return [];
    const out: string[] = [];
    for (const e of await readdir(d, { withFileTypes: true })) {
      if (e.isFile() && !e.name.startsWith('.') && !/\.(tmp|part|filepart)$/i.test(e.name)) out.push(e.name);
    }
    return out.sort();
  }

  /** Pega o arquivo para si (renomeia antes de ler): duas leituras ao mesmo tempo não processam o mesmo arquivo. */
  async claim(tenantId: string, rel: string, name: string): Promise<{ path: string; buffer: Buffer } | null> {
    const d = this.dir(tenantId, rel);
    const from = join(d, name);
    const to = join(d, `.lendo-${randomUUID()}-${name}`);
    try {
      await rename(from, to);
    } catch {
      return null;
    }
    return { path: to, buffer: await readFile(to) };
  }

  /** Move o arquivo pego para a subpasta (processados, duplicados, erros), sem sobrescrever. */
  async settle(tenantId: string, rel: string, claimed: string, name: string, sub: 'processados' | 'duplicados' | 'erros'): Promise<void> {
    const d = join(this.dir(tenantId, rel), sub);
    await mkdir(d, { recursive: true });
    let target = join(d, name);
    if (existsSync(target)) target = join(d, `${Date.now()}-${name}`);
    await rename(claimed, target);
  }

  /** Grava um arquivo de saída (tmp + rename, para o parceiro nunca pegar arquivo pela metade). */
  async write(tenantId: string, rel: string, name: string, content: string): Promise<string> {
    const d = this.dir(tenantId, rel);
    await mkdir(d, { recursive: true });
    const tmp = join(d, `.${name}.tmp`);
    await writeFile(tmp, content, { mode: 0o640 });
    const target = join(d, name);
    await rename(tmp, target);
    return target;
  }

  /** Teste de pasta: existe, dá para ler (entrada) e gravar (saída). */
  async check(tenantId: string, rel: string, write: boolean): Promise<{ ok: boolean; code: string; path: string; waiting?: number }> {
    const d = this.dir(tenantId, rel);
    try {
      const st = await stat(d);
      if (!st.isDirectory()) return { ok: false, code: 'integrations.test.folderMissing', path: d };
      await access(d, write ? constants.W_OK : constants.R_OK);
    } catch (e) {
      return { ok: false, code: (e as { code?: string }).code === 'ENOENT' ? 'integrations.test.folderMissing' : 'integrations.test.folderDenied', path: d };
    }
    return { ok: true, code: 'integrations.test.folderOk', path: d, waiting: write ? undefined : (await this.waiting(tenantId, rel)).length };
  }
}
