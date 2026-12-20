import * as THREE from 'three';
import { isRayOccludedByEarth } from '../physics/astronomy';
import {
  DEG2RAD,
  R_EARTH,
  R_RING,
  ecefEquatorial,
  formatLonDeg,
} from '../physics/constants';
import {
  computeRingVisibility,
  localAzElToEcefDir,
} from '../physics/groundObserver';
import { StationDef, StationRegistry } from '../physics/stations';

export interface MarkerClickHandler {
  (kind: 'hub' | 'platform' | 'vehicle' | 'sled', station?: StationDef): void;
}

interface MarkerEl {
  el: HTMLButtonElement;
  label: HTMLSpanElement;
  sub: HTMLSpanElement;
}

interface CompassLabelEl {
  el: HTMLDivElement;
  azDeg: number;
}

const COMPASS_POINTS: readonly { label: string; azDeg: number; cardinal: boolean }[] = [
  { label: 'N', azDeg: 0, cardinal: true },
  { label: 'NE', azDeg: 45, cardinal: false },
  { label: 'E', azDeg: 90, cardinal: true },
  { label: 'SE', azDeg: 135, cardinal: false },
  { label: 'S', azDeg: 180, cardinal: true },
  { label: 'SW', azDeg: 225, cardinal: false },
  { label: 'W', azDeg: 270, cardinal: true },
  { label: 'NW', azDeg: 315, cardinal: false },
];

export class ScreenMarkers {
  private layer: HTMLElement;
  private visible = true;
  private stationEls = new Map<string, MarkerEl>();
  private vehicleEl: MarkerEl;
  private secondaryVehicleEl: MarkerEl;
  private compassEls: CompassLabelEl[] = [];
  private sunTagEl: HTMLDivElement;
  private moonTagEl: HTMLDivElement;
  private ringTagEl: HTMLDivElement;
  private projVec = new THREE.Vector3();
  private dirVec = new THREE.Vector3();

  constructor(
    layer: HTMLElement,
    private registry: StationRegistry,
    private onClick: MarkerClickHandler,
  ) {
    this.layer = layer;
    this.vehicleEl = this.createEl('marker marker-vehicle', 'ACTIVE VEHICLE', '', () => {
      this.onClick('vehicle');
    });
    this.vehicleEl.el.style.display = 'none';
    this.layer.appendChild(this.vehicleEl.el);

    this.secondaryVehicleEl = this.createEl('marker marker-vehicle marker-sled', 'CATCH-SLED', '', () => {
      this.onClick('sled');
    });
    this.secondaryVehicleEl.el.style.display = 'none';
    this.layer.appendChild(this.secondaryVehicleEl.el);

    // Ground Sky View horizon compass & celestial markers
    for (const cp of COMPASS_POINTS) {
      const el = document.createElement('div');
      el.className = `sky-compass-lbl ${cp.cardinal ? 'cardinal' : ''}`;
      el.textContent = cp.label;
      el.style.display = 'none';
      this.layer.appendChild(el);
      this.compassEls.push({ el, azDeg: cp.azDeg });
    }

    const mkSkyTag = (cls: string, text: string) => {
      const el = document.createElement('div');
      el.className = `sky-celestial-lbl ${cls}`;
      el.textContent = text;
      el.style.display = 'none';
      this.layer.appendChild(el);
      return el;
    };
    this.sunTagEl = mkSkyTag('sun', 'SUN');
    this.moonTagEl = mkSkyTag('moon', 'MOON');
    this.ringTagEl = mkSkyTag('ring', 'RING PEAK');

    this.syncStations(registry.getAll());
    this.registry.onChange((s) => this.syncStations(s));
  }

