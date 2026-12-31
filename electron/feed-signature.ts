// Proof that an update feed was made by the owner of the app and not by someone who got into the release page.
import crypto from 'node:crypto';

/**
 * Public halves of the keys that may sign the update feed (Ed25519, base64 of the SPKI form). The private half stays with
 * the owner: see "Signing the update feed" in docs/developer-guide.md. An installed copy trusts only the keys it came
 * with, so a new key has to ship in a release that the old key still signs.
 */
export const UPDATE_PUBLIC_KEYS: string[] = ['MCowBQYDK2VwAyEAWAnx58qO+OSjCbZSCovXsxInPypk3Qn6Z93YJt8hacM='];

/** True when the text was signed with the private half of one of the keys. */
export function feedIsSigned(text: string | Uint8Array, signature: string, keys: string[] = UPDATE_PUBLIC_KEYS): boolean {
  const sig = Buffer.from(signature.trim(), 'base64');
  if (sig.length !== 64) return false;
  return keys.some((key) => {
    try {
      const publicKey = crypto.createPublicKey({ key: Buffer.from(key, 'base64'), format: 'der', type: 'spki' });
      return publicKey.asymmetricKeyType === 'ed25519' && crypto.verify(null, Buffer.from(text), publicKey, sig);
    } catch {
      return false;
    }
  });
}

/** Address of the signature: the feed address with .sig after the file name. */
export function signatureUrl(feedUrl: string): string {
  const url = new URL(feedUrl);
  url.pathname += '.sig';
  return url.toString();
}
