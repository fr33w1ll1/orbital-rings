import * as THREE from 'three';
import {
  DEG2RAD,
  R_EARTH,
  R_RING,
  ecefEquatorial,
  ecefFromLatLonAlt,
  localBasisAtECEF,
} from '../physics/constants';
import {
  computeRingVisibility,
  ecefDirToLocalAzEl,
  localAzElToEcefDir,
} from '../physics/groundObserver';

export type CameraMode = 'orbit' | 'groundSky';

export interface CameraPreset {
  targetWorldPos: THREE.Vector3;
  distanceM: number;
  azimuthRad: number; // -PI/2 = North-up (camera south of target looking north), 0 = East-to-West
  elevationRad: number; // 0 = horizontal, +PI/2 = straight down (top-down nadir)
}

const NORTH_UP_AZ = -Math.PI / 2;
const TOP_DOWN_EL = Math.PI / 2;
const MIN_EL = -1.48; // ~-85 deg (looking upward at the ring/tether from sea level)
const MIN_DIST_M = 6;
const MAX_DIST_M = 42_000_000;
const MAX_LAT_SIN = 0.9998; // ~±88.9 deg clamp to avoid polar basis singularities
const ORBIT_FOV_DEG = 50;
const GROUND_MIN_FOV_DEG = 12;
const GROUND_MAX_FOV_DEG = 95;
const GROUND_DEFAULT_FOV_DEG = 68;

function isEditableElement(el: Element | null): boolean {
  if (!el) return false;
  if (el instanceof HTMLElement && el.isContentEditable) return true;
  const tag = el.tagName.toLowerCase();
  return tag === 'input' || tag === 'textarea' || tag === 'select';
}

function normalizeAngleDelta(target: number, current: number): number {
  let d = target - current;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}

/**
 * Google Earth Web-style floating-origin camera controller.
 * Keeps authoritative float64 `targetWorldPos` & `cameraWorldPos` in ECEF meters.
 * Always leaves `camera.position` at (0, 0, 0) for zero 32-bit float jitter.
 *
 * Mouse controls:
 *  - Left-drag: Pan smoothly along Earth's curvature
 *  - Shift + Left-drag / Middle-drag: Tilt & Rotate around target
 *  - Ctrl / Cmd + Left-drag: First-person look around
 *  - Right-drag (vertical): Smooth zoom (down = in, up = out)
 *  - Scroll / Pinch: Logarithmic zoom
 *  - Double Left-click: Zoom in | Double Right-click: Zoom out
 *
 * Keyboard controls (hold Alt for 0.25x precision speed):
 *  - Arrow keys: Pan | Shift + Arrows: Rotate / Tilt | Ctrl/Cmd + Arrows: Look around
 *  - + / - / PageUp / PageDown: Zoom in / out
 *  - N: North-up | U: Top-down | R: Reset north & tilt | Space: Stop motion
 */
export class FloatingCameraController {
  public readonly camera: THREE.PerspectiveCamera;
  public readonly targetWorldPos = new THREE.Vector3();
  public readonly cameraWorldPos = new THREE.Vector3();

  public distanceM = 460;
  public azimuthRad = NORTH_UP_AZ;
  public elevationRad = 0.34;

  private targetDistanceM = 460;
  private targetAzimuthRad = NORTH_UP_AZ;
  private targetElevationRad = 0.34;
  private goalTargetPos = new THREE.Vector3();

  private followEnabled = false;
  private onFollowChange?: (enabled: boolean) => void;

  // Ground Sky View mode state
  private mode: CameraMode = 'orbit';
  private groundLatDeg = -0.18;
  private groundLonDeg = -78.47;
  private groundAzDeg = 0;
  private groundElDeg = 45;
  private targetGroundAzDeg = 0;
  private targetGroundElDeg = 45;
  private groundFovDeg = GROUND_DEFAULT_FOV_DEG;
  private targetGroundFovDeg = GROUND_DEFAULT_FOV_DEG;
  private groundLookAnimActive = false;
  private groundLookAnimElapsed = 0;
  private groundLookAnimDur = 0.6;
  private groundStartAzDeg = 0;
  private groundEndAzDeg = 0;
  private groundStartElDeg = 45;
  private groundEndElDeg = 45;
  private savedOrbitState: {
    targetWorldPos: THREE.Vector3;
    goalTargetPos: THREE.Vector3;
    distanceM: number;
    azimuthRad: number;
    elevationRad: number;
    followEnabled: boolean;
  } | null = null;

  private isDragging = false;
  private dragMoved = false;
  private dragMode: 'pan' | 'orbit' | 'look' | 'zoom' = 'pan';
  private lastX = 0;
  private lastY = 0;
  private activePointers = new Map<number, { x: number; y: number }>();
  private lastPinchDist = 0;
  private lastPinchAngle = 0;
  private lastPinchMidX = 0;
  private lastPinchMidY = 0;
  private twoFingerStartMs = 0;
  private twoFingerMovedPx = 0;
  private lastTapMs = 0;
  private lastTapX = 0;
  private lastTapY = 0;
  private hadMultiTouchThisGesture = false;
  private lastRightDownMs = 0;

  // Held navigation keys (KeyboardEvent.code)
  private pressedKeys = new Set<string>();
  private altHeld = false;
  private shiftHeld = false;
  private ctrlOrMetaHeld = false;

