// @ts-check
/**
 * HTTP client for a BuildDoctor server's JSON endpoint. Used by the Action; kept separate so it can be tested.
 */

/**
 * @param {{ apiUrl: string, token?: string, fetchImpl?: typeof fetch, timeoutMs?: number }} options
 * @returns {(body: Record<string, unknown>) => Promise<any>}
 */
export function createHttpDiagnose({ apiUrl, token, fetchImpl = fetch, timeoutMs = 55_000 }) {
  const base = apiUrl.replace(/\/+$/, '');
  return async body => {
    const response = await fetchImpl(`${base}/api/diagnose`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        // Integrations authenticate with a token for a higher limit. The public site stays anonymous.
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const data = await response.json().catch(() => null);
    if (!response.ok) throw new Error(data?.error?.message ?? `BuildDoctor API returned ${response.status}`);
    return data;
  };
}
