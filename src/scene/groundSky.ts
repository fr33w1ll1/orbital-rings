import * as THREE from 'three';
import {
  DEG2RAD,
  MOON_ANGULAR_DIAMETER_RAD,
  R_EARTH,
  R_RING,
  SUN_ANGULAR_DIAMETER_RAD,
  ecefEquatorial,
  ecefFromLatLonAlt,
  localBasisAtECEF,
} from '../physics/constants';
import { computeEarthShadowIllumination } from '../physics/astronomy';
import {
  MAX_RING_VISIBLE_LAT_RAD,
  computeRingVisibility,
} from '../physics/groundObserver';

const SKY_DOME_RADIUS = 8_000;
const RING_SKY_RADIUS = 7_600;

/**
 * Overlay shown ONLY in Orbit/Space mode when Ground Point Picking is active:
 * - ±12.31° equatorial visibility belt where the 150 km Orbital Ring clears the horizon
 * - Crisp northern & southern boundary circles
 * - Pulsing 3D pin marker at the selected observer point
 */
export class VisibilityBeltOverlay {
  public readonly group = new THREE.Group();
  private beltGroup = new THREE.Group();
  private pinGroup = new THREE.Group();
  private pinWorldPos = new THREE.Vector3();
  private pinRingMesh: THREE.Mesh;
  private animTime = 0;

  constructor() {
    this.group.name = 'visibility_belt_overlay';
    this.group.visible = false;

    const rBelt = R_EARTH + 22_000;
    const thetaStart = Math.PI / 2 - MAX_RING_VISIBLE_LAT_RAD;
    const thetaLength = MAX_RING_VISIBLE_LAT_RAD * 2;

    const beltGeo = new THREE.SphereGeometry(
      rBelt,
      128,
      16,
      0,
      Math.PI * 2,
      thetaStart,
      thetaLength,
    );
    const beltMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      uniforms: {
        uColor: { value: new THREE.Color(0x38bdf8) },
      },
      vertexShader: /* glsl */ `
        #include <common>
        #include <logdepthbuf_pars_vertex>
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          #include <logdepthbuf_vertex>
        }
      `,
      fragmentShader: /* glsl */ `
        #include <common>
        #include <logdepthbuf_pars_fragment>
        uniform vec3 uColor;
        varying vec2 vUv;
        void main() {
          #include <logdepthbuf_fragment>
          // Subtle brighter band edges at ±12.31° horizon limits + faint equatorial line
          float edge = smoothstep(0.42, 0.50, abs(vUv.y - 0.5));
          float eq = exp(-pow((vUv.y - 0.5) / 0.018, 2.0)) * 0.35;
          float alpha = 0.14 + edge * 0.34 + eq * 0.25;
          gl_FragColor = vec4(uColor, alpha);
        }
      `,
    });
    const beltMesh = new THREE.Mesh(beltGeo, beltMat);
    this.beltGroup.add(beltMesh);

    // Crisp boundary lines at +12.31° and -12.31°
    const edgeMat = new THREE.LineBasicMaterial({
      color: 0x7dd3fc,
      transparent: true,
      opacity: 0.82,
      depthWrite: false,
    });
    for (const sign of [-1, 1]) {
      const lat = sign * MAX_RING_VISIBLE_LAT_RAD;
      const pts: THREE.Vector3[] = [];
      const segs = 160;
      for (let i = 0; i <= segs; i++) {
        const lon = (i / segs) * Math.PI * 2 - Math.PI;
        pts.push(ecefFromLatLonAlt(lat, lon, 28_000));
      }
      const lineGeo = new THREE.BufferGeometry().setFromPoints(pts);
      this.beltGroup.add(new THREE.Line(lineGeo, edgeMat));
    }

    this.group.add(this.beltGroup);

    // Ground observer pulsing 3D pin
    const dotGeo = new THREE.SphereGeometry(75_000, 16, 16);
    const dotMat = new THREE.MeshBasicMaterial({
      color: 0x34d399,
      depthTest: false,
      transparent: true,
      opacity: 0.95,
    });
    const dot = new THREE.Mesh(dotGeo, dotMat);
    dot.renderOrder = 20;
    this.pinGroup.add(dot);

    const ringGeo = new THREE.RingGeometry(110_000, 165_000, 32);
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0x34d399,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.8,
      depthTest: false,
    });
    this.pinRingMesh = new THREE.Mesh(ringGeo, ringMat);
    this.pinRingMesh.renderOrder = 19;
    this.pinGroup.add(this.pinRingMesh);

    this.group.add(this.pinGroup);
  }

  setVisible(visible: boolean): void {
    this.group.visible = visible;
  }

  setSelectedLocation(latDeg: number, lonDeg: number): void {
    const latRad = latDeg * DEG2RAD;
    const lonRad = lonDeg * DEG2RAD;
    ecefFromLatLonAlt(latRad, lonRad, 35_000, this.pinWorldPos);
    const up = this.pinWorldPos.clone().normalize();
    this.pinRingMesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), up);
  }

  update(cameraWorldPos: THREE.Vector3, dtReal: number): void {
    if (!this.group.visible) return;
    this.animTime += dtReal;

    this.beltGroup.position.copy(cameraWorldPos).negate();
    this.pinGroup.position.copy(this.pinWorldPos).sub(cameraWorldPos);

    // Scale pin smoothly with camera distance so it looks crisp at global or regional range
    const dist = this.pinWorldPos.distanceTo(cameraWorldPos);
    const scale = Math.max(0.05, Math.min(2.2, dist / 16_000_000));
    this.pinGroup.scale.setScalar(scale);

    const pulse = 1 + 0.32 * Math.sin(this.animTime * 4.2);
    this.pinRingMesh.scale.setScalar(pulse);
    (this.pinRingMesh.material as THREE.MeshBasicMaterial).opacity =
      0.78 - 0.32 * Math.sin(this.animTime * 4.2);
  }
}

