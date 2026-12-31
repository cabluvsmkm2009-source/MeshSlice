// The key that signs the update feed. Only its owner has it, in a file that a password protects.
//   bun run update-key create <key file>                    make a key, once
//   bun run update-key sign <key file> <.../latest.json>    sign a release, next to its latest.json
// Neither command shows or stores the password. In an automated release set MESHSLICE_UPDATE_KEY_PASSWORD for sign.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { feedIsSigned } from '../electron/feed-signature';
import { lockKey, makeKey, signText, unlockKey } from './update-key-file';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function stop(message: string): never {
  console.error(message);
  process.exit(1);
}

async function askPassword(question: string): Promise<string> {
  if (!process.stdin.isTTY) stop('Run this in a terminal: it asks for the password.');
  const echo = (on: boolean) => process.platform !== 'win32' && spawnSync('stty', [on ? 'echo' : '-echo'], { stdio: 'inherit' });
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: false });
  echo(false);
  try {
    return await rl.question(question);
  } finally {
    echo(true);
    rl.close();
    console.log('');
  }
}

const [command, keyArg, feedArg] = process.argv.slice(2);
if (command === 'create' && keyArg) {
  const file = path.resolve(keyArg);
  // The repository is public.
  if (!path.relative(root, file).startsWith('..')) stop('Choose a place outside the project folder: the project is public.');
  if (fs.existsSync(file)) stop(`${file} exists already. It was not changed.`);
  const password = await askPassword('Choose a password, at least 12 characters: ');
  if (password.length < 12) stop('The password is too short. No key was made.');
  if ((await askPassword('The same password again: ')) !== password) stop('The passwords are different. No key was made.');
  const { privateKey, publicKey } = makeKey();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, lockKey(privateKey, password), { mode: 0o600, flag: 'wx' });
  fs.writeFileSync(`${file}.pub`, `${publicKey}\n`);
  console.log(`Your key: ${file}`);
  console.log('Keep a copy of this file and the password in two safe places. Without them, installed copies cannot be updated any more.');
  console.log(`The public half, which is not secret: ${publicKey}`);
} else if (command === 'sign' && keyArg && feedArg) {
  const feed = path.resolve(feedArg);
  const text = fs.readFileSync(feed);
  const { version } = JSON.parse(text.toString('utf8')) as { version?: string };
  const locked = fs.readFileSync(path.resolve(keyArg), 'utf8');
  const fromEnv = process.env.MESHSLICE_UPDATE_KEY_PASSWORD;
  const password = fromEnv ? fromEnv : await askPassword(`Password to sign version ${version}: `);
  const privateKey = unlockKey(locked, password);
  if (!privateKey) stop('Wrong password, or a damaged key file. Nothing was signed.');
  const signature = signText(text, privateKey);
  if (!feedIsSigned(text, signature))
    stop('The app does not know this key (UPDATE_PUBLIC_KEYS in electron/feed-signature.ts). Nothing was signed.');
  fs.writeFileSync(`${feed}.sig`, `${signature}\n`);
  console.log(`Signed version ${version}: ${feed}.sig. Upload it next to latest.json.`);
} else {
  stop('Use: bun run update-key create <key file>\n     bun run update-key sign <key file> <folder>/latest.json');
}
