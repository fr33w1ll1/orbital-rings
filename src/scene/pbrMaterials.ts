import * as THREE from 'three';

/**
 * Deterministic PRNG for crisp reproducible PBR surface textures.
 */
function makeRand(seedInit: number): () => number {
  let seed = seedInit;
  return () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
}

/**
 * Generate a lightweight orbital environment cubemap via PMREMGenerator:
 * - Upper hemisphere: deep orbital dark sky with subtle solar reflection lobe
 * - Lower hemisphere: bright cerulean-blue Earth albedo bounce + soft horizon band
 * Gives every metallic, titanium, Kapton MLI, glass, and photovoltaic surface authentic
 * space reflections instead of flat black.
 */
export function createOrbitalEnvironmentMap(renderer: THREE.WebGLRenderer): THREE.Texture {
  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();

  const envScene = new THREE.Scene();
  const sphereGeo = new THREE.SphereGeometry(50, 32, 16);
  const envMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vec3 d = normalize(vDir);
        // Deep space upper hemisphere
        vec3 space = vec3(0.04, 0.055, 0.085);
        // Cerulean-blue Earthshine lower hemisphere + bright limb horizon glow
        float earthMask = smoothstep(0.12, -0.32, d.y);
        float limb = exp(-pow((d.y - 0.02) / 0.14, 2.0));
        vec3 earthCol = mix(vec3(0.16, 0.36, 0.62), vec3(0.45, 0.68, 0.90), clamp(-d.y, 0.0, 1.0));
        vec3 col = mix(space, earthCol, earthMask);
        col += vec3(0.55, 0.72, 0.92) * limb * 0.45;
        // Soft solar key lobe for crisp specular metallic glints
        float sunLobe = pow(max(dot(d, normalize(vec3(0.65, 0.55, 0.52))), 0.0), 18.0);
        col += vec3(1.15, 1.08, 0.95) * sunLobe * 1.4;
        // Subtle secondary cool rim lobe
        float rimLobe = pow(max(dot(d, normalize(vec3(-0.7, 0.3, -0.6))), 0.0), 8.0);
        col += vec3(0.28, 0.42, 0.62) * rimLobe * 0.35;
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
  envScene.add(new THREE.Mesh(sphereGeo, envMat));

  const rt = pmrem.fromScene(envScene, 0.04);
  sphereGeo.dispose();
  envMat.dispose();
  pmrem.dispose();
  return rt.texture;
}

function finalizeTex(
  canvas: HTMLCanvasElement,
  aniso: number,
  isSRGB: boolean,
  rx = 1,
  ry = 1,
): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(rx, ry);
  tex.anisotropy = Math.min(8, aniso);
  if (isSRGB) tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Paired ISS-style white MMOD Whipple-shield cladding panels */
