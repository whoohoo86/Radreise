import { buildQuery, parseOverpass } from './lodging';

describe('buildQuery', () => {
  it('sucht alle Unterkunftsarten im Umkreis um den Punkt', () => {
    const q = buildQuery(48.1, 8.2, 20000);
    expect(q).toContain('[out:json]');
    expect(q).toContain('(around:20000,48.100000,8.200000)');
    for (const t of ['hotel', 'guest_house', 'hostel', 'motel', 'apartment', 'chalet']) expect(q).toContain(t);
    expect(q).toContain('out center tags;');
  });
});

describe('parseOverpass', () => {
  const resp = {
    elements: [
      { type: 'node', id: 1, lat: 48.1, lon: 8.1, tags: { tourism: 'hotel', name: 'Hotel Adler', 'addr:street': 'Hauptstr.', 'addr:housenumber': '5', 'addr:postcode': '77654', 'addr:city': 'Offenburg', charge: '89 EUR', website: 'www.adler.example', phone: '+49 781 123456' } },
      { type: 'way', id: 2, center: { lat: 48.2, lon: 8.2 }, tags: { tourism: 'guest_house', name: 'Pension Linde' } },
      { type: 'node', id: 3, lat: 48.3, lon: 8.3, tags: { tourism: 'hostel', name: 'Jugendherberge Freiburg' } },
      { type: 'node', id: 4, lat: 48.4, lon: 8.4, tags: { tourism: 'hostel', name: 'Backpacker' } },
      { type: 'node', id: 5, lat: 48.5, lon: 8.5, tags: { tourism: 'motel', website: 'javascript:alert(1)', phone: '<script>' } },
      { type: 'node', id: 6, lat: 48.6, lon: 8.6, tags: { tourism: 'museum', name: 'Kein Hotel' } },
      { type: 'relation', id: 7, tags: { tourism: 'hotel', name: 'Ohne Position' } },
    ],
  };
  const r = parseOverpass(resp as never);

  it('übernimmt Knoten und Mittelpunkte von Flächen, verwirft Fremdes und Positionsloses', () => {
    expect(r.map((x) => x.id)).toEqual(['node/1', 'way/2', 'node/3', 'node/4', 'node/5']);
    expect(r[1].lat).toBe(48.2);
  });

  it('bestimmt Art, Adresse und Preis', () => {
    expect(r[0].typeLabel).toBe('Hotel');
    expect(r[0].address).toBe('Hauptstr. 5, 77654 Offenburg');
    expect(r[0].price).toBe('89 EUR');
    expect(r[0].priceValue).toBe(89);
    expect(r[1].typeLabel).toBe('Pension');
    expect(r[1].price).toBeNull();
    expect(r[1].address).toBeNull();
  });

  it('unterscheidet Jugendherberge und Hostel', () => {
    expect(r[2].typeLabel).toBe('Jugendherberge');
    expect(r[3].typeLabel).toBe('Hostel');
  });

  it('lässt nur sichere Links zu', () => {
    expect(r[0].website).toBe('https://www.adler.example');
    expect(r[0].phone).toBe('+49 781 123456');
    expect(r[4].website).toBeNull();
    expect(r[4].phone).toBeNull();
    expect(r[4].name).toBe('Motel (ohne Namen)');
  });

  it('meldet Zeitüberschreitung statt leerer Liste', () => {
    expect(() => parseOverpass({ elements: [], remark: 'runtime error: Query timed out in "query" at line 1' })).toThrow(/Zeitlimit/);
    expect(parseOverpass({ elements: [] })).toEqual([]);
  });
});
