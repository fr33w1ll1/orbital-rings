import * as THREE from 'three';

export interface MeasurementResult {
  distanceM: number;
  deltaAltM: number;
  horizontalM: number;
  midpointWorldPos: THREE.Vector3;
  labelA: string;
  labelB: string;
  isPreview: boolean;
}

/**
 * Authoritative float64 3D point-to-point measurement ruler rendered in floating-origin space.
 * Markers auto-scale proportionally to camera distance so measurements work seamlessly
 * from 6 m rotor close-ups up to 150 km tethers and planetary diameters.
 */
export class MeasureTool3D {
  public readonly group = new THREE.Group();

  private pointA: THREE.Vector3 | null = null;
  private pointB: THREE.Vector3 | null = null;
  private hoverPoint: THREE.Vector3 | null = null;
  private labelA = 'Point A';
  private labelB = 'Point B';
  private hoverLabel = 'Target';

  private markerA: THREE.Mesh;
  private markerB: THREE.Mesh;
  private markerHover: THREE.Mesh;
  private lineAB: THREE.Line;
  private lineGeoAB: THREE.BufferGeometry;
  private linePreview: THREE.Line;
  private lineGeoPreview: THREE.BufferGeometry;

  constructor() {
    this.group.name = 'measure_tool_3d';
    this.group.renderOrder = 40;

    const pinGeo = new THREE.SphereGeometry(1, 16, 16);
    const matA = new THREE.MeshBasicMaterial({
      color: 0x34d399,
      depthTest: false,
      depthWrite: false,
      transparent: true,
      opacity: 0.96,
    });
    const matB = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      depthTest: false,
      depthWrite: false,
      transparent: true,
      opacity: 0.96,
    });
    const matHover = new THREE.MeshBasicMaterial({
      color: 0xfde047,
      depthTest: false,
      depthWrite: false,
      transparent: true,
      opacity: 0.72,
    });

    this.markerA = new THREE.Mesh(pinGeo, matA);
    this.markerB = new THREE.Mesh(pinGeo, matB);
    this.markerHover = new THREE.Mesh(pinGeo, matHover);
    this.markerA.renderOrder = 42;
    this.markerB.renderOrder = 42;
    this.markerHover.renderOrder = 41;
    this.markerA.visible = false;
    this.markerB.visible = false;
    this.markerHover.visible = false;

    this.group.add(this.markerA, this.markerB, this.markerHover);

    this.lineGeoAB = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(),
      new THREE.Vector3(),
    ]);
    const lineMatAB = new THREE.LineBasicMaterial({
      color: 0x34d399,
      depthTest: false,
      depthWrite: false,
      transparent: true,
      opacity: 0.95,
    });
    this.lineAB = new THREE.Line(this.lineGeoAB, lineMatAB);
    this.lineAB.renderOrder = 40;
    this.lineAB.frustumCulled = false;
    this.lineAB.visible = false;
    this.group.add(this.lineAB);

    this.lineGeoPreview = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(),
      new THREE.Vector3(),
    ]);
    const lineMatPreview = new THREE.LineBasicMaterial({
      color: 0xfde047,
      depthTest: false,
      depthWrite: false,
      transparent: true,
      opacity: 0.65,
    });
    this.linePreview = new THREE.Line(this.lineGeoPreview, lineMatPreview);
    this.linePreview.renderOrder = 39;
    this.linePreview.frustumCulled = false;
    this.linePreview.visible = false;
    this.group.add(this.linePreview);
  }

  /** Set next clicked point: A -> B -> (fresh A). Returns stage ('A' | 'B'). */
  placePoint(worldPosECEF: THREE.Vector3, label: string): 'A' | 'B' {
    if (!this.pointA || (this.pointA && this.pointB)) {
      this.pointA = worldPosECEF.clone();
      this.labelA = label;
      this.pointB = null;
      this.labelB = 'Point B';
      this.hoverPoint = null;
      return 'A';
    }
    this.pointB = worldPosECEF.clone();
    this.labelB = label;
    this.hoverPoint = null;
    return 'B';
  }

  setHover(worldPosECEF: THREE.Vector3 | null, label = 'Target'): void {
    if (this.pointA && !this.pointB && worldPosECEF) {
      this.hoverPoint = worldPosECEF.clone();
      this.hoverLabel = label;
    } else {
      this.hoverPoint = null;
    }
  }

  clear(): void {
    this.pointA = null;
    this.pointB = null;
    this.hoverPoint = null;
    this.labelA = 'Point A';
    this.labelB = 'Point B';
  }

  hasAnyPoint(): boolean {
    return this.pointA !== null;
  }

  hasCompleteMeasurement(): boolean {
    return this.pointA !== null && this.pointB !== null;
  }

  getMeasurement(): MeasurementResult | null {
    if (!this.pointA) return null;
    const endPt = this.pointB ?? this.hoverPoint;
    if (!endPt) return null;

    const isPreview = !this.pointB;
    const distanceM = this.pointA.distanceTo(endPt);
    const deltaAltM = endPt.length() - this.pointA.length();
    const horizontalM = Math.sqrt(Math.max(0, distanceM * distanceM - deltaAltM * deltaAltM));
    const midpointWorldPos = this.pointA.clone().add(endPt).multiplyScalar(0.5);

    return {
      distanceM,
      deltaAltM,
      horizontalM,
      midpointWorldPos,
      labelA: this.labelA,
      labelB: isPreview ? this.hoverLabel : this.labelB,
      isPreview,
    };
  }

  update(cameraWorldPos: THREE.Vector3): void {
    const scalePin = (pos: THREE.Vector3) => {
      const dist = pos.distanceTo(cameraWorldPos);
      return Math.max(0.15, Math.min(250_000, dist * 0.009));
    };

    if (this.pointA) {
      this.markerA.visible = true;
      this.markerA.position.copy(this.pointA).sub(cameraWorldPos);
      this.markerA.scale.setScalar(scalePin(this.pointA));
    } else {
      this.markerA.visible = false;
    }

    if (this.pointB) {
      this.markerB.visible = true;
      this.markerB.position.copy(this.pointB).sub(cameraWorldPos);
      this.markerB.scale.setScalar(scalePin(this.pointB));
    } else {
      this.markerB.visible = false;
    }

    if (this.pointA && this.pointB) {
      const attr = this.lineGeoAB.getAttribute('position') as THREE.BufferAttribute;
      attr.setXYZ(
        0,
        this.pointA.x - cameraWorldPos.x,
        this.pointA.y - cameraWorldPos.y,
        this.pointA.z - cameraWorldPos.z,
      );
      attr.setXYZ(
        1,
        this.pointB.x - cameraWorldPos.x,
        this.pointB.y - cameraWorldPos.y,
        this.pointB.z - cameraWorldPos.z,
      );
      attr.needsUpdate = true;
      this.lineAB.visible = true;
    } else {
      this.lineAB.visible = false;
    }

    if (this.pointA && !this.pointB && this.hoverPoint) {
      this.markerHover.visible = true;
      this.markerHover.position.copy(this.hoverPoint).sub(cameraWorldPos);
      this.markerHover.scale.setScalar(scalePin(this.hoverPoint) * 0.8);

      const attr = this.lineGeoPreview.getAttribute('position') as THREE.BufferAttribute;
      attr.setXYZ(
        0,
        this.pointA.x - cameraWorldPos.x,
        this.pointA.y - cameraWorldPos.y,
        this.pointA.z - cameraWorldPos.z,
      );
      attr.setXYZ(
        1,
        this.hoverPoint.x - cameraWorldPos.x,
        this.hoverPoint.y - cameraWorldPos.y,
        this.hoverPoint.z - cameraWorldPos.z,
      );
      attr.needsUpdate = true;
      this.linePreview.visible = true;
    } else {
      this.markerHover.visible = false;
      this.linePreview.visible = false;
    }
  }
}
