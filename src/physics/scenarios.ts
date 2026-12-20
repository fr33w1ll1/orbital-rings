import * as THREE from 'three';
import {
  G0,
  LANDING_TRACK_NORTH_M,
  LANDING_TRACK_UP_M,
  LAUNCH_TRACK_NORTH_M,
  LAUNCH_TRACK_UP_M,
  MU_EARTH,
  OMEGA_EARTH,
  RING_ALTITUDE,
  ROTOR_SPEED_REL,
  R_EARTH,
  R_RING,
  TRANSIT_TUBE_NORTH_M,
  TRANSIT_TUBE_UP_M,
  V_CIRC_RING,
  V_ESC_RING,
  V_STATOR_INERTIAL,
  ecefEquatorial,
  latLonAltFromECEF,
  localBasisAtECEF,
  localBasisAtLon,
  wrapLongitudeRad,
} from './constants';
import { getAtmosphere } from './atmosphere';
import {
  computeEffectiveRingGravity,
  computeOrbitalElements,
  ecefToEci,
  eciToEcef,
  sampleKeplerianTrajectoryECEF,
  stepKeplerianRK4,
} from './ringPhysics';
import { StationDef } from './stations';

export type ScenarioType = 'climber' | 'transit' | 'launch' | 'catch';

export type LaunchMode = 'leo' | 'escape';

export interface VehiclePose {
  worldPos: THREE.Vector3;
  forwardDir: THREE.Vector3;
  upDir: THREE.Vector3;
}

export interface CatchSledState {
  spacecraft: VehiclePose;
  sled: VehiclePose;
  locked: boolean;
  speedMatched: boolean;
  closingSpeedMS: number;
  separationM: number;
  verticalClearanceM: number;
  sledSpeedMS: number;
  regenPowerW: number;
  regeneratedEnergyJ: number;
}

export interface TelemetrySnapshot {
  sourceLabel: string;
  scenarioType: ScenarioType | null;
  phaseLabel: string;
  completed: boolean;
  elapsedS: number;
  progress01: number; // 0..1

  speedMS: number;
  speedKMH: number;
  speedKMS: number;
  accelMS2: number;
  accelG: number;

  altitudeM: number;
  altitudeKM: number;

  localGravityMS2: number;
  localGravityG: number;
  perceivedAccelMS2: number;
  perceivedG: number;
  centrifugalMS2: number;

  densityKgM3: number;
  pressurePa: number;
  dynamicPressurePa: number;

  rotorSpeedKMS: number;
  statorSpeedMS: number;

  // Scenario extras
  regeneratedEnergyJ?: number;
  regenPowerW?: number;
  closingSpeedMS?: number;
  separationM?: number;
  verticalClearanceM?: number;
  sledSpeedMS?: number;
  orbitalRegime?: string;
  apoapsisKm?: number | null;
  periapsisKm?: number;
  eccentricity?: number;
  remainingDistanceKM?: number;
}

export interface ScenarioRenderState {
  activeType: ScenarioType | null;
  climberPose: VehiclePose | null;
  climberDragIntensity: number;
  transitPose: VehiclePose | null;
  launchPose: VehiclePose | null;
  launchReleased: boolean;
  launchTrajectoryECEF: THREE.Vector3[] | null;
  launchCradlePose: VehiclePose | null;
  catchState: CatchSledState | null;
  catchApproachTrajectoryECEF: THREE.Vector3[] | null;
  primaryVehiclePos: THREE.Vector3 | null;
}

// -----------------------------------------------------------------------------
// Scenario 1: Ground-to-Ring Elevator (Climber)
// -----------------------------------------------------------------------------
interface ClimberRun {
  type: 'climber';
  station: StationDef;
  h: number; // m
  v: number; // m/s upward
  a: number; // m/s^2 upward
  elapsedS: number;
  completed: boolean;
  phaseLabel: string;
}

const CLIMBER_LOWER_CAP_MS = 83.33; // ~300 km/h below 20 km
const CLIMBER_CRUISE_MAX_MS = 700; // 2,520 km/h in near-vacuum
const CLIMBER_MAX_DECEL_MS2 = 1.15 * G0; // <= 1.2 g
const CLIMBER_MAX_ACCEL_MS2 = 0.85 * G0;
const CLIMBER_MAX_Q_PA = 4_250; // Dynamic pressure ceiling (Pa)

// -----------------------------------------------------------------------------
// Scenario 2: Ring Maglev Transit (Earth-to-Earth)
// -----------------------------------------------------------------------------
interface TransitRun {
  type: 'transit';
  from: StationDef;
  to: StationDef;
  direction: 1 | -1; // +1 eastbound, -1 westbound
  totalArcM: number;
  distanceM: number;
  cruiseSpeedMS: number;
  accelMagMS2: number;
  v: number;
  a: number;
  elapsedS: number;
  completed: boolean;
  phaseLabel: string;
}

// -----------------------------------------------------------------------------
// Scenario 3: Maglev Orbital / Escape Launch
// -----------------------------------------------------------------------------
interface LaunchRun {
  type: 'launch';
  station: StationDef;
  mode: LaunchMode;
  targetInertialMS: number;
  targetRelMS: number;
  trackAccelMS2: number; // exactly 2 g
  lonOffsetRad: number;
  vRel: number;
  aRel: number;
  released: boolean;
  cradleVRel: number;
  cradleLonOffsetRad: number;
  posECI: THREE.Vector3;
  velECI: THREE.Vector3;
  releaseGmstRad: number;
  trajectoryCache: THREE.Vector3[];
  trajTimerS: number;
  elapsedS: number;
  completed: boolean;
  phaseLabel: string;
}

