import * as THREE from 'three';
import { ScenarioRenderState, VehiclePose } from '../physics/scenarios';
import { AerospaceMaterials } from './pbrMaterials';

function applyPose(
  obj: THREE.Object3D,
  pose: VehiclePose,
  cameraWorldPos: THREE.Vector3,
): void {
  obj.position.copy(pose.worldPos).sub(cameraWorldPos);
  // Local +X = forward, +Y = up, +Z = right
  const right = new THREE.Vector3().crossVectors(pose.forwardDir, pose.upDir).normalize();
  const orthoUp = new THREE.Vector3().crossVectors(right, pose.forwardDir).normalize();
  const mat = new THREE.Matrix4().makeBasis(pose.forwardDir, orthoUp, right);
  obj.quaternion.setFromRotationMatrix(mat);
}

/**
 * Photorealistic hard-surface dynamic scenario vehicles preserving exact 1:1 dimensions:
 * - Vacuum Orbital Transfer Vehicle (OTV): ~24 m long, 5.1 m envelope, wingless (zero wings/heat shield)
 * - Launch Cradle: 26 m long, 6.8 m wide, exact ±3.0 m rail gauge
 * - Catch-Sled: 32 m long, 7.0 m wide, exact ±3.0 m rail gauge
 * - Transit Capsule: 36 m long, 4.8 m Ø inside 6.0 m Ø vacuum tube
 * - Tether Climber: ~21.5 m tall, 5.0 m Ø ogive pod gripping ±3.8 m twin cables & central rail
 */
export class VehiclesSystem {
  public readonly group = new THREE.Group();

  private climberGroup: THREE.Group;
  private climberHeatMat: THREE.MeshStandardMaterial;
  private transitGroup: THREE.Group;
  private launchShipGroup: THREE.Group;
  private launchCradleGroup: THREE.Group;
  private catchShipGroup: THREE.Group;
  private catchSledGroup: THREE.Group;
  private catchCoilMat: THREE.MeshStandardMaterial;
  private trajLine: THREE.Line;
  private trajGeo: THREE.BufferGeometry;
  private catchTrajLine: THREE.Line;
  private catchTrajGeo: THREE.BufferGeometry;

