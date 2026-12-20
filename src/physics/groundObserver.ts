import * as THREE from 'three';
import {
  DEG2RAD,
  RAD2DEG,
  R_EARTH,
  R_RING,
  ecefFromLatLonAlt,
  localBasisAtECEF,
  wrapLongitudeDeg,
} from './constants';

/** Maximum absolute latitude (deg) with geometric line of sight to the 150 km equatorial ring. */
export const MAX_RING_VISIBLE_LAT_DEG = Math.acos(R_EARTH / R_RING) * RAD2DEG; // ~12.3133°
export const MAX_RING_VISIBLE_LAT_RAD = Math.acos(R_EARTH / R_RING);

export interface GroundPreset {
  id: string;
  name: string;
  latDeg: number;
  lonDeg: number;
}

export const GROUND_PRESETS: readonly GroundPreset[] = [
  { id: 'quito', name: 'Quito', latDeg: -0.18, lonDeg: -78.47 },
  { id: 'singapore', name: 'Singapore', latDeg: 1.35, lonDeg: 103.82 },
  { id: 'nairobi', name: 'Nairobi', latDeg: -1.29, lonDeg: 36.82 },
  { id: 'bogota', name: 'Bogotá', latDeg: 4.71, lonDeg: -74.07 },
  { id: 'lagos', name: 'Lagos', latDeg: 6.45, lonDeg: 3.39 },
  { id: 'jakarta', name: 'Jakarta', latDeg: -6.21, lonDeg: 106.85 },
  { id: 'panama', name: 'Panama City', latDeg: 8.98, lonDeg: -79.52 },
  { id: 'lima', name: 'Lima', latDeg: -12.05, lonDeg: -77.04 },
];

export interface RingVisibilityInfo {
  hasLineOfSight: boolean;
  peakElevationDeg: number;
  /** Compass azimuth in degrees (0 = N, 90 = E, 180 = S, 270 = W). */
  peakAzimuthDeg: number;
  directionLabel: 'Overhead' | 'South' | 'North';
  visibleLonHalfSpanDeg: number;
  visibleArcKm: number;
  minSlantRangeKm: number;
}

/**
 * Exact spherical line-of-sight geometry from a sea-level observer (latDeg, lonDeg)
 * to the equatorial Orbital Ring at R_RING = 6,521 km.
 */
export function computeRingVisibility(latDeg: number, lonDeg: number): RingVisibilityInfo {
  void lonDeg;
  const absLatDeg = Math.abs(latDeg);
  const absLatRad = absLatDeg * DEG2RAD;

  // At the same longitude on the equator:
  const radial = R_RING * Math.cos(absLatRad) - R_EARTH;
  const tangential = R_RING * Math.sin(absLatRad);
  const peakElevationDeg = Math.atan2(radial, tangential) * RAD2DEG;
  const minSlantRangeKm = Math.hypot(radial, tangential) / 1000;

  let directionLabel: RingVisibilityInfo['directionLabel'];
  let peakAzimuthDeg: number;
  if (absLatDeg < 0.05) {
    directionLabel = 'Overhead';
    peakAzimuthDeg = 180;
  } else if (latDeg > 0) {
    directionLabel = 'South';
    peakAzimuthDeg = 180;
  } else {
    directionLabel = 'North';
    peakAzimuthDeg = 0;
  }

  const cosHalf = R_EARTH / (R_RING * Math.max(Math.cos(absLatRad), 1e-6));
  const hasLineOfSight = absLatDeg <= MAX_RING_VISIBLE_LAT_DEG && cosHalf <= 1.0;

  const visibleLonHalfSpanDeg = hasLineOfSight
    ? Math.acos(Math.max(-1, Math.min(1, cosHalf))) * RAD2DEG
    : 0;
  const visibleArcKm = hasLineOfSight
    ? ((2 * visibleLonHalfSpanDeg * DEG2RAD) * R_RING) / 1000
    : 0;

  return {
    hasLineOfSight,
    peakElevationDeg,
    peakAzimuthDeg,
    directionLabel,
    visibleLonHalfSpanDeg,
    visibleArcKm,
    minSlantRangeKm,
  };
}

/**
 * Convert a unit ECEF direction vector into local compass Azimuth (0=N, 90=E, 180=S, 270=W)
 * and Elevation (-90..+90 deg) for an observer at (latRad, lonRad).
 */
