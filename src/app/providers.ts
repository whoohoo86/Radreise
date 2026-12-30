import { haversineM } from './gpx';
import { getJson } from './http';
import { GROUPS, GroupId, Lodging, searchLodging } from './lodging';

export interface Keys {
  searchapi: string;
  serpapi: string;
  stayapi: string;
  xotelo: string;
}

export interface SearchContext {
  lat: number;
  lon: number;
  radiusKm: number;
  /** ISO-Datum, z. B. 2027-01-05 */
  checkIn: string;
  checkOut: string;
  nights: number;
  adults: number;
  keys: Keys;
  /** Ortsname am Suchpunkt (für APIs ohne Koordinatensuche), einmal je Suche ermittelt */
  place: () => Promise<string | null>;
}

export interface ProviderOutcome {
  id: string;
  label: string;
  status: 'ok' | 'skipped' | 'error';
  count: number;
  message?: string;
  items: Lodging[];
}

interface Provider {
  id: string;
  label: string;
  keyName: keyof Keys | null;
  run: (ctx: SearchContext) => Promise<{ items: Lodging[]; note?: string }>;
}

// ---- Hilfen ----------------------------------------------------------------

const rad = Math.PI / 180;

/** Quadrat um den Suchpunkt, Reihenfolge laut SearchAPI.io: [min_lon, min_lat, max_lon, max_lat] */
export function boundingBox(lat: number, lon: number, radiusKm: number): string {
  const dLat = radiusKm / 111.32;
  const dLon = radiusKm / (111.32 * Math.cos(lat * rad));
  return `[${(lon - dLon).toFixed(5)},${(lat - dLat).toFixed(5)},${(lon + dLon).toFixed(5)},${(lat + dLat).toFixed(5)}]`;
}

export function guessGroup(name: string, type?: string): GroupId {
  const t = `${name} ${type ?? ''}`.toLowerCase();
  if (/jugendherberge|hostel/.test(t)) return 'hostel';
  if (/\bmotel\b/.test(t)) return 'motel';
  if (/vacation|ferienwohnung|ferienhaus|apartment|appartement|holiday home|chalet|bungalow|rental/.test(t)) return 'ferien';
  if (/pension|gästehaus|gaestehaus|guest ?house|b ?& ?b|bed and breakfast|gasthof|gasthaus|landhaus|\binn\b|garni/.test(t)) return 'pension';
  return 'hotel';
}

const GROUP_LABEL: Record<GroupId, string> = {
  hotel: 'Hotel', pension: 'Pension', hostel: 'Hostel', motel: 'Motel', ferien: 'Ferienunterkunft',
};

const eur = (v: number) => `${Math.round(v)} € pro Nacht`;

function make(
  source: string, id: string, name: string, lat: number, lon: number, opts: Partial<Lodging> & { type?: string } = {},
): Lodging {
  const group = guessGroup(name, opts.type);
  return {
    id: `${source}/${id}`,
    name,
    group,
    typeLabel: GROUP_LABEL[group],
    lat,
    lon,
    price: null,
    priceValue: null,
    rating: null,
    address: null,
    website: null,
    phone: null,
    sources: [source],
    ...opts,
  };
}

