import { Capacitor, CapacitorHttp } from '@capacitor/core';

export class HttpError extends Error {
  constructor(readonly status: number, detail: string) {
    super(
      status === 401 || status === 403
        ? 'Schlüssel ungültig oder Zugriff verweigert'
        : status === 429
          ? 'Kontingent oder Anfragelimit erreicht'
          : `Server antwortet mit Status ${status}${detail ? `: ${detail.slice(0, 120)}` : ''}`,
    );
  }
}

/**
 * GET mit JSON-Antwort. In der App läuft die Anfrage nativ (CapacitorHttp), weil die Browser-Zugriffsregeln (CORS)
 * für die meisten dieser APIs im WebView sonst blockieren könnten. Im Browser wird fetch verwendet.
 */
export async function getJson<T>(url: string, params: Record<string, string> = {}, headers: Record<string, string> = {}): Promise<T> {
  if (Capacitor.isNativePlatform()) {
    const r = await CapacitorHttp.get({ url, params, headers, responseType: 'json', connectTimeout: 15000, readTimeout: 40000 });
    if (r.status >= 400) throw new HttpError(r.status, typeof r.data === 'string' ? r.data : JSON.stringify(r.data ?? ''));
    return (typeof r.data === 'string' ? JSON.parse(r.data) : r.data) as T;
  }
  const qs = new URLSearchParams(params).toString();
  const res = await fetch(qs ? `${url}?${qs}` : url, { headers, signal: AbortSignal.timeout(40000) });
  if (!res.ok) throw new HttpError(res.status, await res.text().catch(() => ''));
  return (await res.json()) as T;
}
