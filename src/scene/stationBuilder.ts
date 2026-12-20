import * as THREE from 'three';
import {
  RING_ALTITUDE,
  R_EARTH,
  R_RING,
  ecefEquatorial,
  localBasisAtLon,
} from '../physics/constants';
import { StationDef, StationRegistry } from '../physics/stations';
import { AerospaceMaterials } from './pbrMaterials';

interface TetherChunk {
  group: THREE.Group;
  worldPos: THREE.Vector3;
}

interface StationAssembly {
  station: StationDef;
  hubGroup: THREE.Group;
  hubWorldPos: THREE.Vector3;
  hubSolarPivots: THREE.Object3D[];
  hubRadiatorPivots: THREE.Object3D[];

  platformGroup: THREE.Group;
  platformWorldPos: THREE.Vector3;
  oceanMat: THREE.ShaderMaterial;

  tetherChunks: TetherChunk[];
  tetherGuideLine: THREE.Line;
  tetherGuidePos: THREE.Vector3;
}

export class StationManager3D {
  public readonly group = new THREE.Group();

  private assemblies = new Map<string, StationAssembly>();
  private guideVisible = true;
  private oceanTime = 0;

  // Shared aerospace PBR materials
  private hullLightMat: THREE.MeshStandardMaterial;
  private hullDarkMat: THREE.MeshStandardMaterial;
  private titaniumMat: THREE.MeshStandardMaterial;
  private goldMliMat: THREE.MeshStandardMaterial;
  private windowMat: THREE.MeshStandardMaterial;
  private cableMat: THREE.MeshStandardMaterial;
  private solarMat: THREE.MeshStandardMaterial;
  private radMat: THREE.MeshStandardMaterial;
  private deckMat: THREE.MeshStandardMaterial;
  private helipadMat: THREE.MeshStandardMaterial;
  private beaconCyanMat: THREE.MeshStandardMaterial;
  private yellowSafetyMat: THREE.MeshStandardMaterial;
  private guideLineMat: THREE.LineBasicMaterial;

  constructor(private registry: StationRegistry, mats: AerospaceMaterials) {
    this.group.name = 'stations_system';

    this.hullLightMat = mats.hullWhite;
    this.hullDarkMat = mats.darkAlloy;
    this.titaniumMat = mats.titanium;
    this.goldMliMat = mats.goldMli;
    this.windowMat = mats.cabinWindows;
    this.cableMat = mats.cableSteel;
    this.solarMat = mats.solarArray;
    this.radMat = mats.radiator;
    this.deckMat = mats.offshoreDeck;
    this.helipadMat = mats.helipad;
    this.beaconCyanMat = mats.coilCryo;
    this.yellowSafetyMat = mats.hazardYellow;
    this.guideLineMat = new THREE.LineBasicMaterial({
      color: 0x67e8f9,
      transparent: true,
      opacity: 0.55,
      depthWrite: false,
    });

    this.syncStations(registry.getAll());
    this.registry.onChange((stations) => this.syncStations(stations));
  }

  private syncStations(stations: readonly StationDef[]): void {
    const activeIds = new Set(stations.filter((s) => s.active).map((s) => s.id));

    // Remove deactivated stations
    for (const [id, asm] of this.assemblies) {
      if (!activeIds.has(id)) {
        this.group.remove(asm.hubGroup);
        this.group.remove(asm.platformGroup);
        for (const tc of asm.tetherChunks) this.group.remove(tc.group);
        this.group.remove(asm.tetherGuideLine);
        this.assemblies.delete(id);
      }
    }

    // Add newly activated stations
    for (const s of stations) {
      if (s.active && !this.assemblies.has(s.id)) {
        const asm = this.buildStationAssembly(s);
        this.assemblies.set(s.id, asm);
      }
    }
  }