// -----------------------------------------------------------------------------
// Scenario 4: Orbital Catch-Sled Landing
// -----------------------------------------------------------------------------
interface CatchRun {
  type: 'catch';
  station: StationDef;
  scMassKg: number;
  regenEfficiency: number;
  scArcM: number; // relative to target station (0 = Hub center, positive = east)
  scVRel: number;
  sledStartArcM: number; // eastern landing gate right outside Hub concourse
  sledArcM: number;
  sledVRel: number;
  sledAccelMS2: number;
  speedMatched: boolean;
  locked: boolean;
  aSyncMS2: number;
  decelMS2: number;
  regeneratedEnergyJ: number;
  regenPowerW: number;
  elapsedS: number;
  completed: boolean;
  phaseLabel: string;
  initialSpeedRel: number;
  tPreS: number;
  tSyncS: number;
  tSyncEndS: number;
  tTouchdownS: number;
  tLockS: number;
  tBrakeS: number;
  tEndS: number;
  dSyncM: number;
  syncArcM: number;
  lockArcM: number;
  scStartArcM: number;
}

type ActiveRun = ClimberRun | TransitRun | LaunchRun | CatchRun | null;

export class ScenarioManager {
  private run: ActiveRun = null;
  private catchFollowTarget: 'spacecraft' | 'sled' = 'spacecraft';

  setCatchFollowTarget(target: 'spacecraft' | 'sled'): void {
    this.catchFollowTarget = target;
  }

  getCatchFollowTarget(): 'spacecraft' | 'sled' {
    return this.catchFollowTarget;
  }

  getActiveType(): ScenarioType | null {
    return this.run?.type ?? null;
  }

  isActive(): boolean {
    return this.run !== null;
  }

  stop(): void {
    this.run = null;
  }

  startClimber(station: StationDef): void {
    this.run = {
      type: 'climber',
      station,
      h: 0,
      v: 0,
      a: 0,
      elapsedS: 0,
      completed: false,
      phaseLabel: 'Departing Ocean Platform',
    };
  }

  startTransit(from: StationDef, to: StationDef, cruiseSpeedMS = 6_000): void {
    let deltaLon = wrapLongitudeRad(to.lonRad - from.lonRad);
    if (Math.abs(deltaLon) < 1e-4) {
      // Full loop if user picks the same departure & destination
      deltaLon = 2 * Math.PI;
    }
    const direction: 1 | -1 = deltaLon >= 0 ? 1 : -1;
    const totalArcM = Math.abs(deltaLon) * R_RING;
    const clampedCruise = Math.max(5_000, Math.min(7_000, cruiseSpeedMS));

    this.run = {
      type: 'transit',
      from,
      to,
      direction,
      totalArcM,
      distanceM: 0,
      cruiseSpeedMS: clampedCruise,
      accelMagMS2: 1.0 * G0,
      v: 0,
      a: 0,
      elapsedS: 0,
      completed: false,
      phaseLabel: `Accelerating (${direction > 0 ? 'Eastbound' : 'Westbound'})`,
    };
  }

  startLaunch(station: StationDef, mode: LaunchMode): void {
    // For LEO release at 150 km, give a tiny surplus over circular (7,950 m/s)
    // so periapsis stays cleanly above 150 km and apoapsis rises to ~620 km.
    // For Escape, use exact 11,200 m/s inertial velocity (above 11,057 m/s escape).
    const targetInertialMS = mode === 'leo' ? 7_950 : 11_200;
    const targetRelMS = targetInertialMS - V_STATOR_INERTIAL;

    this.run = {
      type: 'launch',
      station,
      mode,
      targetInertialMS,
      targetRelMS,
      trackAccelMS2: 2.0 * G0, // exact 2 g
      lonOffsetRad: 0,
      vRel: 0,
      aRel: 2.0 * G0,
      released: false,
      cradleVRel: 0,
      cradleLonOffsetRad: 0,
      posECI: new THREE.Vector3(),
      velECI: new THREE.Vector3(),
      releaseGmstRad: 0,
      trajectoryCache: [],
      trajTimerS: 0,
      elapsedS: 0,
      completed: false,
      phaseLabel: mode === 'leo' ? 'Maglev Track Boost (2.0 g → LEO)' : 'Maglev Track Boost (2.0 g → Escape)',
    };
  }

