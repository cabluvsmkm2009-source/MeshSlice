import { spawnSync } from 'node:child_process';
import readline from 'node:readline/promises';

/** Asks for a password in the terminal, without showing it. */
export async function askPassword(question: string): Promise<string> {
  if (!process.stdin.isTTY) {
    console.error('Run this in a terminal: it asks for the password.');
    process.exit(1);
  }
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
