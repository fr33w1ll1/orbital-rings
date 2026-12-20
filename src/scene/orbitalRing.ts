import * as THREE from 'three';
import {
  LANDING_TRACK_NORTH_M,
  LANDING_TRACK_UP_M,
  LAUNCH_TRACK_NORTH_M,
  LAUNCH_TRACK_UP_M,
  R_RING,
  ROTOR_SPEED_REL,
  TRANSIT_TUBE_NORTH_M,
  TRANSIT_TUBE_UP_M,
  ecefEquatorial,
  localBasisAtLon,
  wrapLongitudeRad,
} from '../physics/constants';
import { AerospaceMaterials } from './pbrMaterials';

const ROTOR_PULSE_PERIOD_M = 720.0; // 6 × 120 m segments (exact seamless match)

function createRotorShaderMaterial(phaseOffsetM: number): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uRotorDistM: { value: 0 },
      uSegPhaseM: { value: phaseOffsetM },
      uSunDir: { value: new THREE.Vector3(1, 0, 0) },
      uTimeReal: { value: 0 },
    },
    vertexShader: /* glsl */ `
      #include <common>
      #include <logdepthbuf_pars_vertex>
      varying float vLocalX;
      varying float vTheta;
      varying vec3 vWorldNormal;
      varying vec3 vViewDir;
      varying vec3 vNadir;

      void main() {
        vLocalX = position.x;
        // Angle around cylinder circumference (for subtle longitudinal streak variation)
        vTheta = atan(position.z, position.y);
        vWorldNormal = normalize(mat3(modelMatrix) * normal);
        // segGroup local +Y is exact radial UP, so -Y points straight toward Earth
        vNadir = normalize(mat3(modelMatrix) * vec3(0.0, -1.0, 0.0));
        vec4 wPos = modelMatrix * vec4(position, 1.0);
        vViewDir = normalize(-wPos.xyz);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        #include <logdepthbuf_vertex>
      }
    `,
    fragmentShader: /* glsl */ `
      #include <common>
      #include <logdepthbuf_pars_fragment>

      uniform float uRotorDistM;
      uniform float uSegPhaseM;
      uniform vec3 uSunDir;
      uniform float uTimeReal;

      varying float vLocalX;
      varying float vTheta;
      varying vec3 vWorldNormal;
      varying vec3 vViewDir;
      varying vec3 vNadir;

      void main() {
        #include <logdepthbuf_fragment>

        vec3 N = normalize(vWorldNormal);
        vec3 L = normalize(uSunDir);
        vec3 V = normalize(vViewDir);

        // Exact 1:1 longitudinal coordinate moving Eastward (+X) at true 8,500 m/s:
        float s = mod(vLocalX + uSegPhaseM - uRotorDistM, 720.0);
        if (s < 0.0) s += 720.0;

        // Secondary 360 m harmonic faint streak for extra speed readability
        float s2 = mod(s + 360.0, 720.0);

        // Continuous Mach-25 longitudinal motion-blur steel grain (zero axial roll)
        float grain = 0.5 + 0.5 * sin(vTheta * 20.0);
        float fineStreak = 0.5 + 0.5 * sin(vTheta * 48.0 + 1.3);
        vec3 steelAlbedo = mix(vec3(0.28, 0.31, 0.36), vec3(0.58, 0.62, 0.68), grain * 0.6 + fineStreak * 0.4);

        // Directional Sun lighting + crisp specular streak + subtle blue Earthshine on underside
        float ndl = max(dot(N, L), 0.0);
        vec3 H = normalize(L + V);
        float spec = pow(max(dot(N, H), 0.0), 56.0) * 0.9;
        float earthBounce = max(dot(N, normalize(vNadir)), 0.0) * 0.22;
        vec3 litMetal = steelAlbedo * (0.18 + ndl * 1.18) + vec3(0.32, 0.54, 0.80) * earthBounce + vec3(1.0, 0.98, 0.95) * spec;

        // Subtle warm radiative-cooling steel glow (~550-650 °C operating band, below 770 °C Curie point)
        vec3 thermalGlow = vec3(0.34, 0.10, 0.04) * (0.45 + 0.35 * fineStreak);

        // True-speed 8,500 m/s eastward motion-blurred silvery-amber flux streaks (~130 m optical persistence tail)
        float leadTip = exp(-pow((s - 125.0) / 15.0, 2.0));
        float tailMask = smoothstep(0.0, 122.0, s) * (1.0 - smoothstep(122.0, 142.0, s));
        float streak1 = clamp(leadTip * 1.0 + tailMask * pow(s / 122.0, 1.8) * 0.78, 0.0, 1.15);

        float tail2 = smoothstep(0.0, 95.0, s2) * (1.0 - smoothstep(95.0, 112.0, s2));
        float streak2 = tail2 * pow(s2 / 95.0, 2.0) * 0.42;

        float streakMod = 0.8 + 0.2 * sin(vTheta * 8.0 + uTimeReal * 2.5);
        vec3 pulseCol =
          vec3(0.76, 0.90, 1.0) * streak1 * 1.15 * streakMod +
          vec3(1.0, 0.62, 0.26) * (leadTip * 0.7 + streak2 * 0.75);

        vec3 col = litMetal + thermalGlow + pulseCol;
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
}

interface GlobalChunk {
  group: THREE.Group;
  tubeMesh: THREE.Mesh;
  worldPos: THREE.Vector3;
}

interface HeroSegment {
  group: THREE.Group;
  worldPos: THREE.Vector3;
  rotorMesh: THREE.Mesh;
  solarWingPivot: THREE.Group;
  radiatorPivot: THREE.Group;
}

export class OrbitalRingSystem {
  public readonly group = new THREE.Group();

  private globalChunks: GlobalChunk[] = [];
  private globalGuideMat: THREE.LineBasicMaterial;
  private globalCoreMat: THREE.ShaderMaterial;

  private heroGroup = new THREE.Group();
  private heroSegments: HeroSegment[] = [];
  private heroCenterSlot = Number.NaN;
  private heroVisible = true;

  private rotorPhaseMats: THREE.ShaderMaterial[] = [];

  private guideVisible = true;
  private rotorDistM = 0; // Authoritative float64 rotor displacement modulo ROTOR_PULSE_PERIOD_M
  private realTimeS = 0;

  // Shared hero dimensions — world-fixed periodic slot lattice eliminates panel jumping when panning!
  private readonly totalSlots = Math.round((2 * Math.PI * R_RING) / 120);
  private readonly stepLonRad = (2 * Math.PI) / Math.round((2 * Math.PI * R_RING) / 120);
  private readonly segLenM = ((2 * Math.PI) / Math.round((2 * Math.PI * R_RING) / 120)) * R_RING;
  private readonly segCount = 41; // Total ~4.92 km of crisp detailed structure around camera

  constructor(private mats: AerospaceMaterials) {
    this.group.name = 'orbital_ring_system';
    // 6 seamless phase-locked materials (6 × 120 m = 720 m pulse period)
    for (let p = 0; p < 6; p++) {
      this.rotorPhaseMats.push(createRotorShaderMaterial(p * this.segLenM));
    }

    // 1. Global Ring Core Shader: physically realistic metallic/solar albedo (~0.45) + directional sun + Earthshine + umbra
    this.globalCoreMat = new THREE.ShaderMaterial({
      uniforms: {
        uSunDir: { value: new THREE.Vector3(1, 0, 0) },
      },
      vertexShader: /* glsl */ `
        #include <common>
        #include <logdepthbuf_pars_vertex>
        attribute vec3 aEcefPos;
        varying float vSunLit;
        varying vec3 vWorldNormal;
        varying vec3 vRadialUp;
        uniform vec3 uSunDir;

        void main() {
          // Analytical Earth cylindrical/penumbra shadow test
          float proj = dot(aEcefPos, uSunDir);
          float lit = 1.0;
          if (proj < 0.0) {
            float rSq = dot(aEcefPos, aEcefPos);
            float perp = sqrt(max(0.0, rSq - proj * proj));
            float behind = -proj;
            float earthAng = asin(min(1.0, 6371000.0 / max(behind, 6371001.0)));
            float limbAng = atan(perp, behind);
            lit = smoothstep(earthAng - 0.005, earthAng + 0.005, limbAng);
          }
          vSunLit = lit;
          vWorldNormal = normalize(mat3(modelMatrix) * normal);
          vRadialUp = normalize(aEcefPos);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          #include <logdepthbuf_vertex>
        }
      `,
      fragmentShader: /* glsl */ `
        #include <common>
        #include <logdepthbuf_pars_fragment>
        uniform vec3 uSunDir;
        varying float vSunLit;
        varying vec3 vWorldNormal;
        varying vec3 vRadialUp;
        void main() {
          #include <logdepthbuf_fragment>
          vec3 N = normalize(vWorldNormal);
          vec3 L = normalize(uSunDir);
          // Realistic average orbital structure albedo (~0.44 metallic steel/composite)
          vec3 albedo = vec3(0.42, 0.45, 0.50);
          float ndl = max(dot(N, L), 0.0);
          // Subtle Earthshine bounce on nadir-facing surfaces when sunlit side of Earth is below
          float earthLit = smoothstep(-0.15, 0.25, dot(vRadialUp, L));
          float earthshine = max(dot(N, -vRadialUp), 0.0) * 0.14 * earthLit;
          vec3 col = albedo * (vSunLit * ndl * 1.15 + earthshine + 0.015);
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });

    // Subtle distance visibility guide line (toggleable)
    this.globalGuideMat = new THREE.LineBasicMaterial({
      color: 0x38c9ff,
      transparent: true,
      opacity: 0.42,
      depthWrite: false,
    });

    this.buildGlobalChunks(24);

    // 2. Hero Detailed Segment Modules (true-scale 2.0 m Ø rotor, 4.8 m Ø bearings, 6.0 m transit tubes & rail gauge)
    this.buildHeroSegments();
    this.group.add(this.heroGroup);
  }

  private buildGlobalChunks(chunkCount: number): void {
    const arcSpan = (Math.PI * 2) / chunkCount;
    const stepsPerChunk = 18;

    for (let c = 0; c < chunkCount; c++) {
      const lonStart = c * arcSpan - Math.PI;
      const lonMid = lonStart + arcSpan * 0.5;
      const worldPos = ecefEquatorial(R_RING, lonMid);

      const chunkGroup = new THREE.Group();

      // True-scale ring structural ribbon/tube (12 m radius for visible stator envelope)
      const curvePts: THREE.Vector3[] = [];
      for (let i = 0; i <= stepsPerChunk; i++) {
        const lon = lonStart + (i / stepsPerChunk) * arcSpan;
        curvePts.push(ecefEquatorial(R_RING, lon).sub(worldPos));
      }
      const curve = new THREE.CatmullRomCurve3(curvePts);
      const tubeGeo = new THREE.TubeGeometry(curve, stepsPerChunk, 12, 8, false);

      // Attach authoritative ECEF position per vertex for Earth-shadow shader
      const posAttr = tubeGeo.getAttribute('position');
      const ecefArr = new Float32Array(posAttr.count * 3);
      for (let i = 0; i < posAttr.count; i++) {
        ecefArr[i * 3] = posAttr.getX(i) + worldPos.x;
        ecefArr[i * 3 + 1] = posAttr.getY(i) + worldPos.y;
        ecefArr[i * 3 + 2] = posAttr.getZ(i) + worldPos.z;
      }
      tubeGeo.setAttribute('aEcefPos', new THREE.BufferAttribute(ecefArr, 3));

      const tubeMesh = new THREE.Mesh(tubeGeo, this.globalCoreMat);
      tubeMesh.userData = { inspectId: 'stator' };
      chunkGroup.add(tubeMesh);

      // Subtle guide line (same true-scale 150 km altitude circle)
      const lineGeo = new THREE.BufferGeometry().setFromPoints(curvePts);
      const guideLine = new THREE.Line(lineGeo, this.globalGuideMat);
      guideLine.name = 'ring_guide_line';
      chunkGroup.add(guideLine);

      this.group.add(chunkGroup);
      this.globalChunks.push({ group: chunkGroup, tubeMesh, worldPos });
    }
  }

  private buildHeroSegments(): void {
    // Shared photorealistic aerospace PBR materials (preserving all verified 1:1 dimensions)
    const trussMat = this.mats.titanium;
    const darkMetalMat = this.mats.darkAlloy;
    const mliMat = this.mats.goldMli;
    const coilMat = this.mats.coilCryo;
    const launchRailMat = this.mats.launchRail;
    const landingRailMat = this.mats.landingRail;
    const transitMat = this.mats.transitTube;
    const solarMat = this.mats.solarArray;
    const radiatorMat = this.mats.radiator;

    // Additional structural detail geometries
    const bearingMliGeo = new THREE.CylinderGeometry(2.44, 2.44, 2.6, 20, 1, true);
    bearingMliGeo.rotateZ(Math.PI / 2);
    const bellowsGeo = new THREE.TorusGeometry(3.16, 0.24, 8, 18);
    bellowsGeo.rotateY(Math.PI / 2);
    const diagStrutGeo = new THREE.BoxGeometry(0.4, 28.0, 0.4);
    const tieBracketGeo = new THREE.BoxGeometry(0.85, 0.55, 7.2);

    // Shared geometries (local frame: X = East, Y = Up, Z = South [-North])
    // Realistic mature Paul Birch rotor: 2.0 m Ø (~25 t/m iron/steel -> ~1.0 billion t around 40,972 km)
    const rotorGeo = new THREE.CylinderGeometry(1.0, 1.0, this.segLenM, 20, 1, true);
    rotorGeo.rotateZ(Math.PI / 2);

    // Discrete Armored Magnetic Levitation Bearing Stations (4.8 m Ø, 0.25 m radial maglev clearance)
    const bearingHousingGeo = new THREE.CylinderGeometry(2.4, 2.4, 12, 20, 1, true);
    bearingHousingGeo.rotateZ(Math.PI / 2);
    const bearingCapGeo = new THREE.RingGeometry(1.25, 2.45, 20);
    bearingCapGeo.rotateY(Math.PI / 2);
    const bearingFinGeo = new THREE.BoxGeometry(10.5, 0.28, 8.8);

    // Slim Whipple bumper guard rails framing the open vacuum radiative cooling bays
    const bumperRailGeo = new THREE.BoxGeometry(this.segLenM, 0.22, 0.22);

    const coilGeo = new THREE.TorusGeometry(2.35, 0.28, 8, 22);
    coilGeo.rotateY(Math.PI / 2);

    // 6.0 m Ø vacuum maglev transit tubes (fits 4.8 m capsule + tucked bogies with clean clearance)
    const transitGeo = new THREE.CylinderGeometry(3.0, 3.0, this.segLenM, 16);
    transitGeo.rotateZ(Math.PI / 2);

    const beamLongGeo = new THREE.BoxGeometry(this.segLenM, 0.75, 0.75);
    const crossBeamGeo = new THREE.BoxGeometry(0.65, 0.65, 24);
    // 7.2 m wide deck supporting 6.0 m gauge rails (matching both Launch Cradle and Catch-Sled)
    const trackBeamGeo = new THREE.BoxGeometry(this.segLenM, 1.3, 7.2);
    const railGeo = new THREE.BoxGeometry(this.segLenM, 0.45, 0.55);
    const pylonGeo = new THREE.BoxGeometry(1.15, 16.0, 1.15);

    const solarPanelGeo = new THREE.BoxGeometry(26, 0.32, 62);
    const radiatorPanelGeo = new THREE.BoxGeometry(18, 0.28, 38);
    const mastGeo = new THREE.CylinderGeometry(0.55, 0.55, 16, 8);
    mastGeo.rotateX(Math.PI / 2);

    for (let i = 0; i < this.segCount; i++) {
      const segGroup = new THREE.Group();

      // 1. Bare Exposed Inner Rotor (2.0 m Ø, true 8,500 m/s eastward motion-blur shader!)
      const rotorMesh = new THREE.Mesh(rotorGeo, this.rotorPhaseMats[i % 6]);
      rotorMesh.userData = { inspectId: 'rotor' };
      segGroup.add(rotorMesh);

      // 2. Intermittently Open Magnetic Levitation Bearing Stations (3 per 120 m -> 28 m open cooling bays between each!)
      for (const lx of [-40, 0, 40]) {
        const bearingGroup = new THREE.Group();
        bearingGroup.position.x = lx;
        bearingGroup.userData = { inspectId: 'bearing' };

        const housing = new THREE.Mesh(bearingHousingGeo, darkMetalMat);
        bearingGroup.add(housing);

        // Crinkled gold Kapton MLI cryogenic instrument collar band
        const mliBand = new THREE.Mesh(bearingMliGeo, mliMat);
        bearingGroup.add(mliBand);

        for (const endX of [-6, 6]) {
          const cap = new THREE.Mesh(bearingCapGeo, darkMetalMat);
          cap.position.x = endX;
          bearingGroup.add(cap);

          const coil = new THREE.Mesh(coilGeo, coilMat);
          coil.position.x = endX * 0.72;
          bearingGroup.add(coil);
        }

        // Lateral thermal rejection collar fins extending cleanly outside the 4.8 m Ø bearing casing
        for (const fy of [-2.75, 2.75]) {
          const fin = new THREE.Mesh(bearingFinGeo, radiatorMat);
          fin.position.y = fy;
          bearingGroup.add(fin);
        }
        segGroup.add(bearingGroup);
      }

      // Slim open Whipple bumper rails spanning the open cooling bays (2.0 m Ø rotor clearly exposed!)
      for (const [by, bz] of [[2.5, -2.5], [2.5, 2.5], [-2.5, -2.5], [-2.5, 2.5]]) {
        const bumper = new THREE.Mesh(bumperRailGeo, trussMat);
        bumper.position.set(0, by, bz);
        bumper.userData = { inspectId: 'bearing' };
        segGroup.add(bumper);
      }

      // 3. Dual Vacuum Maglev Transit Tubes (Eastbound North, Westbound South)
      const tubeN = new THREE.Mesh(transitGeo, transitMat);
      tubeN.position.set(0, TRANSIT_TUBE_UP_M, -TRANSIT_TUBE_NORTH_M);
      tubeN.userData = { inspectId: 'transit_tube' };
      segGroup.add(tubeN);

      const tubeS = new THREE.Mesh(transitGeo, transitMat);
      tubeS.position.set(0, TRANSIT_TUBE_UP_M, TRANSIT_TUBE_NORTH_M);
      tubeS.userData = { inspectId: 'transit_tube' };
      segGroup.add(tubeS);

      // Periodic expansion-bellows collar rings every 24 m on both vacuum transit tubes
      for (const rx of [-48, -24, 0, 24, 48]) {
        for (const rz of [-TRANSIT_TUBE_NORTH_M, TRANSIT_TUBE_NORTH_M]) {
          const ring = new THREE.Mesh(bellowsGeo, trussMat);
          ring.position.set(rx, TRANSIT_TUBE_UP_M, rz);
          ring.userData = { inspectId: 'transit_tube' };
          segGroup.add(ring);
        }
      }

      // 4. Stator Space-Frame Truss spine + diagonal cross-bracing struts
      for (const [py, pz] of [[7.2, -11.5], [7.2, 11.5], [-7.2, -11.5], [-7.2, 11.5]]) {
        const chord = new THREE.Mesh(beamLongGeo, trussMat);
        chord.position.set(0, py, pz);
        chord.userData = { inspectId: 'stator' };
        segGroup.add(chord);
      }
      for (const lx of [-48, -24, 0, 24, 48]) {
        const topCross = new THREE.Mesh(crossBeamGeo, trussMat);
        topCross.position.set(lx, 7.2, 0);
        topCross.userData = { inspectId: 'stator' };
        segGroup.add(topCross);
        const botCross = new THREE.Mesh(crossBeamGeo, trussMat);
        botCross.position.set(lx, -7.2, 0);
        botCross.userData = { inspectId: 'stator' };
        segGroup.add(botCross);
      }
      for (const dx of [-36, -12, 12, 36]) {
        const diag = new THREE.Mesh(diagStrutGeo, trussMat);
        diag.position.set(dx, 7.2, 0);
        diag.rotation.z = Math.PI / 2;
        diag.rotation.y = dx % 24 === 0 ? 0.62 : -0.62;
        diag.userData = { inspectId: 'stator' };
        segGroup.add(diag);
      }

      // 5. Decoupled Electromagnetic Launch Track (North side, +22 m up, 6.0 m rail gauge)
      const launchGroup = new THREE.Group();
      launchGroup.userData = { inspectId: 'launch_track' };
      const launchBase = new THREE.Mesh(trackBeamGeo, darkMetalMat);
      launchBase.position.set(0, LAUNCH_TRACK_UP_M - 1.2, -LAUNCH_TRACK_NORTH_M);
      launchGroup.add(launchBase);
      for (const dz of [-3.0, 3.0]) {
        const rail = new THREE.Mesh(railGeo, launchRailMat);
        rail.position.set(0, LAUNCH_TRACK_UP_M - 0.3, -LAUNCH_TRACK_NORTH_M + dz);
        launchGroup.add(rail);
      }
      for (const tx of [-40, 0, 40]) {
        const tie = new THREE.Mesh(tieBracketGeo, trussMat);
        tie.position.set(tx, LAUNCH_TRACK_UP_M - 0.55, -LAUNCH_TRACK_NORTH_M);
        launchGroup.add(tie);
      }
      segGroup.add(launchGroup);

      // 6. Decoupled Electromagnetic Landing / Catch-Sled Track (South side, +22 m up, 6.0 m rail gauge)
      const landingGroup = new THREE.Group();
      landingGroup.userData = { inspectId: 'landing_track' };
      const landingBase = new THREE.Mesh(trackBeamGeo, darkMetalMat);
      landingBase.position.set(0, LANDING_TRACK_UP_M - 1.2, -LANDING_TRACK_NORTH_M);
      landingGroup.add(landingBase);
      for (const dz of [-3.0, 3.0]) {
        const rail = new THREE.Mesh(railGeo, landingRailMat);
        rail.position.set(0, LANDING_TRACK_UP_M - 0.3, -LANDING_TRACK_NORTH_M + dz);
        landingGroup.add(rail);
      }
      for (const tx of [-40, 0, 40]) {
        const tie = new THREE.Mesh(tieBracketGeo, trussMat);
        tie.position.set(tx, LANDING_TRACK_UP_M - 0.55, -LANDING_TRACK_NORTH_M);
        landingGroup.add(tie);
      }
      segGroup.add(landingGroup);

      // Isolation pylons connecting decoupled tracks cleanly from upper truss (y=7.2, z=±11.5) to track base (y=20.8, z=±18)
      for (const lx of [-30, 30]) {
        const pN = new THREE.Mesh(pylonGeo, trussMat);
        pN.position.set(lx, 14.0, -14.75);
        pN.rotation.x = -0.44;
        pN.userData = { inspectId: 'stator' };
        segGroup.add(pN);

        const pS = new THREE.Mesh(pylonGeo, trussMat);
        pS.position.set(lx, 14.0, 14.75);
        pS.rotation.x = 0.44;
        pS.userData = { inspectId: 'stator' };
        segGroup.add(pS);
      }

      // 7. Sun-Tracking Solar Array Wings (every segment carries one, visibility locked to world-fixed slotIndex!)
      const solarWingPivot = new THREE.Group();
      solarWingPivot.userData = { inspectId: 'solar_wing' };
      const wingN = new THREE.Mesh(solarPanelGeo, solarMat);
      wingN.position.set(0, 0, -56);
      solarWingPivot.add(wingN);
      const wingS = new THREE.Mesh(solarPanelGeo, solarMat);
      wingS.position.set(0, 0, 56);
      solarWingPivot.add(wingS);
      const mast = new THREE.Mesh(mastGeo, trussMat);
      mast.position.set(0, 0, 0);
      mast.scale.set(1, 1, 7.2);
      solarWingPivot.add(mast);
      solarWingPivot.visible = false;
      segGroup.add(solarWingPivot);

      // 8. Thermal Radiator Panels (edge-on to Sun, visibility locked to world-fixed slotIndex!)
      const radiatorPivot = new THREE.Group();
      radiatorPivot.userData = { inspectId: 'radiator' };
      const radN = new THREE.Mesh(radiatorPanelGeo, radiatorMat);
      radN.position.set(0, 0, -40);
      radiatorPivot.add(radN);
      const radS = new THREE.Mesh(radiatorPanelGeo, radiatorMat);
      radS.position.set(0, 0, 40);
      radiatorPivot.add(radS);
      radiatorPivot.visible = false;
      segGroup.add(radiatorPivot);

      this.heroGroup.add(segGroup);
      this.heroSegments.push({
        group: segGroup,
        worldPos: new THREE.Vector3(),
        rotorMesh,
        solarWingPivot,
        radiatorPivot,
      });
    }
  }

  setGuideVisible(visible: boolean): void {
    this.guideVisible = visible;
    this.globalGuideMat.visible = visible;
    this.globalGuideMat.opacity = visible ? 0.48 : 0.0;
    for (const chunk of this.globalChunks) {
      const line = chunk.group.getObjectByName('ring_guide_line');
      if (line) line.visible = visible;
    }
  }

  isGuideVisible(): boolean {
    return this.guideVisible;
  }

  update(
    cameraWorldPos: THREE.Vector3,
    sunDirECEF: THREE.Vector3,
    dtReal: number,
    dtSim: number,
    activeStationLons: readonly number[],
  ): void {
    // 1. Update global ring chunks with floating origin
    this.globalCoreMat.uniforms.uSunDir.value.copy(sunDirECEF);
    const camDistToRingApprox = Math.abs(cameraWorldPos.length() - R_RING);
    // Hide the coarse 24 m global placeholder tube when zoomed inside 2.2 km so the open Hero Ring isn't swallowed!
    const showGlobalCore = camDistToRingApprox > 2_200;
    for (const chunk of this.globalChunks) {
      chunk.group.position.copy(chunk.worldPos).sub(cameraWorldPos);
      chunk.tubeMesh.visible = showGlobalCore;
    }

    // Thin highlight guide line: ON => visible even when sub-pixel; OFF => 100% hidden (true geometry & albedo only)
    const showGuide = this.guideVisible && camDistToRingApprox > 1_500;
    this.globalGuideMat.visible = showGuide;
    if (showGuide) {
      const f = Math.max(0.18, Math.min(0.72, camDistToRingApprox / 400_000));
      this.globalGuideMat.opacity = f;
    }
    for (const chunk of this.globalChunks) {
      const line = chunk.group.getObjectByName('ring_guide_line');
      if (line) line.visible = showGuide;
    }

    // 2. True 1:1 rotor motion: advance exact 8,500 m/s * dtSim wrapped modulo 720 m in float64!
    this.realTimeS += dtReal;
    if (dtSim > 0) {
      this.rotorDistM = (this.rotorDistM + ROTOR_SPEED_REL * dtSim) % ROTOR_PULSE_PERIOD_M;
    }
    for (const mat of this.rotorPhaseMats) {
      mat.uniforms.uRotorDistM.value = this.rotorDistM;
      mat.uniforms.uSunDir.value.copy(sunDirECEF);
      mat.uniforms.uTimeReal.value = this.realTimeS;
    }

    // 3. Position detailed hero segments on a world-fixed periodic longitude lattice
    const camLonRad = Math.atan2(-cameraWorldPos.z, cameraWorldPos.x);
    const centerSlot = Math.round(camLonRad / this.stepLonRad);

    // Only show high-detail hero ring when reasonably close (within 400 km)
    this.heroVisible = camDistToRingApprox < 400_000;
    this.heroGroup.visible = this.heroVisible;
    if (!this.heroVisible) return;

    const half = Math.floor(this.segCount / 2);
    const relocalize = Number.isNaN(this.heroCenterSlot) || centerSlot !== this.heroCenterSlot;
    if (relocalize) {
      this.heroCenterSlot = centerSlot;
    }

    const mat = new THREE.Matrix4();
    const q = new THREE.Quaternion();

    for (let i = 0; i < this.segCount; i++) {
      const seg = this.heroSegments[i];
      const slotIndex = this.heroCenterSlot + (i - half);
      const wrappedSlot = ((slotIndex % this.totalSlots) + this.totalSlots) % this.totalSlots;
      const lon = wrapLongitudeRad(wrappedSlot * this.stepLonRad);

      if (relocalize) {
        ecefEquatorial(R_RING, lon, seg.worldPos);
        const basis = localBasisAtLon(lon);
        // Local X = East, Y = Up, Z = South (-North)
        const south = basis.north.clone().negate();
        mat.makeBasis(basis.east, basis.up, south);
        q.setFromRotationMatrix(mat);
        seg.group.quaternion.copy(q);
        // Bind seamless phase-locked rotor shader material for this exact world slot!
        seg.rotorMesh.material = this.rotorPhaseMats[wrappedSlot % 6];
      }

      seg.group.position.copy(seg.worldPos).sub(cameraWorldPos);

      // Keep-out exclusion zone (±150 m) around every active Ring Station Hub so panels never clip into hubs!
      let nearHub = false;
      for (let s = 0; s < activeStationLons.length; s++) {
        if (Math.abs(wrapLongitudeRad(lon - activeStationLons[s])) * R_RING < 150) {
          nearHub = true;
          break;
        }
      }

      // World-fixed deterministic pattern: slot mod 3 === 1 -> Solar Wing, === 2 -> Radiator, === 0 -> Open bay
      const mod = wrappedSlot % 3;
      const showSolar = !nearHub && mod === 1;
      const showRad = !nearHub && mod === 2;
      seg.solarWingPivot.visible = showSolar;
      seg.radiatorPivot.visible = showRad;

      // Sun-tracking solar array wings & edge-on thermal radiators
      if (showSolar || showRad) {
        const basis = localBasisAtLon(lon);
        const sEast = sunDirECEF.dot(basis.east);
        const sUp = sunDirECEF.dot(basis.up);
        const solarAngle = Math.atan2(-sEast, sUp);
        if (showSolar) seg.solarWingPivot.rotation.z = solarAngle;
        if (showRad) seg.radiatorPivot.rotation.z = solarAngle + Math.PI * 0.5;
      }
    }
  }
}