  startCatchLanding(station: StationDef): void {
    this.catchFollowTarget = 'spacecraft';
    const v0 = V_CIRC_RING - V_STATOR_INERTIAL; // ~7,343.3 m/s relative to stator
    const aSyncMS2 = 2.0 * G0; // 19.6133 m/s² (+2.0 g Hub departure sprint)
    const decelMS2 = 2.0 * G0; // 19.6133 m/s² (−2.0 g regenerative braking)

    // Phase 1: Hub pre-dispatch hold (Catch-Sled sits visibly parked at the Hub's eastern landing gate)
    // Hub concourseCap ends at x = +24 m; 32 m sled centered at +44 m clears it cleanly (x = +28..+60 m).
    const sledStartArcM = 44;
    const tPreS = 4.0;

    // Phase 2: Hub launch & speed-match sprint (accelerating east from sledStartArcM to match v0)
    const tSyncS = v0 / aSyncMS2; // ~374.40 s
    const dSyncM = 0.5 * aSyncMS2 * tSyncS * tSyncS; // ~1,374.67 km
    const tSyncEndS = tPreS + tSyncS;
    const syncArcM = sledStartArcM + dSyncM;

    // Incoming OTV arrives at syncArcM at exact t = tSyncEndS with 0.000 m horizontal separation & 0.000 m/s Δv
    const scStartArcM = syncArcM - v0 * tSyncEndS;

    // Phase 3: Speed-matched formation (0 m/s Δv) while OTV descends smoothly 22 m -> 0 m into the clamps
    const tTouchdownS = 16.0;
    const tLockS = tSyncEndS + tTouchdownS;
    const lockArcM = syncArcM + v0 * tTouchdownS;

    // Phase 4: Locked regenerative braking (−2.0 g) to complete stop
    const tBrakeS = v0 / decelMS2; // ~374.40 s
    const tEndS = tLockS + tBrakeS;

    this.run = {
      type: 'catch',
      station,
      scMassKg: 25_000, // 25 metric tons
      regenEfficiency: 0.85,
      scArcM: scStartArcM,
      scVRel: v0,
      sledStartArcM,
      sledArcM: sledStartArcM,
      sledVRel: 0,
      sledAccelMS2: 0,
      speedMatched: false,
      locked: false,
      aSyncMS2,
      decelMS2,
      regeneratedEnergyJ: 0,
      regenPowerW: 0,
      elapsedS: 0,
      completed: false,
      phaseLabel: `Sled Ready at ${station.name} Hub — OTV Approaching`,
      initialSpeedRel: v0,
      tPreS,
      tSyncS,
      tSyncEndS,
      tTouchdownS,
      tLockS,
      tBrakeS,
      tEndS,
      dSyncM,
      syncArcM,
      lockArcM,
      scStartArcM,
    };
  }

  step(dtSim: number, gmstRad: number): void {
    if (!this.run || dtSim <= 0) return;

    // Sub-step large warped deltas for numerical stability (balanced for up to 1000× warp)
    const maxStep = dtSim > 5 ? 0.5 : 0.2;
    const subSteps = Math.max(1, Math.ceil(dtSim / maxStep));
    const dt = dtSim / subSteps;

    for (let i = 0; i < subSteps; i++) {
      switch (this.run.type) {
        case 'climber':
          this.stepClimber(this.run, dt);
          break;
        case 'transit':
          this.stepTransit(this.run, dt);
          break;
        case 'launch':
          this.stepLaunch(this.run, dt, gmstRad);
          break;
        case 'catch':
          this.stepCatch(this.run, dt);
          break;
      }
    }
  }

  private stepClimber(r: ClimberRun, dt: number): void {
    if (r.completed) return;
    r.elapsedS += dt;

    const remaining = Math.max(0, RING_ALTITUDE - r.h);
    const atm = getAtmosphere(r.h);

    // Aerodynamic speed ceiling:
    // - Strictly <= 83.33 m/s (300 km/h) below 20 km
    // - Above 20 km, smoothly capped by max dynamic pressure q_max and cruise ceiling 700 m/s
    let vAeroLimit: number;
    if (r.h < 20_000) {
      vAeroLimit = CLIMBER_LOWER_CAP_MS;
    } else {
      const vQ = atm.densityKgM3 > 1e-12 ? Math.sqrt((2 * CLIMBER_MAX_Q_PA) / atm.densityKgM3) : CLIMBER_CRUISE_MAX_MS;
      const blend = Math.min(1, (r.h - 20_000) / 8_000);
      vAeroLimit = Math.min(
        CLIMBER_CRUISE_MAX_MS,
        CLIMBER_LOWER_CAP_MS + blend * (vQ - CLIMBER_LOWER_CAP_MS),
      );
      vAeroLimit = Math.max(CLIMBER_LOWER_CAP_MS, vAeroLimit);
    }

    // Braking envelope at max 1.15 g (<= 1.2 g requirement)
    const vBrake = Math.sqrt(Math.max(0, 2 * CLIMBER_MAX_DECEL_MS2 * remaining));
    const vTarget = Math.min(vAeroLimit, vBrake);

    if (remaining < 2 && r.v < 1.5) {
      r.h = RING_ALTITUDE;
      r.v = 0;
      r.a = 0;
      r.completed = true;
      r.phaseLabel = 'Docked at Ring Station';
      return;
    }

    const diff = vTarget - r.v;
    let accel: number;
    if (diff >= 0) {
      accel = Math.min(CLIMBER_MAX_ACCEL_MS2, diff / Math.max(dt, 0.25));
    } else {
      accel = Math.max(-CLIMBER_MAX_DECEL_MS2, diff / Math.max(dt, 0.25));
    }

    r.a = accel;
    r.v = Math.max(0, r.v + accel * dt);
    r.h = Math.min(RING_ALTITUDE, r.h + r.v * dt);

    if (r.h >= RING_ALTITUDE - 0.5) {
      r.h = RING_ALTITUDE;
      r.v = 0;
      r.a = 0;
      r.completed = true;
      r.phaseLabel = 'Docked at Ring Station';
    } else if (vBrake <= vAeroLimit && r.v > 5) {
      r.phaseLabel = 'Decelerating for Ring Docking';
    } else if (r.h < 20_000) {
      r.phaseLabel = 'Dense Atmosphere Limit (≤ 300 km/h)';
    } else if (r.v < CLIMBER_CRUISE_MAX_MS - 15) {
      r.phaseLabel = 'Thin-Air Acceleration';
    } else {
      r.phaseLabel = 'Near-Vacuum High-Speed Cruise';
    }
  }