function httpUrl(v: unknown): string | null {
  return typeof v === 'string' && /^https?:\/\/[^\s"'<>]+$/i.test(v) ? v : null;
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

// ---- Google Hotels (SearchAPI.io und SerpApi liefern dasselbe Schema) --------

interface GoogleProperty {
  name?: string;
  type?: string;
  property_token?: string;
  gps_coordinates?: { latitude?: number; longitude?: number };
  price_per_night?: { extracted_price?: number };
  rate_per_night?: { extracted_lowest?: number };
  link?: string;
  rating?: number;
  overall_rating?: number;
  city?: string;
}

export function fromGoogle(props: GoogleProperty[] | undefined, source: string): Lodging[] {
  const out: Lodging[] = [];
  for (const p of props ?? []) {
    const lat = num(p.gps_coordinates?.latitude);
    const lon = num(p.gps_coordinates?.longitude);
    if (!p.name || lat === null || lon === null) continue;
    const perNight = num(p.price_per_night?.extracted_price) ?? num(p.rate_per_night?.extracted_lowest);
    out.push(
      make(source, p.property_token ?? p.name, p.name, lat, lon, {
        type: p.type,
        price: perNight !== null ? eur(perNight) : null,
        priceValue: perNight,
        rating: num(p.overall_rating) ?? num(p.rating),
        website: httpUrl(p.link),
        address: p.city ?? null,
      }),
    );
  }
  return out;
}

function googleParams(ctx: SearchContext): Record<string, string> {
  return {
    engine: 'google_hotels',
    check_in_date: ctx.checkIn,
    check_out_date: ctx.checkOut,
    adults: String(ctx.adults),
    currency: 'EUR',
    gl: 'de',
    hl: 'de',
  };
}

// ---- Reverse-Geocoding (Ortsname) --------------------------------------------

export async function reversePlace(lat: number, lon: number): Promise<string | null> {
  const j = await getJson<{ address?: Record<string, string> }>(
    'https://nominatim.openstreetmap.org/reverse',
    { format: 'jsonv2', lat: String(lat), lon: String(lon), zoom: '10', 'accept-language': 'de' },
    { 'User-Agent': 'Radreise/1.0 (private Fahrrad-App)' },
  );
  const a = j.address ?? {};
  return a['city'] ?? a['town'] ?? a['village'] ?? a['municipality'] ?? a['county'] ?? null;
}

// ---- Anbieter ------------------------------------------------------------------

const PROVIDERS: Provider[] = [
  {
    id: 'osm',
    label: 'OpenStreetMap',
    keyName: null,
    run: async (ctx) => ({ items: await searchLodging(ctx.lat, ctx.lon, ctx.radiusKm * 1000) }),
  },
  {
    id: 'searchapi',
    label: 'SearchAPI.io (Google Hotels)',
    keyName: 'searchapi',
    run: async (ctx) => {
      const j = await getJson<{ properties?: GoogleProperty[] }>('https://www.searchapi.io/api/v1/search', {
        ...googleParams(ctx),
        bounding_box: boundingBox(ctx.lat, ctx.lon, ctx.radiusKm),
        api_key: ctx.keys.searchapi,
      });
      return { items: fromGoogle(j.properties, 'SearchAPI.io') };
    },
  },
  {
    id: 'serpapi',
    label: 'SerpApi (Google Hotels)',
    keyName: 'serpapi',
    run: async (ctx) => {
      const place = await ctx.place();
      if (!place) throw new Error('Ortsname am Suchpunkt nicht ermittelbar');
      const j = await getJson<{ properties?: GoogleProperty[]; error?: string }>('https://serpapi.com/search.json', {
        ...googleParams(ctx),
        q: `Hotels in ${place}`,
        api_key: ctx.keys.serpapi,
      });
      if (j.error) throw new Error(j.error);
      return { items: fromGoogle(j.properties, 'SerpApi'), note: `Textsuche „Hotels in ${place}“` };
    },
  },
  {
    id: 'xotelo',
    label: 'Xotelo',
    keyName: 'xotelo',
    run: async (ctx) => runXotelo(ctx),
  },
  {
    id: 'stayapi',
    label: 'StayAPI',
    keyName: 'stayapi',
    run: async (ctx) => runStayApi(ctx),
  },
];

/** HotelAPI ist noch nicht eingebunden: unter diesem Namen gibt es mehrere Produkte. */
const HOTELAPI_PENDING: ProviderOutcome = {
  id: 'hotelapi',
  label: 'HotelAPI Free Hotel API',
  status: 'skipped',
  count: 0,
  message: 'noch nicht eingebunden (Produkt und Dokumentation unklar)',
  items: [],
};

// ---- Xotelo --------------------------------------------------------------------

const XOTELO_RAPID_HOST = 'xotelo-hotel-prices.p.rapidapi.com';

interface XoteloListItem {
  name?: string;
  key?: string;
  accommodation_type?: string;
  url?: string;
  geo?: { latitude?: number; longitude?: number; lat?: number; lon?: number };
  review_summary?: { rating?: number };
}

export function fromXotelo(list: XoteloListItem[] | undefined): Lodging[] {
  const out: Lodging[] = [];
  for (const h of list ?? []) {
    const lat = num(h.geo?.latitude) ?? num(h.geo?.lat);
    const lon = num(h.geo?.longitude) ?? num(h.geo?.lon);
    if (!h.name || !h.key || lat === null || lon === null) continue;
    out.push(make('Xotelo', h.key, h.name, lat, lon, { type: h.accommodation_type, rating: num(h.review_summary?.rating), website: httpUrl(h.url) }));
  }
  return out;
}

async function runXotelo(ctx: SearchContext): Promise<{ items: Lodging[]; note?: string }> {
  const place = await ctx.place();
  if (!place) throw new Error('Ortsname am Suchpunkt nicht ermittelbar');
  const rapid = { 'x-rapidapi-key': ctx.keys.xotelo, 'x-rapidapi-host': XOTELO_RAPID_HOST };

  // 1. TripAdvisor-Ortsschlüssel zum Ortsnamen (Suche gibt es nur über RapidAPI)
  const s = await getJson<{ result?: { list?: { location_key?: string }[] }; error?: unknown }>(
    `https://${XOTELO_RAPID_HOST}/api/search`,
    { query: place, location_type: 'geo' },
    rapid,
  );
  const key = s.result?.list?.[0]?.location_key;
  if (!key) throw new Error(`kein Ortsschlüssel für „${place}“ gefunden`);

  // 2. Unterkünfte des Ortes (kostenlose Xotelo-Schnittstelle)
  const l = await getJson<{ result?: { list?: XoteloListItem[] } }>('https://data.xotelo.com/api/list', {
    location_key: key, limit: '100', offset: '0', sort: 'distance',
  });
  const items = fromXotelo(l.result?.list);

  // 3. Preise für die nächstgelegenen Treffer (je Hotel eine Abfrage, deshalb begrenzt)
  const near = items
    .map((h) => ({ h, d: haversineM(ctx.lat, ctx.lon, h.lat, h.lon) }))
    .filter((x) => x.d <= ctx.radiusKm * 1000)
    .sort((a, b) => a.d - b.d)
    .slice(0, 8);
  await Promise.all(
    near.map(async ({ h }) => {
      try {
        const r = await getJson<{ result?: { rates?: { rate?: number; tax?: number }[]; currency?: string } }>(
          'https://data.xotelo.com/api/rates',
          { hotel_key: h.id.replace(/^Xotelo\//, ''), chk_in: ctx.checkIn, chk_out: ctx.checkOut, currency: 'EUR', rooms: '1', adults: String(ctx.adults) },
        );
        const rates = (r.result?.rates ?? []).map((x) => num(x.rate)).filter((x): x is number => x !== null);
        if (rates.length) {
          const min = Math.min(...rates);
          h.price = eur(min);
          h.priceValue = min;
        }
      } catch {
        /* Preis bleibt unbekannt */
      }
    }),
  );
  return { items, note: `Ort „${place}“, Preise für die ${near.length} nächsten Treffer` };
}

// ---- StayAPI -------------------------------------------------------------------

type Raw = Record<string, unknown>;

const pick = (o: Raw, ...keys: string[]): unknown => keys.map((k) => o[k]).find((v) => v !== undefined && v !== null);

/**
 * Die Referenz dokumentiert nur Preis (price.amount, price.display) und hotel_id der Booking-Treffer.
 * Name und Koordinaten werden deshalb unter mehreren möglichen Feldnamen gesucht.
 */
export function fromStayApi(rows: Raw[] | undefined, nights: number): { items: Lodging[]; dropped: number } {
  const items: Lodging[] = [];
  let dropped = 0;
  for (const r of rows ?? []) {
    const name = pick(r, 'name', 'hotel_name', 'title');
    const loc = (pick(r, 'location', 'coordinates', 'geo') ?? {}) as Raw;
    const lat = num(pick(r, 'latitude', 'lat')) ?? num(pick(loc, 'latitude', 'lat'));
    const lon = num(pick(r, 'longitude', 'lng', 'lon')) ?? num(pick(loc, 'longitude', 'lng', 'lon'));
    if (typeof name !== 'string' || lat === null || lon === null) {
      dropped++;
      continue;
    }
    const price = (r['price'] ?? {}) as { amount?: number; display?: string };
    const total = num(price.amount);
    const perNight = total !== null && nights > 0 ? total / nights : null;
    items.push(
      make('StayAPI', String(pick(r, 'hotel_id', 'id') ?? name), name, lat, lon, {
        type: typeof r['type'] === 'string' ? (r['type'] as string) : undefined,
        price: perNight !== null ? `${eur(perNight)} (gesamt ${price.display ?? total})` : null,
        priceValue: perNight,
        rating: num(pick(r, 'rating', 'review_score', 'score')),
        website: httpUrl(pick(r, 'url', 'link')),
      }),
    );
  }
  return { items, dropped };
}

async function runStayApi(ctx: SearchContext): Promise<{ items: Lodging[]; note?: string }> {
  const place = await ctx.place();
  if (!place) throw new Error('Ortsname am Suchpunkt nicht ermittelbar');
  const h = { 'X-API-Key': ctx.keys.stayapi };

  const d = await getJson<{ data?: { destinations?: Raw[] } | Raw[] }>(
    'https://api.stayapi.com/v1/booking/destinations/lookup', { query: place }, h,
  );
  const dest = ((Array.isArray(d.data) ? d.data : d.data?.destinations) ?? [])[0] as Raw | undefined;
  const destId = dest && pick(dest, 'dest_id', 'id');
  if (destId === undefined) throw new Error(`kein Ziel für „${place}“ gefunden`);
  const destType = dest ? pick(dest, 'dest_type', 'type') : undefined;

  const s = await getJson<{ data?: { hotels?: Raw[] } }>(
    'https://api.stayapi.com/v1/booking/search',
    {
      dest_id: String(destId),
      ...(destType ? { dest_type: String(destType) } : {}),
      checkin: ctx.checkIn,
      checkout: ctx.checkOut,
      adults: String(ctx.adults),
      rooms: '1',
      currency: 'EUR',
    },
    h,
  );
  const { items, dropped } = fromStayApi(s.data?.hotels, ctx.nights);
  return {
    items,
    note: dropped ? `${dropped} Treffer ohne Name oder Koordinaten verworfen (Antwortformat prüfen)` : `Ort „${place}“`,
  };
}

// ---- Ausführen aller Anbieter ----------------------------------------------------

export async function runAll(ctx: SearchContext): Promise<ProviderOutcome[]> {
  const outcomes = await Promise.all(
    PROVIDERS.map(async (p): Promise<ProviderOutcome> => {
      const base = { id: p.id, label: p.label, count: 0, items: [] as Lodging[] };
      if (p.keyName && !ctx.keys[p.keyName].trim()) {
        return { ...base, status: 'skipped', message: 'kein Schlüssel hinterlegt' };
      }
      try {
        const r = await p.run(ctx);
        return { ...base, status: 'ok', count: r.items.length, items: r.items, message: r.note };
      } catch (e) {
        return { ...base, status: 'error', message: e instanceof Error ? e.message : String(e) };
      }
    }),
  );
  return [...outcomes, HOTELAPI_PENDING];
}

// ---- Zusammenführen ---------------------------------------------------------------

const GENERIC = new Set([
  'hotel', 'pension', 'gasthof', 'gasthaus', 'gaestehaus', 'gastehaus', 'ferienwohnung', 'ferienhaus', 'ferienwohnungen',
  'apartment', 'apartments', 'appartement', 'hostel', 'motel', 'haus', 'landhotel', 'landgasthof', 'garni', 'der', 'die',
  'das', 'zum', 'zur', 'the', 'am', 'im', 'in', 'and', 'und', 'bb', 'jugendherberge', 'resort', 'inn',
]);

export function normalizeName(name: string): string {
  return name
    .toLowerCase()
    .replace(/ä/g, 'ae')
    .replace(/ö/g, 'oe')
    .replace(/ü/g, 'ue')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/ß/g, 'ss')
    .replace(/&/g, ' ')
    .split(/[^a-z0-9]+/)
    .filter((w) => w && !GENERIC.has(w))
    .join('');
}

function same(a: Lodging, b: Lodging): boolean {
  const d = haversineM(a.lat, a.lon, b.lat, b.lon);
  const na = normalizeName(a.name);
  const nb = normalizeName(b.name);
  if (!na || !nb) return d < 30 && a.group === b.group;
  if (na === nb) return d < 400;
  if ((na.includes(nb) || nb.includes(na)) && Math.min(na.length, nb.length) >= 5) return d < 200;
  return false;
}

function absorb(into: Lodging, other: Lodging) {
  into.sources = [...new Set([...into.sources, ...other.sources])];
  if (/\(ohne Namen\)$/.test(into.name) && !/\(ohne Namen\)$/.test(other.name)) into.name = other.name;
  if (other.priceValue !== null && (into.priceValue === null || other.priceValue < into.priceValue)) {
    into.price = other.price;
    into.priceValue = other.priceValue;
  } else if (into.price === null) {
    into.price = other.price;
  }
  into.rating ??= other.rating;
  into.address ??= other.address;
  into.website ??= other.website;
  into.phone ??= other.phone;
  // OpenStreetMap kennt Art und Adresse am genauesten
  if (other.sources.includes('OpenStreetMap')) {
    into.group = other.group;
    into.typeLabel = other.typeLabel;
    into.lat = other.lat;
    into.lon = other.lon;
    if (other.address) into.address = other.address;
  }
}

/** Führt Treffer mehrerer Quellen zusammen, sodass jede Unterkunft nur einmal vorkommt. */
export function mergeLodgings(all: Lodging[]): Lodging[] {
  const merged: Lodging[] = [];
  for (const l of all) {
    const hit = merged.find((m) => same(m, l));
    if (hit) absorb(hit, l);
    else merged.push({ ...l, sources: [...l.sources] });
  }
  return merged;
}

export { GROUPS };
