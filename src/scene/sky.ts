import * as THREE from 'three';
import {
  MOON_ANGULAR_DIAMETER_RAD,
  SUN_ANGULAR_DIAMETER_RAD,
} from '../physics/constants';
import { isRayOccludedByEarth } from '../physics/astronomy';

import { R_EARTH } from '../physics/constants';

const SKY_DISTANCE = 150_000_000; // 150,000 km: beyond Earth/Ring at all zoom levels, inside camera.far (220,000 km)

export class SkySystem {
  public readonly group = new THREE.Group();

  private starField: THREE.Points;
  private sunMesh: THREE.Mesh;
  private sunCorona: THREE.Mesh;
  private sunCoronaMat: THREE.ShaderMaterial;
  private moonMesh: THREE.Mesh;
  private moonMat: THREE.ShaderMaterial;

  private sunOcclusionFade = 1;

  constructor() {
    this.group.name = 'sky_system';
    this.group.renderOrder = -100;

    // 1. Procedural Starfield (~4,800 realistic B-V colored stars)
    const starCount = 4_800;
    const positions = new Float32Array(starCount * 3);
    const colors = new Float32Array(starCount * 3);
    const sizes = new Float32Array(starCount);

    // Deterministic PRNG for consistent sky
    let seed = 42197;
    const rand = () => {
      seed = (seed * 16807) % 2147483647;
      return (seed - 1) / 2147483646;
    };

    for (let i = 0; i < starCount; i++) {
      const u = rand() * 2 - 1;
      const phi = rand() * Math.PI * 2;
      const rXY = Math.sqrt(Math.max(0, 1 - u * u));
      positions[i * 3] = SKY_DISTANCE * rXY * Math.cos(phi);
      positions[i * 3 + 1] = SKY_DISTANCE * u;
      positions[i * 3 + 2] = SKY_DISTANCE * rXY * Math.sin(phi);

      const brightness = Math.pow(rand(), 2.8) * 0.85 + 0.15;
      // Color tint: blue-white, pure white, pale yellow, warm orange
      const tint = rand();
      let cr = 1, cg = 1, cb = 1;
      if (tint < 0.2) {
        cr = 0.72; cg = 0.84; cb = 1.0;
      } else if (tint < 0.7) {
        cr = 0.96; cg = 0.97; cb = 1.0;
      } else if (tint < 0.9) {
        cr = 1.0; cg = 0.92; cb = 0.78;
      } else {
        cr = 1.0; cg = 0.76; cb = 0.56;
      }
      colors[i * 3] = cr * brightness;
      colors[i * 3 + 1] = cg * brightness;
      colors[i * 3 + 2] = cb * brightness;
      sizes[i] = 0.9 + Math.pow(rand(), 4) * 2.1;
    }

    const starGeo = new THREE.BufferGeometry();
    starGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    starGeo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    starGeo.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));

    const starMat = new THREE.ShaderMaterial({
      transparent: true,
      depthTest: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      vertexColors: true,
      vertexShader: /* glsl */ `
        #include <common>
        #include <logdepthbuf_pars_vertex>
        attribute float aSize;
        varying vec3 vColor;
        void main() {
          vColor = color;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = aSize;
          #include <logdepthbuf_vertex>
        }
      `,
      fragmentShader: /* glsl */ `
        #include <common>
        #include <logdepthbuf_pars_fragment>
        varying vec3 vColor;
        void main() {
          #include <logdepthbuf_fragment>
          vec2 p = gl_PointCoord - 0.5;
          float d = dot(p, p);
          if (d > 0.25) discard;
          float alpha = exp(-d * 18.0);
          gl_FragColor = vec4(vColor, alpha);
        }
      `,
    });

    this.starField = new THREE.Points(starGeo, starMat);
    this.starField.frustumCulled = false;
    this.starField.renderOrder = -120;
    this.group.add(this.starField);

    // 2. Infinitely distant Sun Disc (true apparent angular diameter ~0.533 deg)
    const sunDiscRadius = SKY_DISTANCE * Math.tan(SUN_ANGULAR_DIAMETER_RAD * 0.5);
    const sunGeo = new THREE.PlaneGeometry(sunDiscRadius * 2.2, sunDiscRadius * 2.2);
    const sunMat = new THREE.ShaderMaterial({
      transparent: true,
      depthTest: true,
      depthWrite: false,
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
        varying vec2 vUv;
        void main() {
          #include <logdepthbuf_fragment>
          vec2 p = (vUv - 0.5) * 2.2;
          float r = length(p);
          float disc = 1.0 - smoothstep(0.92, 1.02, r);
          if (disc <= 0.001) discard;
          // Limb darkening
          float mu = sqrt(max(0.0, 1.0 - min(r * r, 1.0)));
          vec3 col = mix(vec3(1.0, 0.85, 0.58), vec3(1.0, 0.99, 0.96), pow(mu, 0.45));
          gl_FragColor = vec4(col * 1.4, disc);
        }
      `,
    });
    this.sunMesh = new THREE.Mesh(sunGeo, sunMat);
    this.sunMesh.frustumCulled = false;
    this.sunMesh.renderOrder = -110;
    this.group.add(this.sunMesh);

    // Soft additive solar corona (fades smoothly behind Earth)
    const coronaSize = sunDiscRadius * 16;
    const coronaGeo = new THREE.PlaneGeometry(coronaSize, coronaSize);
    this.sunCoronaMat = new THREE.ShaderMaterial({
      transparent: true,
      depthTest: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uOpacity: { value: 1.0 },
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
        uniform float uOpacity;
        varying vec2 vUv;
        void main() {
          #include <logdepthbuf_fragment>
          vec2 p = (vUv - 0.5) * 2.0;
          float r = length(p);
          if (r > 1.0) discard;
          float glow = exp(-r * 6.5) * 0.65 + exp(-r * 16.0) * 0.75;
          vec3 col = vec3(1.0, 0.94, 0.78) * glow * uOpacity;
          gl_FragColor = vec4(col, glow * uOpacity);
        }
      `,
    });
    this.sunCorona = new THREE.Mesh(coronaGeo, this.sunCoronaMat);
    this.sunCorona.frustumCulled = false;
    this.sunCorona.renderOrder = -109;
    this.group.add(this.sunCorona);

    // 3. Infinitely distant Moon Disc (true apparent angular diameter ~0.518 deg + real Sun-Moon phase)
    const moonTex = new THREE.TextureLoader().load('./textures/moon.jpg');
    moonTex.colorSpace = THREE.SRGBColorSpace;
    const moonDiscRadius = SKY_DISTANCE * Math.tan(MOON_ANGULAR_DIAMETER_RAD * 0.5);
    const moonGeo = new THREE.PlaneGeometry(moonDiscRadius * 2.05, moonDiscRadius * 2.05);
    this.moonMat = new THREE.ShaderMaterial({
      transparent: true,
      depthTest: true,
      depthWrite: false,
      uniforms: {
        uMoonMap: { value: moonTex },
        uSunLocal: { value: new THREE.Vector3(1, 0, 0) },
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
        uniform sampler2D uMoonMap;
        uniform vec3 uSunLocal;
        varying vec2 vUv;

        void main() {
          #include <logdepthbuf_fragment>
          vec2 p = (vUv - 0.5) * 2.05;
          float r2 = dot(p, p);
          if (r2 > 1.0) discard;

          float edge = 1.0 - smoothstep(0.95, 1.0, sqrt(r2));
          // Reconstruct sphere normal facing camera (+Z in billboard local space)
          vec3 N = normalize(vec3(p.x, p.y, sqrt(max(0.0, 1.0 - r2))));
          float ndl = max(dot(N, normalize(uSunLocal)), 0.0);

          vec3 tex = texture2D(uMoonMap, vUv).rgb;
          // Earthshine on dark side + sunlit lunar regolith
          vec3 col = tex * (0.04 + ndl * 1.15);
          gl_FragColor = vec4(col, edge);
        }
      `,
    });
    this.moonMesh = new THREE.Mesh(moonGeo, this.moonMat);
    this.moonMesh.frustumCulled = false;
    this.moonMesh.renderOrder = -108;
    this.group.add(this.moonMesh);
  }

  update(
    cameraWorldPos: THREE.Vector3,
    gmstRad: number,
    sunDirECEF: THREE.Vector3,
    moonDirECEF: THREE.Vector3,
    dtReal: number,
  ): void {
    // Rotate starfield by GMST so sidereal stars track Earth's real-time rotation
    // Wait: in ECEF, a star with fixed RA moves westward (-lon) as GMST increases:
    // x' = x cos(-gmst) + z sin(-gmst)
    this.starField.rotation.y = gmstRad;

    // Position Sun & Moon billboards on sky sphere centered at camera (origin)
    this.sunMesh.position.copy(sunDirECEF).multiplyScalar(SKY_DISTANCE);
    this.sunMesh.lookAt(0, 0, 0);

    this.sunCorona.position.copy(sunDirECEF).multiplyScalar(SKY_DISTANCE);
    this.sunCorona.lookAt(0, 0, 0);

    const occluded = isRayOccludedByEarth(cameraWorldPos, sunDirECEF);
    const targetFade = occluded ? 0.0 : 1.0;
    this.sunOcclusionFade += (targetFade - this.sunOcclusionFade) * Math.min(1, dtReal * 8);
    this.sunCoronaMat.uniforms.uOpacity.value = this.sunOcclusionFade;
    this.sunMesh.visible = !occluded;

    this.moonMesh.position.copy(moonDirECEF).multiplyScalar(SKY_DISTANCE);
    this.moonMesh.lookAt(0, 0, 0);
    // Additional occlusion guard (depth buffer handles exact partial limb rises/sets!)
    this.moonMesh.visible = !isRayOccludedByEarth(cameraWorldPos, moonDirECEF, R_EARTH - 40_000);

    // Transform sunDirECEF into moonMesh local space so phase shading is astronomically exact
    const invQ = this.moonMesh.quaternion.clone().invert();
    const sunLocal = sunDirECEF.clone().applyQuaternion(invQ);
    this.moonMat.uniforms.uSunLocal.value.copy(sunLocal);
  }
}
