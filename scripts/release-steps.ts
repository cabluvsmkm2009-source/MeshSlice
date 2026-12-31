// What a release offers, and to how many. See "Making a release" in docs/developer-guide.md.
import { feedIsSigned } from '../electron/feed-signature';
import type { ReleaseManifest } from './release-manifest';
import { signText } from './update-key-file';

/** Percent of the copies at each step. All steps are signed at once, so the password is needed once for a release. */
export const STEPS = [10, 50, 100];
const SYSTEMS = ['win-x64', 'linux-x64', 'mac-arm64', 'mac-x64'];

export interface ReleaseFile {
  name: string;
  size: number;
  /** As GitHub says it: sha256:<64 hex digits>. */
  digest?: string | null;
}

/** What is wrong with a release before it is signed: each installer of the feed must be there, and be the same file. */
export function releaseProblems(feed: ReleaseManifest, version: string, files: ReleaseFile[]): string[] {
  const problems: string[] = [];
  if (feed.version !== version) problems.push(`The build is version ${feed.version}, not ${version}.`);
  for (const system of SYSTEMS) {
    const asset = feed.assets[system];
    if (!asset) {
      problems.push(`The build has nothing for ${system}.`);
      continue;
    }
    const name = asset.url.replace(/^\.\//, '');
    const file = files.find((f) => f.name === name);
    if (!file) problems.push(`${name} is not in the release.`);
    else if (file.digest !== `sha256:${asset.sha256}` || file.size !== asset.size)
      problems.push(`${name} in the release is not the file that was built.`);
  }
  return problems;
}

export interface SignedStep {
  share: number;
  text: string;
  signature: string;
}

/** The feed and its signature for each step. Null when the app does not know the key. */
export function signSteps(feed: ReleaseManifest, privateKey: string, publicKeys?: string[]): SignedStep[] | null {
  const steps = STEPS.map((share) => {
    const text = `${JSON.stringify({ ...feed, share }, null, 2)}\n`;
    return { share, text, signature: signText(text, privateKey) };
  });
  return steps.every((s) => feedIsSigned(s.text, s.signature, publicKeys)) ? steps : null;
}