function buildHullWhiteTextures(aniso: number) {
  const size = 512;
  const colC = document.createElement('canvas');
  const bumpC = document.createElement('canvas');
  const roughC = document.createElement('canvas');
  colC.width = bumpC.width = roughC.width = size;
  colC.height = bumpC.height = roughC.height = size;
  const cCtx = colC.getContext('2d')!;
  const bCtx = bumpC.getContext('2d')!;
  const rCtx = roughC.getContext('2d')!;
  const rand = makeRand(101);

  cCtx.fillStyle = '#d7dde4';
  cCtx.fillRect(0, 0, size, size);
  bCtx.fillStyle = '#909090';
  bCtx.fillRect(0, 0, size, size);
  rCtx.fillStyle = '#6e6e6e';
  rCtx.fillRect(0, 0, size, size);

  const cols = 4;
  const rows = 4;
  const pw = size / cols;
  const ph = size / rows;

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const x = c * pw;
      const y = r * ph;
      const shade = 208 + Math.floor(rand() * 24);
      const warm = Math.floor(rand() * 6);
      cCtx.fillStyle = `rgb(${shade + warm}, ${shade + 2}, ${shade + 4})`;
      cCtx.fillRect(x + 2, y + 2, pw - 4, ph - 4);

      const bVal = 148 + Math.floor(rand() * 24);
      bCtx.fillStyle = `rgb(${bVal},${bVal},${bVal})`;
      bCtx.fillRect(x + 2, y + 2, pw - 4, ph - 4);

      const rVal = 82 + Math.floor(rand() * 42);
      rCtx.fillStyle = `rgb(${rVal},${rVal},${rVal})`;
      rCtx.fillRect(x + 2, y + 2, pw - 4, ph - 4);

      // Subtle thermal weathering / seam darkening
      cCtx.strokeStyle = 'rgba(72, 84, 98, 0.42)';
      cCtx.lineWidth = 2;
      cCtx.strokeRect(x + 1, y + 1, pw - 2, ph - 2);
      bCtx.strokeStyle = '#303030';
      bCtx.lineWidth = 3;
      bCtx.strokeRect(x + 1, y + 1, pw - 2, ph - 2);

      // Fastener rivets around panel edge
      cCtx.fillStyle = 'rgba(92, 104, 118, 0.55)';
      bCtx.fillStyle = '#404040';
      for (let i = 16; i < pw; i += 28) {
        for (const [rx, ry] of [
          [x + i, y + 9],
          [x + i, y + ph - 9],
        ]) {
          cCtx.fillRect(rx - 1, ry - 1, 2.5, 2.5);
          bCtx.fillRect(rx - 1, ry - 1, 2.5, 2.5);
        }
      }
      // Occasional access hatch or subtle stencil line
      if (rand() > 0.72) {
        cCtx.strokeStyle = 'rgba(85, 98, 114, 0.35)';
        cCtx.lineWidth = 1.5;
        cCtx.strokeRect(x + 22, y + 22, pw - 44, ph - 44);
      }
    }
  }
  // Fine brushed micro-grain
  for (let i = 0; i < 600; i++) {
    cCtx.fillStyle = rand() > 0.5 ? 'rgba(255,255,255,0.08)' : 'rgba(60,72,88,0.06)';
    cCtx.fillRect(rand() * size, rand() * size, 6 + rand() * 18, 1);
  }

  return {
    map: finalizeTex(colC, aniso, true, 2, 2),
    bumpMap: finalizeTex(bumpC, aniso, false, 2, 2),
    roughnessMap: finalizeTex(roughC, aniso, false, 2, 2),
  };
}

/** Staggered black-charcoal ceramic reentry TPS heat-shield tiles */
function buildTpsTilesTextures(aniso: number) {
  const size = 512;
  const colC = document.createElement('canvas');
  const bumpC = document.createElement('canvas');
  colC.width = bumpC.width = size;
  colC.height = bumpC.height = size;
  const cCtx = colC.getContext('2d')!;
  const bCtx = bumpC.getContext('2d')!;
  const rand = makeRand(202);

  cCtx.fillStyle = '#12151a';
  cCtx.fillRect(0, 0, size, size);
  bCtx.fillStyle = '#202020';
  bCtx.fillRect(0, 0, size, size);

  const tileH = 24;
  const tileW = 42;
  for (let row = 0; row * tileH < size + tileH; row++) {
    const y = row * tileH;
    const offset = (row % 2) * (tileW * 0.5);
    for (let col = -1; col * tileW < size + tileW; col++) {
      const x = col * tileW + offset;
      const v = 24 + Math.floor(rand() * 20);
      const warm = Math.floor(rand() * 6);
      cCtx.fillStyle = `rgb(${v + warm}, ${v + 2}, ${v + 4})`;
      cCtx.fillRect(x + 1.5, y + 1.5, tileW - 3, tileH - 3);

      const bv = 155 + Math.floor(rand() * 35);
      bCtx.fillStyle = `rgb(${bv},${bv},${bv})`;
      bCtx.fillRect(x + 2, y + 2, tileW - 4, tileH - 4);
    }
  }
  return {
    map: finalizeTex(colC, aniso, true, 2, 2),
    bumpMap: finalizeTex(bumpC, aniso, false, 2, 2),
  };
}

