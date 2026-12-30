import {
  ChangeDetectionStrategy, Component, ElementRef, OnDestroy, afterNextRender, computed, effect, inject, signal, untracked, viewChild,
} from '@angular/core';
import * as L from 'leaflet';
import { distanceToRoute, haversineM, pointAtDistance } from './gpx';
import { GROUPS, GroupId, Lodging } from './lodging';
import { Keys, ProviderOutcome, mergeLodgings, reversePlace, runAll } from './providers';
import { Settings, addDays, tomorrow } from './settings';
import { RouteStore } from './route-store';
import { BASES } from './tiles';

type SortKey = 'route' | 'search' | 'type' | 'name' | 'price';

interface Result extends Lodging {
  /** Entfernung zum Suchpunkt in Metern */
  distSearch: number;
  /** Kürzester Abstand zur Routenlinie in Metern */
  distRoute: number;
}

const nf = new Intl.NumberFormat('de-DE', { maximumFractionDigits: 1 });

const COMPARE: Record<SortKey, (a: Result, b: Result) => number> = {
  route: (a, b) => a.distRoute - b.distRoute,
  search: (a, b) => a.distSearch - b.distSearch,
  type: (a, b) => a.typeLabel.localeCompare(b.typeLabel, 'de') || a.distRoute - b.distRoute,
  name: (a, b) => a.name.localeCompare(b.name, 'de'),
  price: (a, b) => (a.priceValue ?? Infinity) - (b.priceValue ?? Infinity) || a.distRoute - b.distRoute,
};

