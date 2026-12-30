export interface BaseLayer {
  id: string;
  label: string;
  url: string;
  attribution: string;
  maxNativeZoom: number;
}

export const BASES: BaseLayer[] = [
  {
    id: 'cyclosm',
    label: 'Rad',
    url: 'https://{s}.tile-cyclosm.openstreetmap.fr/cyclosm/{z}/{x}/{y}.png',
    attribution:
      '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>-Mitwirkende, Stil <a href="https://www.cyclosm.org">CyclOSM</a>, Tiles OpenStreetMap France',
    maxNativeZoom: 19,
  },
  {
    id: 'topo',
    label: 'Gelände',
    url: 'https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png',
    attribution:
      '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>-Mitwirkende, SRTM, Darstellung © <a href="https://opentopomap.org">OpenTopoMap</a> (CC-BY-SA)',
    maxNativeZoom: 17,
  },
  {
    id: 'osm',
    label: 'Standard',
    url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
    attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>-Mitwirkende',
    maxNativeZoom: 19,
  },
];

