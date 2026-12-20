import * as THREE from 'three';
import { R_EARTH } from '../physics/constants';

export type QualityTier = 'low' | 'high' | 'ultra';

export interface QualityInfo {
  tier: QualityTier;
  label: string;
  shortLabel: string;
  effectiveRes: '2K' | '4K' | '8K';
  clampedFrom8K: boolean;
}

interface TierConfig {
  label: string;
  shortLabel: string;
  res: '2K' | '4K' | '8K';
  dayUrl: string;
  nightUrl: string;
  cloudUrl: string;
  maxAniso: number;
  surfSegsW: number;
  surfSegsH: number;
  cloudSegsW: number;
  cloudSegsH: number;
}

const TIER_CONFIGS: Record<QualityTier, TierConfig> = {
  low: {
    label: 'Standard (2K)',
    shortLabel: '2K · Std',
    res: '2K',
    dayUrl: './textures/earth_day_2k.jpg',
    nightUrl: './textures/earth_night_2k.jpg',
    cloudUrl: './textures/earth_clouds_2k.jpg',
    maxAniso: 4,
    surfSegsW: 96,
    surfSegsH: 48,
    cloudSegsW: 64,
    cloudSegsH: 32,
  },
  high: {
    label: 'High (4K)',
    shortLabel: '4K · High',
    res: '4K',
    dayUrl: './textures/earth_day_4k.jpg',
    nightUrl: './textures/earth_night_4k.jpg',
    cloudUrl: './textures/earth_clouds_4k.jpg',
    maxAniso: 8,
    surfSegsW: 144,
    surfSegsH: 72,
    cloudSegsW: 96,
    cloudSegsH: 48,
  },
  ultra: {
    label: 'Ultra (8K)',
    shortLabel: '8K · Ultra',
    res: '8K',
    dayUrl: './textures/earth_day.jpg',
    nightUrl: './textures/earth_night.jpg',
    cloudUrl: './textures/earth_clouds.jpg',
    maxAniso: 16,
    surfSegsW: 192,
    surfSegsH: 96,
    cloudSegsW: 128,
    cloudSegsH: 64,
  },
};

export class EarthSystem {
  public readonly group = new THREE.Group();
  public readonly worldPos = new THREE.Vector3(0, 0, 0);

  private surfaceMesh: THREE.Mesh;
  private cloudMesh: THREE.Mesh;
  private atmoMesh: THREE.Mesh;

  private surfaceMat: THREE.ShaderMaterial;
  private cloudMat: THREE.ShaderMaterial;
  private atmoMat: THREE.ShaderMaterial;

  private loader = new THREE.TextureLoader();
  private maxAnisotropy: number;
  private maxTextureSize: number;
  private onLoadingChange?: (loading: boolean, tier: QualityTier) => void;
  private currentTier: QualityTier;
  private currentInfo: QualityInfo;
  private loadGeneration = 0;

  private currentDayTex: THREE.Texture | null = null;
  private currentNightTex: THREE.Texture | null = null;
  private currentCloudTex: THREE.Texture | null = null;

  private cloudDriftRad = 0;