  private stepTransit(r: TransitRun, dt: number): void {
    if (r.completed) return;
    r.elapsedS += dt;

    const remaining = Math.max(0, r.totalArcM - r.distanceM);
    const vBrake = Math.sqrt(Math.max(0, 2 * r.accelMagMS2 * remaining));
    const vTarget = Math.min(r.cruiseSpeedMS, vBrake);

    if (remaining < 15 && r.v < 4) {
      r.distanceM = r.totalArcM;
      r.v = 0;
      r.a = 0;
      r.completed = true;
      r.phaseLabel = `Arrived at ${r.to.name}`;
      return;
    }

    const diff = vTarget - r.v;
    const accel = diff >= 0
      ? Math.min(r.accelMagMS2, diff / Math.max(dt, 0.1))
      : Math.max(-r.accelMagMS2, diff / Math.max(dt, 0.1));

    r.a = accel;
    r.v = Math.max(0, r.v + accel * dt);
    r.distanceM = Math.min(r.totalArcM, r.distanceM + r.v * dt);

    if (r.distanceM >= r.totalArcM - 1) {
      r.distanceM = r.totalArcM;
      r.v = 0;
      r.a = 0;
      r.completed = true;
      r.phaseLabel = `Arrived at ${r.to.name}`;
    } else if (vBrake <= r.cruiseSpeedMS && r.a < -0.5) {
      r.phaseLabel = `Braking into ${r.to.name}`;
    } else if (r.v >= r.cruiseSpeedMS - 15) {
      r.phaseLabel = `Hypersonic Vacuum Cruise (${r.direction > 0 ? 'E' : 'W'})`;
    } else {
      r.phaseLabel = `Maglev Acceleration (${r.direction > 0 ? 'Eastbound' : 'Westbound'})`;
    }
  }

  private stepLaunch(r: LaunchRun, dt: number, gmstRad: number): void {
    r.elapsedS += dt;

    if (!r.released) {
      r.aRel = r.trackAccelMS2;
      r.vRel += r.aRel * dt;
      r.lonOffsetRad += (r.vRel * dt) / R_RING;

      r.cradleVRel = r.vRel;
      r.cradleLonOffsetRad = r.lonOffsetRad;

      if (r.vRel >= r.targetRelMS) {
        r.vRel = r.targetRelMS;
        r.released = true;
        r.aRel = 0;

        const lonRad = wrapLongitudeRad(r.station.lonRad + r.lonOffsetRad);
        const basis = localBasisAtLon(lonRad);
        const posECEF = ecefEquatorial(R_RING + LAUNCH_TRACK_UP_M + 3.8, lonRad)
          .addScaledVector(basis.north, LAUNCH_TRACK_NORTH_M);

        // Give slight outward radial kick for LEO clarity (0.4 deg) so separation from ring is visible
        const vInertial = r.vRel + V_STATOR_INERTIAL;
        const flightPathRad = r.mode === 'leo' ? 0.008 : 0.025;
        const velInertialECEF = basis.east
          .clone()
          .multiplyScalar(vInertial * Math.cos(flightPathRad))
          .addScaledVector(basis.up, vInertial * Math.sin(flightPathRad));

        r.posECI = ecefToEci(posECEF, gmstRad);
        r.velECI = ecefToEci(velInertialECEF, gmstRad);
        r.releaseGmstRad = gmstRad;
        const sampleDuration = r.mode === 'leo' ? 5_600 : 2_400;
        r.trajectoryCache = sampleKeplerianTrajectoryECEF(r.posECI, r.velECI, gmstRad, sampleDuration, 140);
        r.phaseLabel = r.mode === 'leo'
          ? 'Free-Flight Keplerian Orbit (LEO)'
          : 'Hyperbolic Earth Escape Trajectory';
      }
    } else {
      stepKeplerianRK4(r.posECI, r.velECI, dt);
      // Cradle smoothly decelerates on launch track at 2 g
      if (r.cradleVRel > 0) {
        r.cradleVRel = Math.max(0, r.cradleVRel - 2.0 * G0 * dt);
        r.cradleLonOffsetRad += (r.cradleVRel * dt) / R_RING;
      }

      // Periodically refresh predicted path
      r.trajTimerS += dt;
      if (r.trajTimerS >= 5) {
        r.trajTimerS = 0;
        const sampleDuration = r.mode === 'leo' ? 5_600 : 2_400;
        r.trajectoryCache = sampleKeplerianTrajectoryECEF(r.posECI, r.velECI, gmstRad, sampleDuration, 140);
      }

      // Keep running indefinitely in orbit until user stops or chooses another scenario
      void MU_EARTH;
    }
  }

  private evalCatchOffsets(r: CatchRun, t: number): { deltaUpM: number; deltaSouthM: number } {
    if (t < r.tSyncEndS) {
      const u = Math.max(0, Math.min(1, (r.tSyncEndS - t) / Math.max(1e-6, r.tSyncEndS)));
      return {
        deltaUpM: 22 + 27_978 * u * u,
        deltaSouthM: 4_000 * u * u,
      };
    }
    if (t < r.tLockS) {
      const s = Math.max(0, Math.min(1, (t - r.tSyncEndS) / Math.max(1e-6, r.tTouchdownS)));
      const smooth = s * s * (3 - 2 * s);
      return {
        deltaUpM: 22 * (1 - smooth),
        deltaSouthM: 0,
      };
    }
    return { deltaUpM: 0, deltaSouthM: 0 };
  }