  // Fly-to / smooth orientation animation
  private flyActive = false;
  private flyElapsed = 0;
  private flyDuration = 1.2;
  private flyStartTarget = new THREE.Vector3();
  private flyEndTarget = new THREE.Vector3();
  private flyStartDist = 460;
  private flyEndDist = 460;
  private flyStartAz = 0;
  private flyEndAz = 0;
  private flyStartEl = 0;
  private flyEndEl = 0;

  private domElement: HTMLElement;

  constructor(camera: THREE.PerspectiveCamera, domElement: HTMLElement, defaultPreset: CameraPreset) {
    this.camera = camera;
    this.domElement = domElement;

    this.setImmediate(defaultPreset);
    this.bindEvents();
  }

  setOnFollowChange(cb: (enabled: boolean) => void): void {
    this.onFollowChange = cb;
  }

  setImmediate(preset: CameraPreset): void {
    this.flyActive = false;
    this.targetWorldPos.copy(preset.targetWorldPos);
    this.goalTargetPos.copy(preset.targetWorldPos);
    this.distanceM = this.targetDistanceM = Math.max(MIN_DIST_M, Math.min(MAX_DIST_M, preset.distanceM));
    this.azimuthRad = this.targetAzimuthRad = preset.azimuthRad;
    this.elevationRad = this.targetElevationRad = Math.max(MIN_EL, Math.min(TOP_DOWN_EL, preset.elevationRad));
    this.computeCameraPose();
  }

  flyTo(preset: CameraPreset, durationS = 1.15): void {
    this.setFollowEnabled(false);
    this.flyActive = true;
    this.flyElapsed = 0;
    this.flyDuration = Math.max(0.25, durationS);

    this.flyStartTarget.copy(this.targetWorldPos);
    this.flyEndTarget.copy(preset.targetWorldPos);
    this.flyStartDist = this.distanceM;
    this.flyEndDist = Math.max(MIN_DIST_M, Math.min(MAX_DIST_M, preset.distanceM));
    this.flyStartAz = this.azimuthRad;
    this.flyEndAz = this.azimuthRad + normalizeAngleDelta(preset.azimuthRad, this.azimuthRad);
    this.flyStartEl = this.elevationRad;
    this.flyEndEl = Math.max(MIN_EL, Math.min(TOP_DOWN_EL, preset.elevationRad));
  }

  getMode(): CameraMode {
    return this.mode;
  }

  enterGroundSkyView(latDeg: number, lonDeg: number): void {
    if (this.mode === 'orbit') {
      this.savedOrbitState = {
        targetWorldPos: this.targetWorldPos.clone(),
        goalTargetPos: this.goalTargetPos.clone(),
        distanceM: this.distanceM,
        azimuthRad: this.azimuthRad,
        elevationRad: this.elevationRad,
        followEnabled: this.followEnabled,
      };
    }
    this.mode = 'groundSky';
    this.flyActive = false;
    this.groundLookAnimActive = false;
    this.pressedKeys.clear();
    this.setFollowEnabled(false);

    this.groundLatDeg = latDeg;
    this.groundLonDeg = lonDeg;
    const vis = computeRingVisibility(latDeg, lonDeg);
    this.groundAzDeg = this.targetGroundAzDeg = vis.peakAzimuthDeg;
    // Aim nicely at the ring peak (at least 16° above horizon so both sky & horizon show)
    const initEl = Math.max(16, Math.min(82, vis.peakElevationDeg));
    this.groundElDeg = this.targetGroundElDeg = initEl;
    this.groundFovDeg = this.targetGroundFovDeg = GROUND_DEFAULT_FOV_DEG;
    this.camera.fov = this.groundFovDeg;
    this.camera.updateProjectionMatrix();
    this.computeGroundCameraPose();
  }

  exitGroundSkyView(): void {
    if (this.mode !== 'groundSky') return;
    this.mode = 'orbit';
    this.groundLookAnimActive = false;
    this.pressedKeys.clear();
    this.camera.fov = ORBIT_FOV_DEG;
    this.camera.updateProjectionMatrix();

    if (this.savedOrbitState) {
      this.targetWorldPos.copy(this.savedOrbitState.targetWorldPos);
      this.goalTargetPos.copy(this.savedOrbitState.goalTargetPos);
      this.distanceM = this.targetDistanceM = this.savedOrbitState.distanceM;
      this.azimuthRad = this.targetAzimuthRad = this.savedOrbitState.azimuthRad;
      this.elevationRad = this.targetElevationRad = this.savedOrbitState.elevationRad;
      this.setFollowEnabled(this.savedOrbitState.followEnabled);
      this.savedOrbitState = null;
    }
    this.computeCameraPose();
  }

  setGroundObserverLocation(latDeg: number, lonDeg: number): void {
    this.groundLatDeg = latDeg;
    this.groundLonDeg = lonDeg;
    if (this.mode === 'groundSky') {
      const vis = computeRingVisibility(latDeg, lonDeg);
      const targetEl = Math.max(14, Math.min(84, vis.peakElevationDeg));
      this.animateGroundLook(vis.peakAzimuthDeg, targetEl, 0.5);
      this.computeGroundCameraPose();
    }
  }

