import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanLogText, logProblem, problemLogFile, startProblemLog } from '../electron/problem-log';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'meshslice-log-'));
afterEach(() => fs.rmSync(path.join(dir, 'logs'), { recursive: true, force: true }));

test('a problem is written with its time and place, on one line', () => {
  startProblemLog(dir, '1.2.3');
  logProblem('update', new Error('setup ended\nwith code 3'));
  const text = fs.readFileSync(problemLogFile(dir), 'utf8');
  expect(text).toMatch(/^\d{4}-\d\d-\d\dT[\d:.]+Z 1\.2\.3 \w+ update: Error: setup ended with code 3/);
  expect(text.trim().split('\n').length).toBe(1);
});

test('keys, tokens and the name of the person stay out', () => {
  const text = cleanLogText(
    `Bearer abc.def-1 http://me:pw@host/x?token=qq&a=1 {"apiKey":"k1","obicoToken": "k2"} X-Api-Key: k3 password=k4 ${os.homedir()}/a`,
  );
  for (const secret of ['abc.def', 'me:pw', 'qq', 'k1', 'k2', 'k3', 'k4', os.homedir()]) expect(text).not.toContain(secret);
  expect(text).toContain('host/x');
});

test('a very long problem does not hold up the app', () => {
  const start = performance.now();
  expect(cleanLogText(`${'x'.repeat(200_000)} apiKey=k1`)).toEndWith('apiKey=***');
  expect(performance.now() - start).toBeLessThan(1000);
});

test('the log stays small and keeps one older part', () => {
  startProblemLog(dir, '1');
  for (let i = 0; i < 400; i++) logProblem('test', 'x'.repeat(5000));
  const files = fs.readdirSync(path.join(dir, 'logs'));
  expect(files.length).toBe(2);
  for (const f of files) expect(fs.statSync(path.join(dir, 'logs', f)).size).toBeLessThan(600_000);
});

test('a folder that cannot be written does not stop the app', () => {
  const file = path.join(dir, 'in-the-way');
  fs.writeFileSync(file, '');
  startProblemLog(file, '1');
  expect(() => logProblem('test', 'x')).not.toThrow();
});
