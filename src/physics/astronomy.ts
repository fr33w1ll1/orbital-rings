import * as THREE from 'three';
import {
  DEG2RAD,
  RAD2DEG,
  R_EARTH,
  SUN_ANGULAR_DIAMETER_RAD,
  ecefFromLatLonAlt,
  wrapLongitudeRad,
} from './constants';

const SOLAR_ANGULAR_RADIUS_RAD = SUN_ANGULAR_DIAMETER_RAD * 0.5;

/** Convert UTC epoch milliseconds to Julian Date (JD). */
export function utcToJulianDate(utcMs: number): number {
  return utcMs / 86_400_000 + 2440587.5;
}

/**
 * Compute Greenwich Mean Sidereal Time (GMST) in radians [0, 2*PI).
 * IAU 1982 expression (accurate to ~0.1 s over centuries).
 */
export function computeGMST(utcMs: number): number {
  const jd = utcToJulianDate(utcMs);
  const t = (jd - 2451545.0) / 36525.0;
  let gmstDeg =
    280.46061837 +
    360.98564736629 * (jd - 2451545.0) +
    0.000387933 * t * t -
    (t * t * t) / 38710000.0;
  gmstDeg = ((gmstDeg % 360) + 360) % 360;
  return gmstDeg * DEG2RAD;
}

export interface CelestialBodyECEF {
  dirECEF: THREE.Vector3;
  raRad: number;
  decRad: number;
  subLatDeg: number;
  subLonDeg: number;
}

/**
 * Compute Sun direction in ECEF using Meeus low-precision solar ephemeris
 * (accurate to ~0.01 deg — far better than the 0.53 deg solar disc).
 */
export function computeSunECEF(utcMs: number): CelestialBodyECEF {
  const jd = utcToJulianDate(utcMs);
  const n = jd - 2451545.0;
  const t = n / 36525.0;

  // Mean longitude & mean anomaly (deg)
  const L = (((280.460 + 0.9856474 * n) % 360) + 360) % 360;
  const g = (((357.528 + 0.9856003 * n) % 360) + 360) % 360;
  const gRad = g * DEG2RAD;

  // Ecliptic longitude (deg)
  const lambdaDeg = L + 1.915 * Math.sin(gRad) + 0.02 * Math.sin(2 * gRad);
  const lambdaRad = lambdaDeg * DEG2RAD;

  // Obliquity of the ecliptic (deg)
  const epsDeg = 23.439291 - 0.0130042 * t;
  const epsRad = epsDeg * DEG2RAD;

  const sinLambda = Math.sin(lambdaRad);
  const cosLambda = Math.cos(lambdaRad);

  const raRad = Math.atan2(Math.cos(epsRad) * sinLambda, cosLambda);
  const decRad = Math.asin(Math.max(-1, Math.min(1, Math.sin(epsRad) * sinLambda)));

  const gmst = computeGMST(utcMs);
  const subLonRad = wrapLongitudeRad(raRad - gmst);

  const dirECEF = ecefFromLatLonAlt(decRad, subLonRad, 1 - R_EARTH).normalize();

  return {
    dirECEF,
    raRad,
    decRad,
    subLatDeg: decRad * RAD2DEG,
    subLonDeg: subLonRad * RAD2DEG,
  };
}

export interface MoonECEF extends CelestialBodyECEF {
  /** Illuminated fraction [0, 1]. */
  illumination: number;
  /** Phase angle in radians [0..PI] (0 = new, PI = full from Earth). */
  phaseAngleRad: number;
}

/**
 * Compute Moon direction in ECEF using Meeus truncated lunar ephemeris
 * (accurate to ~0.3 deg).
 */
