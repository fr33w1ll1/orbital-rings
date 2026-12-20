import * as THREE from 'three';
import { formatNumber } from '../physics/constants';
import { MeasurementResult } from '../scene/measureTool';

export function formatDistanceSI(meters: number): string {
  const abs = Math.abs(meters);
  const sign = meters < 0 ? '−' : '';
  if (abs < 1_000) {
    return `${sign}${abs.toFixed(2)} m`;
  }
  if (abs < 100_000) {
    return `${sign}${(abs / 1000).toFixed(3)} km (${sign}${formatNumber(abs, 0)} m)`;
  }
  return `${sign}${formatNumber(abs / 1000, 2)} km`;
}

export function formatDistanceShortSI(meters: number): string {
  const abs = Math.abs(meters);
  const sign = meters < 0 ? '−' : '';
  if (abs < 1_000) return `${sign}${abs.toFixed(2)} m`;
  if (abs < 100_000) return `${sign}${(abs / 1000).toFixed(2)} km`;
  return `${sign}${formatNumber(abs / 1000, 1)} km`;
}

export interface MeasureUICallbacks {
  onClear(): void;
  onDone(): void;
}

export class MeasureUI {
  private cardEl: HTMLDivElement;
  private stepEl: HTMLElement;
  private distEl: HTMLElement;
  private deltaHEl: HTMLElement;
  private horizEl: HTMLElement;
  private endpointsEl: HTMLElement;
  private midPillEl: HTMLDivElement;
  private projVec = new THREE.Vector3();

  constructor(
    hudRoot: HTMLElement,
    markerLayer: HTMLElement,
    cb: MeasureUICallbacks,
  ) {
    this.cardEl = document.createElement('div');
    this.cardEl.id = 'measure-panel';
    this.cardEl.className = 'measure-panel glass';
    this.cardEl.style.display = 'none';
    this.cardEl.innerHTML = `
      <div class="measure-header">
        <div>
          <div class="insp-cat">Point-to-Point Tool</div>
          <div class="insp-title">3D Distance Measure</div>
        </div>
        <div class="measure-btns">
          <button class="chip sm" id="measure-clear-btn">Clear</button>
          <button class="chip sm active" id="measure-done-btn">Done</button>
        </div>
      </div>
      <div id="measure-step" class="measure-step">Click Point A on any 3D structure or Earth.</div>
      <div class="insp-specs">
        <div class="insp-spec"><span>Distance</span><span id="measure-dist" class="mono green">—</span></div>
        <div class="insp-spec"><span>Altitude Δh</span><span id="measure-dh" class="mono">—</span></div>
        <div class="insp-spec"><span>Horizontal Δs</span><span id="measure-ds" class="mono">—</span></div>
      </div>
      <div id="measure-endpoints" class="measure-endpoints mono"></div>
    `;
    hudRoot.appendChild(this.cardEl);

    this.stepEl = this.cardEl.querySelector('#measure-step') as HTMLElement;
    this.distEl = this.cardEl.querySelector('#measure-dist') as HTMLElement;
    this.deltaHEl = this.cardEl.querySelector('#measure-dh') as HTMLElement;
    this.horizEl = this.cardEl.querySelector('#measure-ds') as HTMLElement;
    this.endpointsEl = this.cardEl.querySelector('#measure-endpoints') as HTMLElement;

    this.cardEl.querySelector('#measure-clear-btn')?.addEventListener('click', (e) => {
      e.stopPropagation();
      cb.onClear();
    });
    this.cardEl.querySelector('#measure-done-btn')?.addEventListener('click', (e) => {
      e.stopPropagation();
      cb.onDone();
    });

    this.midPillEl = document.createElement('div');
    this.midPillEl.id = 'measure-mid-pill';
    this.midPillEl.className = 'measure-mid-pill mono';
    this.midPillEl.style.display = 'none';
    markerLayer.appendChild(this.midPillEl);
  }

  update(
    activeMode: boolean,
    hasA: boolean,
    hasB: boolean,
    result: MeasurementResult | null,
    camera: THREE.PerspectiveCamera,
    cameraWorldPos: THREE.Vector3,
    width: number,
    height: number,
    hiddenInGroundSky: boolean,
  ): void {
    const showCard = !hiddenInGroundSky && (activeMode || result !== null);
    this.cardEl.style.display = showCard ? 'flex' : 'none';

    if (!showCard) {
      this.midPillEl.style.display = 'none';
      return;
    }

    if (!hasA) {
      this.stepEl.textContent = 'Click Point A on any 3D structure or Earth.';
    } else if (!hasB) {
      this.stepEl.textContent = 'Click Point B to measure distance (live preview active).';
    } else if (activeMode) {
      this.stepEl.textContent = 'Click anywhere to start a new measurement, or Clear.';
    } else {
      this.stepEl.textContent = 'Measurement pinned. Enable Measure (M) to re-measure.';
    }

    if (result) {
      this.distEl.textContent = formatDistanceSI(result.distanceM);
      this.deltaHEl.textContent = formatDistanceSI(result.deltaAltM);
      this.horizEl.textContent = formatDistanceSI(result.horizontalM);
      this.endpointsEl.textContent = `${result.labelA} → ${result.labelB}${result.isPreview ? ' (preview)' : ''}`;

      // Project midpoint pill onto screen
      this.projVec.copy(result.midpointWorldPos).sub(cameraWorldPos).project(camera);
      if (this.projVec.z >= -1 && this.projVec.z <= 1) {
        const x = (this.projVec.x * 0.5 + 0.5) * width;
        const y = (-this.projVec.y * 0.5 + 0.5) * height;
        if (x >= -60 && x <= width + 60 && y >= -40 && y <= height + 40) {
          this.midPillEl.style.display = 'block';
          this.midPillEl.classList.toggle('preview', result.isPreview);
          this.midPillEl.textContent = formatDistanceShortSI(result.distanceM);
          this.midPillEl.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0) translate(-50%, -125%)`;
          return;
        }
      }
      this.midPillEl.style.display = 'none';
    } else {
      this.distEl.textContent = '—';
      this.deltaHEl.textContent = '—';
      this.horizEl.textContent = '—';
      this.endpointsEl.textContent = '';
      this.midPillEl.style.display = 'none';
    }
  }
}