  lookAtRingPeak(): void {
    if (this.mode !== 'groundSky') return;
    const vis = computeRingVisibility(this.groundLatDeg, this.groundLonDeg);
    const targetEl = Math.max(10, Math.min(86, vis.peakElevationDeg));
    this.animateGroundLook(vis.peakAzimuthDeg, targetEl, 0.65);
  }

  lookAtDirectionECEF(dirUnit: THREE.Vector3): void {
    if (this.mode !== 'groundSky') return;
    const { azimuthDeg, elevationDeg } = ecefDirToLocalAzEl(
      dirUnit,
      this.groundLatDeg * DEG2RAD,
      this.groundLonDeg * DEG2RAD,
    );
    const clampedEl = Math.max(-4, Math.min(88, elevationDeg));
    this.animateGroundLook(azimuthDeg, clampedEl, 0.65);
  }

  private animateGroundLook(azDeg: number, elDeg: number, durationS: number): void {
    this.groundLookAnimActive = true;
    this.groundLookAnimElapsed = 0;
    this.groundLookAnimDur = Math.max(0.2, durationS);
    this.groundStartAzDeg = this.groundAzDeg;
    let dAz = ((azDeg - this.groundAzDeg + 540) % 360) - 180;
    this.groundEndAzDeg = this.groundAzDeg + dAz;
    this.groundStartElDeg = this.groundElDeg;
    this.groundEndElDeg = Math.max(-6, Math.min(90, elDeg));
  }

  getGroundLookAzEl(): { azimuthDeg: number; elevationDeg: number; fovDeg: number } {
    let az = this.groundAzDeg % 360;
    if (az < 0) az += 360;
    return { azimuthDeg: az, elevationDeg: this.groundElDeg, fovDeg: this.groundFovDeg };
  }

  resetNorth(durationS = 0.55): void {
    if (this.mode === 'groundSky') {
      this.animateGroundLook(0, this.targetGroundElDeg, durationS);
      return;
    }
    this.animateOrientation(NORTH_UP_AZ, this.targetElevationRad, durationS);
  }

  resetTilt(durationS = 0.55): void {
    if (this.mode === 'groundSky') {
      this.animateGroundLook(this.targetGroundAzDeg, 88, durationS);
      return;
    }
    this.animateOrientation(this.targetAzimuthRad, TOP_DOWN_EL, durationS);
  }

  resetView(durationS = 0.65): void {
    if (this.mode === 'groundSky') {
      this.lookAtRingPeak();
      return;
    }
    this.animateOrientation(NORTH_UP_AZ, TOP_DOWN_EL, durationS);
  }

  stopMotion(): void {
    this.flyActive = false;
    this.groundLookAnimActive = false;
    this.pressedKeys.clear();
    if (this.mode === 'groundSky') {
      this.targetGroundAzDeg = this.groundAzDeg;
      this.targetGroundElDeg = this.groundElDeg;
      this.targetGroundFovDeg = this.groundFovDeg;
      return;
    }
    this.goalTargetPos.copy(this.targetWorldPos);
    this.targetAzimuthRad = this.azimuthRad;
    this.targetElevationRad = this.elevationRad;
    this.targetDistanceM = this.distanceM;
  }

  private animateOrientation(endAz: number, endEl: number, durationS: number): void {
    this.flyActive = true;
    this.flyElapsed = 0;
    this.flyDuration = Math.max(0.2, durationS);

    this.flyStartTarget.copy(this.targetWorldPos);
    this.flyEndTarget.copy(this.goalTargetPos);
    this.flyStartDist = this.distanceM;
    this.flyEndDist = this.targetDistanceM;
    this.flyStartAz = this.azimuthRad;
    this.flyEndAz = this.azimuthRad + normalizeAngleDelta(endAz, this.azimuthRad);
    this.flyStartEl = this.elevationRad;
    this.flyEndEl = Math.max(MIN_EL, Math.min(TOP_DOWN_EL, endEl));
  }

  setFollowEnabled(enabled: boolean): void {
    const changed = this.followEnabled !== enabled;
    this.followEnabled = enabled;
    if (enabled) this.flyActive = false;
    if (changed && this.onFollowChange) {
      this.onFollowChange(enabled);
    }
  }

  isFollowEnabled(): boolean {
    return this.followEnabled;
  }

  setChaseDistance(distM: number, azRad?: number, elRad?: number): void {
    this.targetDistanceM = Math.max(8, Math.min(40_000_000, distM));
    if (azRad !== undefined) this.targetAzimuthRad = azRad;
    if (elRad !== undefined) this.targetElevationRad = Math.max(MIN_EL, Math.min(TOP_DOWN_EL, elRad));
  }

