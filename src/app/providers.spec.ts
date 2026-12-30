import { Lodging } from './lodging';
import { boundingBox, fromGoogle, fromStayApi, mergeLodgings, normalizeName, runAll, SearchContext } from './providers';

const lod = (o: Partial<Lodging>): Lodging => ({
  id: 'x', name: 'Test', group: 'hotel', typeLabel: 'Hotel', lat: 48, lon: 8, price: null, priceValue: null, rating: null,
  address: null, website: null, phone: null, sources: ['A'], ...o,
});

describe('boundingBox', () => {
  it('liefert [min_lon, min_lat, max_lon, max_lat] um den Punkt', () => {
    const [minLon, minLat, maxLon, maxLat] = JSON.parse(boundingBox(48, 8, 20)) as number[];
    expect(minLon).toBeLessThan(8);
    expect(maxLon).toBeGreaterThan(8);
    expect(minLat).toBeCloseTo(48 - 20 / 111.32, 3);
    expect(maxLat).toBeCloseTo(48 + 20 / 111.32, 3);
    expect(maxLon - 8).toBeGreaterThan(maxLat - 48); // Längengrade sind bei 48° N enger
  });
});

describe('fromGoogle', () => {
  it('übernimmt Name, Position, Preis pro Nacht, Bewertung und Link; verwirft Treffer ohne Position', () => {
    const r = fromGoogle(
      [
        { name: 'Pension Linde', type: 'hotel', gps_coordinates: { latitude: 48.1, longitude: 8.2 }, price_per_night: { extracted_price: 74 }, rating: 4.5, link: 'https://x.example/linde', property_token: 'tok1' },
        { name: 'Ohne Position' },
        { name: 'Serp Stil', gps_coordinates: { latitude: 48.2, longitude: 8.3 }, rate_per_night: { extracted_lowest: 99 } },
      ],
      'SearchAPI.io',
    );
    expect(r.length).toBe(2);
    expect(r[0]).toMatchObject({ id: 'SearchAPI.io/tok1', group: 'pension', priceValue: 74, price: '74 € pro Nacht', rating: 4.5, website: 'https://x.example/linde', sources: ['SearchAPI.io'] });
    expect(r[1].priceValue).toBe(99);
  });
});

describe('fromStayApi', () => {
  it('rechnet den Gesamtpreis auf Nächte um und zählt unbrauchbare Zeilen', () => {
    const { items, dropped } = fromStayApi(
      [
        { hotel_id: 7, name: 'Gasthof Adler', latitude: 48.1, longitude: 8.2, price: { amount: 240, display: '240 €' } },
        { hotel_id: 8, name: 'Ohne Koordinaten' },
        { id: 9, name: 'Verschachtelt', location: { latitude: 48.3, longitude: 8.4 } },
      ],
      3,
    );
    expect(dropped).toBe(1);
    expect(items.length).toBe(2);
    expect(items[0].priceValue).toBe(80);
    expect(items[0].group).toBe('pension');
    expect(items[1].price).toBeNull();
  });
});

describe('mergeLodgings', () => {
  it('führt dieselbe Unterkunft aus mehreren Quellen zusammen und behält den niedrigsten Preis', () => {
    const osm = lod({ id: 'osm/1', name: 'Hotel Sonne', sources: ['OpenStreetMap'], address: 'Dorfstr. 3', typeLabel: 'Hotel' });
    const g1 = lod({ id: 'g/1', name: 'Sonne', lat: 48.0004, lon: 8.0003, sources: ['SearchAPI.io'], price: '90 € pro Nacht', priceValue: 90, rating: 4.4 });
    const g2 = lod({ id: 'g/2', name: 'Hotel Sonne', lat: 48.0002, lon: 8, sources: ['SerpApi'], price: '82 € pro Nacht', priceValue: 82 });
    const m = mergeLodgings([osm, g1, g2]);
    expect(m.length).toBe(1);
    expect(m[0].sources.sort()).toEqual(['OpenStreetMap', 'SearchAPI.io', 'SerpApi']);
    expect(m[0].priceValue).toBe(82);
    expect(m[0].rating).toBe(4.4);
    expect(m[0].address).toBe('Dorfstr. 3');
  });

  it('trennt gleichnamige Häuser an weit entfernten Orten und verschiedene Häuser am selben Ort', () => {
    const a = lod({ name: 'Gasthof Adler', lat: 48, lon: 8 });
    const far = lod({ name: 'Gasthof Adler', lat: 48.2, lon: 8 });
    const other = lod({ name: 'Hotel Rose', lat: 48.0001, lon: 8 });
    expect(mergeLodgings([a, far, other]).length).toBe(3);
  });

  it('normalisiert Umlaute und Füllwörter', () => {
    expect(normalizeName('Pension „Zur Grünen Au“')).toBe(normalizeName('Gruenen Au Pension'));
    expect(normalizeName('Hotel & Gasthof')).toBe('');
  });
});

