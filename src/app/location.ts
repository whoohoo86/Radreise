import { Injectable, signal } from '@angular/core';
import { Capacitor } from '@capacitor/core';
import { Geolocation } from '@capacitor/geolocation';
import { compassHeading, smoothAngle } from './compass';

export interface Fix {
  lat: number;
  lon: number;
  /** Genauigkeit in Metern */
  accuracy: number;
}

/** Ab dieser Geschwindigkeit (m/s) gilt die GPS-Fahrtrichtung mehr als der Kompass. */
const MOVING = 2;

@Injectable({ providedIn: 'root' })
export class LocationService {
  readonly fix = signal<Fix | null>(null);
  /** Blickrichtung in Grad (0 = Nord) oder null, wenn unbekannt */
  readonly heading = signal<number | null>(null);
  readonly active = signal(false);
  readonly error = signal<string | null>(null);

  private watchId: string | null = null;
  private compass: number | null = null;
  private course: number | null = null;
  private plugin: number | null = null;
  private speed = 0;

  private readonly onOrientation = (ev: Event) => {
    const e = ev as DeviceOrientationEvent;
    if (e.alpha === null || e.beta === null || e.gamma === null) return;
    this.compass = smoothAngle(this.compass, compassHeading(e.alpha, e.beta, e.gamma));
    this.publishHeading();
  };

  async start(): Promise<void> {
    if (this.active()) return;
    this.error.set(null);
    try {
      // Im Browser (Entwicklung) fragt navigator.geolocation selbst; das Plugin kennt dort keine Berechtigungsabfrage.
      if (Capacitor.isNativePlatform()) {
        const perm = await Geolocation.requestPermissions();
        if (perm.location === 'denied') throw new Error('Standortzugriff wurde nicht erlaubt');
      }

      this.watchId = await Geolocation.watchPosition({ enableHighAccuracy: true, timeout: 20000 }, (pos, err) => {
        if (err || !pos) {
          this.error.set(`Standort nicht verfügbar: ${err?.message ?? err ?? 'unbekannter Fehler'}`);
          return;
        }
        this.error.set(null);
        const c = pos.coords;
        this.fix.set({ lat: c.latitude, lon: c.longitude, accuracy: c.accuracy });
        this.speed = c.speed ?? 0;
        this.course = c.course ?? null;
        this.plugin = c.heading ?? null;
        this.publishHeading();
      });
      // deviceorientationabsolute liefert Winkel relativ zu magnetisch Nord (Chromium/Android-WebView)
      window.addEventListener('deviceorientationabsolute', this.onOrientation, true);
      this.active.set(true);
    } catch (e) {
      this.error.set(e instanceof Error ? e.message : String(e));
      this.stop();
    }
  }

  stop(): void {
    if (this.watchId !== null) void Geolocation.clearWatch({ id: this.watchId });
    this.watchId = null;
    window.removeEventListener('deviceorientationabsolute', this.onOrientation, true);
    this.active.set(false);
    this.fix.set(null);
    this.heading.set(null);
    this.compass = this.course = this.plugin = null;
    this.speed = 0;
  }

  private publishHeading() {
    let h: number | null;
    if (this.speed >= MOVING && this.course !== null) h = this.course;
    else h = this.compass ?? this.plugin ?? this.course;
    this.heading.set(h);
  }
}