/**
 * Physically motivated Ground Sky View renderer centered at the camera (0, 0, 0):
 * - Atmospheric Rayleigh + Mie scattering dome (day, golden hour, twilight, moonlit/dark night)
 * - Relative-brightness starfield attenuated by daylight & moonlight
 * - Horizon-clipped, atmospherically reddened Sun disc + corona
 * - Phase-shaded Moon disc blended additively so daytime Moon looks real
 * - True 1:1 angular path Orbital Ring arc with exact Earth umbra/penumbra shadow & beacons
 */
export class GroundSkySystem {
  public readonly group = new THREE.Group();

  private domeMat: THREE.ShaderMaterial;
  private starField: THREE.Points;
  private starMat: THREE.ShaderMaterial;

  private sunMesh: THREE.Mesh;
  private sunMat: THREE.ShaderMaterial;
  private sunGlowMesh: THREE.Mesh;
  private sunGlowMat: THREE.ShaderMaterial;

  private moonMesh: THREE.Mesh;
  private moonMat: THREE.ShaderMaterial;
  private moonGlowMesh: THREE.Mesh;
  private moonGlowMat: THREE.ShaderMaterial;

  private ringArcMesh: THREE.Mesh | null = null;
  private ringArcMat: THREE.ShaderMaterial;
  private arcPointsECEF: THREE.Vector3[] = [];

  private obsLatRad = 0;
  private obsLonRad = 0;
  private obsPos = new THREE.Vector3();
  private obsUp = new THREE.Vector3(1, 0, 0);
  private obsNorth = new THREE.Vector3(0, 1, 0);
  private obsEast = new THREE.Vector3(0, 0, -1);

  private elapsedS = 0;

