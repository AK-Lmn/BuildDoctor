import crypto from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ generateContent: vi.fn() }));
vi.mock('@google/genai', () => ({ GoogleGenAI: class { models = { generateContent: mocks.generateContent }; } }));
import { NextRequest } from 'next/server';
import { POST } from '@/app/api/github/webhook/route';
import { createAppJwt, verifyWebhookSignature } from '@/lib/github/app';

const SECRET = 'whsec_test';
const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});

const sign = (body: string, secret = SECRET) => 'sha256=' + crypto.createHmac('sha256', secret).update(body).digest('hex');

const failedRun = {
  action: 'completed',
  installation: { id: 555 },
  workflow_run: { id: 42, name: 'CI', html_url: 'https://github.com/o/r/actions/runs/42', head_sha: 'b'.repeat(40), conclusion: 'failure', pull_requests: [{ number: 7 }] },
  repository: { full_name: 'o/r', private: true },
};

function request(payload: unknown, headers: Record<string, string> = {}, rawBody?: string) {
  const body = rawBody ?? JSON.stringify(payload);
  return new NextRequest('http://localhost/api/github/webhook', {
    method: 'POST',
    body,
    headers: { 'content-type': 'application/json', 'x-github-event': 'workflow_run', 'x-hub-signature-256': sign(body), ...headers },
  });
}

describe('webhook signature + app JWT helpers', () => {
  it('accepts only a correct HMAC and compares in constant time', () => {
    expect(verifyWebhookSignature('{"a":1}', sign('{"a":1}'), SECRET)).toBe(true);
    expect(verifyWebhookSignature('{"a":1}', sign('{"a":2}'), SECRET)).toBe(false);
    expect(verifyWebhookSignature('{"a":1}', null, SECRET)).toBe(false);
    expect(verifyWebhookSignature('{"a":1}', 'sha256=zz', SECRET)).toBe(false);
    expect(verifyWebhookSignature('{"a":1}', sign('{"a":1}', 'other'), SECRET)).toBe(false);
  });

  it('creates an RS256 app JWT that verifies against the public key', () => {
    const jwt = createAppJwt('123', privateKey, 1_700_000_000);
    const [h, p, s] = jwt.split('.');
    expect(JSON.parse(Buffer.from(h, 'base64url').toString())).toEqual({ alg: 'RS256', typ: 'JWT' });
    const claims = JSON.parse(Buffer.from(p, 'base64url').toString());
    expect(claims).toMatchObject({ iss: '123' });
    expect(claims.exp - claims.iat).toBeLessThanOrEqual(600 + 60);
    expect(crypto.createVerify('RSA-SHA256').update(`${h}.${p}`).verify(publicKey, Buffer.from(s, 'base64url'))).toBe(true);
  });

  it('accepts a private key stored with escaped newlines, as hosting dashboards often require', () => {
    const escaped = privateKey.replace(/\n/g, '\\n');
    expect(() => createAppJwt('123', escaped)).not.toThrow();
  });
});