  update(dtReal: number, followTargetPos: THREE.Vector3 | null): void {
    this.applyHeldKeys(dtReal);

    if (this.mode === 'groundSky') {
      if (this.groundLookAnimActive) {
        this.groundLookAnimElapsed += dtReal;
        const u = Math.min(1, this.groundLookAnimElapsed / this.groundLookAnimDur);
        const ease = u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2;
        this.groundAzDeg = this.targetGroundAzDeg =
          this.groundStartAzDeg + (this.groundEndAzDeg - this.groundStartAzDeg) * ease;
        this.groundElDeg = this.targetGroundElDeg =
          this.groundStartElDeg + (this.groundEndElDeg - this.groundStartElDeg) * ease;
        if (u >= 1) this.groundLookAnimActive = false;
      } else {
        const damp = 1 - Math.exp(-dtReal * 12);
        this.groundAzDeg += (this.targetGroundAzDeg - this.groundAzDeg) * damp;
        this.groundElDeg += (this.targetGroundElDeg - this.groundElDeg) * damp;
      }

      const fovDamp = 1 - Math.exp(-dtReal * 12);
      const nextFov = this.groundFovDeg + (this.targetGroundFovDeg - this.groundFovDeg) * fovDamp;
      if (Math.abs(nextFov - this.camera.fov) > 0.01) {
        this.groundFovDeg = nextFov;
        this.camera.fov = nextFov;
        this.camera.updateProjectionMatrix();
      }

      this.computeGroundCameraPose();
      return;
    }

    if (this.flyActive) {
      this.flyElapsed += dtReal;
      const u = Math.min(1, this.flyElapsed / this.flyDuration);
      const ease = u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2;

      if (this.followEnabled && followTargetPos) {
        this.targetWorldPos.copy(followTargetPos);
        this.goalTargetPos.copy(followTargetPos);
      } else {
        this.targetWorldPos.lerpVectors(this.flyStartTarget, this.flyEndTarget, ease);
        this.goalTargetPos.copy(this.targetWorldPos);
      }

      // Logarithmic distance interpolation feels natural across 6m <-> 42,000km
      const logStart = Math.log(this.flyStartDist);
      const logEnd = Math.log(this.flyEndDist);
      this.distanceM = this.targetDistanceM = Math.exp(logStart + (logEnd - logStart) * ease);

      this.azimuthRad = this.targetAzimuthRad = this.flyStartAz + (this.flyEndAz - this.flyStartAz) * ease;
      this.elevationRad = this.targetElevationRad = this.flyStartEl + (this.flyEndEl - this.flyStartEl) * ease;

      if (u >= 1) this.flyActive = false;
    } else if (this.followEnabled && followTargetPos) {
      this.goalTargetPos.copy(followTargetPos);
      // Instant target lock prevents vehicle lag at high time-warp
      this.targetWorldPos.copy(followTargetPos);
      const damp = 1 - Math.exp(-dtReal * 10);
      this.azimuthRad += (this.targetAzimuthRad - this.azimuthRad) * damp;
      this.elevationRad += (this.targetElevationRad - this.elevationRad) * damp;
      this.distanceM += (this.targetDistanceM - this.distanceM) * damp;
    } else {
      const damp = 1 - Math.exp(-dtReal * 10);
      this.targetWorldPos.lerp(this.goalTargetPos, damp);
      this.azimuthRad += (this.targetAzimuthRad - this.azimuthRad) * damp;
      this.elevationRad += (this.targetElevationRad - this.elevationRad) * damp;
      this.distanceM += (this.targetDistanceM - this.distanceM) * damp;
    }

    this.computeCameraPose();
  }

  private getTangentAxes(pos: THREE.Vector3, azRad: number): {
    headingDir: THREE.Vector3;
    camRight: THREE.Vector3;
    basis: ReturnType<typeof localBasisAtECEF>;
  } {
    const basis = localBasisAtECEF(pos);
    const cosAz = Math.cos(azRad);
    const sinAz = Math.sin(azRad);
    // Horizontal heading on screen (at az = -PI/2, headingDir = +north)
    const headingDir = new THREE.Vector3()
      .addScaledVector(basis.east, -cosAz)
      .addScaledVector(basis.north, -sinAz)
      .normalize();
    // Screen-right tangent vector (at az = -PI/2, camRight = +east)
    const camRight = new THREE.Vector3()
      .addScaledVector(basis.north, cosAz)
      .addScaledVector(basis.east, -sinAz)
      .normalize();
    return { headingDir, camRight, basis };
  }

  private getWorldPerPx(): number {
    const height = Math.max(1, this.domElement.clientHeight);
    const effectiveDist = Math.min(this.distanceM, R_EARTH * 1.35);
    return (2 * effectiveDist * Math.tan((this.camera.fov * Math.PI) / 360)) / height;
  }

  private panByTangent(rightM: number, forwardM: number): void {
    if (rightM === 0 && forwardM === 0) return;
    this.setFollowEnabled(false);

    const targetRadius = Math.max(R_EARTH, this.goalTargetPos.length());
    const { headingDir, camRight } = this.getTangentAxes(this.goalTargetPos, this.targetAzimuthRad);

    this.goalTargetPos.addScaledVector(camRight, rightM);
    this.goalTargetPos.addScaledVector(headingDir, forwardM);

    // Project back onto target sphere so panning glides smoothly over Earth's curvature
    const len = this.goalTargetPos.length();
    if (len > 1) {
      const sinLat = this.goalTargetPos.y / len;
      if (Math.abs(sinLat) > MAX_LAT_SIN) {
        const clampedSin = Math.sign(sinLat) * MAX_LAT_SIN;
        const clampedCos = Math.sqrt(1 - clampedSin * clampedSin);
        const horizLen = Math.hypot(this.goalTargetPos.x, this.goalTargetPos.z);
        if (horizLen > 1e-6) {
          this.goalTargetPos.x = (this.goalTargetPos.x / horizLen) * clampedCos * targetRadius;
          this.goalTargetPos.z = (this.goalTargetPos.z / horizLen) * clampedCos * targetRadius;
        }
        this.goalTargetPos.y = clampedSin * targetRadius;
      } else {
        this.goalTargetPos.multiplyScalar(targetRadius / len);
      }
    }
  }