  private createEl(
    cls: string,
    title: string,
    sub: string,
    handler: () => void,
  ): MarkerEl {
    const el = document.createElement('button');
    el.type = 'button';
    el.className = cls;
    el.innerHTML = `<span class="marker-dot"></span><span class="marker-text"><span class="marker-title"></span><span class="marker-sub"></span></span>`;
    const titleSpan = el.querySelector('.marker-title') as HTMLSpanElement;
    const subSpan = el.querySelector('.marker-sub') as HTMLSpanElement;
    titleSpan.textContent = title;
    subSpan.textContent = sub;
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      handler();
    });
    return { el, label: titleSpan, sub: subSpan };
  }

  private syncStations(stations: readonly StationDef[]): void {
    const activeIds = new Set(stations.filter((s) => s.active).map((s) => s.id));
    for (const [id, m] of this.stationEls) {
      if (!activeIds.has(id)) {
        m.el.remove();
        this.stationEls.delete(id);
      }
    }
    for (const s of stations) {
      if (!s.active || this.stationEls.has(s.id)) continue;
      const m = this.createEl(
        'marker marker-station',
        s.name,
        `${formatLonDeg(s.lonDeg)} · 150 km`,
        () => this.onClick('hub', s),
      );
      this.layer.appendChild(m.el);
      this.stationEls.set(s.id, m);
    }
  }

  setVisible(visible: boolean): void {
    this.visible = visible;
    this.layer.style.display = visible ? 'block' : 'none';
  }

  isVisible(): boolean {
    return this.visible;
  }

  private hideGroundCompass(): void {
    for (const c of this.compassEls) c.el.style.display = 'none';
    this.sunTagEl.style.display = 'none';
    this.moonTagEl.style.display = 'none';
    this.ringTagEl.style.display = 'none';
  }

  private hideOrbitMarkers(): void {
    for (const m of this.stationEls.values()) m.el.style.display = 'none';
    this.vehicleEl.el.style.display = 'none';
    this.secondaryVehicleEl.el.style.display = 'none';
  }

  updateGroundCompass(
    camera: THREE.PerspectiveCamera,
    latDeg: number,
    lonDeg: number,
    width: number,
    height: number,
    sunDirECEF: THREE.Vector3,
    moonDirECEF: THREE.Vector3,
    showLabels: boolean,
  ): void {
    this.hideOrbitMarkers();
    if (!this.visible || !showLabels) {
      this.hideGroundCompass();
      return;
    }

    const latRad = latDeg * DEG2RAD;
    const lonRad = lonDeg * DEG2RAD;

    const placeDir = (el: HTMLElement, dirUnit: THREE.Vector3, offsetY = 0) => {
      this.projVec.copy(dirUnit).multiplyScalar(1000).project(camera);
      if (this.projVec.z > 1 || this.projVec.z < -1) {
        el.style.display = 'none';
        return;
      }
      const x = (this.projVec.x * 0.5 + 0.5) * width;
      const y = (-this.projVec.y * 0.5 + 0.5) * height + offsetY;
      if (x < -40 || x > width + 40 || y < -30 || y > height + 30) {
        el.style.display = 'none';
        return;
      }
      el.style.display = 'block';
      el.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0) translate(-50%, -50%)`;
    };

    const tmpDir = new THREE.Vector3();
    for (const c of this.compassEls) {
      localAzElToEcefDir(c.azDeg, 0, latRad, lonRad, tmpDir);
      placeDir(c.el, tmpDir, 10);
    }

    // Horizon-gated celestial tags
    const up = localAzElToEcefDir(0, 90, latRad, lonRad, new THREE.Vector3());
    if (sunDirECEF.dot(up) > -0.01) {
      placeDir(this.sunTagEl, sunDirECEF, -24);
    } else {
      this.sunTagEl.style.display = 'none';
    }
    if (moonDirECEF.dot(up) > -0.01) {
      placeDir(this.moonTagEl, moonDirECEF, -22);
    } else {
      this.moonTagEl.style.display = 'none';
    }

    const vis = computeRingVisibility(latDeg, lonDeg);
    if (vis.hasLineOfSight) {
      localAzElToEcefDir(vis.peakAzimuthDeg, Math.max(2, vis.peakElevationDeg), latRad, lonRad, tmpDir);
      placeDir(this.ringTagEl, tmpDir, -18);
    } else {
      this.ringTagEl.style.display = 'none';
    }
  }

  update(
    camera: THREE.PerspectiveCamera,
    cameraWorldPos: THREE.Vector3,
    width: number,
    height: number,
    activeVehiclePos: THREE.Vector3 | null,
    activeVehicleLabel: string,
    secondaryVehiclePos: THREE.Vector3 | null = null,
    secondaryVehicleLabel = '',
    secondaryVehicleSub = '',
  ): void {
    this.hideGroundCompass();
    if (!this.visible) return;

    const place = (
      m: MarkerEl,
      worldPos: THREE.Vector3,
      minDistM: number,
      maxDistM: number,
    ) => {
      const dist = worldPos.distanceTo(cameraWorldPos);
      if (dist < minDistM || dist > maxDistM) {
        m.el.style.display = 'none';
        return;
      }

      // Check Earth limb occlusion (allow slight margin for stations at 150 km)
      this.dirVec.copy(worldPos).sub(cameraWorldPos).normalize();
      if (isRayOccludedByEarth(cameraWorldPos, this.dirVec, R_EARTH - 10_000)) {
        // Only occluded if Earth hit is closer than the target itself
        const b = cameraWorldPos.dot(this.dirVec);
        const c = cameraWorldPos.lengthSq() - R_EARTH * R_EARTH;
        const disc = b * b - c;
        if (disc > 0) {
          const hitDist = -b - Math.sqrt(disc);
          if (hitDist > 0 && hitDist < dist - 20_000) {
            m.el.style.display = 'none';
            return;
          }
        }
      }

      // Project relative position (floating origin: camera at 0,0,0)
      this.projVec.copy(worldPos).sub(cameraWorldPos).project(camera);
      if (this.projVec.z > 1 || this.projVec.z < -1) {
        m.el.style.display = 'none';
        return;
      }
      const x = (this.projVec.x * 0.5 + 0.5) * width;
      const y = (-this.projVec.y * 0.5 + 0.5) * height;
      if (x < -80 || x > width + 80 || y < -40 || y > height + 40) {
        m.el.style.display = 'none';
        return;
      }
      m.el.style.display = 'flex';
      m.el.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0) translate(-50%, -100%)`;
    };

    for (const s of this.registry.getAll()) {
      if (!s.active) continue;
      const m = this.stationEls.get(s.id);
      if (!m) continue;
      const hubPos = ecefEquatorial(R_RING + 40, s.lonRad);
      // Hide marker only when zoomed super close right into that station hub
      place(m, hubPos, 1_100, 60_000_000);
    }

    if (activeVehiclePos) {
      this.vehicleEl.label.textContent = activeVehicleLabel;
      this.vehicleEl.sub.textContent = '';
      place(this.vehicleEl, activeVehiclePos, 260, 60_000_000);
    } else {
      this.vehicleEl.el.style.display = 'none';
    }

    if (secondaryVehiclePos) {
      this.secondaryVehicleEl.label.textContent = secondaryVehicleLabel;
      this.secondaryVehicleEl.sub.textContent = secondaryVehicleSub;
      place(this.secondaryVehicleEl, secondaryVehiclePos, 90, 60_000_000);
    } else {
      this.secondaryVehicleEl.el.style.display = 'none';
    }
  }
}
