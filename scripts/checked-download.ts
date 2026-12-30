// Downloads for the package script. A file is used only when its SHA-256 matches a known value.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

/** The file is not the expected one. The package run must stop, not go on without it. */
export class ChecksumError extends Error {}

export async function sha256Of(file: string): Promise<string> {
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

/** curl retries the transfer, which is more stable than one fetch on a weak link. */
async function curl(url: string, dest: string): Promise<void> {
  const args = ['-L', '--fail', '--silent', '--show-error', '--retry', '5', '--retry-all-errors', '-C', '-', '-o', dest, url];
  const code = await new Promise<number | null>((resolve, reject) => {
    spawn('curl', args, { stdio: 'inherit' }).once('error', reject).once('close', resolve);
  });
  if (code !== 0) throw new Error(`Download of ${url} failed (exit ${code ?? '?'})`);
}

/**
 * Get a file into dest and return its path. A copy from an earlier run is checked too, and is
 * downloaded again when it does not match. A download that does not match is deleted.
 */
export async function checkedDownload(url: string, dest: string, sha256: string | undefined, fetchFile = curl): Promise<string> {
  const name = path.basename(dest);
  if (!sha256 || !/^[0-9a-f]{64}$/.test(sha256)) throw new ChecksumError(`There is no known checksum for ${name}.`);
  if (fs.existsSync(dest)) {
    if ((await sha256Of(dest)) === sha256) return dest;
    console.log(`The saved copy of ${name} does not match its checksum. Downloading it again.`);
    await fsp.rm(dest, { force: true });
  }
  console.log(`Downloading ${url}`);
  await fsp.mkdir(path.dirname(dest), { recursive: true });
  const tmp = `${dest}.part`;
  await fetchFile(url, tmp);
  const got = await sha256Of(tmp);
  if (got !== sha256) {
    await fsp.rm(tmp, { force: true });
    throw new ChecksumError(`${name} does not match its checksum and was deleted. Expected ${sha256}, got ${got}.`);
  }
  await fsp.rename(tmp, dest);
  return dest;
}