/** Crinkled gold Kapton Multi-Layer Insulation (MLI) foil */
function buildGoldMliTextures(aniso: number) {
  const size = 256;
  const colC = document.createElement('canvas');
  const bumpC = document.createElement('canvas');
  colC.width = bumpC.width = size;
  colC.height = bumpC.height = size;
  const cCtx = colC.getContext('2d')!;
  const bCtx = bumpC.getContext('2d')!;
  const rand = makeRand(303);

  cCtx.fillStyle = '#c89124';
  cCtx.fillRect(0, 0, size, size);
  bCtx.fillStyle = '#808080';
  bCtx.fillRect(0, 0, size, size);

  // Overlapping polygonal crinkle facets
  for (let i = 0; i < 420; i++) {
    const cx = rand() * size;
    const cy = rand() * size;
    const r = 6 + rand() * 18;
    const sides = 3 + Math.floor(rand() * 3);
    const bright = rand();

    const grad = cCtx.createLinearGradient(cx - r, cy - r, cx + r, cy + r);
    const c1 = bright > 0.5 ? '#f2c14e' : '#9c6c13';
    const c2 = bright > 0.5 ? '#ad7716' : '#e4af38';
    grad.addColorStop(0, c1);
    grad.addColorStop(1, c2);
    cCtx.fillStyle = grad;

    const bv = Math.floor(60 + bright * 175);
    bCtx.fillStyle = `rgba(${bv},${bv},${bv},0.65)`;

    cCtx.beginPath();
    bCtx.beginPath();
    for (let s = 0; s < sides; s++) {
      const a = (s / sides) * Math.PI * 2 + rand() * 0.8;
      const rr = r * (0.65 + rand() * 0.45);
      const px = cx + Math.cos(a) * rr;
      const py = cy + Math.sin(a) * rr;
      if (s === 0) {
        cCtx.moveTo(px, py);
        bCtx.moveTo(px, py);
      } else {
        cCtx.lineTo(px, py);
        bCtx.lineTo(px, py);
      }
    }
    cCtx.closePath();
    cCtx.fill();
    bCtx.closePath();
    bCtx.fill();
  }

  return {
    map: finalizeTex(colC, aniso, true, 2, 1),
    bumpMap: finalizeTex(bumpC, aniso, false, 2, 1),
  };
}

/** Brushed aerospace titanium / dark alloy metal */
function buildBrushedMetalTextures(baseHex: string, seed: number, aniso: number, darkSeams: boolean) {
  const size = 512;
  const colC = document.createElement('canvas');
  const bumpC = document.createElement('canvas');
  colC.width = bumpC.width = size;
  colC.height = bumpC.height = size;
  const cCtx = colC.getContext('2d')!;
  const bCtx = bumpC.getContext('2d')!;
  const rand = makeRand(seed);

  cCtx.fillStyle = baseHex;
  cCtx.fillRect(0, 0, size, size);
  bCtx.fillStyle = '#888888';
  bCtx.fillRect(0, 0, size, size);

  // Fine directional brushed grain
  for (let i = 0; i < 1600; i++) {
    const y = rand() * size;
    const len = 30 + rand() * 140;
    const x = rand() * size;
    const light = rand() > 0.5;
    cCtx.fillStyle = light ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.09)';
    cCtx.fillRect(x, y, len, 1.2);
    bCtx.fillStyle = light ? 'rgba(200,200,200,0.18)' : 'rgba(60,60,60,0.18)';
    bCtx.fillRect(x, y, len, 1.2);
  }

  if (darkSeams) {
    cCtx.strokeStyle = 'rgba(15, 20, 28, 0.45)';
    cCtx.lineWidth = 2;
    bCtx.strokeStyle = '#303030';
    bCtx.lineWidth = 3;
    for (let x = 0; x <= size; x += 128) {
      cCtx.beginPath();
      cCtx.moveTo(x, 0);
      cCtx.lineTo(x, size);
      cCtx.stroke();
      bCtx.beginPath();
      bCtx.moveTo(x, 0);
      bCtx.lineTo(x, size);
      bCtx.stroke();
    }
    for (let y = 0; y <= size; y += 128) {
      cCtx.beginPath();
      cCtx.moveTo(0, y);
      cCtx.lineTo(size, y);
      cCtx.stroke();
      bCtx.beginPath();
      bCtx.moveTo(0, y);
      bCtx.lineTo(size, y);
      bCtx.stroke();
    }
  }

  return {
    map: finalizeTex(colC, aniso, true, 2, 1),
    bumpMap: finalizeTex(bumpC, aniso, false, 2, 1),
  };
}