  constructor(private mats: AerospaceMaterials) {
    this.group.name = 'vehicles_system';

    const statusCyan = new THREE.MeshStandardMaterial({
      color: 0x38bdf8,
      emissive: 0x0ea5e9,
      emissiveIntensity: 0.9,
      metalness: 0.4,
      roughness: 0.3,
    });
    this.catchCoilMat = new THREE.MeshStandardMaterial({
      color: 0xd97706,
      emissive: 0xf59e0b,
      emissiveIntensity: 0.85,
      metalness: 0.55,
      roughness: 0.3,
    });

    // -------------------------------------------------------------------------
    // 1. Sculpted Tether Climber (~21.5 m tall, 5.0 m Ø aerodynamic ogive pod)
    //    Local frame from applyPose: +X = UP, +Y = EAST, +Z = NORTH
    //    Offset in scenarios.ts is 3.6 m South -> tether rail & ±3.8 m cables sit at local Z = +3.6 m.
    // -------------------------------------------------------------------------
    this.climberGroup = new THREE.Group();
    // Profile ordered strictly bottom-to-top (-10.2 -> +11.2) so LatheGeometry normals face OUTWARD
    const climberProfile: THREE.Vector2[] = [
      new THREE.Vector2(0.0, -10.2),
      new THREE.Vector2(0.76, -10.12),
      new THREE.Vector2(1.06, -9.65),
      new THREE.Vector2(1.42, -8.95),
      new THREE.Vector2(1.76, -8.1),
      new THREE.Vector2(2.04, -7.15),
      new THREE.Vector2(2.26, -6.15),
      new THREE.Vector2(2.41, -5.1),
      new THREE.Vector2(2.49, -4.0),
      new THREE.Vector2(2.5, -2.5),
      new THREE.Vector2(2.5, -0.5),
      new THREE.Vector2(2.5, 1.5),
      new THREE.Vector2(2.49, 3.3),
      new THREE.Vector2(2.43, 4.75),
      new THREE.Vector2(2.3, 6.2),
      new THREE.Vector2(2.08, 7.5),
      new THREE.Vector2(1.78, 8.65),
      new THREE.Vector2(1.42, 9.6),
      new THREE.Vector2(1.02, 10.35),
      new THREE.Vector2(0.62, 10.85),
      new THREE.Vector2(0.28, 11.12),
      new THREE.Vector2(0.0, 11.2),
    ];
    const climberHullGeo = new THREE.LatheGeometry(climberProfile, 32);
    climberHullGeo.rotateZ(-Math.PI / 2);
    const climberBody = new THREE.Mesh(climberHullGeo, mats.hullWhite);
    this.climberGroup.add(climberBody);

    // Matching contoured bow-shock heating shroud (ordered bottom-to-top for outward normals)
    const shroudProfile: THREE.Vector2[] = [
      new THREE.Vector2(2.67, 3.0),
      new THREE.Vector2(2.65, 4.25),
      new THREE.Vector2(2.54, 5.7),
      new THREE.Vector2(2.36, 7.05),
      new THREE.Vector2(2.08, 8.3),
      new THREE.Vector2(1.72, 9.35),
      new THREE.Vector2(1.3, 10.18),
      new THREE.Vector2(0.88, 10.8),
      new THREE.Vector2(0.46, 11.2),
      new THREE.Vector2(0.02, 11.42),
    ];
    const shroudGeo = new THREE.LatheGeometry(shroudProfile, 32);
    shroudGeo.rotateZ(-Math.PI / 2);
    this.climberHeatMat = new THREE.MeshStandardMaterial({
      color: 0x93c5fd,
      emissive: 0x38bdf8,
      emissiveIntensity: 0.25,
      transparent: true,
      opacity: 0.04,
      depthWrite: false,
    });
    const heatShroud = new THREE.Mesh(shroudGeo, this.climberHeatMat);
    this.climberGroup.add(heatShroud);

    // Nose titanium docking collar ring & alignment band
    const noseRing = new THREE.Mesh(
      new THREE.TorusGeometry(0.95, 0.11, 10, 28),
      mats.titanium,
    );
    noseRing.rotation.y = Math.PI / 2;
    noseRing.position.x = 10.3;
    this.climberGroup.add(noseRing);

    const noseStatus = new THREE.Mesh(
      new THREE.TorusGeometry(1.06, 0.045, 8, 28),
      statusCyan,
    );
    noseStatus.rotation.y = Math.PI / 2;
    noseStatus.position.x = 10.05;
    this.climberGroup.add(noseStatus);

    // Structural titanium hull seam rings framing passenger deck & service sections
    for (const [rx, rad] of [[6.2, 2.31], [3.35, 2.52], [1.45, 2.52], [-4.0, 2.51]] as const) {
      const seam = new THREE.Mesh(
        new THREE.TorusGeometry(rad, 0.065, 8, 32),
        mats.titanium,
      );
      seam.rotation.y = Math.PI / 2;
      seam.position.x = rx;
      this.climberGroup.add(seam);
    }

    // Recessed panoramic observation window deck framed by 12 vertical dark-alloy mullions
    const obsRing = new THREE.Mesh(
      new THREE.CylinderGeometry(2.51, 2.51, 1.62, 32),
      mats.cabinWindows,
    );
    obsRing.rotation.z = -Math.PI / 2;
    obsRing.position.x = 2.4;
    this.climberGroup.add(obsRing);

    for (let i = 0; i < 12; i++) {
      const ang = (i / 12) * Math.PI * 2;
      const mullion = new THREE.Mesh(
        new THREE.BoxGeometry(1.76, 0.12, 0.14),
        mats.darkAlloy,
      );
      mullion.position.set(2.4, Math.cos(ang) * 2.5, Math.sin(ang) * 2.5);
      mullion.rotation.x = -ang;
      this.climberGroup.add(mullion);
    }

    // Contoured gold MLI thermal & power avionics waist band hugging the boat-tail slope
    const mliSkirt = new THREE.Mesh(
      new THREE.CylinderGeometry(2.47, 2.26, 1.65, 32),
      mats.goldMli,
    );
    mliSkirt.rotation.z = -Math.PI / 2;
    mliSkirt.position.x = -5.45;
    this.climberGroup.add(mliSkirt);

    // Flush louver thermal radiator panels embedded along the aft boat-tail east/west flanks
    for (const side of [-1, 1]) {
      const radPanel = new THREE.Mesh(
        new THREE.BoxGeometry(2.35, 0.12, 1.38),
        mats.radiator,
      );
      radPanel.position.set(-7.15, side * 2.04, 0);
      radPanel.rotation.z = side * 0.25;
      this.climberGroup.add(radPanel);
    }

    // Aft thruster/bumper collar & docking arrestor cone cap
    const aftCollar = new THREE.Mesh(
      new THREE.CylinderGeometry(1.1, 0.85, 0.85, 24),
      mats.darkAlloy,
    );
    aftCollar.rotation.z = -Math.PI / 2;
    aftCollar.position.x = -9.9;
    this.climberGroup.add(aftCollar);

    // Swept aerodynamic pylons connecting fuselage cleanly to twin cable-drive pods at (Y=±3.8, Z=+3.6)
    const pylonStart = new THREE.Vector3();
    const pylonEnd = new THREE.Vector3();
    const pylonDir = new THREE.Vector3();
    const yAxis = new THREE.Vector3(0, 1, 0);
    const addAirfoilStrut = (
      x1: number, y1: number, z1: number,
      x2: number, y2: number, z2: number,
      chordX: number, thick: number,
      mat: THREE.Material,
    ) => {
      pylonStart.set(x1, y1, z1);
      pylonEnd.set(x2, y2, z2);
      pylonDir.subVectors(pylonEnd, pylonStart);
      const len = pylonDir.length();
      const strut = new THREE.Mesh(new THREE.BoxGeometry(chordX, len, thick), mat);
      strut.position.addVectors(pylonStart, pylonEnd).multiplyScalar(0.5);
      strut.quaternion.setFromUnitVectors(yAxis, pylonDir.normalize());
      this.climberGroup.add(strut);
    };

    const tetherZ = 3.6;
    for (const side of [-1, 1]) {
      // Streamlined cable-drive bogie pod centered dead-on the vertical tether cable (±3.8 m, +3.6 m)
      const bogiePod = new THREE.Mesh(
        new THREE.CapsuleGeometry(0.92, 9.2, 10, 20),
        mats.darkAlloy,
      );
      bogiePod.rotation.z = -Math.PI / 2;
      bogiePod.position.set(-0.6, side * 3.8, tetherZ);
      this.climberGroup.add(bogiePod);

      // Tapered upper & lower roller-clamp fairings gripping the cable tightly
      for (const end of [-1, 1]) {
        const clamp = new THREE.Mesh(
          new THREE.CylinderGeometry(end > 0 ? 0.62 : 0.96, end > 0 ? 0.96 : 0.62, 1.35, 18),
          mats.titanium,
        );
        clamp.rotation.z = -Math.PI / 2;
        clamp.position.set(-0.6 + end * 4.4, side * 3.8, tetherZ);
        this.climberGroup.add(clamp);
      }

      // Thin recessed maglev status strip along outboard flank of each pod
      const strip = new THREE.Mesh(
        new THREE.BoxGeometry(7.6, 0.14, 0.18),
        statusCyan,
      );
      strip.position.set(-0.6, side * 4.68, tetherZ);
      this.climberGroup.add(strip);

      // Swept upper & lower airfoil pylons bridging fuselage shoulder -> cable-drive pod
      addAirfoilStrut(2.8, side * 2.05, 1.25, 2.2, side * 3.55, tetherZ - 0.15, 1.35, 0.34, mats.titanium);
      addAirfoilStrut(-3.5, side * 2.0, 1.2, -3.9, side * 3.55, tetherZ - 0.15, 1.35, 0.34, mats.titanium);
      // Secondary diagonal torsion brace for crisp engineering realism
      addAirfoilStrut(-0.2, side * 2.15, 1.2, -0.5, side * 3.55, tetherZ - 0.2, 0.72, 0.24, mats.darkAlloy);
    }

    // Central streamlined guideway linear-motor carriage wrapping the central rail at (Y=0, Z=+3.6)
    const centerCarriage = new THREE.Mesh(
      new THREE.CapsuleGeometry(0.86, 10.0, 10, 18),
      mats.darkAlloy,
    );
    centerCarriage.rotation.z = -Math.PI / 2;
    centerCarriage.position.set(-0.6, 0, tetherZ);
    this.climberGroup.add(centerCarriage);

    for (const cx of [-4.2, 0.0, 3.0]) {
      const jaw = new THREE.Mesh(
        new THREE.BoxGeometry(1.1, 1.95, 1.65),
        mats.titanium,
      );
      jaw.position.set(cx, 0, tetherZ);
      this.climberGroup.add(jaw);
    }
    const centerStrip = new THREE.Mesh(
      new THREE.BoxGeometry(8.2, 0.16, 0.12),
      statusCyan,
    );
    centerStrip.position.set(-0.6, 0, tetherZ - 0.85);
    this.climberGroup.add(centerStrip);

    // Swept dorsal spine pylons linking fuselage directly to central guideway carriage
    addAirfoilStrut(2.8, 0, 2.25, 2.3, 0, tetherZ - 0.45, 1.5, 0.42, mats.titanium);
    addAirfoilStrut(-3.4, 0, 2.2, -3.8, 0, tetherZ - 0.45, 1.5, 0.42, mats.titanium);

    this.climberGroup.userData = { inspectId: 'climber' };
    this.climberGroup.visible = false;
    this.group.add(this.climberGroup);

    // -------------------------------------------------------------------------
    // 2. Ring Maglev Transit Capsule (36 m long, 4.8 m Ø inside 6.0 m Ø tube)
    // -------------------------------------------------------------------------
    this.transitGroup = new THREE.Group();
    const tBody = new THREE.Mesh(new THREE.CapsuleGeometry(2.38, 28, 12, 22), mats.hullWhite);
    tBody.rotation.z = Math.PI / 2;
    this.transitGroup.add(tBody);

    // Articulation bellows rings dividing 3 passenger modules
    for (const ax of [-6.0, 6.0]) {
      const bellows = new THREE.Mesh(
        new THREE.CylinderGeometry(2.43, 2.43, 1.15, 22),
        mats.darkAlloy,
      );
      bellows.rotation.z = Math.PI / 2;
      bellows.position.x = ax;
      this.transitGroup.add(bellows);
    }

    // Segmented warm backlit cabin windows along both sides
    for (const wz of [-2.36, 2.36]) {
      const win = new THREE.Mesh(new THREE.BoxGeometry(24, 0.62, 0.14), mats.cabinWindows);
      win.position.set(0, 0.48, wz);
      this.transitGroup.add(win);
    }

    // Dorsal hatches & nose dark radar caps
    for (const hx of [-11, 0, 11]) {
      const hatch = new THREE.Mesh(new THREE.BoxGeometry(1.8, 0.2, 1.2), mats.titanium);
      hatch.position.set(hx, 2.35, 0);
      this.transitGroup.add(hatch);
    }
    for (const nx of [-15.8, 15.8]) {
      const cap = new THREE.Mesh(new THREE.SphereGeometry(1.4, 14, 12), mats.tpsTiles);
      cap.position.set(nx, 0, 0);
      cap.scale.set(1.0, 0.85, 0.85);
      this.transitGroup.add(cap);
    }

    // Linear-induction suspension skis tucked cleanly inside 6.0 m Ø tube (lowest y = -2.60 m vs -3.00 m wall)
    for (const bx of [-11, 0, 11]) {
      const ski = new THREE.Mesh(new THREE.BoxGeometry(5.5, 0.68, 4.2), mats.darkAlloy);
      ski.position.set(bx, -2.26, 0);
      this.transitGroup.add(ski);
    }
    this.transitGroup.userData = { inspectId: 'transit_capsule' };
    this.transitGroup.visible = false;
    this.group.add(this.transitGroup);

    // -------------------------------------------------------------------------
    // 3. Orbital Launch Spaceplane & Maglev Launch Cradle (exact ±3.0 m gauge)
    // -------------------------------------------------------------------------
    this.launchShipGroup = this.createSpacecraftMesh(statusCyan);
    this.launchShipGroup.userData = { inspectId: 'launch_spacecraft' };
    this.launchShipGroup.visible = false;
    this.group.add(this.launchShipGroup);

    this.launchCradleGroup = this.buildSledChassis(26, 6.8, statusCyan, false);
    this.launchCradleGroup.userData = { inspectId: 'launch_cradle' };
    this.launchCradleGroup.visible = false;
    this.group.add(this.launchCradleGroup);

    // -------------------------------------------------------------------------
    // 4. Catch-Sled Spaceplane & Regenerative Catch-Sled (exact ±3.0 m gauge)
    // -------------------------------------------------------------------------
    const amberAccent = new THREE.MeshStandardMaterial({
      color: 0xf59e0b,
      emissive: 0xd97706,
      emissiveIntensity: 0.75,
      metalness: 0.5,
      roughness: 0.3,
    });
    this.catchShipGroup = this.createSpacecraftMesh(amberAccent);
    this.catchShipGroup.userData = { inspectId: 'catch_spacecraft' };
    this.catchShipGroup.visible = false;
    this.group.add(this.catchShipGroup);

    this.catchSledGroup = this.buildSledChassis(32, 7.0, this.catchCoilMat, true);
    this.catchSledGroup.userData = { inspectId: 'catch_sled' };
    this.catchSledGroup.visible = false;
    this.group.add(this.catchSledGroup);

    // 5. Predicted Keplerian Orbit Trajectory Line (floating-origin updated every frame)
    this.trajGeo = new THREE.BufferGeometry();
    const trajMat = new THREE.LineBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.85,
      depthWrite: false,
    });
    this.trajLine = new THREE.Line(this.trajGeo, trajMat);
    this.trajLine.frustumCulled = false;
    this.trajLine.visible = false;
    this.group.add(this.trajLine);

    // 6. Catch-Sled Outer-Orbit Approach Trajectory Line
    this.catchTrajGeo = new THREE.BufferGeometry();
    const catchTrajMat = new THREE.LineBasicMaterial({
      color: 0xfbbf24,
      transparent: true,
      opacity: 0.9,
      depthWrite: false,
    });
    this.catchTrajLine = new THREE.Line(this.catchTrajGeo, catchTrajMat);
    this.catchTrajLine.frustumCulled = false;
    this.catchTrajLine.visible = false;
    this.group.add(this.catchTrajLine);
  }

  /** Build detailed electromagnetic sled chassis strictly aligned to ±3.0 m (6.0 m) rail gauge */
  private buildSledChassis(
    lengthM: number,
    widthM: number,
    statusMat: THREE.MeshStandardMaterial,
    withCatchArms: boolean,
  ): THREE.Group {
    const g = new THREE.Group();
    const halfLen = lengthM * 0.5;

    // Twin main structural side girders riding directly above the ±3.0 m rails
    for (const side of [-1, 1]) {
      const girder = new THREE.Mesh(
        new THREE.BoxGeometry(lengthM - 4, 1.35, 1.25),
        this.mats.darkAlloy,
      );
      girder.position.set(0, 0.1, side * 3.0);
      g.add(girder);

      // Tapered aerodynamic leading & trailing nose caps on each girder
      for (const end of [-1, 1]) {
        const cap = new THREE.Mesh(
          new THREE.ConeGeometry(0.75, 2.2, 8),
          this.mats.titanium,
        );
        cap.rotation.z = end > 0 ? -Math.PI / 2 : Math.PI / 2;
        cap.position.set(end * (halfLen - 0.9), 0.1, side * 3.0);
        g.add(cap);
      }

      // Linear-induction stator shoe hugging ±3.0 m rail
      const shoe = new THREE.Mesh(
        new THREE.BoxGeometry(lengthM - 3, 0.42, 0.85),
        statusMat,
      );
      shoe.position.set(0, -0.58, side * 3.0);
      g.add(shoe);
    }

    // Cross-truss bed connecting both side girders
    const deckCount = Math.floor(lengthM / 4.5);
    for (let i = 0; i <= deckCount; i++) {
      const bx = -halfLen + 2.8 + (i / deckCount) * (lengthM - 5.6);
      const beam = new THREE.Mesh(
        new THREE.BoxGeometry(0.75, 0.65, widthM - 0.8),
        this.mats.titanium,
      );
      beam.position.set(bx, 0.15, 0);
      g.add(beam);
    }

    // Central spine & gold MLI capacitor/power-conditioning modules
    const spine = new THREE.Mesh(
      new THREE.BoxGeometry(lengthM - 6, 0.55, 2.4),
      this.mats.darkAlloy,
    );
    spine.position.set(0, 0.25, 0);
    g.add(spine);

    for (const cx of [-halfLen * 0.48, 0, halfLen * 0.48]) {
      const capBank = new THREE.Mesh(new THREE.BoxGeometry(3.8, 0.72, 2.1), this.mats.goldMli);
      capBank.position.set(cx, 0.65, 0);
      g.add(capBank);
    }

    if (withCatchArms) {
      // Articulated padded electromagnetic capture clamps (at ±2.9 m)
      for (const ax of [-8.5, 8.5]) {
        for (const side of [-1, 1]) {
          const base = new THREE.Mesh(new THREE.BoxGeometry(1.8, 3.6, 0.85), this.mats.darkAlloy);
          base.position.set(ax, 2.0, side * 2.95);
          base.rotation.x = side * -0.14;
          g.add(base);

          const pad = new THREE.Mesh(new THREE.BoxGeometry(2.1, 1.35, 0.45), statusMat);
          pad.position.set(ax, 3.0, side * 2.55);
          g.add(pad);
        }
      }
    }

    return g;
  }

  /**
   * Wingless 24 m Vacuum Orbital Transfer Vehicle (OTV) — zero wings, fins, or reentry heat shield:
   * - Orbital ring spacecraft operate strictly in vacuum above 150 km and never pass through atmosphere.
   * - Section A (+5.6 to +12.5 m): IDS docking ring, conical adapter, pressurized crew/avionics module
   *   with recessed mullioned observation window ring, lidar turret & 4-quad RCS pods.
   * - Section B (-5.4 to +5.6 m): Open 4-longeron titanium space-frame truss exposing gold-MLI & white
   *   cryogenic propellant tanks, 4 COPV spheres, compact radiators, stowed solar canisters, high-gain
   *   comms dish, and lower catch-sled grapple interface rails.
   * - Section C (-11.5 to -5.4 m): Octahedral thrust bulkhead, aft RCS quads, and 3 contoured
   *   high-expansion Rao parabolic vacuum bell nozzles (LatheGeometry).
   */
  private createSpacecraftMesh(accentMat: THREE.Material): THREE.Group {
    const g = new THREE.Group();

    const addStrut = (
      x1: number, y1: number, z1: number,
      x2: number, y2: number, z2: number,
      radius: number,
      mat: THREE.Material,
    ) => {
      const a = new THREE.Vector3(x1, y1, z1);
      const b = new THREE.Vector3(x2, y2, z2);
      const dir = b.clone().sub(a);
      const mesh = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, dir.length(), 8), mat);
      mesh.position.addVectors(a, b).multiplyScalar(0.5);
      mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
      g.add(mesh);
    };

    const addRcsQuad = (px: number) => {
      for (const [oy, oz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const pod = new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.34, 0.34), this.mats.darkAlloy);
        const rad = px > 0 ? 1.88 : 1.98;
        pod.position.set(px, oy * rad, oz * rad);
        if (oz !== 0) pod.rotation.x = Math.PI / 2;
        g.add(pod);

        // Mini canted RCS thruster bell pointing radially outward
        const bell = new THREE.Mesh(
          new THREE.CylinderGeometry(0.06, 0.13, 0.28, 10, 1, true),
          this.mats.nozzleMetal,
        );
        bell.position.set(px, oy * (rad + 0.2), oz * (rad + 0.2));
        if (oz !== 0) bell.rotation.x = oz > 0 ? Math.PI / 2 : -Math.PI / 2;
        else bell.rotation.x = oy > 0 ? 0 : Math.PI;
        g.add(bell);
      }
    };

    // -------------------------------------------------------------------------
    // Section A: Forward Docking & Pressurized Crew/Avionics Module (+5.6 to +12.5 m)
    // -------------------------------------------------------------------------
    const habBody = new THREE.Mesh(
      new THREE.CylinderGeometry(1.96, 2.08, 4.5, 28),
      this.mats.hullWhite,
    );
    habBody.rotation.z = -Math.PI / 2;
    habBody.position.x = 7.85;
    g.add(habBody);

    // Conical forward adapter tapering toward IDS docking collar
    const fwdAdapter = new THREE.Mesh(
      new THREE.CylinderGeometry(0.94, 1.96, 1.75, 28),
      this.mats.hullWhite,
    );
    fwdAdapter.rotation.z = -Math.PI / 2;
    fwdAdapter.position.x = 10.95;
    g.add(fwdAdapter);

    // International Docking System (IDS) collar & thermal seal
    const dockTunnel = new THREE.Mesh(
      new THREE.CylinderGeometry(0.84, 0.94, 0.68, 24),
      this.mats.titanium,
    );
    dockTunnel.rotation.z = -Math.PI / 2;
    dockTunnel.position.x = 12.1;
    g.add(dockTunnel);

    const dockSeal = new THREE.Mesh(
      new THREE.TorusGeometry(0.88, 0.085, 8, 24),
      this.mats.goldMli,
    );
    dockSeal.rotation.y = Math.PI / 2;
    dockSeal.position.x = 11.82;
    g.add(dockSeal);

    const dockRim = new THREE.Mesh(
      new THREE.TorusGeometry(0.78, 0.06, 8, 24),
      accentMat,
    );
    dockRim.rotation.y = Math.PI / 2;
    dockRim.position.x = 12.42;
    g.add(dockRim);

    // 3 docking capture guide petals
    for (let i = 0; i < 3; i++) {
      const a = (i / 3) * Math.PI * 2;
      const petal = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.14, 0.36), this.mats.darkAlloy);
      petal.position.set(12.38, Math.cos(a) * 0.8, Math.sin(a) * 0.8);
      petal.rotation.x = -a;
      g.add(petal);
    }

    // Recessed panoramic crew observation window ring with 12 structural mullions
    const winBand = new THREE.Mesh(
      new THREE.CylinderGeometry(2.01, 2.04, 0.92, 28),
      this.mats.cabinWindows,
    );
    winBand.rotation.z = -Math.PI / 2;
    winBand.position.x = 8.9;
    g.add(winBand);

    for (const wx of [8.42, 9.38]) {
      const bezel = new THREE.Mesh(new THREE.TorusGeometry(2.03, 0.06, 8, 28), this.mats.titanium);
      bezel.rotation.y = Math.PI / 2;
      bezel.position.x = wx;
      g.add(bezel);
    }
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      const mul = new THREE.Mesh(new THREE.BoxGeometry(1.0, 0.1, 0.12), this.mats.darkAlloy);
      mul.position.set(8.9, Math.cos(a) * 2.02, Math.sin(a) * 2.02);
      mul.rotation.x = -a;
      g.add(mul);
    }

    // Crew module aft bulkhead collar & optical lidar/star-tracker turret
    const fwdBulkhead = new THREE.Mesh(
      new THREE.CylinderGeometry(2.12, 2.12, 0.48, 28),
      this.mats.titanium,
    );
    fwdBulkhead.rotation.z = -Math.PI / 2;
    fwdBulkhead.position.x = 5.55;
    g.add(fwdBulkhead);

    const lidarBase = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.38, 0.32, 12), this.mats.darkAlloy);
    lidarBase.position.set(7.2, 2.15, 0);
    g.add(lidarBase);
    const lidarHead = new THREE.Mesh(new THREE.SphereGeometry(0.24, 12, 10), this.mats.cabinWindows);
    lidarHead.position.set(7.2, 2.38, 0);
    g.add(lidarHead);

    addRcsQuad(9.85);

    // -------------------------------------------------------------------------
    // Section B: Open 4-Longeron Space-Frame Truss & Exposed Cryo Tank Bay (-5.4 to +5.6 m)
    // -------------------------------------------------------------------------
    const bayCorners: [number, number][] = [
      [1.48, 1.48],
      [1.48, -1.48],
      [-1.48, 1.48],
      [-1.48, -1.48],
    ];
    for (const [cy, cz] of bayCorners) {
      addStrut(-5.4, cy, cz, 5.55, cy, cz, 0.11, this.mats.titanium);
    }

    // Transverse bulkhead frames & diagonal truss X-bracing
    const frameXs = [5.4, 1.85, -1.75, -5.3];
    for (let i = 0; i < frameXs.length; i++) {
      const fx = frameXs[i];
      addStrut(fx, 1.48, 1.48, fx, 1.48, -1.48, 0.085, this.mats.darkAlloy);
      addStrut(fx, -1.48, 1.48, fx, -1.48, -1.48, 0.085, this.mats.darkAlloy);
      addStrut(fx, 1.48, 1.48, fx, -1.48, 1.48, 0.085, this.mats.darkAlloy);
      addStrut(fx, 1.48, -1.48, fx, -1.48, -1.48, 0.085, this.mats.darkAlloy);

      if (i < frameXs.length - 1) {
        const nx = frameXs[i + 1];
        // Side faces (±Z) diagonal struts
        for (const sz of [-1.48, 1.48]) {
          addStrut(fx, 1.48, sz, nx, -1.48, sz, 0.055, this.mats.titanium);
          addStrut(fx, -1.48, sz, nx, 1.48, sz, 0.055, this.mats.titanium);
        }
        // Top & bottom faces (±Y) diagonal struts
        for (const sy of [-1.48, 1.48]) {
          addStrut(fx, sy, 1.48, nx, sy, -1.48, 0.055, this.mats.titanium);
        }
      }
    }

    // Exposed inline LOX (forward, white composite) & LH2 (aft, gold MLI) main cryogenic tanks
    const loxTank = new THREE.Mesh(
      new THREE.CapsuleGeometry(1.18, 2.2, 12, 24),
      this.mats.hullWhite,
    );
    loxTank.rotation.z = Math.PI / 2;
    loxTank.position.set(3.25, 0, 0);
    g.add(loxTank);

    const lh2Tank = new THREE.Mesh(
      new THREE.CapsuleGeometry(1.32, 3.3, 12, 24),
      this.mats.goldMli,
    );
    lh2Tank.rotation.z = Math.PI / 2;
    lh2Tank.position.set(-2.35, 0, 0);
    g.add(lh2Tank);

    // Titanium girth rings & external cryogenic feedlines linking tanks to engine bay
    for (const gx of [-3.55, -1.15, 2.45, 4.05]) {
      const gr = gx < 0 ? 1.35 : 1.21;
      const girth = new THREE.Mesh(new THREE.TorusGeometry(gr, 0.065, 8, 24), this.mats.titanium);
      girth.rotation.y = Math.PI / 2;
      girth.position.x = gx;
      g.add(girth);
    }
    for (const fz of [-0.62, 0.62]) {
      addStrut(3.8, -1.25, fz, -5.6, -1.25, fz, 0.07, this.mats.titanium);
    }

    // 4 nested lateral COPV / pressurant spheres gleaming in the central truss bay
    for (const [py, pz] of [[1.02, 0.96], [1.02, -0.96], [-1.02, 0.96], [-1.02, -0.96]] as const) {
      const sphere = new THREE.Mesh(
        new THREE.SphereGeometry(0.56, 16, 14),
        py > 0 ? this.mats.goldMli : this.mats.titanium,
      );
      sphere.position.set(0.55, py, pz);
      g.add(sphere);
    }

    // Twin compact side thermal radiator fins (flush inside ±2.20 m clearance — NOT wings)
    for (const side of [-1, 1]) {
      const rad = new THREE.Mesh(
        new THREE.BoxGeometry(4.4, 1.18, 0.12),
        this.mats.radiator,
      );
      rad.position.set(-1.75, 0.15, side * 1.88);
      g.add(rad);

      const frame = new THREE.Mesh(
        new THREE.BoxGeometry(4.52, 0.12, 0.18),
        this.mats.titanium,
      );
      frame.position.set(-1.75, 0.76, side * 1.88);
      g.add(frame);

      // Compact stowed solar-array wing canister beside forward bay
      const canister = new THREE.Mesh(
        new THREE.CylinderGeometry(0.32, 0.32, 3.2, 14),
        this.mats.darkAlloy,
      );
      canister.rotation.z = Math.PI / 2;
      canister.position.set(3.2, 0.25, side * 1.88);
      g.add(canister);
      for (const end of [-1, 1]) {
        const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.34, 0.34, 0.22, 14), this.mats.goldMli);
        cap.rotation.z = Math.PI / 2;
        cap.position.set(3.2 + end * 1.55, 0.25, side * 1.88);
        g.add(cap);
      }
    }

    // Dorsal parabolic high-gain communications dish on articulated gimbal mast
    addStrut(3.8, 1.5, 0, 3.8, 2.28, 0, 0.08, this.mats.titanium);
    const dish = new THREE.Mesh(
      new THREE.SphereGeometry(0.76, 18, 10, 0, Math.PI * 2, 0, Math.PI * 0.44),
      this.mats.hullWhite,
    );
    dish.position.set(3.8, 2.38, 0);
    dish.rotation.x = Math.PI * 0.78;
    dish.rotation.z = -0.3;
    g.add(dish);
    const dishFeed = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.07, 0.55, 8), this.mats.darkAlloy);
    dishFeed.position.set(3.98, 2.66, 0.22);
    dishFeed.rotation.z = -0.45;
    dishFeed.rotation.x = 0.45;
    g.add(dishFeed);

    // Lower Catch-Sled / Launch Cradle Grapple Interface Rails (resting flush at local y = -2.02 m)
    for (const side of [-1, 1]) {
      const skid = new THREE.Mesh(
        new THREE.BoxGeometry(12.2, 0.24, 0.36),
        this.mats.titanium,
      );
      skid.position.set(0.2, -1.96, side * 1.15);
      g.add(skid);

      for (const sx of [-4.4, 0.2, 4.6]) {
        addStrut(sx, -1.48, side * 1.48, sx, -1.92, side * 1.15, 0.085, this.mats.darkAlloy);
        const latch = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.22, 0.48), this.mats.darkAlloy);
        latch.position.set(sx, -2.06, side * 1.15);
        g.add(latch);
      }
    }

    // -------------------------------------------------------------------------
    // Section C: Aft Vacuum Propulsion Module (-11.5 to -5.4 m)
    // -------------------------------------------------------------------------
    const aftBulkhead = new THREE.Mesh(
      new THREE.CylinderGeometry(2.08, 2.04, 1.15, 28),
      this.mats.darkAlloy,
    );
    aftBulkhead.rotation.z = -Math.PI / 2;
    aftBulkhead.position.x = -5.85;
    g.add(aftBulkhead);

    // Gold MLI radiative aft heat blanket shielding engine bay
    const aftShield = new THREE.Mesh(
      new THREE.CylinderGeometry(2.06, 1.98, 1.05, 28),
      this.mats.goldMli,
    );
    aftShield.rotation.z = -Math.PI / 2;
    aftShield.position.x = -6.92;
    g.add(aftShield);

    // Octahedral thrust struts framing engine cluster
    for (const [cy, cz] of bayCorners) {
      addStrut(-5.4, cy, cz, -7.4, cy * 0.72, cz * 0.72, 0.1, this.mats.titanium);
    }

    addRcsQuad(-5.95);

    // 3 contoured high-expansion Rao parabolic vacuum bell nozzles (bottom-to-top for outward normals)
    const bellProfile: THREE.Vector2[] = [
      new THREE.Vector2(0.91, -3.65),
      new THREE.Vector2(0.87, -3.22),
      new THREE.Vector2(0.8, -2.72),
      new THREE.Vector2(0.71, -2.18),
      new THREE.Vector2(0.6, -1.65),
      new THREE.Vector2(0.46, -1.15),
      new THREE.Vector2(0.32, -0.7),
      new THREE.Vector2(0.22, -0.35),
      new THREE.Vector2(0.24, 0.0),
    ];
    const bellGeo = new THREE.LatheGeometry(bellProfile, 24);
    bellGeo.rotateZ(-Math.PI / 2); // Throat at x = 0, exit rim at x = -3.65

    const bellNozzleMat = this.mats.nozzleMetal.clone();
    bellNozzleMat.side = THREE.DoubleSide;

    const throatCapGeo = new THREE.CircleGeometry(0.25, 16);
    throatCapGeo.rotateY(-Math.PI / 2);
    const throatMat = new THREE.MeshBasicMaterial({ color: 0x05070c });

    const hoopConfigs: [number, number][] = [[-1.35, 0.54], [-2.45, 0.76], [-3.62, 0.92]];
    for (const [ny, nz] of [[0.78, 0], [-0.56, -0.82], [-0.56, 0.82]] as const) {
      const bell = new THREE.Mesh(bellGeo, bellNozzleMat);
      bell.position.set(-7.35, ny, nz);
      g.add(bell);

      const throat = new THREE.Mesh(throatCapGeo, throatMat);
      throat.position.set(-7.68, ny, nz);
      g.add(throat);

      for (const [hx, hr] of hoopConfigs) {
        const hoop = new THREE.Mesh(
          new THREE.TorusGeometry(hr, hx < -3.5 ? 0.048 : 0.036, 8, 24),
          hx < -3.5 ? accentMat : this.mats.titanium,
        );
        hoop.rotation.y = Math.PI / 2;
        hoop.position.set(-7.35 + hx, ny, nz);
        g.add(hoop);
      }
    }

    return g;
  }

  update(state: ScenarioRenderState, cameraWorldPos: THREE.Vector3): void {
    // Climber
    if (state.climberPose) {
      this.climberGroup.visible = true;
      applyPose(this.climberGroup, state.climberPose, cameraWorldPos);
      const q = state.climberDragIntensity;
      this.climberHeatMat.opacity = 0.015 + q * 0.24;
      this.climberHeatMat.emissive.setHex(q > 0.72 ? 0xf97316 : 0x38bdf8);
      this.climberHeatMat.emissiveIntensity = 0.2 + q * 1.15;
    } else {
      this.climberGroup.visible = false;
    }

    // Transit Capsule
    if (state.transitPose) {
      this.transitGroup.visible = true;
      applyPose(this.transitGroup, state.transitPose, cameraWorldPos);
    } else {
      this.transitGroup.visible = false;
    }

    // Launch Spacecraft & Cradle & Trajectory
    if (state.launchPose) {
      this.launchShipGroup.visible = true;
      applyPose(this.launchShipGroup, state.launchPose, cameraWorldPos);
    } else {
      this.launchShipGroup.visible = false;
    }
    if (state.launchCradlePose) {
      this.launchCradleGroup.visible = true;
      applyPose(this.launchCradleGroup, state.launchCradlePose, cameraWorldPos);
    } else {
      this.launchCradleGroup.visible = false;
    }
    if (state.launchTrajectoryECEF && state.launchTrajectoryECEF.length > 1) {
      const pts = state.launchTrajectoryECEF;
      const arr = new Float32Array(pts.length * 3);
      for (let i = 0; i < pts.length; i++) {
        arr[i * 3] = pts[i].x - cameraWorldPos.x;
        arr[i * 3 + 1] = pts[i].y - cameraWorldPos.y;
        arr[i * 3 + 2] = pts[i].z - cameraWorldPos.z;
      }
      this.trajGeo.setAttribute('position', new THREE.BufferAttribute(arr, 3));
      this.trajGeo.computeBoundingSphere();
      this.trajLine.visible = true;
    } else {
      this.trajLine.visible = false;
    }

    // Catch-Sled & Incoming Spacecraft
    if (state.catchState) {
      this.catchShipGroup.visible = true;
      this.catchSledGroup.visible = true;
      applyPose(this.catchShipGroup, state.catchState.spacecraft, cameraWorldPos);
      applyPose(this.catchSledGroup, state.catchState.sled, cameraWorldPos);

      if (state.catchState.locked && state.catchState.regenPowerW > 1e6) {
        this.catchCoilMat.color.setHex(0x10b981);
        this.catchCoilMat.emissive.setHex(0x10b981);
        this.catchCoilMat.emissiveIntensity = 1.6;
      } else if (state.catchState.locked) {
        this.catchCoilMat.color.setHex(0x38bdf8);
        this.catchCoilMat.emissive.setHex(0x0ea5e9);
        this.catchCoilMat.emissiveIntensity = 0.75;
      } else if (state.catchState.speedMatched) {
        this.catchCoilMat.color.setHex(0x22d3ee);
        this.catchCoilMat.emissive.setHex(0x06b6d4);
        this.catchCoilMat.emissiveIntensity = 1.35;
      } else {
        this.catchCoilMat.color.setHex(0xf59e0b);
        this.catchCoilMat.emissive.setHex(0xf59e0b);
        this.catchCoilMat.emissiveIntensity = 0.95;
      }
    } else {
      this.catchShipGroup.visible = false;
      this.catchSledGroup.visible = false;
    }

    if (state.catchApproachTrajectoryECEF && state.catchApproachTrajectoryECEF.length > 1) {
      const pts = state.catchApproachTrajectoryECEF;
      const arr = new Float32Array(pts.length * 3);
      for (let i = 0; i < pts.length; i++) {
        arr[i * 3] = pts[i].x - cameraWorldPos.x;
        arr[i * 3 + 1] = pts[i].y - cameraWorldPos.y;
        arr[i * 3 + 2] = pts[i].z - cameraWorldPos.z;
      }
      this.catchTrajGeo.setAttribute('position', new THREE.BufferAttribute(arr, 3));
      this.catchTrajGeo.computeBoundingSphere();
      this.catchTrajLine.visible = true;
    } else {
      this.catchTrajLine.visible = false;
    }
  }
}