  private panByScreenDelta(dxPx: number, dyPx: number): void {
    const wpp = this.getWorldPerPx();
    this.panByTangent(-dxPx * wpp, dyPx * wpp);
  }

  private lookAround(dAz: number, dEl: number): void {
    this.setFollowEnabled(false);
    this.flyActive = false;

    const fixedCamPos = this.cameraWorldPos.clone();
    const basis = localBasisAtECEF(fixedCamPos);

    this.azimuthRad = this.targetAzimuthRad = this.azimuthRad + dAz;
    this.elevationRad = this.targetElevationRad = Math.max(MIN_EL, Math.min(TOP_DOWN_EL, this.elevationRad + dEl));

    const cosEl = Math.cos(this.elevationRad);
    const sinEl = Math.sin(this.elevationRad);
    const cosAz = Math.cos(this.azimuthRad);
    const sinAz = Math.sin(this.azimuthRad);

    const newOffsetDir = new THREE.Vector3()
      .addScaledVector(basis.east, cosEl * cosAz)
      .addScaledVector(basis.north, cosEl * sinAz)
      .addScaledVector(basis.up, sinEl)
      .normalize();

    this.goalTargetPos.copy(fixedCamPos).addScaledVector(newOffsetDir, -this.distanceM);
    this.targetWorldPos.copy(this.goalTargetPos);
  }

  private applyHeldKeys(dtReal: number): void {
    if (this.pressedKeys.size === 0) return;

    const precision = this.altHeld ? 0.25 : 1.0;
    const hasLeft = this.pressedKeys.has('ArrowLeft');
    const hasRight = this.pressedKeys.has('ArrowRight');
    const hasUp = this.pressedKeys.has('ArrowUp');
    const hasDown = this.pressedKeys.has('ArrowDown');
    const hasZoomIn =
      this.pressedKeys.has('Equal') ||
      this.pressedKeys.has('NumpadAdd') ||
      this.pressedKeys.has('PageUp');
    const hasZoomOut =
      this.pressedKeys.has('Minus') ||
      this.pressedKeys.has('NumpadSubtract') ||
      this.pressedKeys.has('PageDown');

    if (hasZoomIn || hasZoomOut) {
      this.flyActive = false;
      const dir = (hasZoomOut ? 1 : 0) - (hasZoomIn ? 1 : 0);
      if (dir !== 0) {
        if (this.mode === 'groundSky') {
          this.targetGroundFovDeg = Math.max(
            GROUND_MIN_FOV_DEG,
            Math.min(GROUND_MAX_FOV_DEG, this.targetGroundFovDeg * Math.exp(dir * 1.15 * precision * dtReal)),
          );
        } else {
          const zoomRate = 1.6 * precision;
          this.targetDistanceM = Math.max(
            MIN_DIST_M,
            Math.min(MAX_DIST_M, this.targetDistanceM * Math.exp(dir * zoomRate * dtReal)),
          );
        }
      }
    }

    const dxKey = (hasRight ? 1 : 0) - (hasLeft ? 1 : 0);
    const dyKey = (hasUp ? 1 : 0) - (hasDown ? 1 : 0);
    if (dxKey === 0 && dyKey === 0) return;

    if (this.mode === 'groundSky') {
      this.groundLookAnimActive = false;
      const degPerSec = this.groundFovDeg * 0.9 * precision;
      this.targetGroundAzDeg += dxKey * degPerSec * dtReal;
      this.targetGroundElDeg = Math.max(-6, Math.min(90, this.targetGroundElDeg + dyKey * degPerSec * dtReal));
      return;
    }

    this.flyActive = false;
    if (this.ctrlOrMetaHeld) {
      const lookSpeed = 1.15 * precision;
      this.lookAround(-dxKey * lookSpeed * dtReal, -dyKey * lookSpeed * dtReal);
    } else if (this.shiftHeld) {
      const rotSpeed = 1.35 * precision;
      const tiltSpeed = 1.05 * precision;
      // Shift+Left rotates clockwise (-az), Shift+Right counter-clockwise (+az)
      this.targetAzimuthRad += dxKey * rotSpeed * dtReal;
      // Shift+Up tilts toward top-down (+el), Shift+Down tilts toward horizon (-el)
      this.targetElevationRad = Math.max(
        MIN_EL,
        Math.min(TOP_DOWN_EL, this.targetElevationRad + dyKey * tiltSpeed * dtReal),
      );
    } else {
      const panPxSpeed = 520 * precision;
      const wpp = this.getWorldPerPx();
      this.panByTangent(dxKey * panPxSpeed * wpp * dtReal, dyKey * panPxSpeed * wpp * dtReal);
    }
  }