  constructor() {
    this.group.name = 'ground_sky_system';
    this.group.visible = false;

    // 1. Atmospheric Sky Dome
    this.domeMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthTest: false,
      depthWrite: false,
      uniforms: {
        uSunDir: { value: new THREE.Vector3(0, 1, 0) },
        uMoonDir: { value: new THREE.Vector3(0, -1, 0) },
        uMoonIllum: { value: 0.5 },
        uUp: { value: new THREE.Vector3(1, 0, 0) },
      },
      vertexShader: /* glsl */ `
        varying vec3 vDir;
        void main() {
          vDir = normalize(position);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 uSunDir;
        uniform vec3 uMoonDir;
        uniform float uMoonIllum;
        uniform vec3 uUp;
        varying vec3 vDir;

        void main() {
          vec3 V = normalize(vDir);
          vec3 U = normalize(uUp);
          vec3 S = normalize(uSunDir);
          vec3 M = normalize(uMoonDir);

          float viewEl = dot(V, U);
          float sunEl = dot(S, U);
          float moonEl = dot(M, U);

          // Sky daylight phases
          float dayFactor = smoothstep(-0.08, 0.24, sunEl);          // Full daytime blue
          float twilightFactor = smoothstep(-0.30, 0.02, sunEl) * (1.0 - smoothstep(0.06, 0.26, sunEl));
          float sunsetBand = exp(-pow((sunEl - 0.015) / 0.125, 2.0));

          // Moonlight Rayleigh glow (when moon is up at night)
          float moonUp = smoothstep(-0.04, 0.25, moonEl);
          float nightMask = 1.0 - smoothstep(-0.22, 0.05, sunEl);
          float moonSky = moonUp * uMoonIllum * nightMask;

          float h = max(viewEl, 0.0);
          float horizonFactor = pow(1.0 - h, 3.8);
          float cosSun = max(dot(V, S), 0.0);
          float cosAntiSun = max(dot(V, -S), 0.0);

          // Base zenith & horizon colors
          vec3 nightZenith = vec3(0.002, 0.004, 0.012);
          vec3 nightHorizon = vec3(0.008, 0.014, 0.028);

          vec3 dayZenith = vec3(0.07, 0.25, 0.68);
          vec3 dayHorizon = vec3(0.46, 0.69, 0.94);

          vec3 twiZenith = vec3(0.02, 0.04, 0.16);
          vec3 twiHorizon = vec3(0.24, 0.18, 0.34);

          vec3 skyCol = mix(nightZenith, twiZenith, smoothstep(-0.28, -0.02, sunEl));
          vec3 horCol = mix(nightHorizon, twiHorizon, smoothstep(-0.28, -0.02, sunEl));

          skyCol = mix(skyCol, dayZenith, dayFactor);
          horCol = mix(horCol, dayHorizon, dayFactor);

          vec3 col = mix(skyCol, horCol, horizonFactor);

          // Warm golden-amber sunset/sunrise glow toward the Sun + Belt of Venus opposite
          float sunAzFocus = pow(max(0.0, dot(normalize(V - U * viewEl + 1e-5), normalize(S - U * sunEl + 1e-5))), 2.2);
          float glowBand = pow(1.0 - h, 4.6);
          vec3 warmGlow = mix(vec3(0.95, 0.32, 0.09), vec3(1.0, 0.68, 0.28), smoothstep(-0.08, 0.08, sunEl));
          col += warmGlow * sunsetBand * glowBand * (0.28 + 0.95 * sunAzFocus);

          // Belt of Venus (rose-lavender band opposite the rising/setting sun)
          float antiFocus = pow(max(0.0, cosAntiSun), 1.8) * exp(-pow((h - 0.09) / 0.12, 2.0));
          col += vec3(0.32, 0.14, 0.28) * sunsetBand * antiFocus * 0.55;

          // Subtle daytime Mie aureole around Sun
          float mie = pow(cosSun, 14.0) * 0.38 + pow(cosSun, 120.0) * 0.95;
          vec3 mieCol = mix(vec3(1.0, 0.64, 0.30), vec3(1.0, 0.95, 0.84), smoothstep(-0.02, 0.22, sunEl));
          col += mieCol * mie * smoothstep(-0.14, 0.08, sunEl);

          // Moonlit sky Rayleigh wash & soft lunar aureole
          vec3 moonBlue = mix(vec3(0.015, 0.032, 0.075), vec3(0.045, 0.085, 0.165), horizonFactor);
          col += moonBlue * moonSky;
          float moonMie = pow(max(dot(V, M), 0.0), 22.0) * moonSky * 0.28;
          col += vec3(0.28, 0.38, 0.58) * moonMie;

          // Lower hemisphere (ground/ocean horizon silhouette lit by ambient sky)
          if (viewEl < 0.0) {
            float gDepth = clamp(-viewEl * 6.0, 0.0, 1.0);
            vec3 groundAmb = vec3(0.008, 0.012, 0.020)
              + vec3(0.07, 0.10, 0.14) * dayFactor
              + vec3(0.09, 0.05, 0.03) * twilightFactor * 0.5
              + vec3(0.015, 0.026, 0.042) * moonSky;
            vec3 horizonBlend = mix(col, groundAmb, smoothstep(0.0, 0.08, -viewEl));
            col = mix(horizonBlend, groundAmb * 0.45, gDepth);
          }

          // Suppress tiny negative values and apply subtle atmospheric blue zenith depth
          col = max(col, vec3(0.0));
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
    const domeMesh = new THREE.Mesh(new THREE.SphereGeometry(SKY_DOME_RADIUS, 64, 48), this.domeMat);
    domeMesh.renderOrder = -120;
    domeMesh.frustumCulled = false;
    this.group.add(domeMesh);

    // 2. Relative-Brightness Starfield (vanishes in daylight, dims under bright Moon)
    const starCount = 3_600;
    const positions = new Float32Array(starCount * 3);
    const colors = new Float32Array(starCount * 3);
    const sizes = new Float32Array(starCount);
    const mags = new Float32Array(starCount);

    let seed = 88317;
    const rand = () => {
      seed = (seed * 16807) % 2147483647;
      return (seed - 1) / 2147483646;
    };

    for (let i = 0; i < starCount; i++) {
      const u = rand() * 2 - 1;
      const phi = rand() * Math.PI * 2;
      const rXY = Math.sqrt(Math.max(0, 1 - u * u));
      positions[i * 3] = SKY_DOME_RADIUS * 0.98 * rXY * Math.cos(phi);
      positions[i * 3 + 1] = SKY_DOME_RADIUS * 0.98 * u;
      positions[i * 3 + 2] = SKY_DOME_RADIUS * 0.98 * rXY * Math.sin(phi);

      const brightness = Math.pow(rand(), 2.9); // Few bright stars, many faint
      mags[i] = brightness;
      const tint = rand();
      let cr = 1, cg = 1, cb = 1;
      if (tint < 0.2) {
        cr = 0.72; cg = 0.85; cb = 1.0;
      } else if (tint < 0.75) {
        cr = 0.96; cg = 0.97; cb = 1.0;
      } else {
        cr = 1.0; cg = 0.86; cb = 0.68;
      }
      const amp = 0.25 + brightness * 1.1;
      colors[i * 3] = cr * amp;
      colors[i * 3 + 1] = cg * amp;
      colors[i * 3 + 2] = cb * amp;
      sizes[i] = 1.0 + Math.pow(brightness, 1.5) * 2.8;
    }

    const starGeo = new THREE.BufferGeometry();
    starGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    starGeo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    starGeo.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));
    starGeo.setAttribute('aMag', new THREE.BufferAttribute(mags, 1));

    this.starMat = new THREE.ShaderMaterial({
      transparent: true,
      depthTest: false,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      vertexColors: true,
      uniforms: {
        uVisibility: { value: 0.0 },
        uUp: { value: new THREE.Vector3(1, 0, 0) },
      },
      vertexShader: /* glsl */ `
        attribute float aSize;
        attribute float aMag;
        varying vec3 vColor;
        varying float vHorVis;
        uniform vec3 uUp;
        void main() {
          vColor = color;
          vec3 worldDir = normalize((modelMatrix * vec4(position, 0.0)).xyz);
          float el = dot(worldDir, normalize(uUp));
          // Atmospheric extinction near horizon + clip below 0°
          vHorVis = smoothstep(0.0, 0.16, el) * (0.45 + 0.55 * aMag);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = aSize;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uVisibility;
        varying vec3 vColor;
        varying float vHorVis;
        void main() {
          float alpha = uVisibility * vHorVis;
          if (alpha < 0.01) discard;
          vec2 p = gl_PointCoord - 0.5;
          float d = dot(p, p);
          if (d > 0.25) discard;
          float shape = exp(-d * 17.0);
          gl_FragColor = vec4(vColor * alpha * shape, alpha * shape);
        }
      `,
    });
    this.starField = new THREE.Points(starGeo, this.starMat);
    this.starField.renderOrder = -115;
    this.starField.frustumCulled = false;
    this.group.add(this.starField);

    // 3. Atmospheric Sun Disc & Corona (horizon-clipped & reddened near horizon)
    const sunDiscR = SKY_DOME_RADIUS * 0.96 * Math.tan(SUN_ANGULAR_DIAMETER_RAD * 0.5);
    this.sunMat = new THREE.ShaderMaterial({
      transparent: true,
      depthTest: false,
      depthWrite: false,
      uniforms: {
        uUp: { value: new THREE.Vector3(1, 0, 0) },
        uTint: { value: new THREE.Color(1, 0.98, 0.92) },
      },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        varying vec3 vWorldDir;
        void main() {
          vUv = uv;
          vec4 wPos = modelMatrix * vec4(position, 1.0);
          vWorldDir = normalize(wPos.xyz);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 uUp;
        uniform vec3 uTint;
        varying vec2 vUv;
        varying vec3 vWorldDir;
        void main() {
          if (dot(normalize(vWorldDir), normalize(uUp)) < -0.002) discard;
          vec2 p = (vUv - 0.5) * 2.2;
          float r = length(p);
          float disc = 1.0 - smoothstep(0.9, 1.02, r);
          if (disc < 0.01) discard;
          float mu = sqrt(max(0.0, 1.0 - min(r * r, 1.0)));
          vec3 col = mix(uTint * vec3(1.0, 0.85, 0.65), uTint, pow(mu, 0.4));
          gl_FragColor = vec4(col * 2.2, disc);
        }
      `,
    });
    this.sunMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(sunDiscR * 2.2, sunDiscR * 2.2),
      this.sunMat,
    );
    this.sunMesh.renderOrder = -110;
    this.sunMesh.frustumCulled = false;
    this.group.add(this.sunMesh);

    this.sunGlowMat = new THREE.ShaderMaterial({
      transparent: true,
      depthTest: false,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uUp: { value: new THREE.Vector3(1, 0, 0) },
        uOpacity: { value: 1.0 },
        uTint: { value: new THREE.Color(1, 0.92, 0.72) },
      },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        varying vec3 vWorldDir;
        void main() {
          vUv = uv;
          vec4 wPos = modelMatrix * vec4(position, 1.0);
          vWorldDir = normalize(wPos.xyz);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 uUp;
        uniform float uOpacity;
        uniform vec3 uTint;
        varying vec2 vUv;
        varying vec3 vWorldDir;
        void main() {
          float el = dot(normalize(vWorldDir), normalize(uUp));
          float hFade = smoothstep(-0.02, 0.03, el);
          if (hFade < 0.01) discard;
          vec2 p = (vUv - 0.5) * 2.0;
          float r = length(p);
          if (r > 1.0) discard;
          float glow = (exp(-r * 6.0) * 0.55 + exp(-r * 18.0) * 0.85) * uOpacity * hFade;
          gl_FragColor = vec4(uTint * glow, glow);
        }
      `,
    });
    this.sunGlowMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(sunDiscR * 18, sunDiscR * 18),
      this.sunGlowMat,
    );
    this.sunGlowMesh.renderOrder = -111;
    this.sunGlowMesh.frustumCulled = false;
    this.group.add(this.sunGlowMesh);

    // 4. Phase-Shaded Moon Disc (AdditiveBlending so daytime blue sky shows through unlit crescent!)
    const moonTex = new THREE.TextureLoader().load('./textures/moon.jpg');
    moonTex.colorSpace = THREE.SRGBColorSpace;
    const moonDiscR = SKY_DOME_RADIUS * 0.95 * Math.tan(MOON_ANGULAR_DIAMETER_RAD * 0.5);

    this.moonMat = new THREE.ShaderMaterial({
      transparent: true,
      depthTest: false,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uMoonMap: { value: moonTex },
        uSunLocal: { value: new THREE.Vector3(1, 0, 0) },
        uUp: { value: new THREE.Vector3(1, 0, 0) },
        uBrightness: { value: 1.0 },
      },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        varying vec3 vWorldDir;
        void main() {
          vUv = uv;
          vec4 wPos = modelMatrix * vec4(position, 1.0);
          vWorldDir = normalize(wPos.xyz);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform sampler2D uMoonMap;
        uniform vec3 uSunLocal;
        uniform vec3 uUp;
        uniform float uBrightness;
        varying vec2 vUv;
        varying vec3 vWorldDir;
        void main() {
          float el = dot(normalize(vWorldDir), normalize(uUp));
          if (el < -0.002) discard;
          vec2 p = (vUv - 0.5) * 2.05;
          float r2 = dot(p, p);
          if (r2 > 1.0) discard;
          float edge = 1.0 - smoothstep(0.94, 1.0, sqrt(r2));
          vec3 N = normalize(vec3(p.x, p.y, sqrt(max(0.0, 1.0 - r2))));
          float ndl = max(dot(N, normalize(uSunLocal)), 0.0);
          // Slight horizon reddening for low Moon
          vec3 horTint = mix(vec3(1.0, 0.78, 0.58), vec3(1.0, 0.99, 0.96), smoothstep(0.0, 0.24, el));
          vec3 tex = texture2D(uMoonMap, vUv).rgb;
          // At night show very subtle earthshine; in daytime ONLY sunlit phase adds onto sky!
          vec3 col = tex * horTint * ndl * uBrightness * smoothstep(-0.002, 0.03, el);
          gl_FragColor = vec4(col, edge * ndl);
        }
      `,
    });
    this.moonMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(moonDiscR * 2.05, moonDiscR * 2.05),
      this.moonMat,
    );
    this.moonMesh.renderOrder = -109;
    this.moonMesh.frustumCulled = false;
    this.group.add(this.moonMesh);

    this.moonGlowMat = new THREE.ShaderMaterial({
      transparent: true,
      depthTest: false,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uUp: { value: new THREE.Vector3(1, 0, 0) },
        uOpacity: { value: 0.5 },
      },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        varying vec3 vWorldDir;
        void main() {
          vUv = uv;
          vec4 wPos = modelMatrix * vec4(position, 1.0);
          vWorldDir = normalize(wPos.xyz);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 uUp;
        uniform float uOpacity;
        varying vec2 vUv;
        varying vec3 vWorldDir;
        void main() {
          float el = dot(normalize(vWorldDir), normalize(uUp));
          float hFade = smoothstep(-0.01, 0.05, el);
          if (hFade < 0.01) discard;
          vec2 p = (vUv - 0.5) * 2.0;
          float r = length(p);
          if (r > 1.0) discard;
          float glow = exp(-r * 6.5) * uOpacity * hFade;
          gl_FragColor = vec4(vec3(0.75, 0.84, 1.0) * glow, glow);
        }
      `,
    });
    this.moonGlowMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(moonDiscR * 12, moonDiscR * 12),
      this.moonGlowMat,
    );
    this.moonGlowMesh.renderOrder = -110;
    this.moonGlowMesh.frustumCulled = false;
    this.group.add(this.moonGlowMesh);

    // 5. Physically Shaded 1:1 Optical Orbital Ring Arc Material
    this.ringArcMat = new THREE.ShaderMaterial({
      transparent: true,
      depthTest: false,
      depthWrite: false,
      side: THREE.DoubleSide,
      uniforms: {
        uSunDir: { value: new THREE.Vector3(1, 0, 0) },
        uUp: { value: new THREE.Vector3(1, 0, 0) },
        uTime: { value: 0 },
      },
      vertexShader: /* glsl */ `
        attribute vec3 aEcefPos;
        attribute float aEdge;
        attribute float aArcU;
        attribute vec3 aViewDir;

        varying float vEdge;
        varying float vArcU;
        varying float vSunLit;
        varying float vPenumbra;
        varying float vEl;
        varying float vPhase;
        uniform vec3 uSunDir;
        uniform vec3 uUp;

        void main() {
          vEdge = aEdge;
          vArcU = aArcU;

          // Exact analytical Earth umbra / penumbra test at this point on R_RING
          vec3 L = normalize(uSunDir);
          float proj = dot(aEcefPos, L);
          float lit = 1.0;
          float pen = 0.0;
          if (proj < 0.0) {
            float rSq = dot(aEcefPos, aEcefPos);
            float perp = sqrt(max(0.0, rSq - proj * proj));
            float behind = -proj;
            float earthAng = asin(min(1.0, 6371000.0 / max(behind, 6371001.0)));
            float limbAng = atan(perp, behind);
            lit = smoothstep(earthAng - 0.006, earthAng + 0.006, limbAng);
            pen = exp(-pow((limbAng - earthAng) / 0.011, 2.0));
          }
          vSunLit = lit;
          vPenumbra = pen;

          vec3 V = normalize(aViewDir);
          vEl = dot(V, normalize(uUp));
          // Subtle solar phase forward/back reflectance boost
          vPhase = 0.72 + 0.52 * max(dot(V, L), 0.0);

          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 uSunDir;
        uniform vec3 uUp;
        uniform float uTime;

        varying float vEdge;
        varying float vArcU;
        varying float vSunLit;
        varying float vPenumbra;
        varying float vEl;
        varying float vPhase;

        void main() {
          // Clip cleanly at the horizon and fade gently through low atmospheric airmass
          float horFade = smoothstep(0.0, 0.085, vEl);
          if (horFade < 0.01) discard;

          float dist = abs(vEdge);
          float core = exp(-pow(dist / 0.24, 2.0));
          float halo = exp(-pow(dist / 0.72, 2.0)) * 0.42;

          float sunEl = dot(normalize(uSunDir), normalize(uUp));
          float dayAmt = smoothstep(-0.08, 0.22, sunEl);

          // Sunlit filament color: crisp silver-white in day, blazing warm-white in twilight, copper-gold in penumbra
          vec3 penColor = vec3(1.0, 0.46, 0.16);
          vec3 sunlitCol = mix(vec3(1.0, 0.96, 0.88), vec3(0.96, 0.98, 1.0), dayAmt) * vPhase;
          sunlitCol = mix(sunlitCol, penColor * 1.15, vPenumbra * 0.72);

          // Night / Earth-umbra silhouette: zero blinking light pollution (faint cool Earthshine steel only)
          vec3 shadowCol = vec3(0.14, 0.21, 0.32) * (0.28 + 0.35 * (1.0 - dayAmt));

          vec3 col = mix(shadowCol, sunlitCol, vSunLit);

          // Eye-adapted relative alpha:
          // - Delicate bright filament against bright blue day sky
          // - Vivid glowing luminous band across twilight/night skies when sunlit!
          float sunlitAlpha = mix(1.0, 0.74, dayAmt) * (core + halo * mix(0.85, 0.28, dayAmt));
          float shadowAlpha = mix(0.42, 0.14, dayAmt) * (core * 0.58);
          float alpha = mix(shadowAlpha, sunlitAlpha, vSunLit) * horFade;

          // Brighten twilight sunlit ring perceptually against dark sky
          float boost = mix(1.45, 1.05, dayAmt) * vSunLit + (1.0 - vSunLit);
          gl_FragColor = vec4(col * boost, clamp(alpha, 0.0, 1.0));
        }
      `,
    });
  }

  setVisible(visible: boolean): void {
    this.group.visible = visible;
  }

  setObserver(latDeg: number, lonDeg: number): void {
    this.obsLatRad = latDeg * DEG2RAD;
    this.obsLonRad = lonDeg * DEG2RAD;
    ecefFromLatLonAlt(this.obsLatRad, this.obsLonRad, 2, this.obsPos);
    const basis = localBasisAtECEF(this.obsPos);
    this.obsUp.copy(basis.up);
    this.obsNorth.copy(basis.north);
    this.obsEast.copy(basis.east);

    this.rebuildRingArc(latDeg, lonDeg);
  }

  private rebuildRingArc(latDeg: number, lonDeg: number): void {
    if (this.ringArcMesh) {
      this.group.remove(this.ringArcMesh);
      this.ringArcMesh.geometry.dispose();
      this.ringArcMesh = null;
    }
    this.arcPointsECEF = [];

    const vis = computeRingVisibility(latDeg, lonDeg);
    if (!vis.hasLineOfSight) return;

    const samples = 240;
    const halfSpanRad = (vis.visibleLonHalfSpanDeg + 1.5) * DEG2RAD;

    const positions = new Float32Array((samples + 1) * 2 * 3);
    const ecefAttrs = new Float32Array((samples + 1) * 2 * 3);
    const viewDirAttrs = new Float32Array((samples + 1) * 2 * 3);
    const edgeAttrs = new Float32Array((samples + 1) * 2);
    const arcUAttrs = new Float32Array((samples + 1) * 2);
    const indices: number[] = [];

    const tmpRing = new THREE.Vector3();
    const tmpNext = new THREE.Vector3();
    const tmpPrev = new THREE.Vector3();
    const dir = new THREE.Vector3();
    const dirNext = new THREE.Vector3();
    const dirPrev = new THREE.Vector3();
    const tangent = new THREE.Vector3();
    const side = new THREE.Vector3();

    for (let i = 0; i <= samples; i++) {
      const u = i / samples;
      const dLon = -halfSpanRad + u * 2 * halfSpanRad;
      const lon = this.obsLonRad + dLon;

      ecefEquatorial(R_RING, lon, tmpRing);
      ecefEquatorial(R_RING, lon + 0.002, tmpNext);
      ecefEquatorial(R_RING, lon - 0.002, tmpPrev);

      this.arcPointsECEF.push(tmpRing.clone());

      const slantM = tmpRing.distanceTo(this.obsPos);
      dir.copy(tmpRing).sub(this.obsPos).normalize();
      dirNext.copy(tmpNext).sub(this.obsPos).normalize();
      dirPrev.copy(tmpPrev).sub(this.obsPos).normalize();

      tangent.copy(dirNext).sub(dirPrev).normalize();
      side.crossVectors(tangent, dir).normalize();

      // Optical angular width scales inversely with slant range with minimum legible width (~0.24° half-width)
      const halfWidthM = Math.max(
        RING_SKY_RADIUS * 0.0042,
        Math.min(RING_SKY_RADIUS * 0.0115, (RING_SKY_RADIUS * 1_650) / Math.max(slantM, 140_000)),
      );

      const centerOnDome = dir.clone().multiplyScalar(RING_SKY_RADIUS);

      for (let s = 0; s < 2; s++) {
        const edge = s === 0 ? -1 : 1;
        const vIdx = i * 2 + s;
        positions[vIdx * 3] = centerOnDome.x + side.x * halfWidthM * edge;
        positions[vIdx * 3 + 1] = centerOnDome.y + side.y * halfWidthM * edge;
        positions[vIdx * 3 + 2] = centerOnDome.z + side.z * halfWidthM * edge;

        ecefAttrs[vIdx * 3] = tmpRing.x;
        ecefAttrs[vIdx * 3 + 1] = tmpRing.y;
        ecefAttrs[vIdx * 3 + 2] = tmpRing.z;

        viewDirAttrs[vIdx * 3] = dir.x;
        viewDirAttrs[vIdx * 3 + 1] = dir.y;
        viewDirAttrs[vIdx * 3 + 2] = dir.z;

        edgeAttrs[vIdx] = edge;
        arcUAttrs[vIdx] = u;
      }

      if (i < samples) {
        const a = i * 2;
        const b = a + 1;
        const c = a + 2;
        const d = a + 3;
        indices.push(a, c, b, b, c, d);
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('aEcefPos', new THREE.BufferAttribute(ecefAttrs, 3));
    geo.setAttribute('aViewDir', new THREE.BufferAttribute(viewDirAttrs, 3));
    geo.setAttribute('aEdge', new THREE.BufferAttribute(edgeAttrs, 1));
    geo.setAttribute('aArcU', new THREE.BufferAttribute(arcUAttrs, 1));
    geo.setIndex(indices);

    this.ringArcMesh = new THREE.Mesh(geo, this.ringArcMat);
    this.ringArcMesh.renderOrder = -95;
    this.ringArcMesh.frustumCulled = false;
    this.group.add(this.ringArcMesh);
  }

  /** Fraction [0, 1] of the currently visible ring arc receiving direct sunlight. */
  getRingSunlitFraction(sunDirECEF: THREE.Vector3): number {
    if (this.arcPointsECEF.length === 0) return 0;
    let total = 0;
    for (let i = 0; i < this.arcPointsECEF.length; i += 4) {
      total += computeEarthShadowIllumination(this.arcPointsECEF[i], sunDirECEF);
    }
    const count = Math.ceil(this.arcPointsECEF.length / 4);
    return count > 0 ? total / count : 0;
  }

  update(
    gmstRad: number,
    sunDirECEF: THREE.Vector3,
    moonDirECEF: THREE.Vector3,
    moonIllum: number,
    dtReal: number,
  ): void {
    if (!this.group.visible) return;
    this.elapsedS += dtReal;

    const sunEl = sunDirECEF.dot(this.obsUp);
    const moonEl = moonDirECEF.dot(this.obsUp);

    // 1. Sky Dome
    this.domeMat.uniforms.uSunDir.value.copy(sunDirECEF);
    this.domeMat.uniforms.uMoonDir.value.copy(moonDirECEF);
    this.domeMat.uniforms.uMoonIllum.value = moonIllum;
    this.domeMat.uniforms.uUp.value.copy(this.obsUp);

    // 2. Relative-brightness Stars (fade out completely in twilight/day, slightly dimmed by bright Moon)
    // NOTE: THREE.MathUtils.smoothstep requires min < max, so invert with (1 - smoothstep(x, low, high)).
    this.starField.rotation.y = gmstRad;
    const sunStarVis = 1.0 - THREE.MathUtils.smoothstep(sunEl, -0.22, 0.02);
    const moonWash = THREE.MathUtils.clamp(moonEl, 0, 1) * moonIllum * 0.52;
    this.starMat.uniforms.uVisibility.value = sunStarVis * (1 - moonWash);
    this.starMat.uniforms.uUp.value.copy(this.obsUp);

    // 3. Sun Disc + Corona
    const sunDist = SKY_DOME_RADIUS * 0.96;
    this.sunMesh.position.copy(sunDirECEF).multiplyScalar(sunDist);
    this.sunMesh.lookAt(0, 0, 0);
    this.sunGlowMesh.position.copy(sunDirECEF).multiplyScalar(sunDist);
    this.sunGlowMesh.lookAt(0, 0, 0);

    const sunTint = new THREE.Color().lerpColors(
      new THREE.Color(1.0, 0.48, 0.18),
      new THREE.Color(1.0, 0.98, 0.92),
      THREE.MathUtils.smoothstep(sunEl, -0.02, 0.25),
    );
    this.sunMat.uniforms.uUp.value.copy(this.obsUp);
    this.sunMat.uniforms.uTint.value.copy(sunTint);
    this.sunGlowMat.uniforms.uUp.value.copy(this.obsUp);
    this.sunGlowMat.uniforms.uTint.value.copy(sunTint);
    this.sunGlowMat.uniforms.uOpacity.value = sunEl > -0.03 ? 1.0 : 0.0;

    // 4. Phase-Shaded Moon Disc + Halo
    const moonDist = SKY_DOME_RADIUS * 0.95;
    this.moonMesh.position.copy(moonDirECEF).multiplyScalar(moonDist);
    this.moonMesh.lookAt(0, 0, 0);
    this.moonGlowMesh.position.copy(moonDirECEF).multiplyScalar(moonDist);
    this.moonGlowMesh.lookAt(0, 0, 0);

    const invMoonQ = this.moonMesh.quaternion.clone().invert();
    const sunLocal = sunDirECEF.clone().applyQuaternion(invMoonQ);
    this.moonMat.uniforms.uSunLocal.value.copy(sunLocal);
    this.moonMat.uniforms.uUp.value.copy(this.obsUp);
    // Brighter relative to night sky; subtle realistic daylight crescent against blue sky
    const nightWeight = 1.0 - THREE.MathUtils.smoothstep(sunEl, -0.18, 0.05);
    const moonNightBoost = THREE.MathUtils.lerp(0.68, 1.45, nightWeight);
    this.moonMat.uniforms.uBrightness.value = moonNightBoost;

    this.moonGlowMat.uniforms.uUp.value.copy(this.obsUp);
    this.moonGlowMat.uniforms.uOpacity.value =
      moonIllum * (1.0 - THREE.MathUtils.smoothstep(sunEl, -0.16, 0.04)) * 0.65;

    // 5. Optical Orbital Ring Arc
    this.ringArcMat.uniforms.uSunDir.value.copy(sunDirECEF);
    this.ringArcMat.uniforms.uUp.value.copy(this.obsUp);
    this.ringArcMat.uniforms.uTime.value = this.elapsedS;
  }
}
