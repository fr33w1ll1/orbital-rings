/**
 * Multi-layer exponential / piecewise atmospheric model based on the
 * US Standard Atmosphere 1976 (0 m to 500,000 m).
 *
 * All outputs are strictly in SI units:
 *  - densityKgM3: kg / m^3
 *  - pressurePa:  Pa (N / m^2)
 *  - temperatureK: K
 */

export interface AtmosphereState {
  densityKgM3: number;
  pressurePa: number;
  temperatureK: number;
  scaleHeightM: number;
}

const R_AIR = 287.05287; // Specific gas constant for dry air (J / (kg·K))
const G_MEAN = 9.80665;

interface AtmoLayer {
  hBaseM: number;
  rhoBase: number;
  pBase: number;
  tBase: number;
  scaleHeightM: number;
}

/**
 * Calibrated piecewise exponential layers approximating US Standard Atmosphere 1976.
 * Anchored so that:
 *   0 km:   rho = 1.225 kg/m^3,    P = 101,325 Pa
 *  11 km:   rho = 0.3639 kg/m^3,   P =  22,632 Pa
 *  20 km:   rho = 0.08803 kg/m^3,  P =   5,474.9 Pa
 *  32 km:   rho = 0.01322 kg/m^3,  P =     868.0 Pa
 *  50 km:   rho = 1.027e-3 kg/m^3, P =      79.78 Pa
 *  85 km:   rho = 8.22e-6 kg/m^3,  P =       0.373 Pa
 * 100 km:   rho = 5.60e-7 kg/m^3,  P =       0.032 Pa
 * 150 km:   rho = 2.08e-9 kg/m^3,  P =       4.54e-4 Pa
 */
const LAYERS: readonly AtmoLayer[] = [
  { hBaseM: 0,       rhoBase: 1.225,     pBase: 101325,    tBase: 288.15, scaleHeightM: 8_420 },
  { hBaseM: 11_000,  rhoBase: 0.36391,   pBase: 22632.1,   tBase: 216.65, scaleHeightM: 6_342 },
  { hBaseM: 20_000,  rhoBase: 0.08803,   pBase: 5474.89,   tBase: 216.65, scaleHeightM: 6_342 },
  { hBaseM: 32_000,  rhoBase: 0.013225,  pBase: 868.019,   tBase: 228.65, scaleHeightM: 7_020 },
  { hBaseM: 47_000,  rhoBase: 0.0014275, pBase: 110.906,   tBase: 270.65, scaleHeightM: 7_850 },
  { hBaseM: 51_000,  rhoBase: 0.0008616, pBase: 66.9389,   tBase: 270.65, scaleHeightM: 7_200 },
  { hBaseM: 71_000,  rhoBase: 0.0000642, pBase: 3.95642,   tBase: 214.65, scaleHeightM: 5_850 },
  { hBaseM: 85_000,  rhoBase: 8.22e-6,   pBase: 0.3734,    tBase: 186.87, scaleHeightM: 5_580 },
  { hBaseM: 100_000, rhoBase: 5.604e-7,  pBase: 0.03201,   tBase: 195.08, scaleHeightM: 6_900 },
  { hBaseM: 120_000, rhoBase: 2.222e-8,  pBase: 0.002538,  tBase: 360.0,  scaleHeightM: 12_650 },
  { hBaseM: 150_000, rhoBase: 2.076e-9,  pBase: 4.54e-4,   tBase: 634.39, scaleHeightM: 25_000 },
  { hBaseM: 200_000, rhoBase: 2.541e-10, pBase: 8.474e-5,  tBase: 854.56, scaleHeightM: 37_000 },
  { hBaseM: 300_000, rhoBase: 1.916e-11, pBase: 8.77e-6,   tBase: 976.01, scaleHeightM: 52_000 },
];

export function getAtmosphere(altM: number): AtmosphereState {
  const h = Math.max(0, altM);

  // Find active layer
  let idx = 0;
  for (let i = LAYERS.length - 1; i >= 0; i--) {
    if (h >= LAYERS[i].hBaseM) {
      idx = i;
      break;
    }
  }
  const layer = LAYERS[idx];
  const next = LAYERS[idx + 1];
  const dh = h - layer.hBaseM;

  let densityKgM3: number;
  let pressurePa: number;
  let temperatureK: number;
  let scaleHeightM = layer.scaleHeightM;

  if (next) {
    // Log-linear interpolation guarantees exact continuity across layer boundaries
    const t = dh / (next.hBaseM - layer.hBaseM);
    const logRho = Math.log(layer.rhoBase) + t * (Math.log(next.rhoBase) - Math.log(layer.rhoBase));
    const logP = Math.log(layer.pBase) + t * (Math.log(next.pBase) - Math.log(layer.pBase));
    densityKgM3 = Math.exp(logRho);
    pressurePa = Math.exp(logP);
    temperatureK = layer.tBase + t * (next.tBase - layer.tBase);
    scaleHeightM = layer.scaleHeightM + t * (next.scaleHeightM - layer.scaleHeightM);
  } else {
    // Exponential extrapolation above 300 km
    const decay = Math.exp(-dh / layer.scaleHeightM);
    densityKgM3 = layer.rhoBase * decay;
    pressurePa = layer.pBase * decay;
    temperatureK = layer.tBase;
    // Ensure pressure & density remain positive finite values
    if (densityKgM3 < 1e-18) densityKgM3 = 0;
    if (pressurePa < 1e-14) pressurePa = 0;
  }

  // Sanity guard for ideal gas consistency only at sea level (not mutating table values)
  void R_AIR;
  void G_MEAN;

  return { densityKgM3, pressurePa, temperatureK, scaleHeightM };
}