  private computeGroundCameraPose(): void {
    const latRad = this.groundLatDeg * DEG2RAD;
    const lonRad = this.groundLonDeg * DEG2RAD;
    ecefFromLatLonAlt(latRad, lonRad, 2, this.cameraWorldPos);

    const forward = localAzElToEcefDir(this.groundAzDeg, this.groundElDeg, latRad, lonRad);
    const camRight = localAzElToEcefDir(this.groundAzDeg + 90, 0, latRad, lonRad);
    const camUp = new THREE.Vector3().crossVectors(camRight, forward).normalize();

    this.camera.position.set(0, 0, 0);
    this.camera.up.copy(camUp);
    this.camera.lookAt(forward);
    this.targetWorldPos.copy(this.cameraWorldPos).addScaledVector(forward, 1000);
  }

  private computeCameraPose(): void {
    const { headingDir, camRight, basis } = this.getTangentAxes(this.targetWorldPos, this.azimuthRad);
    const cosEl = Math.cos(this.elevationRad);
    const sinEl = Math.sin(this.elevationRad);

    // Offset points from target toward camera (-headingDir at el=0, +up at el=+PI/2)
    const offsetDir = new THREE.Vector3()
      .addScaledVector(headingDir, -cosEl)
      .addScaledVector(basis.up, sinEl)
      .normalize();

    this.cameraWorldPos
      .copy(this.targetWorldPos)
      .addScaledVector(offsetDir, this.distanceM);

    // Prevent camera from clipping below Earth's surface (allow down to +3m sea level)
    const minRadius = R_EARTH + 3;
    if (this.cameraWorldPos.length() < minRadius) {
      this.cameraWorldPos.setLength(minRadius);
    }

    // Floating origin: camera sits at (0, 0, 0), looking along (target - camera)
    const lookVec = this.targetWorldPos.clone().sub(this.cameraWorldPos);
    const forward = lookVec.clone().normalize();
    // Singularity-free camera up vector across all elevations including exact top-down nadir
    const camUp = new THREE.Vector3().crossVectors(camRight, forward).normalize();

    this.camera.position.set(0, 0, 0);
    this.camera.up.copy(camUp);
    this.camera.lookAt(lookVec);
  }