/** Triple-junction GaAs spacecraft solar array matrix */
function buildSolarArrayTextures(aniso: number) {
  const w = 512;
  const h = 1024;
  const colC = document.createElement('canvas');
  const bumpC = document.createElement('canvas');
  colC.width = bumpC.width = w;
  colC.height = bumpC.height = h;
  const cCtx = colC.getContext('2d')!;
  const bCtx = bumpC.getContext('2d')!;
  const rand = makeRand(505);

  // Anodized aluminum perimeter frame
  cCtx.fillStyle = '#6c7a8c';
  cCtx.fillRect(0, 0, w, h);
  bCtx.fillStyle = '#c8c8c8';
  bCtx.fillRect(0, 0, w, h);

  // Deep-indigo backing blanket
  cCtx.fillStyle = '#0b1830';
  cCtx.fillRect(10, 10, w - 20, h - 20);
  bCtx.fillStyle = '#606060';
  bCtx.fillRect(10, 10, w - 20, h - 20);

  const cols = 8;
  const rows = 20;
  const cw = (w - 28) / cols;
  const ch = (h - 28) / rows;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const x = 14 + c * cw;
      const y = 14 + r * ch;
      const tint = rand();
      const blue = 88 + Math.floor(tint * 28);
      const green = 34 + Math.floor(tint * 14);
      const red = 12 + Math.floor(tint * 10);
      cCtx.fillStyle = `rgb(${red},${green},${blue})`;
      cCtx.fillRect(x + 2, y + 2, cw - 4, ch - 4);

      // Silver cell finger grid
      cCtx.strokeStyle = 'rgba(180, 210, 245, 0.25)';
      cCtx.lineWidth = 1;
      cCtx.beginPath();
      cCtx.moveTo(x + cw * 0.5, y + 2);
      cCtx.lineTo(x + cw * 0.5, y + ch - 2);
      cCtx.stroke();

      bCtx.fillStyle = '#a8a8a8';
      bCtx.fillRect(x + 2, y + 2, cw - 4, ch - 4);
    }
    // Copper-gold horizontal inter-cell busbar & hinge strip
    if (r % 5 === 0 && r > 0) {
      cCtx.fillStyle = '#c89b3c';
      cCtx.fillRect(10, 14 + r * ch - 2, w - 20, 4);
    }
  }

  return {
    map: finalizeTex(colC, aniso, true, 1, 1),
    bumpMap: finalizeTex(bumpC, aniso, false, 1, 1),
  };
}

/** Ribbed aerospace heat-rejection radiator panel with metallic manifold headers */
function buildRadiatorTextures(aniso: number) {
  const size = 512;
  const colC = document.createElement('canvas');
  const bumpC = document.createElement('canvas');
  const emC = document.createElement('canvas');
  colC.width = bumpC.width = emC.width = size;
  colC.height = bumpC.height = emC.height = size;
  const cCtx = colC.getContext('2d')!;
  const bCtx = bumpC.getContext('2d')!;
  const eCtx = emC.getContext('2d')!;

  // Dark carbon-ceramic radiator fin base
  cCtx.fillStyle = '#2a2224';
  cCtx.fillRect(0, 0, size, size);
  bCtx.fillStyle = '#404040';
  bCtx.fillRect(0, 0, size, size);
  eCtx.fillStyle = '#000000';
  eCtx.fillRect(0, 0, size, size);

  // Fine high-emissivity coolant tubes running vertically
  for (let x = 16; x < size - 16; x += 24) {
    cCtx.fillStyle = '#5c2d28';
    cCtx.fillRect(x, 20, 11, size - 40);
    cCtx.fillStyle = '#8b4238';
    cCtx.fillRect(x + 3, 20, 4, size - 40);

    bCtx.fillStyle = '#d0d0d0';
    bCtx.fillRect(x, 20, 11, size - 40);

    // Subtle deep-red infrared thermal glow inside coolant channels
    eCtx.fillStyle = '#38100a';
    eCtx.fillRect(x + 2, 24, 7, size - 48);
  }

  // Brushed titanium header manifolds at top, middle, and bottom
  for (const my of [0, size * 0.5 - 10, size - 22]) {
    cCtx.fillStyle = '#7e8894';
    cCtx.fillRect(0, my, size, 22);
    bCtx.fillStyle = '#f0f0f0';
    bCtx.fillRect(0, my, size, 22);
    cCtx.strokeStyle = '#333b46';
    cCtx.lineWidth = 2;
    cCtx.strokeRect(1, my + 1, size - 2, 20);
  }

  return {
    map: finalizeTex(colC, aniso, true, 1, 1),
    bumpMap: finalizeTex(bumpC, aniso, false, 1, 1),
    emissiveMap: finalizeTex(emC, aniso, true, 1, 1),
  };
}

