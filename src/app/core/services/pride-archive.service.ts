/** The wizard and the assistant use the same backend catalogue and session. */
export interface PrideArchiveFile {
  fileName: string;
  category: string;
  sizeBytes?: number;
}

export function normalizePxdAccession(input: string): string {
  const trimmed = (input || '').trim().toUpperCase();
  if (!trimmed) return '';
  if (/^PXD\d+$/i.test(trimmed)) return trimmed;
  if (/^\d+$/.test(trimmed)) {
    return `PXD${trimmed.padStart(6, '0')}`;
  }
  return trimmed;
}

export function isValidPxdAccession(accession: string): boolean {
  return /^PXD\d{6,}$/i.test(accession.trim());
}

export interface PrideCatalogue {
  accession: string;
  fileNames: string[];
  fileUrls: Record<string, string>;
}

export async function fetchPrideRawFileNames(
  pxdInput: string,
  options: {
    baseUrl?: string;
    sessionId?: string;
    timeoutMs?: number;
    signal?: AbortSignal;
    onProgress?: (message: string) => void;
  } = {}
): Promise<PrideCatalogue> {
  const accession = normalizePxdAccession(pxdInput);
  if (!isValidPxdAccession(accession)) throw new Error('Invalid PXD accession. Expected format: PXD000001');
  const timeout = AbortSignal.timeout(options.timeoutMs ?? 55000);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  signal.throwIfAborted();
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (options.sessionId) headers['X-Session-Id'] = options.sessionId;
  options.onProgress?.(`Checking RAW file names for ${accession} via the server…`);
  const slow = setTimeout(() => options.onProgress?.(
    `Still waiting for ${accession}. The server retries temporary PRIDE errors up to twice.`
  ), 5000);
  try {
    if (options.baseUrl === '') throw new Error('No valid backend URL configured for PRIDE.');
    const base = (options.baseUrl || '').replace(/\/$/, '');
    const response = await fetch(`${base}/api/pride/${accession}/raw-files`, { signal, headers, cache: 'no-store' });
    if (!response.ok) {
      const detail = await response.json().catch(() => null);
      if (typeof detail?.detail === 'string' && detail.detail !== 'Not Found') throw new Error(detail.detail);
      if (response.status === 504) throw new Error(`PRIDE timed out for ${accession}. Try again.`);
      throw new Error(`File list service unavailable (HTTP ${response.status}). Retry or paste the file names.`);
    }
    const data = await response.json();
    if (data?.accession !== accession || !Array.isArray(data.rawFileNames) || data.truncated
      || data.rawFileCount !== data.rawFileNames.length
      || data.rawFileNames.some((name: unknown) => typeof name !== 'string' || !name.trim())) {
      throw new Error(`Invalid or incomplete PRIDE file list for ${accession}. Try again.`);
    }
    const fileNames = [...new Set<string>(data.rawFileNames)];
    if (!fileNames.length) throw new Error(`No RAW files found for ${accession}. Check the PXD ID or paste a file list.`);
    const byNumber = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
    fileNames.sort(byNumber.compare);
    const fileUrls: Record<string, string> = Object.create(null);
    for (const name of fileNames) {
      const url = data.fileUrls?.[name];
      if (typeof url === 'string' && /^(https?|ftp):\/\/[^\s/]+\//i.test(url)) fileUrls[name] = url;
    }
    return { accession, fileNames, fileUrls };
  } catch (err) {
    options.signal?.throwIfAborted();
    if (timeout.aborted) throw new Error(`Timed out fetching files for ${accession}. Try again.`);
    if (err instanceof TypeError) throw new Error('Could not reach the file list service. Check the server connection and retry.');
    if (err instanceof SyntaxError) throw new Error('Invalid file list response. Check the backend URL and retry.');
    throw err;
  } finally {
    clearTimeout(slow);
  }
}
