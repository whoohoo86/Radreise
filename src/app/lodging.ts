export type GroupId = 'hotel' | 'pension' | 'hostel' | 'motel' | 'ferien';

export const GROUPS: { id: GroupId; label: string; color: string; tags: string[] }[] = [
  { id: 'hotel', label: 'Hotel', color: '#d1495b', tags: ['hotel'] },
  { id: 'pension', label: 'Pension', color: '#edae49', tags: ['guest_house'] },
  { id: 'hostel', label: 'Hostel / Jugendherberge', color: '#3a9d5d', tags: ['hostel'] },
  { id: 'motel', label: 'Motel', color: '#7b3fa0', tags: ['motel'] },
  { id: 'ferien', label: 'Ferienunterkunft', color: '#2d6a9f', tags: ['apartment', 'chalet'] },
];

const ALL_TAGS = GROUPS.flatMap((g) => g.tags);

export interface Lodging {
  id: string;
  name: string;
  group: GroupId;
  /** z. B. "Pension", "Jugendherberge" */
  typeLabel: string;
  lat: number;
  lon: number;
  /** Anzeigetext zum Preis, z. B. "89 € pro Nacht" (bei OSM: Tag "charge", meist nicht vorhanden) */
  price: string | null;
  /** Preis pro Nacht in Euro, nur wenn sicher bekannt; Grundlage der Preissortierung */
  priceValue: number | null;
  /** Bewertung (0 bis 10 oder 0 bis 5, je nach Quelle), nur zur Anzeige */
  rating: number | null;
  /** Namen der Datenquellen, aus denen der Eintrag zusammengeführt wurde */
  sources: string[];
  address: string | null;
  website: string | null;
  phone: string | null;
}

interface OverpassElement {
  type: 'node' | 'way' | 'relation';
  id: number;
  lat?: number;
  lon?: number;
  center?: { lat: number; lon: number };
  tags?: Record<string, string>;
}

export interface OverpassResponse {
  elements?: OverpassElement[];
  remark?: string;
}

const TYPE_LABEL: Record<string, string> = {
  hotel: 'Hotel',
  guest_house: 'Pension',
  hostel: 'Hostel',
  motel: 'Motel',
  apartment: 'Ferienwohnung',
  chalet: 'Ferienhaus',
};

const ENDPOINTS = ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter'];

export function buildQuery(lat: number, lon: number, radiusM: number): string {
  return (
    `[out:json][timeout:25];` +
    `nwr["tourism"~"^(${ALL_TAGS.join('|')})$"](around:${Math.round(radiusM)},${lat.toFixed(6)},${lon.toFixed(6)});` +
    `out center tags;`
  );
}

/** Nur http(s)-Links zulassen: Tags stammen aus OSM und sind nicht vertrauenswürdig. */
function safeUrl(v: string | undefined): string | null {
  if (!v) return null;
  const u = /^https?:\/\//i.test(v) ? v : /^[\w.-]+\.[a-z]{2,}/i.test(v) ? `https://${v}` : null;
  return u && /^https?:\/\/[^\s"'<>]+$/i.test(u) ? u : null;
}

function safePhone(v: string | undefined): string | null {
  const p = v?.split(';')[0]?.trim();
  return p && /^[+\d][\d\s()/.-]{4,}$/.test(p) ? p : null;
}

export function parseOverpass(json: OverpassResponse): Lodging[] {
  if (json.remark && /timed out|out of memory|runtime error/i.test(json.remark)) {
    throw new Error('Die Suche hat das Zeitlimit des Servers überschritten. Verkleinere den Umkreis.');
  }
  const out: Lodging[] = [];
  for (const e of json.elements ?? []) {
    const t = e.tags ?? {};
    const lat = e.lat ?? e.center?.lat;
    const lon = e.lon ?? e.center?.lon;
    const osmType = t['tourism'];
    const group = GROUPS.find((g) => g.tags.includes(osmType));
    if (lat === undefined || lon === undefined || !group) continue;

    const isDjh = /jugendherberge|\bDJH\b/i.test(`${t['name'] ?? ''} ${t['operator'] ?? ''} ${t['brand'] ?? ''}`);
    const typeLabel = osmType === 'hostel' && isDjh ? 'Jugendherberge' : TYPE_LABEL[osmType];

    const street = [t['addr:street'] ?? t['addr:place'], t['addr:housenumber']].filter(Boolean).join(' ');
    const town = [t['addr:postcode'], t['addr:city']].filter(Boolean).join(' ');
    const address = [street, town].filter(Boolean).join(', ') || null;

    const price = t['charge']?.trim() || null;
    const num = price ? /(\d+(?:[.,]\d+)?)/.exec(price) : null;

    out.push({
      id: `${e.type}/${e.id}`,
      name: t['name']?.trim() || `${typeLabel} (ohne Namen)`,
      group: group.id,
      typeLabel,
      lat,
      lon,
      price,
      priceValue: num ? parseFloat(num[1].replace(',', '.')) : null,
      rating: null,
      sources: ['OpenStreetMap'],
      address,
      website: safeUrl(t['website'] ?? t['contact:website']),
      phone: safePhone(t['phone'] ?? t['contact:phone']),
    });
  }
  return out;
}

export async function searchLodging(lat: number, lon: number, radiusM: number): Promise<Lodging[]> {
  const body = 'data=' + encodeURIComponent(buildQuery(lat, lon, radiusM));
  let lastError: unknown = new Error('Unbekannter Fehler');
  for (const url of ENDPOINTS) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body,
        signal: AbortSignal.timeout(40000),
      });
      if (!res.ok) throw new Error(`Server antwortet mit Status ${res.status}`);
      return parseOverpass((await res.json()) as OverpassResponse);
    } catch (e) {
      lastError = e;
      // Zeitlimit-Fehler liegen an der Anfrage, nicht am Server: nicht weiter probieren
      if (e instanceof Error && e.message.includes('Zeitlimit')) break;
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}