/** Machined linear-motor electromagnetic stator rail laminations */
function buildRailTextures(accentHex: string, aniso: number) {
  const w = 512;
  const h = 128;
  const colC = document.createElement('canvas');
  const emC = document.createElement('canvas');
  colC.width = emC.width = w;
  colC.height = emC.height = h;
  const cCtx = colC.getContext('2d')!;
  const eCtx = emC.getContext('2d')!;

  cCtx.fillStyle = '#333b46';
  cCtx.fillRect(0, 0, w, h);
  eCtx.fillStyle = '#000000';
  eCtx.fillRect(0, 0, w, h);

  // Stacked electromagnetic stator laminations along track length
  for (let x = 0; x < w; x += 16) {
    cCtx.fillStyle = x % 32 === 0 ? '#505b6a' : '#262d36';
    cCtx.fillRect(x, 8, 12, h - 16);
    // Copper coil slot peeks
    cCtx.fillStyle = '#8b5a2b';
    cCtx.fillRect(x + 2, 22, 8, 18);
    cCtx.fillRect(x + 2, h - 40, 8, 18);
  }

  // Restrained recessed induction status guide strip along center
  cCtx.fillStyle = accentHex;
  cCtx.fillRect(0, h * 0.5 - 8, w, 16);
  eCtx.fillStyle = accentHex;
  eCtx.fillRect(0, h * 0.5 - 6, w, 12);

  return {
    map: finalizeTex(colC, aniso, true, 12, 1),
    emissiveMap: finalizeTex(emC, aniso, true, 12, 1),
  };
}

/** Segmented dark reflective spacecraft/station cabin viewport windows */
function buildWindowTextures(aniso: number) {
  const w = 512;
  const h = 64;
  const colC = document.createElement('canvas');
  const emC = document.createElement('canvas');
  colC.width = emC.width = w;
  colC.height = emC.height = h;
  const cCtx = colC.getContext('2d')!;
  const eCtx = emC.getContext('2d')!;

  cCtx.fillStyle = '#2c3540';
  cCtx.fillRect(0, 0, w, h);
  eCtx.fillStyle = '#000000';
  eCtx.fillRect(0, 0, w, h);

  for (let x = 10; x < w; x += 32) {
    cCtx.fillStyle = '#0d1e2e';
    cCtx.fillRect(x, 12, 20, h - 24);
    eCtx.fillStyle = x % 96 === 10 ? '#ffd79a' : '#8fd3ff';
    eCtx.fillRect(x + 2, 15, 16, h - 30);
  }

  return {
    map: finalizeTex(colC, aniso, true, 3, 1),
    emissiveMap: finalizeTex(emC, aniso, true, 3, 1),
  };
}

