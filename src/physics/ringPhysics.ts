import * as THREE from 'three';
import { G0, MU_EARTH, OMEGA_EARTH, R_EARTH } from './constants';

/** Local Newtonian gravitational acceleration magnitude at geocentric radius r (m / s^2). */
export function computeLocalGravity(radiusM: number): number {
  const r = Math.max(radiusM, R_EARTH * 0.5);
  return MU_EARTH / (r * r);
}

export interface PerceivedGravityResult {
  localGravityMS2: number;
  localGravityG: number;
  centrifugalMS2: number;
  inertialEastMS: number;
  /** Positive downward (toward Earth center), negative if flung outward. */
  perceivedRadialMS2: number;
  /** Magnitude of perceived proper acceleration felt by passenger (m / s^2). */
  perceivedMagMS2: number;
  perceivedG: number;
}

/**
 * Compute local and perceived (proper) gravity on or above the equator,
 * accounting for altitude, Earth's rotation (Eötvös effect), and vehicle kinematics.
 */
export function computeEffectiveRingGravity(
  radiusM: number,
  vEastRelMS: number,
  aRadialMS2 = 0,
  aTangentialMS2 = 0,
): PerceivedGravityResult {
  const localGravityMS2 = computeLocalGravity(radiusM);
  const inertialEastMS = vEastRelMS + OMEGA_EARTH * radiusM;
  const centrifugalMS2 = (inertialEastMS * inertialEastMS) / Math.max(radiusM, 1);

  // Proper acceleration supporting the mass against gravity (downward feel is +)
  const perceivedRadialMS2 = localGravityMS2 - centrifugalMS2 + aRadialMS2;
  const perceivedMagMS2 = Math.hypot(perceivedRadialMS2, aTangentialMS2);

  return {
    localGravityMS2,
    localGravityG: localGravityMS2 / G0,
    centrifugalMS2,
    inertialEastMS,
    perceivedRadialMS2,
    perceivedMagMS2,
    perceivedG: perceivedMagMS2 / G0,
  };
}

/** Rotate a vector from ECEF to ECI given Greenwich Mean Sidereal Time (rad). */
export function ecefToEci(v: THREE.Vector3, gmstRad: number, out = new THREE.Vector3()): THREE.Vector3 {
  // Earth rotates eastward (+lon) by gmstRad.
  // In our frame: x = r cos(lon), z = -r sin(lon), so rotating eastward by +angle:
  // x' = x cos(a) + z sin(a), z' = -x sin(a) + z cos(a)
  const c = Math.cos(gmstRad);
  const s = Math.sin(gmstRad);
  return out.set(v.x * c + v.z * s, v.y, -v.x * s + v.z * c);
}

/** Rotate a vector from ECI to ECEF given Greenwich Mean Sidereal Time (rad). */
export function eciToEcef(v: THREE.Vector3, gmstRad: number, out = new THREE.Vector3()): THREE.Vector3 {
  const c = Math.cos(-gmstRad);
  const s = Math.sin(-gmstRad);
  return out.set(v.x * c + v.z * s, v.y, -v.x * s + v.z * c);
}

function gravAccel(pos: THREE.Vector3, out: THREE.Vector3): THREE.Vector3 {
  const r2 = pos.lengthSq();
  const r = Math.sqrt(Math.max(r2, 1));
  const f = -MU_EARTH / (r2 * r);
  return out.copy(pos).multiplyScalar(f);
}

/**
 * 4th-order Runge-Kutta two-body Keplerian propagator in ECI (meters, seconds).
 */
export function stepKeplerianRK4(
  posECI: THREE.Vector3,
  velECI: THREE.Vector3,
  dt: number,
): void {
  const k1v = gravAccel(posECI, new THREE.Vector3());
  const k1x = velECI.clone();

  const p2 = posECI.clone().addScaledVector(k1x, dt * 0.5);
  const v2 = velECI.clone().addScaledVector(k1v, dt * 0.5);
  const k2v = gravAccel(p2, new THREE.Vector3());
  const k2x = v2;

  const p3 = posECI.clone().addScaledVector(k2x, dt * 0.5);
  const v3 = velECI.clone().addScaledVector(k2v, dt * 0.5);
  const k3v = gravAccel(p3, new THREE.Vector3());
  const k3x = v3;

  const p4 = posECI.clone().addScaledVector(k3x, dt);
  const v4 = velECI.clone().addScaledVector(k3v, dt);
  const k4v = gravAccel(p4, new THREE.Vector3());
  const k4x = v4;

  const s = dt / 6;
  posECI.addScaledVector(k1x, s).addScaledVector(k2x, 2 * s).addScaledVector(k3x, 2 * s).addScaledVector(k4x, s);
  velECI.addScaledVector(k1v, s).addScaledVector(k2v, 2 * s).addScaledVector(k3v, 2 * s).addScaledVector(k4v, s);
}