  private evalCatchScArcAtTime(r: CatchRun, t: number): number {
    if (t < r.tLockS) {
      return r.scStartArcM + r.initialSpeedRel * t;
    }
    const tb = Math.min(r.tBrakeS, t - r.tLockS);
    return r.lockArcM + r.initialSpeedRel * tb - 0.5 * r.decelMS2 * tb * tb;
  }

  private evalCatchPosAtTime(r: CatchRun, t: number, out = new THREE.Vector3()): THREE.Vector3 {
    const arcM = this.evalCatchScArcAtTime(r, t);
    const { deltaUpM, deltaSouthM } = this.evalCatchOffsets(r, t);
    const lon = wrapLongitudeRad(r.station.lonRad + arcM / R_RING);
    const b = localBasisAtLon(lon);
    return ecefEquatorial(R_RING + LANDING_TRACK_UP_M + 3.8 + deltaUpM, lon, out)
      .addScaledVector(b.north, LANDING_TRACK_NORTH_M - deltaSouthM);
  }

  private stepCatch(r: CatchRun, dt: number): void {
    if (r.completed) return;
    r.elapsedS = Math.min(r.tEndS, r.elapsedS + dt);
    const t = r.elapsedS;
    const v0 = r.initialSpeedRel;

    if (t < r.tPreS) {
      // Phase 1: Hub pre-dispatch hold
      r.sledArcM = r.sledStartArcM;
      r.sledVRel = 0;
      r.sledAccelMS2 = 0;
      r.scArcM = r.scStartArcM + v0 * t;
      r.scVRel = v0;
      r.speedMatched = false;
      r.locked = false;
      r.regenPowerW = 0;
      r.regeneratedEnergyJ = 0;
      r.phaseLabel = `Sled Ready at ${r.station.name} Hub — OTV Approaching`;
    } else if (t < r.tSyncEndS) {
      // Phase 2: Catch-Sled launches eastward out of the Hub and sprints at +2.0 g to match v0
      const tau = t - r.tPreS;
      r.sledArcM = r.sledStartArcM + 0.5 * r.aSyncMS2 * tau * tau;
      r.sledVRel = r.aSyncMS2 * tau;
      r.sledAccelMS2 = r.aSyncMS2;
      r.scArcM = r.scStartArcM + v0 * t;
      r.scVRel = v0;
      r.speedMatched = false;
      r.locked = false;
      r.regenPowerW = 0;
      r.regeneratedEnergyJ = 0;
      r.phaseLabel = `Catch-Sled Departed ${r.station.name} Hub (+2.0 g Sync)`;
    } else if (t < r.tLockS) {
      // Phase 3: Speed-matched formation (0.0 m/s Δv) while OTV settles smoothly 22 m -> 0 m
      const arc = r.syncArcM + v0 * (t - r.tSyncEndS);
      r.sledArcM = arc;
      r.sledVRel = v0;
      r.sledAccelMS2 = 0;
      r.scArcM = arc;
      r.scVRel = v0;
      r.speedMatched = true;
      r.locked = false;
      r.regenPowerW = 0;
      r.regeneratedEnergyJ = 0;
      r.phaseLabel = 'Speed-Matched (0 m/s Δv) — Final Touchdown';
    } else {
      // Phase 4: Locked regenerative braking (−2.0 g) to complete stop
      const tb = Math.min(r.tBrakeS, t - r.tLockS);
      const v = Math.max(0, v0 - r.decelMS2 * tb);
      const arc = r.lockArcM + v0 * tb - 0.5 * r.decelMS2 * tb * tb;
      const braking = tb < r.tBrakeS;

      r.sledArcM = arc;
      r.sledVRel = v;
      r.sledAccelMS2 = braking ? -r.decelMS2 : 0;
      r.scArcM = arc;
      r.scVRel = v;
      r.speedMatched = true;
      r.locked = true;
      r.regeneratedEnergyJ = 0.5 * r.scMassKg * (v0 * v0 - v * v) * r.regenEfficiency;
      r.regenPowerW = braking ? r.scMassKg * v * r.decelMS2 * r.regenEfficiency : 0;

      if (!braking) {
        r.completed = true;
        r.phaseLabel = 'Stopped on Landing Track (Regen Complete)';
      } else {
        r.phaseLabel = 'Locked! Regenerative Braking (−2.0 g)';
      }
    }
  }

