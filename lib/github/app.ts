/**
 * GitHub App helpers: webhook signature verification and installation authentication.
 * Uses only node:crypto, so the app needs no extra dependency.
 */

import crypto from 'node:crypto';

/** Verifies `X-Hub-Signature-256` with a constant-time comparison. */
export function verifyWebhookSignature(rawBody: string, signature: string | null, secret: string): boolean {
  if (!signature || !signature.startsWith('sha256=')) return false;
  const expected = crypto.createHmac('sha256', secret).update(rawBody).digest();
  const given = /^[0-9a-f]{64}$/i.test(signature.slice(7)) ? Buffer.from(signature.slice(7), 'hex') : null;
  return !!given && given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

const b64url = (value: Buffer | string) => Buffer.from(value).toString('base64url');

/** Normalizes a PEM that was pasted into an env var with literal "\n" sequences. */
function normalizePem(pem: string): string {
  const backslashN = String.raw`\n`;
  return pem.includes(backslashN) ? pem.split(backslashN).join('\n') : pem;
}

/** RS256 JWT identifying the App itself. GitHub allows at most 10 minutes of validity. */
export function createAppJwt(appId: string, privateKey: string, nowSeconds: number = Math.floor(Date.now() / 1000)): string {
  const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  // Backdate iat by 60s to tolerate clock drift, as GitHub recommends.
  const payload = b64url(JSON.stringify({ iat: nowSeconds - 60, exp: nowSeconds + 9 * 60, iss: appId }));
  const signature = crypto.createSign('RSA-SHA256').update(`${header}.${payload}`).sign(normalizePem(privateKey));
  return `${header}.${payload}.${b64url(signature)}`;
}

/** Exchanges the App JWT for a short-lived token scoped to one installation. */
export async function getInstallationToken(
  installationId: number,
  appId: string,
  privateKey: string,
  fetchImpl: typeof fetch = fetch,
  apiBase = 'https://api.github.com'
): Promise<string> {
  const response = await fetchImpl(`${apiBase}/app/installations/${installationId}/access_tokens`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${createAppJwt(appId, privateKey)}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'BuildDoctor',
    },
  });
  if (!response.ok) throw new Error(`Could not get an installation token (${response.status})`);
  const data = (await response.json()) as { token?: string };
  if (!data.token) throw new Error('Installation token response had no token');
  return data.token;
}