/** Weathered marine steel anti-skid offshore deck */
function buildOffshoreDeckTextures(aniso: number) {
  const size = 512;
  const colC = document.createElement('canvas');
  const bumpC = document.createElement('canvas');
  colC.width = bumpC.width = size;
  colC.height = bumpC.height = size;
  const cCtx = colC.getContext('2d')!;
  const bCtx = bumpC.getContext('2d')!;
  const rand = makeRand(707);

  cCtx.fillStyle = '#535d66';
  cCtx.fillRect(0, 0, size, size);
  bCtx.fillStyle = '#808080';
  bCtx.fillRect(0, 0, size, size);

  for (let y = 0; y < size; y += 64) {
    for (let x = 0; x < size; x += 64) {
      const s = 76 + Math.floor(rand() * 20);
      cCtx.fillStyle = `rgb(${s}, ${s + 6}, ${s + 11})`;
      cCtx.fillRect(x + 1, y + 1, 62, 62);
      cCtx.strokeStyle = 'rgba(28, 34, 40, 0.5)';
      cCtx.strokeRect(x + 0.5, y + 0.5, 63, 63);
      bCtx.strokeStyle = '#383838';
      bCtx.strokeRect(x + 0.5, y + 0.5, 63, 63);
    }
  }
  // Subtle deck wear / salt grime specks
  for (let i = 0; i < 1200; i++) {
    cCtx.fillStyle = rand() > 0.45 ? 'rgba(30,36,42,0.16)' : 'rgba(180,192,204,0.12)';
    cCtx.fillRect(rand() * size, rand() * size, 3 + rand() * 8, 3 + rand() * 8);
  }
  // Marked walkway lane
  cCtx.strokeStyle = 'rgba(234, 179, 8, 0.65)';
  cCtx.lineWidth = 4;
  cCtx.setLineDash([16, 10]);
  cCtx.beginPath();
  cCtx.moveTo(0, 256);
  cCtx.lineTo(512, 256);
  cCtx.stroke();

  return {
    map: finalizeTex(colC, aniso, true, 3, 3),
    bumpMap: finalizeTex(bumpC, aniso, false, 3, 3),
  };
}

/** Realistic weathered 22 m Ø offshore helideck */
function buildHelipadTexture(aniso: number): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 512;
  const ctx = c.getContext('2d')!;
  const rand = makeRand(808);

  // Dark slate marine anti-skid tarmac
  ctx.fillStyle = '#263332';
  ctx.fillRect(0, 0, 512, 512);
  for (let i = 0; i < 1800; i++) {
    ctx.fillStyle = rand() > 0.5 ? 'rgba(255,255,255,0.04)' : 'rgba(0,0,0,0.1)';
    ctx.fillRect(rand() * 512, rand() * 512, 3, 3);
  }

  // Outer white safety perimeter ring
  ctx.strokeStyle = '#cbd5e1';
  ctx.lineWidth = 10;
  ctx.beginPath();
  ctx.arc(256, 256, 236, 0, Math.PI * 2);
  ctx.stroke();

  // Yellow aiming circle (touchdown marking)
  ctx.strokeStyle = '#eab308';
  ctx.lineWidth = 18;
  ctx.beginPath();
  ctx.arc(256, 256, 168, 0, Math.PI * 2);
  ctx.stroke();

  // Crisp white "H"
  ctx.fillStyle = '#e8eef5';
  ctx.font = 'bold 200px Inter, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('H', 256, 266);

  // Subtle rubber tire scuffing near center
  ctx.strokeStyle = 'rgba(18, 22, 24, 0.28)';
  ctx.lineWidth = 12;
  ctx.beginPath();
  ctx.arc(256, 256, 92, 0.3, 2.4);
  ctx.stroke();

  return finalizeTex(c, aniso, true, 1, 1);
}

/** Braided multi-strand carbon-Zylon / steel tether cable */
function buildCableTextures(aniso: number) {
  const size = 256;
  const colC = document.createElement('canvas');
  const bumpC = document.createElement('canvas');
  colC.width = bumpC.width = size;
  colC.height = bumpC.height = size;
  const cCtx = colC.getContext('2d')!;
  const bCtx = bumpC.getContext('2d')!;

  cCtx.fillStyle = '#707b8a';
  cCtx.fillRect(0, 0, size, size);
  bCtx.fillStyle = '#505050';
  bCtx.fillRect(0, 0, size, size);

  cCtx.lineWidth = 10;
  bCtx.lineWidth = 10;
  for (let i = -size; i < size * 2; i += 24) {
    cCtx.strokeStyle = '#9aa6b6';
    cCtx.beginPath();
    cCtx.moveTo(i, 0);
    cCtx.lineTo(i + size, size);
    cCtx.stroke();

    bCtx.strokeStyle = '#e0e0e0';
    bCtx.beginPath();
    bCtx.moveTo(i, 0);
    bCtx.lineTo(i + size, size);
    bCtx.stroke();
  }

  return {
    map: finalizeTex(colC, aniso, true, 1, 80),
    bumpMap: finalizeTex(bumpC, aniso, false, 1, 80),
  };
}

