import { Injectable, effect, signal } from '@angular/core';
import type { Keys } from './providers';

const STORAGE = 'radreise.settings';

const iso = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

export function tomorrow(): string {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  return iso(d);
}

export function addDays(isoDate: string, days: number): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  return iso(new Date(y, m - 1, d + days));
}

const EMPTY: Keys = { searchapi: '', serpapi: '', stayapi: '', xotelo: '' };

/** Einstellungen der Unterkunftssuche. Schlüssel liegen nur lokal im Speicher dieser App. */
@Injectable({ providedIn: 'root' })
export class Settings {
  readonly keys = signal<Keys>({ ...EMPTY });
  readonly checkIn = signal(tomorrow());
  readonly nights = signal(1);
  readonly adults = signal(2);

  constructor() {
    try {
      const raw = JSON.parse(localStorage.getItem(STORAGE) ?? '{}') as Partial<{ keys: Keys; checkIn: string; nights: number; adults: number }>;
      this.keys.set({ ...EMPTY, ...raw.keys });
      if (raw.checkIn && raw.checkIn >= tomorrow()) this.checkIn.set(raw.checkIn);
      if (raw.nights) this.nights.set(raw.nights);
      if (raw.adults) this.adults.set(raw.adults);
    } catch {
      /* Speicher nicht lesbar: Standardwerte */
    }
    effect(() => {
      const data = JSON.stringify({ keys: this.keys(), checkIn: this.checkIn(), nights: this.nights(), adults: this.adults() });
      try {
        localStorage.setItem(STORAGE, data);
      } catch {
        /* ignorieren */
      }
    });
  }
}