describe('runAll', () => {
  const ctx = (keys: Partial<SearchContext['keys']>): SearchContext => ({
    lat: 48, lon: 8, radiusKm: 20, checkIn: '2027-01-05', checkOut: '2027-01-06', nights: 1, adults: 2,
    keys: { searchapi: '', serpapi: '', stayapi: '', xotelo: '', ...keys },
    place: async () => 'Offenburg',
  });

  const calls: string[] = [];
  const respond = (handler: (url: string) => { status?: number; body: unknown }) =>
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        calls.push(url);
        const r = handler(url);
        const status = r.status ?? 200;
        return { ok: status < 400, status, json: async () => r.body, text: async () => JSON.stringify(r.body) };
      }),
    );

  beforeEach(() => {
    calls.length = 0;
  });

  it('überspringt Anbieter ohne Schlüssel, fragt die anderen ab und meldet HotelAPI als offen', async () => {
    respond((url) =>
      url.includes('searchapi.io')
        ? { body: { properties: [{ name: 'Hotel A', gps_coordinates: { latitude: 48, longitude: 8 } }] } }
        : { body: { elements: [] } },
    );
    const o = await runAll(ctx({ searchapi: 'k' }));
    const by = Object.fromEntries(o.map((x) => [x.id, x]));
    expect(by['osm'].status).toBe('ok');
    expect(by['searchapi']).toMatchObject({ status: 'ok', count: 1 });
    for (const id of ['serpapi', 'xotelo', 'stayapi', 'hotelapi']) expect(by[id].status).toBe('skipped');

    const url = new URL(calls.find((c) => c.includes('searchapi.io'))!);
    expect(Object.fromEntries(url.searchParams)).toMatchObject({ engine: 'google_hotels', currency: 'EUR', check_in_date: '2027-01-05', api_key: 'k' });
    expect(url.searchParams.has('q')).toBe(false); // bounding_box lässt sich nicht mit q kombinieren
    expect(url.searchParams.get('bounding_box')).toMatch(/^\[[-\d.,]+\]$/);
  });

  it('ein fehlschlagender Anbieter stoppt die anderen nicht, 401 wird verständlich gemeldet', async () => {
    respond((url) => (url.includes('overpass') ? { body: { elements: [] } } : { status: 401, body: { error: 'Invalid key' } }));
    const o = await runAll(ctx({ searchapi: 'k', serpapi: 'k' }));
    expect(o.find((x) => x.id === 'searchapi')).toMatchObject({ status: 'error', message: 'Schlüssel ungültig oder Zugriff verweigert' });
    expect(o.find((x) => x.id === 'serpapi')?.status).toBe('error');
    expect(o.find((x) => x.id === 'osm')?.status).toBe('ok');
  });

  it('SerpApi nutzt den Ortsnamen als Textsuche', async () => {
    respond((url) => (url.includes('serpapi.com') ? { body: { properties: [] } } : { body: { elements: [] } }));
    await runAll(ctx({ serpapi: 'k' }));
    const url = new URL(calls.find((c) => c.includes('serpapi.com'))!);
    expect(url.searchParams.get('q')).toBe('Hotels in Offenburg');
  });
});
