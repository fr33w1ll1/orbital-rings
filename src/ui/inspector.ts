import { formatLonDeg } from '../physics/constants';

export interface InspectMeta {
  inspectId: string;
  stationName?: string;
  stationLonDeg?: number;
}

interface ElementInfoEntry {
  category: string;
  title: string;
  specs: [string, string][];
  description: string;
}

const ELEMENT_INFO: Record<string, ElementInfoEntry> = {
  earth: {
    category: 'Planetary Body',
    title: 'Earth',
    specs: [
      ['Mean Radius', '6,371 km'],
      ['Sidereal Rotation', '7.29×10⁻⁵ rad/s'],
      ['Standard Gravity', '9.81 m/s² (1.00 g)'],
    ],
    description:
      'True-scale 1:1 oblate reference sphere rendered with 8K day albedo, night city lights, ocean specular glint, cloud deck, and Rayleigh atmospheric scattering.',
  },
  rotor: {
    category: 'Core Infrastructure',
    title: 'Super-Orbital Inner Rotor',
    specs: [
      ['Speed (vs. Stator)', '8.50 km/s Eastward (1:1)'],
      ['Core Diameter', '2.0 m (Iron/Steel)'],
      ['Cooling Bays', '28 m Open / 12 m Bearing'],
    ],
    description:
      'The continuous metallic loop whose centrifugal force supports the stationary ring against gravity. Open bays between bearing stations let eddy-current heat radiate directly to deep space to stay safely below iron’s 770 °C Curie point.',
  },
  bearing: {
    category: 'Magnetic Suspension',
    title: 'Magnetic Levitation Bearing Station',
    specs: [
      ['Spacing', '40 m pitch (12 m unit)'],
      ['Casing Diameter', '4.8 m (0.25 m gap)'],
      ['Clearance', 'Open radiative bays'],
    ],
    description:
      'Armored superconducting electromagnetic bearing housing that keeps the 8.5 km/s rotor centered with zero mechanical contact and transfers supporting lift to the stator truss.',
  },
  stator: {
    category: 'Ring Structure',
    title: 'Orbital Ring Stator Truss',
    specs: [
      ['Altitude', '150.0 km'],
      ['Orbital Radius', '6,521 km'],
      ['Co-Rotation Speed', '475.5 m/s'],
    ],
    description:
      'Stationary relative to Earth’s rotating surface thanks to magnetic coupling against the super-orbital rotor. Carries transit tubes, power wings, radiators, and launch/landing viaducts.',
  },
  transit_tube: {
    category: 'Transportation',
    title: 'Vacuum Maglev Transit Tube',
    specs: [
      ['Cruise Speed', '5.0–7.0 km/s'],
      ['Tube Diameter', '6.0 m (Near-vacuum)'],
      ['Offset', '±10.5 m N/S'],
    ],
    description:
      'Dual evacuated maglev conduits enabling hypersonic Earth-to-Earth transit with progressive centrifugal gravity relief (down to ~0.30 g at 6.0 km/s eastbound).',
  },
  launch_track: {
    category: 'Orbital Launch',
    title: 'Decoupled Launch Track',
    specs: [
      ['Offset', '+22 m Up, +18 m North'],
      ['Rail Gauge', '6.0 m (Decoupled)'],
      ['Acceleration', '19.61 m/s² (2.00 g)'],
    ],
    description:
      'Structurally isolated electromagnetic mass driver mounted above the stator so heavy orbital and Earth-escape launches never induce vibrations into the transit ring.',
  },
  landing_track: {
    category: 'Orbital Capture',
    title: 'Decoupled Catch-Sled Landing Track',
    specs: [
      ['Offset', '+22 m Up, −18 m South'],
      ['Rail Gauge', '6.0 m (Decoupled)'],
      ['Braking Rate', '−19.61 m/s² (−2.00 g)'],
    ],
    description:
      'Dedicated deceleration rail where an electromagnetic catch-sled accelerates to match an incoming spacecraft at 0 m/s relative speed and brakes it smoothly while recuperating electrical energy.',
  },
  solar_wing: {
    category: 'Power Generation',
    title: 'Sun-Tracking Solar Array Wing',
    specs: [
      ['Orientation', 'Normal to Sun'],
      ['Slot Pattern', 'Fixed periodic lattice'],
      ['Eclipse Mode', 'Earth umbra/penumbra'],
    ],
    description:
      'High-efficiency photovoltaic wings that continuously rotate around their longitudinal drive shafts to face the Sun, supplying power to magnetic bearings, climbers, and mass drivers.',
  },
  radiator: {
    category: 'Thermal Control',
    title: 'Thermal Radiator Panel',
    specs: [
      ['Orientation', 'Edge-on to Sun'],
      ['Rejection Mode', 'Infrared radiation'],
      ['Heat Source', 'Bearings & braking'],
    ],
    description:
      'High-emissivity coolant panels rotated 90° relative to solar arrays so they stay edge-on to solar flux while rejecting waste heat from superconducting bearings and regenerative braking.',
  },
  ring_hub: {
    category: 'Station Hub',
    title: 'Ring Station Hub',
    specs: [
      ['Altitude', '150.0 km'],
      ['Local Gravity', '9.37 m/s² (0.96 g)'],
      ['Perceived g-Load', '9.34 m/s² (0.95 g)'],
    ],
    description:
      'Pressurized orbital terminal spanning the stator where tether climbers dock from sea level and passengers transfer to maglev transit or orbital launch bays.',
  },
  tether: {
    category: 'Vertical Link',
    title: 'Vertical 150 km Tether & Guideway',
    specs: [
      ['Span', '0 km to 150.0 km'],
      ['Cables', '0.50 → 0.90 m Ø (tapered up)'],
      ['Cable Span', '±3.8 m twin cables'],
    ],
    description:
      'Tension-bearing vertical ribbon descending straight down from the Ring Station Hub to its offshore anchor platform. Cables thicken upward toward 150 km where cumulative tension is highest.',
  },
  offshore_platform: {
    category: 'Ground Anchor',
    title: 'Offshore Ocean Anchor Platform',
    specs: [
      ['Altitude', '0 m (Sea Level)'],
      ['Deck / Helipad', '156×156 m · 22 m Ø'],
      ['Anchor Role', 'Tension-leg winch'],
    ],
    description:
      'Semi-submersible equatorial ocean terminal anchoring the lower end of the 150 km tether away from dense urban zones, equipped with a climber gantry and 22 m helipad.',
  },
  climber: {
    category: 'Active Vehicle',
    title: 'Tether Climber Capsule',
    specs: [
      ['Lower-Atmo Cap', '≤ 83.3 m/s (300 km/h)'],
      ['Vacuum Cruise', 'Up to 700 m/s'],
      ['Max Braking', '11.3 m/s² (1.15 g)'],
    ],
    description:
      'Aerodynamic ogive elevator capsule propelled along the central guideway and twin ±3.8 m tether cables, throttling speed below 20 km altitude to limit dynamic pressure and heating.',
  },
  transit_capsule: {
    category: 'Active Vehicle',
    title: 'Ring Maglev Transit Capsule',
    specs: [
      ['Length', '36 m'],
      ['Speed', '5.0–7.0 km/s'],
      ['Accel / Brake', '9.81 m/s² (1.00 g)'],
    ],
    description:
      'Hypersonic vacuum train riding inside the stator transit tubes. At 6.0 km/s eastbound, centrifugal acceleration cancels over two-thirds of local weight.',
  },
  launch_spacecraft: {
    category: 'Active Vehicle',
    title: 'Vacuum Orbital Transfer Vehicle',
    specs: [
      ['Architecture', '24 m wingless OTV'],
      ['Track Boost', '19.61 m/s² (2.00 g)'],
      ['Modes', 'LEO / Escape'],
    ],
    description:
      'Pure vacuum spacecraft accelerated electromagnetically on the decoupled launch track above 150 km. Operating exclusively outside the atmosphere, it needs no wings, tail fins, or reentry heat shield—exposing cryogenic tanks inside an open titanium space-frame truss with three high-expansion vacuum bell nozzles.',
  },
  launch_cradle: {
    category: 'Launch Hardware',
    title: 'Maglev Launch Cradle',
    specs: [
      ['Boost Accel', '19.61 m/s² (2.00 g)'],
      ['Recovery Brake', '−19.61 m/s² (−2.00 g)'],
      ['Track', 'North launch rail'],
    ],
    description:
      'Reusable electromagnetic carrier sled that supports the orbiter during launch acceleration and then decelerates smoothly back to rest after payload release.',
  },
  catch_spacecraft: {
    category: 'Active Vehicle',
    title: 'Returning Vacuum OTV',
    specs: [
      ['Architecture', '24 m wingless OTV (25 t)'],
      ['Entry Offset', '+28 km above ring'],
      ['Capture Speed', '0 m/s relative to sled'],
    ],
    description:
      'Wingless vacuum transfer vehicle descending from an outer orbital pass to flare tangentially onto the landing track and lock onto the speed-matched electromagnetic catch-sled without ever reentering the atmosphere.',
  },
  catch_sled: {
    category: 'Capture Hardware',
    title: 'Electromagnetic Catch-Sled',
    specs: [
      ['Sync Accel', '19.61 m/s² (+2.00 g)'],
      ['Capture Brake', '−19.61 m/s² (−2.00 g)'],
      ['Recuperated', '~573 GJ (159 MWh)'],
    ],
    description:
      'High-power linear induction sled dispatched directly from the Ring Station Hub to accelerate eastward at +2.0 g, match the incoming OTV at 0 m/s relative speed before touchdown, and feed kinetic energy back into the ring grid while braking.',
  },
};