export interface OrbitalElements {
  semiMajorAxisM: number;
  eccentricity: number;
  specificEnergyJPerKg: number;
  periapsisAltKm: number;
  apoapsisAltKm: number | null; // null for hyperbolic escape
  regime: 'Sub-Orbital' | 'Circular LEO' | 'Elliptical Orbit' | 'Hyperbolic Escape';
  periodS: number | null;
}

export function computeOrbitalElements(
  posECI: THREE.Vector3,
  velECI: THREE.Vector3,
): OrbitalElements {
  const r = posECI.length();
  const v2 = velECI.lengthSq();
  const energy = 0.5 * v2 - MU_EARTH / r;

  const hVec = new THREE.Vector3().crossVectors(posECI, velECI);
  const h2 = hVec.lengthSq();

  const eVec = new THREE.Vector3()
    .crossVectors(velECI, hVec)
    .divideScalar(MU_EARTH)
    .sub(posECI.clone().normalize());
  const eccentricity = eVec.length();

  const semiMajorAxisM = Math.abs(energy) > 1e-3 ? -MU_EARTH / (2 * energy) : Infinity;

  let periapsisM: number;
  let apoapsisAltKm: number | null = null;
  let periodS: number | null = null;

  if (eccentricity < 0.9999 && energy < 0) {
    periapsisM = semiMajorAxisM * (1 - eccentricity);
    const apoapsisM = semiMajorAxisM * (1 + eccentricity);
    apoapsisAltKm = (apoapsisM - R_EARTH) / 1000;
    periodS = 2 * Math.PI * Math.sqrt(Math.pow(semiMajorAxisM, 3) / MU_EARTH);
  } else {
    // Parabolic or hyperbolic periapsis from angular momentum
    const p = h2 / MU_EARTH;
    periapsisM = p / (1 + eccentricity);
    apoapsisAltKm = null;
    periodS = null;
  }

  const periapsisAltKm = (periapsisM - R_EARTH) / 1000;

  let regime: OrbitalElements['regime'];
  if (energy >= 0 || eccentricity >= 1) {
    regime = 'Hyperbolic Escape';
  } else if (periapsisAltKm < 100) {
    regime = 'Sub-Orbital';
  } else if (eccentricity < 0.015) {
    regime = 'Circular LEO';
  } else {
    regime = 'Elliptical Orbit';
  }

  return {
    semiMajorAxisM,
    eccentricity,
    specificEnergyJPerKg: energy,
    periapsisAltKm,
    apoapsisAltKm,
    regime,
    periodS,
  };
}

/**
 * Sample a predicted Keplerian trajectory in ECEF meters (rotating Earth underneath).
 */
export function sampleKeplerianTrajectoryECEF(
  posECI: THREE.Vector3,
  velECI: THREE.Vector3,
  gmstRadNow: number,
  durationS: number,
  steps = 140,
): THREE.Vector3[] {
  const pts: THREE.Vector3[] = [];
  const p = posECI.clone();
  const v = velECI.clone();
  const dt = durationS / steps;
  pts.push(eciToEcef(p, gmstRadNow));
  for (let i = 1; i <= steps; i++) {
    const subSteps = 2;
    for (let s = 0; s < subSteps; s++) {
      stepKeplerianRK4(p, v, dt / subSteps);
    }
    if (p.length() < R_EARTH) {
      pts.push(eciToEcef(p, gmstRadNow + OMEGA_EARTH * (i * dt)));
      break;
    }
    pts.push(eciToEcef(p, gmstRadNow + OMEGA_EARTH * (i * dt)));
  }
  return pts;
}