  private buildStationAssembly(station: StationDef): StationAssembly {
    const basis = localBasisAtLon(station.lonRad);
    const south = basis.north.clone().negate();
    const rotMat = new THREE.Matrix4().makeBasis(basis.east, basis.up, south);
    const stationQuat = new THREE.Quaternion().setFromRotationMatrix(rotMat);

    // -------------------------------------------------------------------------
    // 1. Ring Station Hub (altitude 150,000 m)
    // -------------------------------------------------------------------------
    const hubWorldPos = ecefEquatorial(R_RING, station.lonRad);
    const hubGroup = new THREE.Group();
    hubGroup.quaternion.copy(stationQuat);
    hubGroup.userData = {
      inspectId: 'ring_hub',
      stationName: station.name,
      stationLonDeg: station.lonDeg,
    };

    const hubSolarPivots: THREE.Object3D[] = [];
    const hubRadiatorPivots: THREE.Object3D[] = [];

    // Main pressurized cylindrical terminal spanning the stator (150 m long)
    const coreHall = new THREE.Mesh(
      new THREE.CylinderGeometry(16, 16, 130, 20),
      this.hullLightMat,
    );
    coreHall.rotation.z = Math.PI / 2;
    hubGroup.add(coreHall);

    // Central pressurized atrium ring (horizontal collar)
    const atrium = new THREE.Mesh(
      new THREE.TorusGeometry(36, 7.2, 14, 36),
      this.hullLightMat,
    );
    atrium.rotation.x = Math.PI / 2;
    hubGroup.add(atrium);

    // Illuminated observation deck band
    const windowRing = new THREE.Mesh(
      new THREE.TorusGeometry(42.8, 1.4, 8, 36),
      this.windowMat,
    );
    windowRing.rotation.x = Math.PI / 2;
    hubGroup.add(windowRing);

    // 4 radial spokes connecting core to atrium ring
    for (let i = 0; i < 4; i++) {
      const ang = (i * Math.PI) / 2;
      const spoke = new THREE.Mesh(new THREE.BoxGeometry(68, 5, 6), this.hullDarkMat);
      spoke.rotation.y = ang;
      hubGroup.add(spoke);
    }

    // Underside Tether Docking Bay & Elevator Airlock Cone
    const dockCollar = new THREE.Mesh(
      new THREE.CylinderGeometry(14, 9.5, 28, 16),
      this.hullDarkMat,
    );
    dockCollar.position.y = -24;
    hubGroup.add(dockCollar);

    const dockBayRing = new THREE.Mesh(
      new THREE.TorusGeometry(11.5, 1.6, 10, 24),
      this.beaconCyanMat,
    );
    dockBayRing.rotation.x = Math.PI / 2;
    dockBayRing.position.y = -36;
    hubGroup.add(dockBayRing);

    // Upper Concourse Tower bridging to Launch (+N/-Z) and Landing (-N/+Z) Tracks
    const concourse = new THREE.Mesh(
      new THREE.BoxGeometry(44, 18, 48),
      this.hullLightMat,
    );
    concourse.position.y = 18;
    hubGroup.add(concourse);

    // Gold MLI thermal collars flanking the pressurized core terminal
    for (const mx of [-52, 52]) {
      const mliRing = new THREE.Mesh(
        new THREE.CylinderGeometry(16.6, 16.6, 6.5, 24),
        this.goldMliMat,
      );
      mliRing.rotation.z = Math.PI / 2;
      mliRing.position.x = mx;
      hubGroup.add(mliRing);
    }

    // Parabolic high-gain comms dishes mounted on top of the concourse tower
    for (const dx of [-15, 15]) {
      const mast = new THREE.Mesh(
        new THREE.CylinderGeometry(0.6, 0.7, 9, 8),
        this.titaniumMat,
      );
      mast.position.set(dx, 34, 18);
      hubGroup.add(mast);

      const dish = new THREE.Mesh(
        new THREE.SphereGeometry(5.5, 16, 10, 0, Math.PI * 2, 0, Math.PI * 0.42),
        this.hullLightMat,
      );
      dish.position.set(dx, 39, 18);
      dish.rotation.x = Math.PI * 0.72;
      hubGroup.add(dish);
    }

    const concourseCap = new THREE.Mesh(
      new THREE.BoxGeometry(48, 3, 52),
      this.hullDarkMat,
    );
    concourseCap.position.y = 28;
    hubGroup.add(concourseCap);

    // Large station sun-tracking solar wings (east & west flanks)
    for (const side of [-1, 1]) {
      const pivot = new THREE.Group();
      pivot.position.set(side * 95, 0, 0);
      pivot.userData = {
        inspectId: 'solar_wing',
        stationName: station.name,
        stationLonDeg: station.lonDeg,
      };
      const shaft = new THREE.Mesh(
        new THREE.CylinderGeometry(1.1, 1.1, 210, 10),
        this.hullDarkMat,
      );
      shaft.rotation.x = Math.PI / 2;
      pivot.add(shaft);

      for (const zSide of [-1, 1]) {
        const panel = new THREE.Mesh(new THREE.BoxGeometry(34, 0.45, 92), this.solarMat);
        panel.position.set(0, 0, zSide * 62);
        pivot.add(panel);
      }
      hubGroup.add(pivot);
      hubSolarPivots.push(pivot);
    }

    // Station thermal radiator wing pair (edge-on to Sun)
    const radPivot = new THREE.Group();
    radPivot.position.set(0, 42, 0);
    radPivot.userData = {
      inspectId: 'radiator',
      stationName: station.name,
      stationLonDeg: station.lonDeg,
    };
    for (const zSide of [-1, 1]) {
      const rad = new THREE.Mesh(new THREE.BoxGeometry(28, 0.4, 54), this.radMat);
      rad.position.set(0, 0, zSide * 42);
      radPivot.add(rad);
    }
    hubGroup.add(radPivot);
    hubRadiatorPivots.push(radPivot);

    this.group.add(hubGroup);

    // -------------------------------------------------------------------------
    // 2. Vertical 150 km Tether (10 floating-origin chunks × 15 km each)
    // -------------------------------------------------------------------------
    const tetherChunks: TetherChunk[] = [];
    const chunkCount = 10;
    const chunkHeight = RING_ALTITUDE / chunkCount;

    for (let i = 0; i < chunkCount; i++) {
      const altBottom = i * chunkHeight;
      const altMid = altBottom + chunkHeight * 0.5;
      const tcPos = ecefEquatorial(R_EARTH + altMid, station.lonRad);
      const tcGroup = new THREE.Group();
      tcGroup.quaternion.copy(stationQuat);
      tcGroup.userData = {
        inspectId: 'tether',
        stationName: station.name,
        stationLonDeg: station.lonDeg,
      };

      // Realistic upward taper: tension is highest at 150 km supporting the entire tether below!
      // 0.50 m Ø at sea level (0 km) tapering UP to 0.90 m Ø at Ring Station (150 km).
      const rBot = 0.25 + (i / chunkCount) * 0.2;
      const rTop = 0.25 + ((i + 1) / chunkCount) * 0.2;

      // Twin tension cables flanking climber rail guideway (±3.8 m = 7.6 m span)
      const cableGeo = new THREE.CylinderGeometry(rTop, rBot, chunkHeight, 8, 1);
      for (const cx of [-3.8, 3.8]) {
        const cable = new THREE.Mesh(cableGeo, this.cableMat);
        cable.position.x = cx;
        tcGroup.add(cable);
      }
      // Central linear-motor magnetic guideway rail
      const rail = new THREE.Mesh(
        new THREE.BoxGeometry(0.9, chunkHeight, 1.2),
        this.hullDarkMat,
      );
      tcGroup.add(rail);

      // Periodic spacer frames / maintenance repeater pods every 3 km
      for (let h = -chunkHeight * 0.5 + 1500; h < chunkHeight * 0.5; h += 3000) {
        const frame = new THREE.Mesh(new THREE.BoxGeometry(8.8, 2.2, 3.2), this.yellowSafetyMat);
        frame.position.y = h;
        tcGroup.add(frame);
      }

      this.group.add(tcGroup);
      tetherChunks.push({ group: tcGroup, worldPos: tcPos });
    }

    // Subtle full-tether distant highlight line
    const tetherGuidePos = ecefEquatorial(R_EARTH + RING_ALTITUDE * 0.5, station.lonRad);
    const guideGeo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(0, -RING_ALTITUDE * 0.5, 0),
      new THREE.Vector3(0, RING_ALTITUDE * 0.5, 0),
    ]);
    const tetherGuideLine = new THREE.Line(guideGeo, this.guideLineMat);
    tetherGuideLine.quaternion.copy(stationQuat);
    tetherGuideLine.visible = this.guideVisible;
    this.group.add(tetherGuideLine);

    // -------------------------------------------------------------------------
    // 3. Offshore Ocean Anchor Platform (altitude 0 m) + Local Ocean Patch
    // -------------------------------------------------------------------------
    const platformWorldPos = ecefEquatorial(R_EARTH, station.lonRad);
    const platformGroup = new THREE.Group();
    platformGroup.quaternion.copy(stationQuat);
    platformGroup.userData = {
      inspectId: 'offshore_platform',
      stationName: station.name,
      stationLonDeg: station.lonDeg,
    };

    // Local animated ocean surface patch (6 km radius, radial fade into Earth)
    const oceanMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: true,
      uniforms: {
        uTime: { value: 0 },
        uSunDir: { value: new THREE.Vector3(1, 0, 0) },
      },
      vertexShader: /* glsl */ `
        #include <common>
        #include <logdepthbuf_pars_vertex>
        varying vec2 vLocalXZ;
        varying vec3 vWorldNormal;
        varying vec3 vViewDir;
        uniform float uTime;

        void main() {
          vLocalXZ = position.xz;
          // Gentle procedural ocean swell
          float w = sin(position.x * 0.035 + uTime * 1.1) * 0.55
                  + cos(position.z * 0.028 - uTime * 0.85) * 0.45;
          vec3 displaced = position + vec3(0.0, w, 0.0);
          vec4 wPos = modelMatrix * vec4(displaced, 1.0);
          vWorldNormal = normalize(mat3(modelMatrix) * vec3(0.0, 1.0, 0.0));
          vViewDir = normalize(-wPos.xyz);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(displaced, 1.0);
          #include <logdepthbuf_vertex>
        }
      `,
      fragmentShader: /* glsl */ `
        #include <common>
        #include <logdepthbuf_pars_fragment>
        varying vec2 vLocalXZ;
        varying vec3 vWorldNormal;
        varying vec3 vViewDir;
        uniform float uTime;
        uniform vec3 uSunDir;

        void main() {
          #include <logdepthbuf_fragment>
          float dist = length(vLocalXZ);
          float alpha = 1.0 - smoothstep(1800.0, 5800.0, dist);
          if (alpha < 0.01) discard;

          vec3 N = normalize(vWorldNormal);
          vec3 V = normalize(vViewDir);
          vec3 L = normalize(uSunDir);

          // Micro-ripple normal hint
          float r1 = sin(vLocalXZ.x * 0.14 + uTime * 1.7) * 0.04;
          float r2 = cos(vLocalXZ.y * 0.18 - uTime * 1.3) * 0.04;
          N = normalize(N + vec3(r1, 0.0, r2));

          float ndl = max(dot(N, L), 0.0);
          float day = smoothstep(-0.1, 0.25, dot(vWorldNormal, L));
          vec3 deep = vec3(0.01, 0.11, 0.25);
          vec3 lit = vec3(0.02, 0.24, 0.44);
          vec3 col = mix(deep * 0.35, lit * (0.28 + 0.9 * ndl), day);

          vec3 H = normalize(L + V);
          float spec = pow(max(dot(N, H), 0.0), 96.0) * day;
          col += vec3(1.0, 0.95, 0.85) * spec * 0.8;

          float fres = pow(1.0 - max(dot(N, V), 0.0), 3.0);
          col = mix(col, vec3(0.18, 0.42, 0.72) * (0.15 + 0.85 * day), fres * 0.45);

          gl_FragColor = vec4(col, alpha * 0.96);
        }
      `,
    });

    const oceanGeo = new THREE.PlaneGeometry(12_000, 12_000, 64, 64);
    oceanGeo.rotateX(-Math.PI / 2);
    const oceanPatch = new THREE.Mesh(oceanGeo, oceanMat);
    oceanPatch.position.y = 1.2; // Slight lift above mean sphere to prevent Z-fighting
    platformGroup.add(oceanPatch);

    // Semi-submersible concrete/steel pontoons & caissons
    for (const [px, pz] of [[-58, -58], [58, -58], [-58, 58], [58, 58]]) {
      const col = new THREE.Mesh(
        new THREE.CylinderGeometry(11, 13, 44, 16),
        this.hullDarkMat,
      );
      col.position.set(px, 6, pz);
      platformGroup.add(col);
    }
    const mainDeck = new THREE.Mesh(
      new THREE.BoxGeometry(156, 8, 156),
      this.deckMat,
    );
    mainDeck.position.y = 26;
    platformGroup.add(mainDeck);

    const apronTrim = new THREE.Mesh(
      new THREE.BoxGeometry(162, 2.2, 162),
      this.yellowSafetyMat,
    );
    apronTrim.position.y = 29;
    platformGroup.add(apronTrim);

    // Central Tether Anchor Winch Tower & Climber Boarding Gantry
    const winchBase = new THREE.Mesh(
      new THREE.CylinderGeometry(24, 30, 32, 16),
      this.hullDarkMat,
    );
    winchBase.position.y = 44;
    platformGroup.add(winchBase);

    const gantryLegs = new THREE.BoxGeometry(5, 68, 5);
    for (const [gx, gz] of [[-16, -14], [16, -14], [-16, 14], [16, 14]]) {
      const leg = new THREE.Mesh(gantryLegs, this.hullDarkMat);
      leg.position.set(gx, 62, gz);
      platformGroup.add(leg);
    }
    const gantryCrown = new THREE.Mesh(
      new THREE.BoxGeometry(40, 8, 36),
      this.hullLightMat,
    );
    gantryCrown.position.y = 96;
    platformGroup.add(gantryCrown);

    // Cross-braced horizontal struts on the 96 m climber gantry tower
    for (const gy of [52, 74]) {
      const bX = new THREE.Mesh(new THREE.BoxGeometry(36, 2.2, 2.2), this.titaniumMat);
      bX.position.set(0, gy, 14);
      platformGroup.add(bX);
      const bX2 = new THREE.Mesh(new THREE.BoxGeometry(36, 2.2, 2.2), this.titaniumMat);
      bX2.position.set(0, gy, -14);
      platformGroup.add(bX2);
      const bZ = new THREE.Mesh(new THREE.BoxGeometry(2.2, 2.2, 32), this.titaniumMat);
      bZ.position.set(16, gy, 0);
      platformGroup.add(bZ);
      const bZ2 = new THREE.Mesh(new THREE.BoxGeometry(2.2, 2.2, 32), this.titaniumMat);
      bZ2.position.set(-16, gy, 0);
      platformGroup.add(bZ2);
    }

    // Offshore deck crane boom
    const craneBase = new THREE.Mesh(new THREE.CylinderGeometry(3.2, 3.8, 18, 12), this.yellowSafetyMat);
    craneBase.position.set(-54, 39, 44);
    platformGroup.add(craneBase);
    const craneBoom = new THREE.Mesh(new THREE.BoxGeometry(38, 2.2, 2.4), this.yellowSafetyMat);
    craneBoom.position.set(-39, 52, 44);
    craneBoom.rotation.z = 0.42;
    platformGroup.add(craneBoom);

    // Operations terminal building & Helipad
    const terminal = new THREE.Mesh(
      new THREE.BoxGeometry(46, 14, 28),
      this.hullLightMat,
    );
    terminal.position.set(-46, 37, -36);
    platformGroup.add(terminal);

    const termWin = new THREE.Mesh(
      new THREE.BoxGeometry(42, 4, 29),
      this.windowMat,
    );
    termWin.position.set(-46, 40, -36);
    platformGroup.add(termWin);

    // Standard heavy offshore helipad: 22 m Ø (r = 11 m)
    const helipad = new THREE.Mesh(
      new THREE.CylinderGeometry(11, 11, 1.5, 28),
      this.helipadMat,
    );
    helipad.position.set(48, 31.5, 42);
    platformGroup.add(helipad);
    const helipadRim = new THREE.Mesh(
      new THREE.TorusGeometry(11.1, 0.35, 8, 28),
      this.yellowSafetyMat,
    );
    helipadRim.rotation.x = Math.PI / 2;
    helipadRim.position.set(48, 32.2, 42);
    platformGroup.add(helipadRim);

    this.group.add(platformGroup);

    return {
      station,
      hubGroup,
      hubWorldPos,
      hubSolarPivots,
      hubRadiatorPivots,
      platformGroup,
      platformWorldPos,
      oceanMat,
      tetherChunks,
      tetherGuideLine,
      tetherGuidePos,
    };
  }

  setGuideVisible(visible: boolean): void {
    this.guideVisible = visible;
    for (const asm of this.assemblies.values()) {
      asm.tetherGuideLine.visible = visible;
    }
  }

  update(
    cameraWorldPos: THREE.Vector3,
    sunDirECEF: THREE.Vector3,
    dtReal: number,
  ): void {
    this.oceanTime += dtReal;

    for (const asm of this.assemblies.values()) {
      // Floating origin updates
      asm.hubGroup.position.copy(asm.hubWorldPos).sub(cameraWorldPos);
      asm.platformGroup.position.copy(asm.platformWorldPos).sub(cameraWorldPos);
      asm.tetherGuideLine.position.copy(asm.tetherGuidePos).sub(cameraWorldPos);

      for (const tc of asm.tetherChunks) {
        tc.group.position.copy(tc.worldPos).sub(cameraWorldPos);
      }

      // Tether highlight line: ON => visible even when sub-pixel; OFF => 100% hidden (true 1:1 cables only)
      const upDir = localBasisAtLon(asm.station.lonRad).up;
      const projR = Math.max(R_EARTH, Math.min(R_RING, cameraWorldPos.dot(upDir)));
      const closestPt = upDir.clone().multiplyScalar(projR);
      const distToTether = cameraWorldPos.distanceTo(closestPt);
      asm.tetherGuideLine.visible = this.guideVisible && distToTether > 1_500;

      // Only show local ocean patch when camera is below 80 km
      const distPlat = asm.platformWorldPos.distanceTo(cameraWorldPos);
      asm.oceanMat.uniforms.uTime.value = this.oceanTime;
      asm.oceanMat.uniforms.uSunDir.value.copy(sunDirECEF);
      asm.platformGroup.visible = distPlat < 250_000;

      // Sun-tracking solar wings & edge-on radiators on Station Hub
      const basis = localBasisAtLon(asm.station.lonRad);
      const sEast = sunDirECEF.dot(basis.east);
      const sUp = sunDirECEF.dot(basis.up);
      const solarAngle = Math.atan2(-sEast, sUp);
      for (const p of asm.hubSolarPivots) p.rotation.z = solarAngle;
      for (const r of asm.hubRadiatorPivots) r.rotation.z = solarAngle + Math.PI * 0.5;
    }
  }
}