/** Heat-blued ribbed inconel rocket nozzle alloy */
function buildNozzleTextures(aniso: number) {
  const size = 256;
  const colC = document.createElement('canvas');
  const bumpC = document.createElement('canvas');
  colC.width = bumpC.width = size;
  colC.height = bumpC.height = size;
  const cCtx = colC.getContext('2d')!;
  const bCtx = bumpC.getContext('2d')!;

  const grad = cCtx.createLinearGradient(0, 0, 0, size);
  grad.addColorStop(0, '#4d535c');
  grad.addColorStop(0.5, '#3b4252');
  grad.addColorStop(0.82, '#5c4b3c');
  grad.addColorStop(1, '#262930');
  cCtx.fillStyle = grad;
  cCtx.fillRect(0, 0, size, size);

  bCtx.fillStyle = '#707070';
  bCtx.fillRect(0, 0, size, size);
  for (let y = 0; y < size; y += 12) {
    cCtx.fillStyle = 'rgba(20, 24, 30, 0.35)';
    cCtx.fillRect(0, y, size, 3);
    bCtx.fillStyle = '#d8d8d8';
    bCtx.fillRect(0, y + 3, size, 6);
  }
  return {
    map: finalizeTex(colC, aniso, true, 1, 1),
    bumpMap: finalizeTex(bumpC, aniso, false, 1, 1),
  };
}

export class AerospaceMaterials {
  public readonly hullWhite: THREE.MeshStandardMaterial;
  public readonly tpsTiles: THREE.MeshStandardMaterial;
  public readonly titanium: THREE.MeshStandardMaterial;
  public readonly darkAlloy: THREE.MeshStandardMaterial;
  public readonly goldMli: THREE.MeshStandardMaterial;
  public readonly solarArray: THREE.MeshStandardMaterial;
  public readonly radiator: THREE.MeshStandardMaterial;
  public readonly transitTube: THREE.MeshStandardMaterial;
  public readonly launchRail: THREE.MeshStandardMaterial;
  public readonly landingRail: THREE.MeshStandardMaterial;
  public readonly coilCryo: THREE.MeshStandardMaterial;
  public readonly cabinWindows: THREE.MeshStandardMaterial;
  public readonly nozzleMetal: THREE.MeshStandardMaterial;
  public readonly offshoreDeck: THREE.MeshStandardMaterial;
  public readonly helipad: THREE.MeshStandardMaterial;
  public readonly cableSteel: THREE.MeshStandardMaterial;
  public readonly hazardYellow: THREE.MeshStandardMaterial;