  getRenderState(gmstRad: number): ScenarioRenderState {
    const empty: ScenarioRenderState = {
      activeType: null,
      climberPose: null,
      climberDragIntensity: 0,
      transitPose: null,
      launchPose: null,
      launchReleased: false,
      launchTrajectoryECEF: null,
      launchCradlePose: null,
      catchState: null,
      catchApproachTrajectoryECEF: null,
      primaryVehiclePos: null,
    };

    if (!this.run) return empty;

    switch (this.run.type) {
      case 'climber': {
        const r = this.run;
        const basis = localBasisAtLon(r.station.lonRad);
        // Offset climber 3.6 m south of the tether centerline so its drive bogies & central carriage
        // wrap dead-center around the rail & ±3.8 m twin cables (local +Z = North = +3.6 m)
        const pos = ecefEquatorial(R_EARTH + r.h, r.station.lonRad)
          .addScaledVector(basis.north, -3.6);
        const atm = getAtmosphere(r.h);
        const q = 0.5 * atm.densityKgM3 * r.v * r.v;
        const dragIntensity = Math.min(1, q / CLIMBER_MAX_Q_PA);
        return {
          ...empty,
          activeType: 'climber',
          climberPose: {
            worldPos: pos,
            forwardDir: basis.up.clone(),
            upDir: basis.east.clone(),
          },
          climberDragIntensity: dragIntensity,
          primaryVehiclePos: pos.clone(),
        };
      }

      case 'transit': {
        const r = this.run;
        const lon = wrapLongitudeRad(r.from.lonRad + (r.direction * r.distanceM) / R_RING);
        const basis = localBasisAtLon(lon);
        const tubeSide = r.direction > 0 ? TRANSIT_TUBE_NORTH_M : -TRANSIT_TUBE_NORTH_M;
        const pos = ecefEquatorial(R_RING + TRANSIT_TUBE_UP_M, lon)
          .addScaledVector(basis.north, tubeSide);
        const forwardDir = basis.east.clone().multiplyScalar(r.direction);
        return {
          ...empty,
          activeType: 'transit',
          transitPose: { worldPos: pos, forwardDir, upDir: basis.up.clone() },
          primaryVehiclePos: pos.clone(),
        };
      }

      case 'launch': {
        const r = this.run;
        let pose: VehiclePose;
        if (!r.released) {
          const lon = wrapLongitudeRad(r.station.lonRad + r.lonOffsetRad);
          const basis = localBasisAtLon(lon);
          const pos = ecefEquatorial(R_RING + LAUNCH_TRACK_UP_M + 3.8, lon)
            .addScaledVector(basis.north, LAUNCH_TRACK_NORTH_M);
          pose = { worldPos: pos, forwardDir: basis.east.clone(), upDir: basis.up.clone() };
        } else {
          const posECEF = eciToEcef(r.posECI, gmstRad);
          const velECEF = eciToEcef(r.velECI, gmstRad);
          const upDir = posECEF.clone().normalize();
          pose = {
            worldPos: posECEF,
            forwardDir: velECEF.clone().normalize(),
            upDir,
          };
        }

        const cLon = wrapLongitudeRad(r.station.lonRad + r.cradleLonOffsetRad);
        const cBasis = localBasisAtLon(cLon);
        // Rail top surface sits at LAUNCH_TRACK_UP_M - 0.075; sled shoe bottom is at local y = -0.79
        const cradlePos = ecefEquatorial(R_RING + LAUNCH_TRACK_UP_M + 0.72, cLon)
          .addScaledVector(cBasis.north, LAUNCH_TRACK_NORTH_M);
        const cradlePose: VehiclePose = {
          worldPos: cradlePos,
          forwardDir: cBasis.east.clone(),
          upDir: cBasis.up.clone(),
        };

        return {
          ...empty,
          activeType: 'launch',
          launchPose: pose,
          launchReleased: r.released,
          launchTrajectoryECEF: r.released ? r.trajectoryCache : null,
          launchCradlePose: r.cradleVRel > 0.5 || !r.released ? cradlePose : null,
          primaryVehiclePos: pose.worldPos.clone(),
        };
      }

      case 'catch': {
        const r = this.run;
        const t = r.elapsedS;
        const scPos = this.evalCatchPosAtTime(r, t);
        const scLon = wrapLongitudeRad(r.station.lonRad + r.scArcM / R_RING);
        const scBasis = localBasisAtLon(scLon);
        const { deltaUpM } = this.evalCatchOffsets(r, t);

        // True tangent pitch direction during outer-orbit descent; level & parallel during speed-matched touchdown
        let scForward = scBasis.east.clone();
        if (t < r.tSyncEndS) {
          const dtLook = Math.min(0.25, Math.max(0.05, r.tSyncEndS - t));
          const aheadPos = this.evalCatchPosAtTime(r, t + dtLook);
          const delta = aheadPos.sub(scPos);
          if (delta.lengthSq() > 1e-4) scForward.copy(delta).normalize();
        }

        const slLon = wrapLongitudeRad(r.station.lonRad + r.sledArcM / R_RING);
        const slBasis = localBasisAtLon(slLon);
        // Rail top surface sits at LANDING_TRACK_UP_M - 0.075; sled shoe bottom is at local y = -0.79
        const slPos = ecefEquatorial(R_RING + LANDING_TRACK_UP_M + 0.72, slLon)
          .addScaledVector(slBasis.north, LANDING_TRACK_NORTH_M);

        // Sample amber approach guide curve from current time through touchdown (tLockS)
        let approachCurve: THREE.Vector3[] | null = null;
        if (t < r.tLockS) {
          approachCurve = [];
          const steps = 64;
          for (let i = 0; i <= steps; i++) {
            const frac = i / steps;
            const sampleT = t + frac * (r.tLockS - t);
            approachCurve.push(this.evalCatchPosAtTime(r, sampleT));
          }
        }

        const closingSpeedMS = Math.abs(r.scVRel - r.sledVRel);
        const separationM = Math.abs(r.scArcM - r.sledArcM);
        const primaryPos = this.catchFollowTarget === 'sled' ? slPos.clone() : scPos.clone();

        return {
          ...empty,
          activeType: 'catch',
          catchState: {
            spacecraft: { worldPos: scPos, forwardDir: scForward, upDir: scBasis.up.clone() },
            sled: { worldPos: slPos, forwardDir: slBasis.east.clone(), upDir: slBasis.up.clone() },
            locked: r.locked,
            speedMatched: r.speedMatched,
            closingSpeedMS,
            separationM,
            verticalClearanceM: deltaUpM,
            sledSpeedMS: r.sledVRel,
            regenPowerW: r.regenPowerW,
            regeneratedEnergyJ: r.regeneratedEnergyJ,
          },
          catchApproachTrajectoryECEF: approachCurve,
          primaryVehiclePos: primaryPos,
        };
      }
    }
  }