@Component({
  selector: 'app-stay-view',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="mapbox"><div #host class="map"></div></div>

    <div class="panel">
      @if (route(); as r) {
        <section class="controls" aria-label="Suche">
          <label class="slider">
            <span>Suchpunkt bei <b>{{ fmt(km()) }} km</b> von {{ fmt(totalKm()) }} km</span>
            <input type="range" min="0" [max]="totalKm()" step="0.5" [value]="km()" (input)="onKm($event)" />
          </label>
          <label class="slider">
            <span>Umkreis <b>{{ radius() }} km</b></span>
            <input type="range" min="1" max="50" step="1" [value]="radius()" (input)="onRadius($event)" />
          </label>
          <div class="params">
            <label>Anreise
              <input type="date" [value]="settings.checkIn()" [min]="minDate" (change)="onDate($event)" />
            </label>
            <label>Nächte
              <select (change)="onNights($event)" [value]="settings.nights()">
                @for (n of nightOptions; track n) { <option [value]="n" [selected]="n === settings.nights()">{{ n }}</option> }
              </select>
            </label>
            <label>Gäste
              <select (change)="onAdults($event)" [value]="settings.adults()">
                @for (n of adultOptions; track n) { <option [value]="n" [selected]="n === settings.adults()">{{ n }}</option> }
              </select>
            </label>
          </div>
          <details class="keys">
            <summary>API-Schlüssel ({{ keyCount() }} von 4 hinterlegt)</summary>
            @for (k of keyFields; track k.id) {
              <label>{{ k.label }}
                <input type="password" autocomplete="off" autocapitalize="off" spellcheck="false" [value]="settings.keys()[k.id]" (change)="setKey(k.id, $event)" />
              </label>
            }
            <p class="note">Die Schlüssel werden nur auf diesem Gerät gespeichert. OpenStreetMap braucht keinen Schlüssel.</p>
          </details>
          <div class="chips" role="group" aria-label="Unterkunftsarten">
            @for (g of groups; track g.id) {
              <button type="button" [class.on]="active().has(g.id)" [attr.aria-pressed]="active().has(g.id)" (click)="toggleGroup(g.id)">
                <span class="dot" [style.background]="g.color"></span>{{ g.label }}
              </button>
            }
          </div>
          <button type="button" class="primary search" [disabled]="busy()" (click)="search()">
            {{ busy() ? 'Suche läuft' : 'Unterkünfte suchen' }}
          </button>
          @if (error(); as e) {
            <p class="err" role="alert">{{ e }}</p>
          }
        </section>

        @if (searched()) {
          <section class="results" aria-label="Ergebnisse">
            <div class="head">
              <h2>{{ shown().length }} Treffer</h2>
              <label>
                Sortierung
                <select (change)="onSort($event)" [value]="sortKey()">
                  <option value="route">Nächste zur Route</option>
                  <option value="search">Nächste zum Suchpunkt</option>
                  <option value="type">Art</option>
                  <option value="name">Name</option>
                  <option value="price">Preis, günstigste zuerst</option>
                </select>
              </label>
            </div>
            <ul class="providers" aria-label="Status der Quellen">
              @for (o of outcomes(); track o.id) {
                <li [class]="o.status"><b>{{ o.label }}</b> {{ statusText(o) }}</li>
              }
            </ul>
            <ul #list>
              @for (l of shown(); track l.id) {
                <li [attr.data-id]="l.id" [class.sel]="selected() === l.id">
                  <button type="button" class="item" (click)="select(l.id)">
                    <span class="dot" [style.background]="color(l.group)"></span>
                    <span class="txt">
                      <span class="title">{{ l.name }}</span>
                      <span class="type">{{ l.typeLabel }}</span>
                      <span class="meta">
                        <span>{{ l.price ?? 'Preis unbekannt' }}</span>
                        <span>{{ dist(l.distRoute) }} von der Route</span>
                        <span>{{ dist(l.distSearch) }} vom Suchpunkt</span>
                      </span>
                      <span class="addr">{{ l.address ?? coords(l) }}</span>
                      <span class="src">Quellen: {{ l.sources.join(', ') }}@if (l.rating !== null) {; Bewertung {{ l.rating }}}</span>
                    </span>
                  </button>
                  @if (l.website || l.phone) {
                    <div class="links">
                      @if (l.website) { <a [href]="l.website" rel="noopener">Website</a> }
                      @if (l.phone) { <a [href]="'tel:' + l.phone">Anrufen</a> }
                    </div>
                  }
                </li>
              } @empty {
                <li class="none">Keine Unterkünfte gefunden. Vergrößere den Umkreis oder wähle weitere Arten.</li>
              }
            </ul>
          </section>
        }
      } @else {
        <div class="empty">
          <p>Für die Suche brauchst du eine Hauptroute.</p>
          <button type="button" class="primary" (click)="store.tab.set('routen')">Route auswählen</button>
        </div>
      }
    </div>
  `,
  styles: `
    :host { display: flex; flex-direction: column; height: 100%; min-height: 0; background: var(--paper); }
    .mapbox { position: relative; flex: 0 0 38%; min-height: 160px; }
    .map { position: absolute; inset: 0; background: #dfe6e2; }
    .panel { flex: 1; min-height: 0; overflow: auto; }
    button { font: inherit; min-height: 44px; padding: 0 14px; border-radius: 9px; border: 1.5px solid var(--ink); background: var(--panel); color: var(--ink); }
    button.primary { background: var(--accent); border-color: var(--accent); color: #fff; font-weight: 700; }
    button:disabled { opacity: .6; }
    .controls { display: grid; gap: 12px; padding: 12px; background: var(--panel); border-bottom: 1px solid var(--line); }
    .slider { display: grid; gap: 4px; }
    .slider input { width: 100%; height: 32px; accent-color: var(--accent); }
    .chips { display: flex; flex-wrap: wrap; gap: 8px; }
    .chips button { display: inline-flex; align-items: center; gap: 8px; min-height: 40px; padding: 0 12px; border-radius: 20px; color: var(--mute); border-color: var(--line); }
    .chips button.on { color: var(--ink); border-color: var(--ink); font-weight: 700; }
    .dot { width: 12px; height: 12px; border-radius: 50%; flex: none; box-shadow: 0 0 0 2px #fff, 0 0 0 3px var(--ink); }
    .chips .dot { box-shadow: none; }
    .err { margin: 0; color: var(--danger); font-weight: 700; }
    .head { display: flex; align-items: end; justify-content: space-between; gap: 12px; padding: 12px 12px 4px; flex-wrap: wrap; }
    .head h2 { margin: 0; font-size: 1.1rem; }
    .head label { display: grid; gap: 2px; font-size: .9rem; color: var(--mute); }
    select { font: inherit; min-height: 44px; padding: 0 8px; border: 1.5px solid var(--ink); border-radius: 9px; background: var(--panel); color: var(--ink); }
    .note { margin: 0; padding: 0 12px 8px; color: var(--mute); font-size: .9rem; }
    .controls .note { padding: 6px 0 0; }
    .params { display: grid; grid-template-columns: 1.6fr 1fr 1fr; gap: 10px; }
    .params label, .keys label { display: grid; gap: 2px; font-size: .9rem; color: var(--mute); }
    .params input, .keys input { font: inherit; min-height: 44px; padding: 0 8px; border: 1.5px solid var(--ink); border-radius: 9px; background: var(--panel); color: var(--ink); min-width: 0; }
    .keys summary { min-height: 44px; display: flex; align-items: center; font-weight: 700; cursor: pointer; }
    .keys[open] { display: grid; gap: 10px; }
    .providers { margin: 0; padding: 0 12px 8px; display: grid; gap: 2px; font-size: .9rem; color: var(--mute); }
    .providers li { background: none; border: 0; }
    .providers .error { color: var(--danger); }
    .providers b { color: var(--ink); }
    .src { color: var(--mute); font-size: .85rem; }
    ul { list-style: none; margin: 0; padding: 0; }
    li { background: var(--panel); border-bottom: 1px solid var(--line); }
    li.sel { background: #e3f1f3; box-shadow: inset 4px 0 0 var(--accent); }
    .item { display: flex; gap: 12px; width: 100%; min-height: 64px; padding: 10px 12px; border: 0; border-radius: 0; background: none; text-align: left; align-items: flex-start; }
    .item .dot { margin-top: 5px; }
    .txt { display: grid; gap: 1px; min-width: 0; }
    .title { font-weight: 700; overflow-wrap: anywhere; }
    .type { color: var(--mute); }
    .meta { display: flex; flex-wrap: wrap; gap: 0 14px; }
    .addr { color: var(--mute); font-size: .9rem; overflow-wrap: anywhere; }
    .links { display: flex; gap: 18px; padding: 0 12px 10px 36px; }
    .links a { color: var(--accent); font-weight: 700; padding: 8px 0; }
    .none, .empty { padding: 20px 16px; color: var(--mute); }
    .empty p { margin: 0 0 12px; }
  `,
})
export class StayView implements OnDestroy {
  protected readonly store = inject(RouteStore);
  protected readonly settings = inject(Settings);
  protected readonly groups = GROUPS;
  protected readonly minDate = tomorrow();
  protected readonly nightOptions = Array.from({ length: 14 }, (_, i) => i + 1);
  protected readonly adultOptions = [1, 2, 3, 4, 5, 6];
  protected readonly keyFields: { id: keyof Keys; label: string }[] = [
    { id: 'searchapi', label: 'SearchAPI.io' },
    { id: 'serpapi', label: 'SerpApi' },
    { id: 'stayapi', label: 'StayAPI' },
    { id: 'xotelo', label: 'Xotelo (RapidAPI-Schlüssel)' },
  ];
  protected readonly keyCount = computed(() => Object.values(this.settings.keys()).filter((k) => k.trim()).length);
  protected readonly outcomes = signal<ProviderOutcome[]>([]);
  private readonly host = viewChild.required<ElementRef<HTMLDivElement>>('host');
  private readonly list = viewChild<ElementRef<HTMLUListElement>>('list');

  protected readonly km = signal(0);
  protected readonly radius = signal(20);
  protected readonly active = signal<ReadonlySet<GroupId>>(new Set(GROUPS.map((g) => g.id)));
  protected readonly results = signal<Result[]>([]);
  protected readonly searched = signal(false);
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly sortKey = signal<SortKey>('route');
  protected readonly selected = signal<string | null>(null);

  protected readonly route = computed(() => this.store.mainRoute());
  protected readonly totalKm = computed(() => (this.route()?.route.distance ?? 0) / 1000);
  private readonly point = computed(() => {
    const r = this.route();
    return r ? pointAtDistance(r.route.points, this.km() * 1000) : null;
  });
  protected readonly shown = computed(() => {
    const on = this.active();
    return this.results()
      .filter((l) => on.has(l.group))
      .sort(COMPARE[this.sortKey()]);
  });

  private map?: L.Map;
  private resizer?: ResizeObserver;
  private readonly ready = signal(false);
  private readonly routeLayer = L.layerGroup();
  private readonly searchLayer = L.layerGroup();
  private readonly resultLayer = L.layerGroup();
  private readonly markers = new Map<string, L.CircleMarker>();
  private lastPath: string | null = null;

  constructor() {
    afterNextRender(() => {
      const map = L.map(this.host().nativeElement, { zoomControl: false, preferCanvas: true, maxZoom: 20 }).setView([51.16, 10.45], 6);
      L.control.zoom({ position: 'topright' }).addTo(map);
      const base = BASES[0];
      L.tileLayer(base.url, { attribution: base.attribution, maxNativeZoom: base.maxNativeZoom, maxZoom: 20 }).addTo(map);
      this.routeLayer.addTo(map);
      this.searchLayer.addTo(map);
      this.resultLayer.addTo(map);
      this.map = map;
      this.resizer = new ResizeObserver(() => map.invalidateSize());
      this.resizer.observe(this.host().nativeElement);
      this.ready.set(true);
    });

    // Neue Hauptroute: Suche zurücksetzen
    effect(() => {
      const r = this.route();
      untracked(() => {
        if ((r?.path ?? null) === this.lastPath) return;
        this.lastPath = r?.path ?? null;
        this.km.set(0);
        this.results.set([]);
        this.searched.set(false);
        this.selected.set(null);
        this.error.set(null);
      });
    });

    // Route ohne Steigungsfarben: einheitliche Linie
    effect(() => {
      const r = this.route();
      if (!this.ready()) return;
      this.routeLayer.clearLayers();
      if (!r) return;
      const pts = r.route.points.map((p) => [p.lat, p.lon] as L.LatLngTuple);
      L.polyline(pts, { color: '#fff', weight: 9, opacity: 0.95, interactive: false }).addTo(this.routeLayer);
      L.polyline(pts, { color: '#0e6b7a', weight: 5, interactive: false }).addTo(this.routeLayer);
      L.circleMarker(pts[0], { radius: 6, color: '#fff', weight: 3, fillColor: '#14212b', fillOpacity: 1 }).bindTooltip('Start').addTo(this.routeLayer);
      L.circleMarker(pts[pts.length - 1], { radius: 6, color: '#14212b', weight: 3, fillColor: '#fff', fillOpacity: 1 }).bindTooltip('Ziel').addTo(this.routeLayer);
    });

    // Suchpunkt und Umkreis
    effect(() => {
      const p = this.point();
      const rad = this.radius();
      const km = this.km();
      if (!this.ready()) return;
      this.searchLayer.clearLayers();
      if (!p) return;
      L.circle([p.lat, p.lon], { radius: rad * 1000, color: '#14212b', weight: 2, dashArray: '6 6', fillColor: '#14212b', fillOpacity: 0.06, interactive: false }).addTo(this.searchLayer);
      L.circleMarker([p.lat, p.lon], { radius: 9, color: '#fff', weight: 3, fillColor: '#14212b', fillOpacity: 1, interactive: false })
        .bindTooltip(`Suchpunkt bei km ${this.fmt(km)}`).addTo(this.searchLayer);
    });

    // Ergebnis-Marker
    effect(() => {
      const list = this.shown();
      const sel = this.selected();
      if (!this.ready()) return;
      this.resultLayer.clearLayers();
      this.markers.clear();
      for (const l of [...list].sort((a, b) => Number(a.id === sel) - Number(b.id === sel))) {
        const isSel = l.id === sel;
        const m = L.circleMarker([l.lat, l.lon], {
          radius: isSel ? 12 : 8, color: isSel ? '#14212b' : '#fff', weight: isSel ? 4 : 2, fillColor: this.color(l.group), fillOpacity: 1,
        })
          .bindTooltip(`${l.name} (${l.typeLabel})`)
          .on('click', () => this.select(l.id, true))
          .addTo(this.resultLayer);
        this.markers.set(l.id, m);
      }
    });

    // Beim Öffnen des Tabs: Größe neu messen und Route einpassen (solange noch nicht gesucht wurde)
    effect(() => {
      if (this.store.tab() !== 'unterkunft' || !this.ready()) return;
      requestAnimationFrame(() => {
        this.map!.invalidateSize();
        const r = untracked(() => this.route());
        if (r && !untracked(() => this.searched())) {
          this.map!.fitBounds(L.latLngBounds(r.route.points.map((p) => [p.lat, p.lon] as L.LatLngTuple)), { padding: [20, 20] });
        }
      });
    });
  }

  protected fmt(n: number) {
    return nf.format(n);
  }

  protected dist(m: number) {
    return m < 1000 ? `${Math.round(m)} m` : `${nf.format(m / 1000)} km`;
  }

  protected coords(l: Lodging) {
    return `${l.lat.toFixed(4)}, ${l.lon.toFixed(4)}`;
  }

  protected color(g: GroupId) {
    return GROUPS.find((x) => x.id === g)!.color;
  }

  protected onKm(ev: Event) {
    this.km.set(+(ev.target as HTMLInputElement).value);
  }

  protected onRadius(ev: Event) {
    this.radius.set(+(ev.target as HTMLInputElement).value);
  }

  protected onDate(ev: Event) {
    const v = (ev.target as HTMLInputElement).value;
    if (v >= this.minDate) this.settings.checkIn.set(v);
  }

  protected onNights(ev: Event) {
    this.settings.nights.set(+(ev.target as HTMLSelectElement).value);
  }

  protected onAdults(ev: Event) {
    this.settings.adults.set(+(ev.target as HTMLSelectElement).value);
  }

  protected setKey(id: keyof Keys, ev: Event) {
    const v = (ev.target as HTMLInputElement).value.trim();
    this.settings.keys.update((k) => ({ ...k, [id]: v }));
  }

  protected statusText(o: ProviderOutcome): string {
    if (o.status === 'ok') return `${o.count} Treffer${o.message ? ` (${o.message})` : ''}`;
    if (o.status === 'skipped') return o.message ?? 'übersprungen';
    return `Fehler: ${o.message}`;
  }

  protected onSort(ev: Event) {
    this.sortKey.set((ev.target as HTMLSelectElement).value as SortKey);
  }

  protected toggleGroup(id: GroupId) {
    this.active.update((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  }

  protected select(id: string, fromMap = false) {
    this.selected.set(id);
    const l = this.results().find((x) => x.id === id);
    if (l) this.map?.panTo([l.lat, l.lon]);
    if (fromMap) {
      queueMicrotask(() =>
        this.list()?.nativeElement.querySelector(`[data-id="${CSS.escape(id)}"]`)?.scrollIntoView({ block: 'nearest' }),
      );
    }
  }

  protected async search() {
    const r = this.route();
    const p = this.point();
    if (!r || !p || this.busy()) return;
    this.busy.set(true);
    this.error.set(null);
    this.selected.set(null);
    try {
      const st = this.settings;
      let placeP: Promise<string | null> | undefined;
      const outcomes = await runAll({
        lat: p.lat,
        lon: p.lon,
        radiusKm: this.radius(),
        checkIn: st.checkIn(),
        checkOut: addDays(st.checkIn(), st.nights()),
        nights: st.nights(),
        adults: st.adults(),
        keys: st.keys(),
        place: () => (placeP ??= reversePlace(p.lat, p.lon).catch(() => null)),
      });
      this.outcomes.set(outcomes);

      const active = outcomes.filter((o) => o.status !== 'skipped');
      if (active.length && active.every((o) => o.status === 'error')) {
        throw new Error(active.map((o) => `${o.label}: ${o.message}`).join('; '));
      }

      const pts = r.route.points;
      const reach = this.radius() * 1000 * 1.02;
      this.results.set(
        mergeLodgings(outcomes.flatMap((o) => o.items))
          .map((l) => ({
            ...l,
            distSearch: haversineM(p.lat, p.lon, l.lat, l.lon),
            distRoute: distanceToRoute(pts, l.lat, l.lon),
          }))
          .filter((l) => l.distSearch <= reach),
      );
      this.searched.set(true);
      setTimeout(() => document.querySelector('app-stay-view .results')?.scrollIntoView({ block: 'start' }), 60);
      this.map?.fitBounds(L.latLng(p.lat, p.lon).toBounds(this.radius() * 2000), { padding: [16, 16] });
    } catch (e) {
      this.error.set(`Suche fehlgeschlagen: ${e instanceof Error ? e.message : e}`);
    } finally {
      this.busy.set(false);
    }
  }

  ngOnDestroy() {
    this.resizer?.disconnect();
    this.map?.remove();
  }
}
