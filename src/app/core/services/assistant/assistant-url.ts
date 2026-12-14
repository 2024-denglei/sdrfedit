/** Public backend bases never include the /api suffix. */
export const RUNTIME_OVERRIDE_KEY = 'sdrf_assistant_url';

function deploymentUrls(): string[] {
  const runtime = globalThis as Record<string, unknown>;
  return [runtime['__SDRF_ASSISTANT_URLS__'], runtime['__SDRF_ASSISTANT_URL__']]
    .flatMap(value => typeof value === 'string' ? value.split(',') : Array.isArray(value) ? value : [])
    .filter((value): value is string => typeof value === 'string' && !!value.trim());
}

export function hasDeploymentUrl(): boolean {
  return deploymentUrls().length > 0;
}

function normalizeBase(raw: string): string | null {
  const value = raw.trim();
  if (!/^(?:https?:\/\/|\/(?!\/))/i.test(value) || value.includes('\\')) return null;
  try {
    const url = new URL(value, globalThis.location?.origin);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) return null;
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if (globalThis.location?.protocol === 'https:' && url.protocol === 'http:' && !local) return null;
    return url.href.replace(/\/+$/, '');
  } catch {
    return null;
  }
}

/** A configured deployment owns its destination list, including on health-check failure. */
export function assistantUrlCandidates(): string[] {
  const configured = deploymentUrls();
  if (configured.length) {
    return [...new Set(configured.map(normalizeBase).filter((url): url is string => !!url))];
  }
  try {
    const stored = localStorage.getItem(RUNTIME_OVERRIDE_KEY);
    const override = stored && normalizeBase(stored);
    if (override) return [override];
  } catch {
    // Embedded editors may have no access to local storage.
  }
  const origin = globalThis.location?.origin;
  return origin && /^https?:\/\//.test(origin) ? [origin] : [];
}

export function resolveAssistantBaseUrl(): string {
  return assistantUrlCandidates()[0] || '';
}
