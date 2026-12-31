// Signs a release that GitHub built, and says how many copies are offered it. It never publishes a draft.
//   bun run release sign <key file> <version>        check the draft, sign all steps, and put the first step in the draft
//   bun run release offer <version> <10|50|100>      put another signed step in the release
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { feedIsSigned } from '../electron/feed-signature';
import { parseVersion } from '../electron/updater';
import { askPassword } from './ask-password';
import type { ReleaseManifest } from './release-manifest';
import { type ReleaseFile, releaseProblems, signSteps, STEPS } from './release-steps';
import { unlockKey } from './update-key-file';

const REPO = 'cabluvsmkm2009-source/MeshSlice';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function stop(message: string): never {
  console.error(message);
  process.exit(1);
}

function gh(args: string[], what: string): string {
  const res = spawnSync('gh', args, { encoding: 'utf8' });
  if (res.status !== 0) stop(`${what}\n${res.stderr || res.error?.message || ''}`);
  return res.stdout;
}

const folderOf = (version: string) => path.join(root, 'release', `v${version}`);

function offer(version: string, share: number): void {
  const dir = path.join(folderOf(version), `offer-${share}`);
  const files = [path.join(dir, 'latest.json'), path.join(dir, 'latest.json.sig')];
  if (!files.every((f) => fs.existsSync(f))) stop(`${dir} has no signed feed. Sign version ${version} first, on this computer.`);
  const text = fs.readFileSync(files[0], 'utf8');
  const feed = JSON.parse(text) as ReleaseManifest & { share?: number };
  if (feed.version !== version || feed.share !== share || !feedIsSigned(text, fs.readFileSync(files[1], 'utf8')))
    stop(`The feed in ${dir} is not the signed one. Sign version ${version} again.`);
  const { isDraft } = JSON.parse(gh(['release', 'view', `v${version}`, '-R', REPO, '--json', 'isDraft'], 'The release was not found.')) as {
    isDraft: boolean;
  };
  gh(
    ['release', 'upload', `v${version}`, ...files, '--clobber', '-R', REPO],
    'The feed could not be uploaded. Run the same command again.',
  );
  console.log(
    isDraft
      ? `The draft of ${version} now offers it to ${share}% of the copies. Nobody sees it until the draft is published.`
      : `${version} is now offered to ${share}% of the copies.`,
  );
}

const [command, ...args] = process.argv.slice(2);
if (command === 'sign' && args.length === 2 && parseVersion(args[1])) {
  const [keyFile, version] = args;
  const { assets } = JSON.parse(
    gh(['release', 'view', `v${version}`, '-R', REPO, '--json', 'assets'], `There is no release or draft of ${version}.`),
  ) as { assets: ReleaseFile[] };
  const dir = folderOf(version);
  fs.mkdirSync(dir, { recursive: true });
  gh(['release', 'download', `v${version}`, '-R', REPO, '-p', 'build.json', '-D', dir, '--clobber'], 'The draft has no build.json.');
  const built = path.join(dir, 'build.json');
  // GitHub's own proof that its release build made this file from main. The checksums of the installers are in it.
  gh(
    ['attestation', 'verify', built, '-R', REPO, '--signer-workflow', `${REPO}/.github/workflows/release.yml`].concat([
      '--source-ref',
      'refs/heads/main',
      '--deny-self-hosted-runners',
    ]),
    'GitHub has no proof that its release build made this version. Nothing was signed.',
  );
  const feed = JSON.parse(fs.readFileSync(built, 'utf8')) as ReleaseManifest;
  const problems = releaseProblems(feed, version, assets);
  if (problems.length) stop(`${problems.join('\n')}\nNothing was signed.`);
  console.log(`GitHub built ${version} from main, and the installers are unchanged.`);
  const privateKey = unlockKey(fs.readFileSync(path.resolve(keyFile), 'utf8'), await askPassword(`Password to sign version ${version}: `));
  if (!privateKey) stop('Wrong password, or a damaged key file. Nothing was signed.');
  const steps = signSteps(feed, privateKey);
  if (!steps) stop('The app does not know this key (UPDATE_PUBLIC_KEYS in electron/feed-signature.ts). Nothing was signed.');
  for (const step of steps) {
    const to = path.join(dir, `offer-${step.share}`);
    fs.mkdirSync(to, { recursive: true });
    fs.writeFileSync(path.join(to, 'latest.json'), step.text);
    fs.writeFileSync(path.join(to, 'latest.json.sig'), `${step.signature}\n`);
  }
  console.log(`Signed version ${version} for ${STEPS.join('%, ')}% of the copies.`);
  offer(version, STEPS[0]);
} else if (command === 'offer' && args.length === 2 && parseVersion(args[0]) && STEPS.includes(Number(args[1]))) {
  offer(args[0], Number(args[1]));
} else {
  stop(`Use: bun run release sign <key file> <version>\n     bun run release offer <version> <${STEPS.join('|')}>`);
}