  constructor(
    maxAnisotropy: number,
    maxTextureSize = 8192,
    initialQuality: QualityTier = 'low',
    onLoadingChange?: (loading: boolean, tier: QualityTier) => void,
  ) {
    this.maxAnisotropy = maxAnisotropy;
    this.maxTextureSize = maxTextureSize;
    this.onLoadingChange = onLoadingChange;
    this.currentTier = initialQuality;

    const { cfg, clampedFrom8K } = this.resolveTierConfig(initialQuality);
    this.currentInfo = {
      tier: initialQuality,
      label: cfg.label,
      shortLabel: cfg.shortLabel,
      effectiveRes: cfg.res,
      clampedFrom8K,
    };

    const loadShared = (url: string) => {
      const tex = this.loader.load(url);
      tex.wrapS = THREE.RepeatWrapping;
      tex.wrapT = THREE.ClampToEdgeWrapping;
      tex.anisotropy = Math.min(cfg.maxAniso, maxAnisotropy);
      return tex;
    };

    const initialDayTex = this.loadTierTex(cfg.dayUrl, true, cfg.maxAniso);
    const initialNightTex = this.loadTierTex(cfg.nightUrl, true, cfg.maxAniso);
    const initialCloudTex = this.loadTierTex(cfg.cloudUrl, false, cfg.maxAniso);
    this.currentDayTex = initialDayTex;
    this.currentNightTex = initialNightTex;
    this.currentCloudTex = initialCloudTex;

    const specTex = loadShared('./textures/earth_specular.jpg');
    const normalTex = loadShared('./textures/earth_normal.jpg');

    // 1. Earth Surface Shader (day albedo, night lights, ocean specular, normal relief, twilight, Rayleigh limb)
    this.surfaceMat = new THREE.ShaderMaterial({
      uniforms: {
        uDayMap: { value: initialDayTex },
        uNightMap: { value: initialNightTex },
        uSpecMap: { value: specTex },
        uNormalMap: { value: normalTex },
        uSunDir: { value: new THREE.Vector3(1, 0, 0) },
      },
      vertexShader: /* glsl */ `
        #include <common>
        #include <logdepthbuf_pars_vertex>
        varying vec2 vUv;
        varying vec3 vWorldNormal;
        varying vec3 vViewDir;

        void main() {
          vUv = uv;
          vWorldNormal = normalize(mat3(modelMatrix) * normal);
          vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
          // Camera is at world origin (0,0,0), so vector from vertex to camera is -worldPos
          vec4 wPos = modelMatrix * vec4(position, 1.0);
          vViewDir = normalize(-wPos.xyz);
          gl_Position = projectionMatrix * mvPos;
          #include <logdepthbuf_vertex>
        }
      `,
      fragmentShader: /* glsl */ `
        #include <common>
        #include <logdepthbuf_pars_fragment>

        uniform sampler2D uDayMap;
        uniform sampler2D uNightMap;
        uniform sampler2D uSpecMap;
        uniform sampler2D uNormalMap;
        uniform vec3 uSunDir;

        varying vec2 vUv;
        varying vec3 vWorldNormal;
        varying vec3 vViewDir;

        void main() {
          #include <logdepthbuf_fragment>

          vec3 N = normalize(vWorldNormal);
          vec3 V = normalize(vViewDir);
          vec3 L = normalize(uSunDir);

          // Construct tangent frame on sphere for subtle topographic bump relief
          vec3 up = abs(N.y) < 0.99 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
          vec3 T = normalize(cross(up, N));
          vec3 B = cross(N, T);
          vec3 mapN = texture2D(uNormalMap, vUv).rgb * 2.0 - 1.0;
          vec3 bumpedN = normalize(N + (T * mapN.x + B * mapN.y) * 0.45);

          float ndl = dot(N, L);
          float ndlBump = dot(bumpedN, L);
          float ndv = max(dot(N, V), 0.0);

          vec3 dayColor = texture2D(uDayMap, vUv).rgb;
          vec3 nightColor = texture2D(uNightMap, vUv).rgb;
          float specMask = texture2D(uSpecMap, vUv).r;

          // Smooth day/night terminator
          float dayFactor = smoothstep(-0.18, 0.22, ndl);
          float diffuse = max(ndlBump, 0.0) * 1.12 + 0.025;

          // Subtle ocean enhancement & specular glint
          vec3 dayLit = dayColor * diffuse;
          // Sun glint on oceans
          vec3 H = normalize(L + V);
          float specPow = mix(24.0, 72.0, specMask);
          float spec = pow(max(dot(bumpedN, H), 0.0), specPow) * specMask * smoothstep(-0.02, 0.15, ndl);
          dayLit += vec3(1.0, 0.95, 0.85) * spec * 0.55;

          // Warm twilight scattering band along the terminator
          float twilight = exp(-pow((ndl + 0.02) / 0.14, 2.0));
          dayLit += vec3(0.32, 0.12, 0.03) * twilight * (0.28 + 0.35 * specMask);

          // Grazing aerial perspective (Rayleigh blue haze on daylight side)
          float fresnel = pow(1.0 - ndv, 3.6);
          vec3 hazeColor = vec3(0.22, 0.52, 0.98);
          float sunSide = smoothstep(-0.28, 0.35, ndl);
          dayLit = mix(dayLit, hazeColor * 0.95, fresnel * 0.62 * sunSide);

          // Night side: subtle blue Earthshine ambient + warm golden city lights
          float nightMask = smoothstep(0.14, -0.22, ndl);
          vec3 nightLit = dayColor * vec3(0.015, 0.022, 0.04) + nightColor * vec3(1.18, 0.92, 0.58) * nightMask * 1.45;

          vec3 finalColor = mix(nightLit, dayLit, dayFactor);
          // Also allow faint city lights peeking slightly into civil twilight
          finalColor += nightColor * vec3(1.0, 0.78, 0.45) * (1.0 - smoothstep(-0.08, 0.06, ndl)) * 0.35;

          gl_FragColor = vec4(finalColor, 1.0);
        }
      `,
    });

    const earthGeo = new THREE.SphereGeometry(R_EARTH, cfg.surfSegsW, cfg.surfSegsH);
    this.surfaceMesh = new THREE.Mesh(earthGeo, this.surfaceMat);
    this.surfaceMesh.name = 'earth_surface';
    this.surfaceMesh.userData = { inspectId: 'earth' };
    this.group.add(this.surfaceMesh);

    // 2. Cloud Layer (10 km altitude)
    this.cloudMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: {
        uCloudMap: { value: initialCloudTex },
        uSunDir: { value: new THREE.Vector3(1, 0, 0) },
      },
      vertexShader: /* glsl */ `
        #include <common>
        #include <logdepthbuf_pars_vertex>
        varying vec2 vUv;
        varying vec3 vWorldNormal;

        void main() {
          vUv = uv;
          vWorldNormal = normalize(mat3(modelMatrix) * normal);
          vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * mvPos;
          #include <logdepthbuf_vertex>
        }
      `,
      fragmentShader: /* glsl */ `
        #include <common>
        #include <logdepthbuf_pars_fragment>

        uniform sampler2D uCloudMap;
        uniform vec3 uSunDir;

        varying vec2 vUv;
        varying vec3 vWorldNormal;

        void main() {
          #include <logdepthbuf_fragment>

          vec3 N = normalize(vWorldNormal);
          vec3 L = normalize(uSunDir);
          float ndl = dot(N, L);

          float c = texture2D(uCloudMap, vUv).r;
          float alpha = smoothstep(0.18, 0.85, c) * 0.62;
          if (alpha < 0.01) discard;

          float day = smoothstep(-0.22, 0.28, ndl);
          float twilight = exp(-pow((ndl + 0.01) / 0.13, 2.0));
          vec3 cloudCol = mix(vec3(0.012, 0.018, 0.032), vec3(0.96, 0.97, 1.0), day);
          cloudCol += vec3(0.35, 0.14, 0.05) * twilight * 0.45;

          // Fade clouds very gently at extreme close range below 10 km so sea-level looks clear
          gl_FragColor = vec4(cloudCol, alpha);
        }
      `,
    });

    const cloudGeo = new THREE.SphereGeometry(R_EARTH + 10_000, cfg.cloudSegsW, cfg.cloudSegsH);
    this.cloudMesh = new THREE.Mesh(cloudGeo, this.cloudMat);
    this.cloudMesh.name = 'earth_clouds';
    this.group.add(this.cloudMesh);

    // 3. Outer Atmospheric Scattering Halo (BackSide additive Fresnel / Rayleigh limb)
    this.atmoMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uSunDir: { value: new THREE.Vector3(1, 0, 0) },
      },
      vertexShader: /* glsl */ `
        #include <common>
        #include <logdepthbuf_pars_vertex>
        varying vec3 vWorldNormal;
        varying vec3 vViewDir;

        void main() {
          vWorldNormal = normalize(mat3(modelMatrix) * normal);
          vec4 wPos = modelMatrix * vec4(position, 1.0);
          vViewDir = normalize(-wPos.xyz);
          vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * mvPos;
          #include <logdepthbuf_vertex>
        }
      `,
      fragmentShader: /* glsl */ `
        #include <common>
        #include <logdepthbuf_pars_fragment>

        uniform vec3 uSunDir;
        varying vec3 vWorldNormal;
        varying vec3 vViewDir;

        void main() {
          #include <logdepthbuf_fragment>

          // BackSide sphere: outward normal faces away from camera near center, grazing at limb
          vec3 N = normalize(vWorldNormal);
          vec3 V = normalize(vViewDir);
          vec3 L = normalize(uSunDir);

          float rim = 1.0 - max(dot(-N, V), 0.0);
          float glow = pow(clamp(rim, 0.0, 1.0), 3.6);

          float ndl = dot(N, L);
          float sunFactor = smoothstep(-0.32, 0.45, ndl);
          float terminatorWarm = exp(-pow((ndl + 0.04) / 0.22, 2.0));

          vec3 dayCol = vec3(0.24, 0.56, 1.0);
          vec3 sunsetCol = vec3(0.95, 0.42, 0.14);
          vec3 col = mix(dayCol, sunsetCol, terminatorWarm * 0.45);

          float alpha = glow * (0.045 + 0.85 * sunFactor);
          gl_FragColor = vec4(col * alpha * 1.15, alpha);
        }
      `,
    });

    const atmoGeo = new THREE.SphereGeometry(R_EARTH + 125_000, cfg.cloudSegsW, cfg.cloudSegsH);
    this.atmoMesh = new THREE.Mesh(atmoGeo, this.atmoMat);
    this.atmoMesh.name = 'earth_atmosphere';
    this.group.add(this.atmoMesh);
  }

  private resolveTierConfig(tier: QualityTier): { cfg: TierConfig; clampedFrom8K: boolean } {
    const clampedFrom8K = tier === 'ultra' && this.maxTextureSize < 8192;
    const cfg = clampedFrom8K ? TIER_CONFIGS.high : TIER_CONFIGS[tier];
    return { cfg, clampedFrom8K };
  }

  private loadTierTex(url: string, isSRGB: boolean, maxAniso: number): THREE.Texture {
    const tex = this.loader.load(url);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.anisotropy = Math.min(maxAniso, this.maxAnisotropy);
    if (isSRGB) tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  private loadTexAsync(url: string, isSRGB: boolean, maxAniso: number): Promise<THREE.Texture> {
    return new Promise((resolve, reject) => {
      this.loader.load(
        url,
        (tex) => {
          tex.wrapS = THREE.RepeatWrapping;
          tex.wrapT = THREE.ClampToEdgeWrapping;
          tex.anisotropy = Math.min(maxAniso, this.maxAnisotropy);
          if (isSRGB) tex.colorSpace = THREE.SRGBColorSpace;
          resolve(tex);
        },
        undefined,
        reject,
      );
    });
  }

  getQualityInfo(): QualityInfo {
    return this.currentInfo;
  }

  setQuality(tier: QualityTier): QualityInfo {
    const { cfg, clampedFrom8K } = this.resolveTierConfig(tier);
    const info: QualityInfo = {
      tier,
      label: TIER_CONFIGS[tier].label,
      shortLabel: TIER_CONFIGS[tier].shortLabel,
      effectiveRes: cfg.res,
      clampedFrom8K,
    };

    const prevRes = this.currentInfo.effectiveRes;
    this.currentTier = tier;
    this.currentInfo = info;

    // Update shared map anisotropy immediately
    const aniso = Math.min(cfg.maxAniso, this.maxAnisotropy);
    const specMap = this.surfaceMat.uniforms.uSpecMap.value as THREE.Texture | null;
    const normalMap = this.surfaceMat.uniforms.uNormalMap.value as THREE.Texture | null;
    if (specMap) {
      specMap.anisotropy = aniso;
      specMap.needsUpdate = true;
    }
    if (normalMap) {
      normalMap.anisotropy = aniso;
      normalMap.needsUpdate = true;
    }

    // Rebuild sphere geometries cleanly for the tier's vertex budget
    const oldSurf = this.surfaceMesh.geometry;
    this.surfaceMesh.geometry = new THREE.SphereGeometry(R_EARTH, cfg.surfSegsW, cfg.surfSegsH);
    oldSurf.dispose();

    const oldCloud = this.cloudMesh.geometry;
    this.cloudMesh.geometry = new THREE.SphereGeometry(R_EARTH + 10_000, cfg.cloudSegsW, cfg.cloudSegsH);
    oldCloud.dispose();

    const oldAtmo = this.atmoMesh.geometry;
    this.atmoMesh.geometry = new THREE.SphereGeometry(R_EARTH + 125_000, cfg.cloudSegsW, cfg.cloudSegsH);
    oldAtmo.dispose();

    // Only reload texture files if effective resolution actually changed
    if (prevRes === cfg.res) {
      this.onLoadingChange?.(false, tier);
      return info;
    }

    const gen = ++this.loadGeneration;
    this.onLoadingChange?.(true, tier);

    Promise.all([
      this.loadTexAsync(cfg.dayUrl, true, cfg.maxAniso),
      this.loadTexAsync(cfg.nightUrl, true, cfg.maxAniso),
      this.loadTexAsync(cfg.cloudUrl, false, cfg.maxAniso),
    ])
      .then(([dayTex, nightTex, cloudTex]) => {
        if (gen !== this.loadGeneration) {
          dayTex.dispose();
          nightTex.dispose();
          cloudTex.dispose();
          return;
        }
        const prevDay = this.currentDayTex;
        const prevNight = this.currentNightTex;
        const prevCloud = this.currentCloudTex;

        this.currentDayTex = dayTex;
        this.currentNightTex = nightTex;
        this.currentCloudTex = cloudTex;

        this.surfaceMat.uniforms.uDayMap.value = dayTex;
        this.surfaceMat.uniforms.uNightMap.value = nightTex;
        this.cloudMat.uniforms.uCloudMap.value = cloudTex;

        prevDay?.dispose();
        prevNight?.dispose();
        prevCloud?.dispose();

        this.onLoadingChange?.(false, this.currentTier);
      })
      .catch(() => {
        if (gen === this.loadGeneration) {
          this.onLoadingChange?.(false, this.currentTier);
        }
      });

    return info;
  }

  update(
    cameraWorldPos: THREE.Vector3,
    sunDirECEF: THREE.Vector3,
    dtSim: number,
  ): void {
    // Floating origin offset
    this.group.position.copy(this.worldPos).sub(cameraWorldPos);

    this.surfaceMat.uniforms.uSunDir.value.copy(sunDirECEF);
    this.cloudMat.uniforms.uSunDir.value.copy(sunDirECEF);
    this.atmoMat.uniforms.uSunDir.value.copy(sunDirECEF);

    // Gentle cloud drift eastward (~15 m/s)
    this.cloudDriftRad += (dtSim * 15) / R_EARTH;
    this.cloudMesh.rotation.y = this.cloudDriftRad;

    // Fade cloud opacity when camera is inside/below the cloud deck so sea-level views are clean
    const camAlt = cameraWorldPos.length() - R_EARTH;
    if (camAlt < 16_000) {
      const f = Math.max(0.12, Math.min(1, (camAlt - 1_500) / 14_500));
      this.cloudMesh.visible = camAlt > 500;
      this.cloudMat.opacity = f;
    } else {
      this.cloudMesh.visible = true;
    }

    // Hide BackSide halo only if camera is extremely close to sea level where it adds haze artifact
    this.atmoMesh.visible = camAlt > 5_000;
  }
}