  private bindEvents(): void {
    const el = this.domElement;

    el.addEventListener('contextmenu', (e) => e.preventDefault());

    el.addEventListener('pointerdown', (e) => {
      el.setPointerCapture(e.pointerId);
      this.activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

      if (this.activePointers.size === 1) {
        this.hadMultiTouchThisGesture = false;
        this.isDragging = true;
        this.dragMoved = false;
        this.flyActive = false;
        this.lastX = e.clientX;
        this.lastY = e.clientY;

        if (e.pointerType === 'touch') {
          const now = performance.now();
          if (
            now - this.lastTapMs < 300 &&
            Math.hypot(e.clientX - this.lastTapX, e.clientY - this.lastTapY) < 28
          ) {
            // Double-tap on touchscreen: smooth zoom in
            if (this.mode === 'groundSky') {
              this.targetGroundFovDeg = Math.max(GROUND_MIN_FOV_DEG, this.targetGroundFovDeg * 0.65);
            } else {
              this.targetDistanceM = Math.max(MIN_DIST_M, Math.min(MAX_DIST_M, this.targetDistanceM * 0.45));
            }
            this.lastTapMs = 0;
            this.dragMoved = true;
          }
          this.dragMode = 'pan';
        } else if (e.button === 2) {
          this.dragMode = 'zoom';
          const now = performance.now();
          if (now - this.lastRightDownMs < 320) {
            // Double right-click: smooth zoom out
            if (this.mode === 'groundSky') {
              this.targetGroundFovDeg = Math.min(GROUND_MAX_FOV_DEG, this.targetGroundFovDeg * 1.45);
            } else {
              this.targetDistanceM = Math.max(MIN_DIST_M, Math.min(MAX_DIST_M, this.targetDistanceM * 2.2));
            }
            this.lastRightDownMs = 0;
          } else {
            this.lastRightDownMs = now;
          }
        } else if (e.button === 1 || (e.button === 0 && e.shiftKey)) {
          this.dragMode = 'orbit';
        } else if (e.button === 0 && (e.ctrlKey || e.metaKey)) {
          this.dragMode = 'look';
        } else {
          this.dragMode = 'pan';
        }
      } else if (this.activePointers.size === 2) {
        this.hadMultiTouchThisGesture = true;
        this.isDragging = false;
        this.dragMoved = true;
        this.flyActive = false;
        const pts = [...this.activePointers.values()];
        const dx2 = pts[1].x - pts[0].x;
        const dy2 = pts[1].y - pts[0].y;
        this.lastPinchDist = Math.hypot(dx2, dy2);
        this.lastPinchAngle = Math.atan2(dy2, dx2);
        this.lastPinchMidX = 0.5 * (pts[0].x + pts[1].x);
        this.lastPinchMidY = 0.5 * (pts[0].y + pts[1].y);
        this.twoFingerStartMs = performance.now();
        this.twoFingerMovedPx = 0;
      }
    });

    el.addEventListener('pointermove', (e) => {
      if (!this.activePointers.has(e.pointerId)) return;
      this.activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

      if (this.activePointers.size === 2) {
        const pts = [...this.activePointers.values()];
        const dx2 = pts[1].x - pts[0].x;
        const dy2 = pts[1].y - pts[0].y;
        const dist = Math.hypot(dx2, dy2);
        const angle = Math.atan2(dy2, dx2);
        const midX = 0.5 * (pts[0].x + pts[1].x);
        const midY = 0.5 * (pts[0].y + pts[1].y);
        const dMidX = midX - this.lastPinchMidX;
        const dMidY = midY - this.lastPinchMidY;

        this.twoFingerMovedPx += Math.hypot(dMidX, dMidY) + Math.abs(dist - this.lastPinchDist);

        // 1. Pinch zoom
        if (this.lastPinchDist > 8 && dist > 8) {
          const factor = this.lastPinchDist / dist;
          if (this.mode === 'groundSky') {
            this.targetGroundFovDeg = Math.max(
              GROUND_MIN_FOV_DEG,
              Math.min(GROUND_MAX_FOV_DEG, this.targetGroundFovDeg * factor),
            );
          } else {
            this.targetDistanceM = Math.max(MIN_DIST_M, Math.min(MAX_DIST_M, this.targetDistanceM * factor));
          }
        }

        if (this.mode === 'groundSky') {
          this.groundLookAnimActive = false;
          const degPerPx = this.groundFovDeg / Math.max(300, this.domElement.clientHeight);
          this.targetGroundAzDeg -= dMidX * degPerPx;
          this.targetGroundElDeg = Math.max(-6, Math.min(90, this.targetGroundElDeg + dMidY * degPerPx));
        } else {
          // 2. Two-finger twist (rotate around target)
          const dAngle = Math.atan2(
            Math.sin(angle - this.lastPinchAngle),
            Math.cos(angle - this.lastPinchAngle),
          );
          this.targetAzimuthRad += dAngle;

          // 3. Two-finger vertical drag (tilt: drag up tilts toward horizon, drag down toward top-down)
          this.targetElevationRad = Math.max(
            MIN_EL,
            Math.min(TOP_DOWN_EL, this.targetElevationRad - dMidY * 0.0062),
          );
        }

        this.lastPinchDist = dist;
        this.lastPinchAngle = angle;
        this.lastPinchMidX = midX;
        this.lastPinchMidY = midY;
        return;
      }

      if (!this.isDragging) return;
      const dx = e.clientX - this.lastX;
      const dy = e.clientY - this.lastY;
      this.lastX = e.clientX;
      this.lastY = e.clientY;

      if (Math.hypot(dx, dy) > 2) {
        this.dragMoved = true;
      }

      if (this.mode === 'groundSky') {
        this.groundLookAnimActive = false;
        if (this.dragMode === 'zoom') {
          this.targetGroundFovDeg = Math.max(
            GROUND_MIN_FOV_DEG,
            Math.min(GROUND_MAX_FOV_DEG, this.targetGroundFovDeg * Math.exp(-dy * 0.0055)),
          );
        } else {
          // Panorama drag: scale by current FOV so telephoto zoom feels super precise
          const degPerPx = this.groundFovDeg / Math.max(300, this.domElement.clientHeight);
          this.targetGroundAzDeg -= dx * degPerPx;
          this.targetGroundElDeg = Math.max(-6, Math.min(90, this.targetGroundElDeg + dy * degPerPx));
        }
        return;
      }

      const rotSpeed = 0.0052;
      if (this.dragMode === 'pan') {
        this.panByScreenDelta(dx, dy);
      } else if (this.dragMode === 'orbit') {
        this.targetAzimuthRad -= dx * rotSpeed;
        // Drag up (dy < 0) tilts toward top-down (+el); drag down (dy > 0) tilts toward horizon (-el)
        this.targetElevationRad = Math.max(
          MIN_EL,
          Math.min(TOP_DOWN_EL, this.targetElevationRad - dy * rotSpeed),
        );
      } else if (this.dragMode === 'look') {
        this.lookAround(-dx * rotSpeed, dy * rotSpeed);
      } else if (this.dragMode === 'zoom') {
        // Right-drag vertical: down (dy > 0) zooms in, up (dy < 0) zooms out
        this.targetDistanceM = Math.max(
          MIN_DIST_M,
          Math.min(MAX_DIST_M, this.targetDistanceM * Math.exp(-dy * 0.0065)),
        );
      }
    });

    const endPointer = (e: PointerEvent) => {
      // Quick two-finger tap zooms out (Google Earth Mobile style)
      if (
        this.activePointers.size === 2 &&
        this.twoFingerStartMs > 0 &&
        performance.now() - this.twoFingerStartMs < 260 &&
        this.twoFingerMovedPx < 18
      ) {
        if (this.mode === 'groundSky') {
          this.targetGroundFovDeg = Math.min(GROUND_MAX_FOV_DEG, this.targetGroundFovDeg * 1.45);
        } else {
          this.targetDistanceM = Math.max(MIN_DIST_M, Math.min(MAX_DIST_M, this.targetDistanceM * 2.1));
        }
        this.twoFingerStartMs = 0;
      }

      this.activePointers.delete(e.pointerId);

      // Clean 2->1 finger handoff so lifting one finger never causes a jump or accidental click
      if (this.activePointers.size === 1) {
        const rem = this.activePointers.values().next().value;
        if (rem) {
          this.lastX = rem.x;
          this.lastY = rem.y;
        }
        this.isDragging = true;
        this.dragMode = 'pan';
        this.dragMoved = true;
      } else if (this.activePointers.size === 0) {
        if (e.pointerType === 'touch' && !this.dragMoved && !this.hadMultiTouchThisGesture) {
          this.lastTapMs = performance.now();
          this.lastTapX = e.clientX;
          this.lastTapY = e.clientY;
        }
        if (this.dragMode === 'zoom' && this.dragMoved) {
          this.lastRightDownMs = 0;
        }
        this.isDragging = false;
      }
    };

    el.addEventListener('pointerup', endPointer);
    el.addEventListener('pointercancel', endPointer);

    el.addEventListener('dblclick', (e) => {
      if (e.button !== 0) return;
      this.flyActive = false;
      if (this.mode === 'groundSky') {
        this.targetGroundFovDeg = Math.max(GROUND_MIN_FOV_DEG, this.targetGroundFovDeg * 0.65);
        return;
      }
      this.targetDistanceM = Math.max(MIN_DIST_M, Math.min(MAX_DIST_M, this.targetDistanceM * 0.45));
    });

    el.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        this.flyActive = false;
        const zoomFactor = Math.exp(e.deltaY * 0.0011);
        if (this.mode === 'groundSky') {
          this.targetGroundFovDeg = Math.max(
            GROUND_MIN_FOV_DEG,
            Math.min(GROUND_MAX_FOV_DEG, this.targetGroundFovDeg * zoomFactor),
          );
          return;
        }
        this.targetDistanceM = Math.max(MIN_DIST_M, Math.min(MAX_DIST_M, this.targetDistanceM * zoomFactor));
      },
      { passive: false },
    );

    // Google Earth Web keyboard controls
    window.addEventListener('keydown', (e) => {
      if (isEditableElement(document.activeElement)) return;

      this.altHeld = e.altKey;
      this.shiftHeld = e.shiftKey;
      this.ctrlOrMetaHeld = e.ctrlKey || e.metaKey;

      const code = e.code;
      const key = e.key.toLowerCase();

      // Continuous held keys
      if (
        code === 'ArrowUp' ||
        code === 'ArrowDown' ||
        code === 'ArrowLeft' ||
        code === 'ArrowRight' ||
        code === 'Equal' ||
        code === 'Minus' ||
        code === 'NumpadAdd' ||
        code === 'NumpadSubtract' ||
        code === 'PageUp' ||
        code === 'PageDown'
      ) {
        e.preventDefault();
        this.pressedKeys.add(code);
        return;
      }

      // Single-press orientation & motion shortcuts (ignore when Ctrl/Cmd held so browser shortcuts stay intact)
      if (e.ctrlKey || e.metaKey) return;

      if (key === 'n') {
        e.preventDefault();
        this.resetNorth();
      } else if (key === 'u') {
        e.preventDefault();
        this.resetTilt();
      } else if (key === 'r') {
        e.preventDefault();
        this.resetView();
      } else if (code === 'Space') {
        e.preventDefault();
        this.stopMotion();
      }
    });

    window.addEventListener('keyup', (e) => {
      this.altHeld = e.altKey;
      this.shiftHeld = e.shiftKey;
      this.ctrlOrMetaHeld = e.ctrlKey || e.metaKey;
      this.pressedKeys.delete(e.code);
    });

    window.addEventListener('blur', () => {
      this.pressedKeys.clear();
      this.altHeld = false;
      this.shiftHeld = false;
      this.ctrlOrMetaHeld = false;
    });
  }
}