describe('POST /api/github/webhook', () => {
  let github: Array<{ method: string; url: string; auth?: string; body?: unknown }>;

  beforeEach(() => {
    process.env.GITHUB_WEBHOOK_SECRET = SECRET;
    process.env.GITHUB_APP_ID = '123';
    process.env.GITHUB_APP_PRIVATE_KEY = privateKey;
    delete process.env.GEMINI_API_KEY;
    github = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string | URL, init: RequestInit = {}) => {
      const u = String(url);
      const method = init.method ?? 'GET';
      github.push({ method, url: u, auth: (init.headers as Record<string, string> | undefined)?.Authorization, body: init.body ? JSON.parse(String(init.body)) : undefined });
      const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
      if (u.endsWith('/app/installations/555/access_tokens')) return json({ token: 'ghs_install' }, 201);
      if (/\/actions\/runs\/42\/jobs/.test(u)) return json({ jobs: [{ id: 11, name: 'build', conclusion: 'failure' }] });
      if (/\/actions\/jobs\/11\/logs/.test(u)) return new Response('npm ERR! code ERESOLVE\nsrc/a.ts(1,1): error TS2339: x', { status: 200 });
      if (/\/repos\/o\/r$/.test(u)) return json({ full_name: 'o/r', default_branch: 'main', private: false, description: null, size: 1, language: 'TypeScript' });
      if (u.includes('/git/trees/')) return json({ truncated: false, tree: [] });
      if (/\/pulls\?/.test(u)) return json([{ number: 7, head: { sha: 'b'.repeat(40) } }]);
      if (/\/issues\/7\/comments/.test(u) && method === 'GET') return json([]);
      if (/\/issues\/7\/comments/.test(u) && method === 'POST') return json({ id: 1 }, 201);
      return json({ message: 'unexpected ' + u }, 404);
    }));
  });
  afterEach(() => { vi.unstubAllGlobals(); for (const k of ['GITHUB_WEBHOOK_SECRET', 'GITHUB_APP_ID', 'GITHUB_APP_PRIVATE_KEY']) delete process.env[k]; });

  it('rejects an unsigned or wrongly signed delivery before doing anything', async () => {
    const res = await POST(request(failedRun, { 'x-hub-signature-256': 'sha256=' + '0'.repeat(64) }));
    expect(res.status).toBe(401);
    expect(github).toHaveLength(0);
  });

  it('answers ping events', async () => {
    const res = await POST(request({ zen: 'hi' }, { 'x-github-event': 'ping' }));
    expect(res.status).toBe(200);
  });

  it('says it is not configured instead of crashing when the app secrets are missing', async () => {
    delete process.env.GITHUB_WEBHOOK_SECRET;
    const res = await POST(request(failedRun));
    expect(res.status).toBe(503);
  });

  it('ignores runs that did not fail', async () => {
    const res = await POST(request({ ...failedRun, workflow_run: { ...failedRun.workflow_run, conclusion: 'success' } }));
    expect(res.status).toBe(202);
    expect(github).toHaveLength(0);
  });

  it('on a failed PR run, exchanges an app JWT for an installation token and posts the diagnosis with it', async () => {
    const res = await POST(request(failedRun));
    expect(res.status).toBe(202);

    const tokenCall = github.find(c => c.url.endsWith('/app/installations/555/access_tokens'))!;
    expect(tokenCall.auth).toMatch(/^Bearer eyJ/);
    const comment = github.find(c => c.method === 'POST' && /\/issues\/7\/comments/.test(c.url))!;
    expect(comment.auth).toBe('Bearer ghs_install');
    const body = (comment.body as { body: string }).body;
    expect(body).toContain('Peer dependency conflict');
    expect(body).toContain('npx tsc --noEmit');
  });

  it('treats the log as log-only for a private repository: no repository fetch is attempted', async () => {
    await POST(request(failedRun)); // failedRun.repository.private === true
    expect(github.some(c => /\/git\/trees\//.test(c.url) || /\/repos\/o\/r$/.test(c.url))).toBe(false);
  });

  it('handles a run from a fork, where GitHub sends an empty pull_requests list', async () => {
    const forkRun = { ...failedRun, workflow_run: { ...failedRun.workflow_run, event: 'pull_request', pull_requests: [], head_branch: 'fix', head_repository: { owner: { login: 'forker' } } } };
    const res = await POST(request(forkRun));
    expect(res.status).toBe(202);
    expect(github.some(c => /\/pulls\?/.test(c.url))).toBe(true);
    expect(github.some(c => c.method === 'POST' && /\/issues\/7\/comments/.test(c.url))).toBe(true);
  });

  it('still ignores a failed run that no pull request triggered', async () => {
    const pushRun = { ...failedRun, workflow_run: { ...failedRun.workflow_run, event: 'push', pull_requests: [] } };
    const res = await POST(request(pushRun));
    expect(res.status).toBe(202);
    expect(github).toHaveLength(0);
  });

  describe('private repository logs and the model', () => {
    beforeEach(() => {
      process.env.GEMINI_API_KEY = 'k';
      mocks.generateContent.mockResolvedValue({ text: JSON.stringify({ primaryDiagnosis: { title: 'AI', category: 'PEER_DEPENDENCY_CONFLICT', severity: 'high', confidence: 'high', summary: 's', whyItFails: 'w' } }) });
    });
    afterEach(() => { delete process.env.GEMINI_API_KEY; delete process.env.BUILDDOCTOR_AI_PRIVATE_LOGS; mocks.generateContent.mockReset(); });

    it('does not send a private repository log to the model by default', async () => {
      await POST(request(failedRun)); // failedRun.repository.private === true
      expect(mocks.generateContent).not.toHaveBeenCalled();
      const comment = github.find(c => c.method === 'POST' && /\/issues\/7\/comments/.test(c.url))!;
      expect((comment.body as { body: string }).body).toContain('Peer dependency conflict'); // the deterministic diagnosis still arrives
    });

    it('does when the operator opted in', async () => {
      process.env.BUILDDOCTOR_AI_PRIVATE_LOGS = 'true';
      await POST(request(failedRun));
      expect(mocks.generateContent).toHaveBeenCalledTimes(1);
    });

    it('always lets a public repository use the model', async () => {
      await POST(request({ ...failedRun, repository: { full_name: 'o/r', private: false } }));
      expect(mocks.generateContent).toHaveBeenCalledTimes(1);
    });
  });
});