  getTelemetry(activeStation: StationDef | undefined, gmstRad: number): TelemetrySnapshot {
    // Idle telemetry: report Ring Station + Rotor stats
    if (!this.run) {
      const grav = computeEffectiveRingGravity(R_RING, 0, 0, 0);
      const atm = getAtmosphere(RING_ALTITUDE);
      return {
        sourceLabel: activeStation ? `${activeStation.name} Ring Station` : 'Orbital Ring Stator',
        scenarioType: null,
        phaseLabel: 'Idle — Inner Rotor Active (8.50 km/s)',
        completed: false,
        elapsedS: 0,
        progress01: 0,
        speedMS: ROTOR_SPEED_REL,
        speedKMH: ROTOR_SPEED_REL * 3.6,
        speedKMS: ROTOR_SPEED_REL / 1000,
        accelMS2: 0,
        accelG: 0,
        altitudeM: RING_ALTITUDE,
        altitudeKM: RING_ALTITUDE / 1000,
        localGravityMS2: grav.localGravityMS2,
        localGravityG: grav.localGravityG,
        perceivedAccelMS2: grav.perceivedMagMS2,
        perceivedG: grav.perceivedG,
        centrifugalMS2: grav.centrifugalMS2,
        densityKgM3: atm.densityKgM3,
        pressurePa: atm.pressurePa,
        dynamicPressurePa: 0,
        rotorSpeedKMS: ROTOR_SPEED_REL / 1000,
        statorSpeedMS: V_STATOR_INERTIAL,
      };
    }

    switch (this.run.type) {
      case 'climber': {
        const r = this.run;
        const radiusM = R_EARTH + r.h;
        const atm = getAtmosphere(r.h);
        const grav = computeEffectiveRingGravity(radiusM, 0, r.a, 0);
        const q = 0.5 * atm.densityKgM3 * r.v * r.v;
        return {
          sourceLabel: `Tether Climber — ${r.station.name}`,
          scenarioType: 'climber',
          phaseLabel: r.phaseLabel,
          completed: r.completed,
          elapsedS: r.elapsedS,
          progress01: r.h / RING_ALTITUDE,
          speedMS: r.v,
          speedKMH: r.v * 3.6,
          speedKMS: r.v / 1000,
          accelMS2: r.a,
          accelG: r.a / G0,
          altitudeM: r.h,
          altitudeKM: r.h / 1000,
          localGravityMS2: grav.localGravityMS2,
          localGravityG: grav.localGravityG,
          perceivedAccelMS2: grav.perceivedMagMS2,
          perceivedG: grav.perceivedG,
          centrifugalMS2: grav.centrifugalMS2,
          densityKgM3: atm.densityKgM3,
          pressurePa: atm.pressurePa,
          dynamicPressurePa: q,
          rotorSpeedKMS: ROTOR_SPEED_REL / 1000,
          statorSpeedMS: V_STATOR_INERTIAL,
          remainingDistanceKM: (RING_ALTITUDE - r.h) / 1000,
        };
      }

      case 'transit': {
        const r = this.run;
        const vEast = r.v * r.direction;
        const grav = computeEffectiveRingGravity(R_RING, vEast, 0, r.a);
        const atm = getAtmosphere(RING_ALTITUDE);
        return {
          sourceLabel: `Maglev Transit: ${r.from.name} → ${r.to.name}`,
          scenarioType: 'transit',
          phaseLabel: r.phaseLabel,
          completed: r.completed,
          elapsedS: r.elapsedS,
          progress01: r.totalArcM > 0 ? r.distanceM / r.totalArcM : 1,
          speedMS: r.v,
          speedKMH: r.v * 3.6,
          speedKMS: r.v / 1000,
          accelMS2: r.a,
          accelG: r.a / G0,
          altitudeM: RING_ALTITUDE,
          altitudeKM: RING_ALTITUDE / 1000,
          localGravityMS2: grav.localGravityMS2,
          localGravityG: grav.localGravityG,
          perceivedAccelMS2: grav.perceivedMagMS2,
          perceivedG: grav.perceivedG,
          centrifugalMS2: grav.centrifugalMS2,
          densityKgM3: atm.densityKgM3,
          pressurePa: atm.pressurePa,
          dynamicPressurePa: 0,
          rotorSpeedKMS: ROTOR_SPEED_REL / 1000,
          statorSpeedMS: V_STATOR_INERTIAL,
          remainingDistanceKM: (r.totalArcM - r.distanceM) / 1000,
        };
      }

      case 'launch': {
        const r = this.run;
        if (!r.released) {
          const grav = computeEffectiveRingGravity(R_RING + LAUNCH_TRACK_UP_M, r.vRel, 0, r.aRel);
          const atm = getAtmosphere(RING_ALTITUDE + LAUNCH_TRACK_UP_M);
          const vInertial = r.vRel + V_STATOR_INERTIAL;
          return {
            sourceLabel: `Maglev Launch (${r.mode === 'leo' ? 'LEO' : 'Escape'})`,
            scenarioType: 'launch',
            phaseLabel: r.phaseLabel,
            completed: false,
            elapsedS: r.elapsedS,
            progress01: Math.min(1, r.vRel / r.targetRelMS),
            speedMS: vInertial,
            speedKMH: vInertial * 3.6,
            speedKMS: vInertial / 1000,
            accelMS2: r.aRel,
            accelG: r.aRel / G0,
            altitudeM: RING_ALTITUDE + LAUNCH_TRACK_UP_M,
            altitudeKM: (RING_ALTITUDE + LAUNCH_TRACK_UP_M) / 1000,
            localGravityMS2: grav.localGravityMS2,
            localGravityG: grav.localGravityG,
            perceivedAccelMS2: grav.perceivedMagMS2,
            perceivedG: grav.perceivedG,
            centrifugalMS2: grav.centrifugalMS2,
            densityKgM3: atm.densityKgM3,
            pressurePa: atm.pressurePa,
            dynamicPressurePa: 0,
            rotorSpeedKMS: ROTOR_SPEED_REL / 1000,
            statorSpeedMS: V_STATOR_INERTIAL,
          };
        } else {
          const posECEF = eciToEcef(r.posECI, gmstRad);
          const { altM, radiusM } = latLonAltFromECEF(posECEF);
          const vInertial = r.velECI.length();
          const localG = MU_EARTH / (radiusM * radiusM);
          const atm = getAtmosphere(altM);
          const elem = computeOrbitalElements(r.posECI, r.velECI);
          void localBasisAtECEF;
          return {
            sourceLabel: `Spacecraft (${r.mode === 'leo' ? 'LEO' : 'Escape'})`,
            scenarioType: 'launch',
            phaseLabel: r.phaseLabel,
            completed: false,
            elapsedS: r.elapsedS,
            progress01: 1,
            speedMS: vInertial,
            speedKMH: vInertial * 3.6,
            speedKMS: vInertial / 1000,
            accelMS2: 0, // Free-fall proper acceleration
            accelG: 0,
            altitudeM: altM,
            altitudeKM: altM / 1000,
            localGravityMS2: localG,
            localGravityG: localG / G0,
            perceivedAccelMS2: 0, // Weightless in free-fall!
            perceivedG: 0,
            centrifugalMS2: localG,
            densityKgM3: atm.densityKgM3,
            pressurePa: atm.pressurePa,
            dynamicPressurePa: 0,
            rotorSpeedKMS: ROTOR_SPEED_REL / 1000,
            statorSpeedMS: V_STATOR_INERTIAL,
            orbitalRegime: elem.regime,
            apoapsisKm: elem.apoapsisAltKm,
            periapsisKm: elem.periapsisAltKm,
            eccentricity: elem.eccentricity,
          };
        }
      }

      case 'catch': {
        const r = this.run;
        const { deltaUpM } = this.evalCatchOffsets(r, r.elapsedS);
        const trackSled = this.catchFollowTarget === 'sled';
        const displaySpeedMS = trackSled ? r.sledVRel : r.scVRel;
        const displayAccelMS2 = trackSled
          ? r.sledAccelMS2
          : r.locked && !r.completed
            ? -r.decelMS2
            : 0;
        const displayAltM = trackSled
          ? RING_ALTITUDE + LANDING_TRACK_UP_M
          : RING_ALTITUDE + LANDING_TRACK_UP_M + deltaUpM;
        const grav = computeEffectiveRingGravity(R_EARTH + displayAltM, displaySpeedMS, 0, displayAccelMS2);
        const atm = getAtmosphere(displayAltM);
        const closing = Math.abs(r.scVRel - r.sledVRel);
        const sep = Math.abs(r.scArcM - r.sledArcM);
        const progress = r.elapsedS / Math.max(1e-6, r.tEndS);
        const _ = OMEGA_EARTH;
        void _;
        return {
          sourceLabel: trackSled
            ? `Catch-Sled — ${r.station.name}`
            : `Catch-Sled Landing — ${r.station.name}`,
          scenarioType: 'catch',
          phaseLabel: r.phaseLabel,
          completed: r.completed,
          elapsedS: r.elapsedS,
          progress01: Math.max(0, Math.min(1, progress)),
          speedMS: displaySpeedMS,
          speedKMH: displaySpeedMS * 3.6,
          speedKMS: displaySpeedMS / 1000,
          accelMS2: displayAccelMS2,
          accelG: displayAccelMS2 / G0,
          altitudeM: displayAltM,
          altitudeKM: displayAltM / 1000,
          localGravityMS2: grav.localGravityMS2,
          localGravityG: grav.localGravityG,
          perceivedAccelMS2: grav.perceivedMagMS2,
          perceivedG: grav.perceivedG,
          centrifugalMS2: grav.centrifugalMS2,
          densityKgM3: atm.densityKgM3,
          pressurePa: atm.pressurePa,
          dynamicPressurePa: 0,
          rotorSpeedKMS: ROTOR_SPEED_REL / 1000,
          statorSpeedMS: V_STATOR_INERTIAL,
          regeneratedEnergyJ: r.regeneratedEnergyJ,
          regenPowerW: r.regenPowerW,
          closingSpeedMS: closing,
          separationM: sep,
          verticalClearanceM: deltaUpM,
          sledSpeedMS: r.sledVRel,
        };
      }
    }
  }
}

export const REFERENCE_SPEEDS = {
  V_CIRC_RING,
  V_ESC_RING,
  V_STATOR_INERTIAL,
  ROTOR_SPEED_REL,
};