  constructor(maxAnisotropy: number) {
    const aniso = Math.max(1, maxAnisotropy);

    const hull = buildHullWhiteTextures(aniso);
    this.hullWhite = new THREE.MeshStandardMaterial({
      map: hull.map,
      bumpMap: hull.bumpMap,
      bumpScale: 0.04,
      roughnessMap: hull.roughnessMap,
      metalness: 0.22,
      roughness: 0.55,
    });

    const tps = buildTpsTilesTextures(aniso);
    this.tpsTiles = new THREE.MeshStandardMaterial({
      map: tps.map,
      bumpMap: tps.bumpMap,
      bumpScale: 0.05,
      metalness: 0.14,
      roughness: 0.78,
    });

    const ti = buildBrushedMetalTextures('#98a4b3', 404, aniso, true);
    this.titanium = new THREE.MeshStandardMaterial({
      map: ti.map,
      bumpMap: ti.bumpMap,
      bumpScale: 0.03,
      metalness: 0.82,
      roughness: 0.34,
    });

    const dark = buildBrushedMetalTextures('#384454', 411, aniso, true);
    this.darkAlloy = new THREE.MeshStandardMaterial({
      map: dark.map,
      bumpMap: dark.bumpMap,
      bumpScale: 0.035,
      metalness: 0.78,
      roughness: 0.38,
      side: THREE.DoubleSide,
    });

    const mli = buildGoldMliTextures(aniso);
    this.goldMli = new THREE.MeshStandardMaterial({
      map: mli.map,
      bumpMap: mli.bumpMap,
      bumpScale: 0.09,
      metalness: 0.92,
      roughness: 0.24,
    });

    const solar = buildSolarArrayTextures(aniso);
    this.solarArray = new THREE.MeshStandardMaterial({
      map: solar.map,
      bumpMap: solar.bumpMap,
      bumpScale: 0.025,
      metalness: 0.62,
      roughness: 0.2,
      emissive: 0x040d1d,
      emissiveIntensity: 0.25,
      side: THREE.DoubleSide,
    });

    const rad = buildRadiatorTextures(aniso);
    this.radiator = new THREE.MeshStandardMaterial({
      map: rad.map,
      bumpMap: rad.bumpMap,
      bumpScale: 0.06,
      emissive: 0xffffff,
      emissiveMap: rad.emissiveMap,
      emissiveIntensity: 0.65,
      metalness: 0.42,
      roughness: 0.52,
      side: THREE.DoubleSide,
    });

    const tube = buildBrushedMetalTextures('#c4ced9', 422, aniso, true);
    this.transitTube = new THREE.MeshStandardMaterial({
      map: tube.map,
      bumpMap: tube.bumpMap,
      bumpScale: 0.03,
      metalness: 0.58,
      roughness: 0.32,
    });

    const lRail = buildRailTextures('#38bdf8', aniso);
    this.launchRail = new THREE.MeshStandardMaterial({
      map: lRail.map,
      emissive: 0x38bdf8,
      emissiveMap: lRail.emissiveMap,
      emissiveIntensity: 0.62,
      metalness: 0.72,
      roughness: 0.32,
    });

    const rRail = buildRailTextures('#f59e0b', aniso);
    this.landingRail = new THREE.MeshStandardMaterial({
      map: rRail.map,
      emissive: 0xf59e0b,
      emissiveMap: rRail.emissiveMap,
      emissiveIntensity: 0.58,
      metalness: 0.72,
      roughness: 0.32,
    });

    this.coilCryo = new THREE.MeshStandardMaterial({
      color: 0xb87333, // Copper-niobium superconducting coil jacket
      emissive: 0x1aa4d9,
      emissiveIntensity: 0.48,
      metalness: 0.85,
      roughness: 0.28,
    });

    const win = buildWindowTextures(aniso);
    this.cabinWindows = new THREE.MeshStandardMaterial({
      map: win.map,
      emissive: 0xffffff,
      emissiveMap: win.emissiveMap,
      emissiveIntensity: 0.75,
      metalness: 0.85,
      roughness: 0.12,
    });

    const noz = buildNozzleTextures(aniso);
    this.nozzleMetal = new THREE.MeshStandardMaterial({
      map: noz.map,
      bumpMap: noz.bumpMap,
      bumpScale: 0.04,
      metalness: 0.88,
      roughness: 0.36,
      side: THREE.DoubleSide,
    });

    const deck = buildOffshoreDeckTextures(aniso);
    this.offshoreDeck = new THREE.MeshStandardMaterial({
      map: deck.map,
      bumpMap: deck.bumpMap,
      bumpScale: 0.05,
      metalness: 0.42,
      roughness: 0.68,
    });

    this.helipad = new THREE.MeshStandardMaterial({
      map: buildHelipadTexture(aniso),
      metalness: 0.15,
      roughness: 0.76,
    });

    const cab = buildCableTextures(aniso);
    this.cableSteel = new THREE.MeshStandardMaterial({
      map: cab.map,
      bumpMap: cab.bumpMap,
      bumpScale: 0.04,
      metalness: 0.7,
      roughness: 0.42,
    });

    this.hazardYellow = new THREE.MeshStandardMaterial({
      color: 0xd49b1a,
      metalness: 0.42,
      roughness: 0.48,
    });
  }
}