export function getInspectLabel(meta: InspectMeta | null): string {
  if (!meta) return '3D Point';
  const info = ELEMENT_INFO[meta.inspectId];
  if (!info) return meta.inspectId;
  return meta.stationName ? `${info.title} (${meta.stationName})` : info.title;
}

export class ElementInspector {
  private el: HTMLDivElement;
  private catEl: HTMLElement;
  private titleEl: HTMLElement;
  private specsEl: HTMLElement;
  private descEl: HTMLElement;
  private visible = false;

  constructor(root: HTMLElement) {
    this.el = document.createElement('div');
    this.el.id = 'element-inspector';
    this.el.className = 'element-inspector glass';
    this.el.style.display = 'none';
    this.el.innerHTML = `
      <div class="insp-header">
        <div>
          <div class="insp-cat"></div>
          <div class="insp-title"></div>
        </div>
        <button class="icon-btn sm insp-close" title="Close (Esc)">×</button>
      </div>
      <div class="insp-specs"></div>
      <div class="insp-desc"></div>
    `;
    root.appendChild(this.el);

    this.catEl = this.el.querySelector('.insp-cat') as HTMLElement;
    this.titleEl = this.el.querySelector('.insp-title') as HTMLElement;
    this.specsEl = this.el.querySelector('.insp-specs') as HTMLElement;
    this.descEl = this.el.querySelector('.insp-desc') as HTMLElement;

    this.el.querySelector('.insp-close')?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.hide();
    });
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.visible) {
        this.hide();
      }
    });
  }

  show(meta: InspectMeta, clientX: number, clientY: number): void {
    const info = ELEMENT_INFO[meta.inspectId];
    if (!info) {
      this.hide();
      return;
    }

    const suffix = meta.stationName
      ? ` — ${meta.stationName}${meta.stationLonDeg !== undefined ? ` (${formatLonDeg(meta.stationLonDeg)})` : ''}`
      : '';
    this.catEl.textContent = info.category;
    this.titleEl.textContent = `${info.title}${suffix}`;
    this.specsEl.innerHTML = info.specs
      .map(([k, v]) => `<div class="insp-spec"><span>${k}</span><span class="mono">${v}</span></div>`)
      .join('');
    this.descEl.textContent = info.description;

    this.el.style.display = 'flex';
    this.visible = true;

    // Position cleanly near the click without clipping off screen
    const pad = 16;
    const width = 286;
    const estHeight = 195;
    let left = clientX + 14;
    let top = clientY + 14;
    if (left + width > window.innerWidth - pad) {
      left = Math.max(pad, clientX - width - 14);
    }
    if (top + estHeight > window.innerHeight - pad) {
      top = Math.max(pad, window.innerHeight - estHeight - pad);
    }
    this.el.style.left = `${left}px`;
    this.el.style.top = `${top}px`;
  }

  hide(): void {
    if (!this.visible) return;
    this.el.style.display = 'none';
    this.visible = false;
  }
}
