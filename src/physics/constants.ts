import * as THREE from 'three';

/** Mean Earth radius in meters (SI). */
export const R_EARTH = 6_371_000;

/** Equatorial Orbital Ring altitude above mean sea level in meters (150 km). */
export const RING_ALTITUDE = 150_000;

/** Orbital Ring radius from Earth's center in meters (6,521 km). */
export const R_RING = R_EARTH + RING_ALTITUDE;

/** Standard gravitational parameter of Earth (m^3 / s^2). */
export const MU_EARTH = 3.986004418e14;

/** Standard gravity (m / s^2). */
export const G0 = 9.80665;

/** Sidereal angular velocity of Earth (rad / s). */
export const OMEGA_EARTH = 7.2921159e-5;

/** Inner rotor velocity relative to stator, eastward (m / s). */
export const ROTOR_SPEED_REL = 8_500;

/** Circular orbital velocity at ring altitude in inertial frame (m / s). */
export const V_CIRC_RING = Math.sqrt(MU_EARTH / R_RING); // ~7,818.4 m/s

/** Escape velocity at ring altitude in inertial frame (m / s). */
export const V_ESC_RING = Math.sqrt((2 * MU_EARTH) / R_RING); // ~11,056.9 m/s

/** Stator co-rotation linear speed at equator (m / s). */
export const V_STATOR_INERTIAL = OMEGA_EARTH * R_RING; // ~475.5 m/s

/** Solar angular diameter in radians (~0.533 deg). */
export const SUN_ANGULAR_DIAMETER_RAD = (0.533 * Math.PI) / 180;

/** Lunar angular diameter in radians (~0.518 deg). */
export const MOON_ANGULAR_DIAMETER_RAD = (0.518 * Math.PI) / 180;

/** Offset of decoupled launch track relative to stator centerline (m). */
export const LAUNCH_TRACK_UP_M = 22;
export const LAUNCH_TRACK_NORTH_M = 18;

/** Offset of decoupled landing / catch-sled track relative to stator centerline (m). */
export const LANDING_TRACK_UP_M = 22;
export const LANDING_TRACK_NORTH_M = -18;

/** Dual maglev transit tube offsets (m). */
export const TRANSIT_TUBE_UP_M = 0;
export const TRANSIT_TUBE_NORTH_M = 10.5;

export const DEG2RAD = Math.PI / 180;
export const RAD2DEG = 180 / Math.PI;

export function wrapLongitudeRad(lonRad: number): number {
  let l = (lonRad + Math.PI) % (2 * Math.PI);
  if (l < 0) l += 2 * Math.PI;
  return l - Math.PI;
}

export function wrapLongitudeDeg(lonDeg: number): number {
  let l = (lonDeg + 180) % 360;
  if (l < 0) l += 360;
  return l - 180;
}

/**
 * Convert geocentric latitude, longitude (east positive), and altitude (m)
 * to ECEF coordinates matching Three.js SphereGeometry UV mapping:
 *   phi = 0 -> +X (lon = +180? wait: verify SphereGeometry!)
 * In Three.js SphereGeometry:
 *   x = -r * cos(phi) * sin(theta)
 *   y =  r * cos(theta)
 *   z =  r * sin(phi) * sin(theta)
 * where phi = u * 2 * PI.
 * At u = 0.5 (lon = 0° Prime Meridian): x = +r, z = 0.
 * At u = 0.25 (lon = -90°W): phi = PI/2 -> x = 0, z = +r.
 * At u = 0.75 (lon = +90°E): phi = 3*PI/2 -> x = 0, z = -r.
 * Therefore:
 *   x =  r * cos(lat) * cos(lon)
 *   y =  r * sin(lat)
 *   z = -r * cos(lat) * sin(lon)
 */
export function ecefFromLatLonAlt(
  latRad: number,
  lonRad: number,
  altM: number,
  target = new THREE.Vector3(),
): THREE.Vector3 {
  const r = R_EARTH + altM;
  const cosLat = Math.cos(latRad);
  return target.set(
    r * cosLat * Math.cos(lonRad),
    r * Math.sin(latRad),
    -r * cosLat * Math.sin(lonRad),
  );
}

/** Convenience helper for equatorial point at radius `r` and east longitude `lonRad`. */
export function ecefEquatorial(
  radiusM: number,
  lonRad: number,
  target = new THREE.Vector3(),
): THREE.Vector3 {
  return target.set(
    radiusM * Math.cos(lonRad),
    0,
    -radiusM * Math.sin(lonRad),
  );
}

export function latLonAltFromECEF(pos: THREE.Vector3): {
  latRad: number;
  lonRad: number;
  altM: number;
  radiusM: number;
} {
  const radiusM = pos.length();
  const safeR = Math.max(radiusM, 1);
  const latRad = Math.asin(Math.max(-1, Math.min(1, pos.y / safeR)));
  const lonRad = Math.atan2(-pos.z, pos.x);
  return { latRad, lonRad, altM: radiusM - R_EARTH, radiusM };
}

export interface LocalBasis {
  east: THREE.Vector3;
  north: THREE.Vector3;
  up: THREE.Vector3;
}

/**
 * Right-handed ENU basis on the equator at longitude `lonRad`:
 * east × north = up.
 */
export function localBasisAtLon(lonRad: number): LocalBasis {
  const c = Math.cos(lonRad);
  const s = Math.sin(lonRad);
  const east = new THREE.Vector3(-s, 0, -c);
  const north = new THREE.Vector3(0, 1, 0);
  const up = new THREE.Vector3(c, 0, -s);
  return { east, north, up };
}

/** Right-handed ENU basis at an arbitrary ECEF position. */
export function localBasisAtECEF(pos: THREE.Vector3): LocalBasis {
  const up = pos.clone().normalize();
  const worldNorth = new THREE.Vector3(0, 1, 0);
  const east = new THREE.Vector3().crossVectors(worldNorth, up);
  if (east.lengthSq() < 1e-8) {
    east.set(1, 0, 0);
  } else {
    east.normalize();
  }
  const north = new THREE.Vector3().crossVectors(up, east).normalize();
  return { east, north, up };
}

export function formatLonDeg(lonDeg: number): string {
  const w = wrapLongitudeDeg(lonDeg);
  const abs = Math.abs(w);
  const suffix = w > 0.0005 ? 'E' : w < -0.0005 ? 'W' : '';
  return `${abs.toFixed(abs % 1 === 0 ? 0 : 1)}°${suffix}`;
}

export function formatNumber(v: number, decimals = 1): string {
  return v.toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

export function formatScientific(v: number, sigDigits = 3): string {
  if (!Number.isFinite(v)) return '—';
  if (v === 0) return '0';
  const abs = Math.abs(v);
  if (abs >= 0.01 && abs < 10_000) {
    return v.toPrecision(sigDigits);
  }
  const exp = Math.floor(Math.log10(abs));
  const mant = v / Math.pow(10, exp);
  return `${mant.toFixed(Math.max(0, sigDigits - 1))}×10^${exp}`;
}

export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '00:00';
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  if (h > 0) return `${h}:${pad(m)}:${pad(s)}`;
  return `${pad(m)}:${pad(s)}`;
}

export function formatUTCISO(utcMs: number): string {
  const d = new Date(utcMs);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())} UTC`;
}