export function createStationHubPreset(lonRad: number): CameraPreset {
  const pos = ecefEquatorial(R_RING, lonRad);
  return {
    targetWorldPos: pos,
    distanceM: 420,
    azimuthRad: -2.18, // Looking eastward & slightly downward across station + cutaway rotor + tether drop
    elevationRad: 0.34,
  };
}

export function createRotorCloseUpPreset(lonRad: number): CameraPreset {
  // Just east of the station hub framing the realistic 2.0 m Ø rotor, 4.8 m Ø bearings, & 6.0 m rails
  const pos = ecefEquatorial(R_RING, lonRad + 190 / R_RING);
  return {
    targetWorldPos: pos,
    distanceM: 56,
    azimuthRad: -1.18,
    elevationRad: 0.54,
  };
}

export function createOffshorePlatformPreset(lonRad: number): CameraPreset {
  const pos = ecefEquatorial(R_EARTH + 18, lonRad);
  return {
    targetWorldPos: pos,
    distanceM: 320,
    azimuthRad: -0.75,
    elevationRad: 0.26,
  };
}

export function createGlobalOverviewPreset(lonRad: number): CameraPreset {
  return createGlobalOverviewAtLon(lonRad);
}

export function createGlobalOverviewAtLon(lonRad: number): CameraPreset {
  // North-up overview centered over `lonRad` so left-drag spins the globe like Google Earth Web
  const target = ecefEquatorial(R_RING, lonRad);
  return {
    targetWorldPos: target,
    distanceM: 16_500_000,
    azimuthRad: NORTH_UP_AZ,
    elevationRad: 1.32,
  };
}