export function ecefDirToLocalAzEl(
  dirUnit: THREE.Vector3,
  latRad: number,
  lonRad: number,
): { azimuthDeg: number; elevationDeg: number } {
  const obsPos = ecefFromLatLonAlt(latRad, lonRad, 0);
  const basis = localBasisAtECEF(obsPos);
  const e = dirUnit.dot(basis.east);
  const n = dirUnit.dot(basis.north);
  const u = dirUnit.dot(basis.up);

  const elevationDeg = Math.asin(Math.max(-1, Math.min(1, u))) * RAD2DEG;
  let azimuthDeg = Math.atan2(e, n) * RAD2DEG;
  if (azimuthDeg < 0) azimuthDeg += 360;
  return { azimuthDeg, elevationDeg };
}

/**
 * Convert local compass Azimuth (0=N, 90=E, 180=S, 270=W) and Elevation (deg)
 * back to a unit ECEF direction vector for an observer at (latRad, lonRad).
 */
export function localAzElToEcefDir(
  azimuthDeg: number,
  elevationDeg: number,
  latRad: number,
  lonRad: number,
  out = new THREE.Vector3(),
): THREE.Vector3 {
  const obsPos = ecefFromLatLonAlt(latRad, lonRad, 0);
  const basis = localBasisAtECEF(obsPos);
  const azRad = azimuthDeg * DEG2RAD;
  const elRad = elevationDeg * DEG2RAD;
  const cosEl = Math.cos(elRad);
  return out
    .set(0, 0, 0)
    .addScaledVector(basis.north, cosEl * Math.cos(azRad))
    .addScaledVector(basis.east, cosEl * Math.sin(azRad))
    .addScaledVector(basis.up, Math.sin(elRad))
    .normalize();
}

export interface EarthRaycastHit {
  latDeg: number;
  lonDeg: number;
  hitPointECEF: THREE.Vector3;
}

/**
 * Exact float64 ray-sphere intersection against mean Earth sphere (R_EARTH).
 */
export function raycastEarthSphere(
  rayOriginECEF: THREE.Vector3,
  rayDirUnit: THREE.Vector3,
): EarthRaycastHit | null {
  const b = rayOriginECEF.dot(rayDirUnit);
  const c = rayOriginECEF.lengthSq() - R_EARTH * R_EARTH;
  const disc = b * b - c;
  if (disc < 0) return null;

  const sqrtDisc = Math.sqrt(disc);
  let t = -b - sqrtDisc;
  if (t < 0) {
    t = -b + sqrtDisc;
    if (t < 0) return null;
  }

  const hit = rayOriginECEF.clone().addScaledVector(rayDirUnit, t);
  const r = hit.length();
  const latDeg = Math.asin(Math.max(-1, Math.min(1, hit.y / Math.max(r, 1)))) * RAD2DEG;
  const lonDeg = wrapLongitudeDeg(Math.atan2(-hit.z, hit.x) * RAD2DEG);
  return { latDeg, lonDeg, hitPointECEF: hit };
}

/**
 * Format signed decimal latitude (e.g. "0.18°S", "4.71°N").
 */
export function formatLatDeg(latDeg: number): string {
  const abs = Math.abs(latDeg);
  const suffix = latDeg > 0.005 ? 'N' : latDeg < -0.005 ? 'S' : '';
  return `${abs.toFixed(2)}°${suffix}`;
}

/**
 * Given a UTC timestamp and observer longitude (deg), compute Local Mean Solar Time in hours [0, 24).
 */
export function getLocalSolarHours(utcMs: number, lonDeg: number): number {
  const d = new Date(utcMs);
  const utcHours =
    d.getUTCHours() +
    d.getUTCMinutes() / 60 +
    d.getUTCSeconds() / 3600 +
    d.getUTCMilliseconds() / 3_600_000;
  let lst = (utcHours + lonDeg / 15) % 24;
  if (lst < 0) lst += 24;
  return lst;
}

/**
 * Adjust a UTC timestamp so the observer's longitude experiences `localSolarHours` [0, 24)
 * on the same UTC date anchor.
 */
export function setLocalSolarHours(
  currentUtcMs: number,
  lonDeg: number,
  targetLocalHours: number,
): number {
  const currentLocal = getLocalSolarHours(currentUtcMs, lonDeg);
  let deltaHours = targetLocalHours - currentLocal;
  // Keep change within ±12 h so date stays close to current selection
  while (deltaHours > 12) deltaHours -= 24;
  while (deltaHours < -12) deltaHours += 24;
  return currentUtcMs + deltaHours * 3_600_000;
}