export function computeMoonECEF(
  utcMs: number,
  sunDirECEF?: THREE.Vector3,
): MoonECEF {
  const jd = utcToJulianDate(utcMs);
  const d = jd - 2451545.0;
  const t = d / 36525.0;

  // Fundamental arguments (deg)
  const Lp = (((218.3164477 + 13.17639648 * d) % 360) + 360) % 360;
  const D = (((297.8501921 + 12.19074912 * d) % 360) + 360) % 360;
  const M = (((357.5291092 + 0.98560028 * d) % 360) + 360) % 360;
  const Mp = (((134.9633964 + 13.06499295 * d) % 360) + 360) % 360;
  const F = (((93.2720950 + 13.22935024 * d) % 360) + 360) % 360;

  const DR = D * DEG2RAD;
  const MR = M * DEG2RAD;
  const MpR = Mp * DEG2RAD;
  const FR = F * DEG2RAD;

  // Ecliptic longitude (deg)
  const lambdaDeg =
    Lp +
    6.289 * Math.sin(MpR) +
    1.274 * Math.sin(2 * DR - MpR) +
    0.658 * Math.sin(2 * DR) +
    0.214 * Math.sin(2 * MpR) -
    0.186 * Math.sin(MR) -
    0.114 * Math.sin(2 * FR);

  // Ecliptic latitude (deg)
  const betaDeg =
    5.128 * Math.sin(FR) +
    0.28 * Math.sin(MpR + FR) +
    0.277 * Math.sin(MpR - FR) +
    0.173 * Math.sin(2 * DR - FR);

  const lam = lambdaDeg * DEG2RAD;
  const bet = betaDeg * DEG2RAD;
  const eps = (23.439291 - 0.0130042 * t) * DEG2RAD;

  // Ecliptic cartesian -> Equatorial cartesian
  const xEcl = Math.cos(bet) * Math.cos(lam);
  const yEcl = Math.cos(bet) * Math.sin(lam);
  const zEcl = Math.sin(bet);

  const xEq = xEcl;
  const yEq = yEcl * Math.cos(eps) - zEcl * Math.sin(eps);
  const zEq = yEcl * Math.sin(eps) + zEcl * Math.cos(eps);

  const raRad = Math.atan2(yEq, xEq);
  const decRad = Math.asin(Math.max(-1, Math.min(1, zEq)));

  const gmst = computeGMST(utcMs);
  const subLonRad = wrapLongitudeRad(raRad - gmst);
  const dirECEF = ecefFromLatLonAlt(decRad, subLonRad, 1 - R_EARTH).normalize();

  const sunDir = sunDirECEF ?? computeSunECEF(utcMs).dirECEF;
  const elongation = Math.acos(Math.max(-1, Math.min(1, dirECEF.dot(sunDir))));
  const illumination = (1 - Math.cos(elongation)) * 0.5;

  return {
    dirECEF,
    raRad,
    decRad,
    subLatDeg: decRad * RAD2DEG,
    subLonDeg: subLonRad * RAD2DEG,
    illumination,
    phaseAngleRad: elongation,
  };
}

/**
 * Analytical Earth umbra / penumbra illumination factor in [0, 1].
 * 1.0 = full sunlight, 0.0 = deep Earth umbra.
 */
export function computeEarthShadowIllumination(
  posECEF: THREE.Vector3,
  sunDirECEF: THREE.Vector3,
): number {
  const proj = posECEF.dot(sunDirECEF);
  // In front of Earth relative to the Sun -> always sunlit
  if (proj >= 0) return 1;

  const rSq = posECEF.lengthSq();
  const perpSq = Math.max(0, rSq - proj * proj);
  const perpDist = Math.sqrt(perpSq);
  const behindDist = -proj;

  // Angular radius of Earth as seen from posECEF, and angle of closest approach
  const earthAng = Math.asin(Math.min(1, R_EARTH / Math.max(behindDist, R_EARTH * 1.0001)));
  const limbAng = Math.atan2(perpDist, behindDist);

  // Smooth penumbra across solar angular radius
  const inner = earthAng - SOLAR_ANGULAR_RADIUS_RAD;
  const outer = earthAng + SOLAR_ANGULAR_RADIUS_RAD;
  if (limbAng <= inner) return 0;
  if (limbAng >= outer) return 1;
  const t = (limbAng - inner) / (outer - inner);
  return t * t * (3 - 2 * t);
}

/**
 * Ray-sphere occlusion check against Earth (mean radius).
 * Returns true if ray starting at `originECEF` in unit direction `dirUnit`
 * intersects Earth in the positive direction.
 */
export function isRayOccludedByEarth(
  originECEF: THREE.Vector3,
  dirUnit: THREE.Vector3,
  radiusM = R_EARTH,
): boolean {
  const b = originECEF.dot(dirUnit);
  // If looking away from Earth center, never occluded
  if (b >= 0) return false;
  const c = originECEF.lengthSq() - radiusM * radiusM;
  const disc = b * b - c;
  return disc > 0;
}
