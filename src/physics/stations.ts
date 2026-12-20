import { DEG2RAD, wrapLongitudeDeg } from './constants';

export interface StationDef {
  id: string;
  name: string;
  region: string;
  lonDeg: number;
  lonRad: number;
  active: boolean;
  isCustom: boolean;
  isDefault?: boolean;
}

const PRESET_STATIONS: Omit<StationDef, 'lonRad' | 'isCustom'>[] = [
  { id: 'guayaquil', name: 'Guayaquil', region: 'Ecuador (Offshore)', lonDeg: -80, active: true, isDefault: true },
  { id: 'macapa', name: 'Macapá', region: 'Brazil (Atlantic)', lonDeg: -50, active: false },
  { id: 'gabon', name: 'Gulf of Guinea', region: 'Gabon (Offshore)', lonDeg: 9, active: false },
  { id: 'lamu', name: 'Lamu', region: 'Kenya (Indian Ocean)', lonDeg: 41, active: false },
  { id: 'halmahera', name: 'Halmahera', region: 'Indonesia (Pacific)', lonDeg: 128, active: false },
  { id: 'pacific', name: 'Central Pacific', region: 'Kiribati / International', lonDeg: -160, active: false },
];

export type StationChangeListener = (stations: StationDef[]) => void;

export class StationRegistry {
  private stations: StationDef[] = [];
  private listeners = new Set<StationChangeListener>();
  private customCounter = 1;

  constructor() {
    this.stations = PRESET_STATIONS.map((s) => ({
      ...s,
      lonRad: s.lonDeg * DEG2RAD,
      isCustom: false,
    }));
  }

  getAll(): readonly StationDef[] {
    return this.stations;
  }

  getActive(): StationDef[] {
    return this.stations.filter((s) => s.active);
  }

  getById(id: string): StationDef | undefined {
    return this.stations.find((s) => s.id === id);
  }

  setActive(id: string, active: boolean): void {
    const s = this.getById(id);
    if (!s || s.active === active) return;
    s.active = active;
    this.emit();
  }

  toggleActive(id: string): void {
    const s = this.getById(id);
    if (!s) return;
    s.active = !s.active;
    this.emit();
  }

  activateAllPresets(): void {
    let changed = false;
    for (const s of this.stations) {
      if (!s.isCustom && !s.active) {
        s.active = true;
        changed = true;
      }
    }
    if (changed) this.emit();
  }

  addCustom(name: string, lonDegInput: number): StationDef {
    const lonDeg = wrapLongitudeDeg(lonDegInput);
    const cleanName = name.trim() || `Anchor ${this.customCounter}`;
    const station: StationDef = {
      id: `custom-${this.customCounter++}`,
      name: cleanName,
      region: 'Custom Equatorial Anchor',
      lonDeg,
      lonRad: lonDeg * DEG2RAD,
      active: true,
      isCustom: true,
    };
    this.stations.push(station);
    this.emit();
    return station;
  }

  removeCustom(id: string): void {
    const idx = this.stations.findIndex((s) => s.id === id && s.isCustom);
    if (idx === -1) return;
    this.stations.splice(idx, 1);
    this.emit();
  }

  onChange(listener: StationChangeListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(): void {
    const snapshot = [...this.stations];
    for (const l of this.listeners) l(snapshot);
  }
}
