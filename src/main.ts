import * as THREE from 'three';
import './style.css';
import {
  computeEarthShadowIllumination,
  computeGMST,
  computeMoonECEF,
  computeSunECEF,
} from './physics/astronomy';
import {
  DEG2RAD,
  R_EARTH,
} from './physics/constants';
import {
  computeRingVisibility,
  ecefDirToLocalAzEl,
  getLocalSolarHours,
  raycastEarthSphere,
  setLocalSolarHours,
} from './physics/groundObserver';
import { ScenarioManager } from './physics/scenarios';
import { StationDef, StationRegistry } from './physics/stations';
import {
  FloatingCameraController,
  createGlobalOverviewAtLon,
  createOffshorePlatformPreset,
  createRotorCloseUpPreset,
  createStationHubPreset,
} from './scene/cameraController';
import { EarthSystem, QualityTier } from './scene/earth';
import { GroundSkySystem, VisibilityBeltOverlay } from './scene/groundSky';
import { MeasureTool3D } from './scene/measureTool';
import { OrbitalRingSystem } from './scene/orbitalRing';
import { AerospaceMaterials, createOrbitalEnvironmentMap } from './scene/pbrMaterials';
import { SkySystem } from './scene/sky';
import { StationManager3D } from './scene/stationBuilder';
import { VehiclesSystem } from './scene/vehicles';
import { HudUI } from './ui/hud';
import { ElementInspector, InspectMeta, getInspectLabel } from './ui/inspector';
import { ScreenMarkers } from './ui/markers';
import { MeasureUI } from './ui/measure';

function bootstrap(): void {
  const canvas = document.getElementById('scene-canvas') as HTMLCanvasElement;
  const markerLayer = document.getElementById('marker-layer') as HTMLElement;
  const hudRoot = document.getElementById('hud-root') as HTMLElement;
  const loadingOverlay = document.getElementById('loading-overlay') as HTMLElement;

  // 1. WebGLRenderer with logarithmicDepthBuffer for true-scale 1:1 precision (meters to thousands of km)
  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: true,
    logarithmicDepthBuffer: true,
    powerPreference: 'high-performance',
  });

  // Load saved graphics quality tier (default strictly to 'low' = Standard 2K for smooth performance on all devices)
  const readSavedQuality = (): QualityTier => {
    try {
      const saved = window.localStorage.getItem('orbitalring_quality');
      if (saved === 'low' || saved === 'high' || saved === 'ultra') return saved;
    } catch {
      // Ignore storage access errors in private browsing
    }
    return 'low';
  };
  const initialQuality: QualityTier = readSavedQuality();
  const tierPixelCap = (tier: QualityTier) => (tier === 'low' ? 1.5 : tier === 'high' ? 1.75 : 2);

  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, tierPixelCap(initialQuality)));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.08;
  renderer.outputColorSpace = THREE.SRGBColorSpace;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x010308);
  // Procedural Space + Cerulean Earthshine IBL cubemap for realistic metallic, Kapton MLI & glass reflections
  scene.environment = createOrbitalEnvironmentMap(renderer);
  scene.environmentIntensity = 0.85;

  // Camera near=0.5 m, far=220,000 km — safely encompasses skybox at 150,000 km with logarithmic depth buffer!
  const camera = new THREE.PerspectiveCamera(
    50,
    window.innerWidth / window.innerHeight,
    0.5,
    220_000_000,
  );

  // 2. Lighting (directional Sun modulated by Earth umbra/penumbra + subtle Earthshine bounce)
  const sunLight = new THREE.DirectionalLight(0xfff8eb, 3.1);
  sunLight.position.set(1000, 0, 0);
  scene.add(sunLight);

  const earthshineLight = new THREE.HemisphereLight(0x4b85c2, 0x24476e, 0.85);
  scene.add(earthshineLight);

  const ambientFill = new THREE.AmbientLight(0x2d4363, 0.68);
  scene.add(ambientFill);

  // 3. Domain Registries & Physics Managers
  const registry = new StationRegistry();
  const scenarios = new ScenarioManager();

  // 4. 3D Scene Subsystems (all floating-origin relative to cameraWorldPos)
  const maxAniso = renderer.capabilities.getMaxAnisotropy();
  const maxTextureSize = renderer.capabilities.maxTextureSize;
  let hudRef: HudUI | null = null;
  const aeroMats = new AerospaceMaterials(maxAniso);
  const skySystem = new SkySystem();
  const earthSystem = new EarthSystem(maxAniso, maxTextureSize, initialQuality, (loading, tier) => {
    hudRef?.setQualityLoading(loading, tier);
  });
  const ringSystem = new OrbitalRingSystem(aeroMats);
  const stationSystem = new StationManager3D(registry, aeroMats);
  const vehiclesSystem = new VehiclesSystem(aeroMats);
  const beltOverlay = new VisibilityBeltOverlay();
  const groundSky = new GroundSkySystem();
  const measureTool = new MeasureTool3D();

  scene.add(skySystem.group);
  scene.add(earthSystem.group);
  scene.add(ringSystem.group);
  scene.add(stationSystem.group);
  scene.add(vehiclesSystem.group);
  scene.add(beltOverlay.group);
  scene.add(groundSky.group);
  scene.add(measureTool.group);

  // 5. Default Camera View: Guayaquil Ring Station (80°W, 150 km) looking down tether toward Ecuador
  const defaultStation = registry.getById('guayaquil')!;
  const cameraCtrl = new FloatingCameraController(
    camera,
    canvas,
    createStationHubPreset(defaultStation.lonRad),
  );

  // 6. Time Simulation State (defaults to live current UTC Date & Time)
  let simUtcMs = Date.now();
  let useLiveClock = true;
  let timeWarp = 1;
  let isPaused = false;
  let focusStation: StationDef = defaultStation;

  // Ground Sky View State (default Quito, Ecuador)
  let obsLatDeg = -0.18;
  let obsLonDeg = -78.47;
  let pickMode = false;
  let measureMode = false;
  let groundSkyActive = false;
  let skyCompassVisible = true;
  let lastSunDirECEF = new THREE.Vector3(1, 0, 0);
  let lastMoonDirECEF = new THREE.Vector3(-1, 0, 0);
  beltOverlay.setSelectedLocation(obsLatDeg, obsLonDeg);
  groundSky.setObserver(obsLatDeg, obsLonDeg);

  const exitGroundSky = () => {
    if (!groundSkyActive) return;
    groundSkyActive = false;
    groundSky.setVisible(false);
    earthSystem.group.visible = true;
    skySystem.group.visible = true;
    ringSystem.group.visible = true;
    cameraCtrl.exitGroundSkyView();
    hud.setGroundSkyModeUI(false);
  };

  // Shared pointer click/hover handler for Globe Picking, Measure Tool, and Click-to-Inspect
  // NOTE: ElementInspector & MeasureUI are created AFTER HudUI below so HudUI's innerHTML doesn't wipe them out!
  let inspector: ElementInspector | null = null;
  let measureUI: MeasureUI | null = null;
  const raycaster = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  let clickDownX = 0;
  let clickDownY = 0;

  const collectVisibleMeshes = (rootObj: THREE.Object3D): THREE.Object3D[] => {
    const list: THREE.Object3D[] = [];
    const visit = (node: THREE.Object3D) => {
      if (!node.visible) return;
      if (node instanceof THREE.Mesh) {
        if (node.name !== 'earth_clouds' && node.name !== 'earth_atmosphere') {
          list.push(node);
        }
        return;
      }
      for (const child of node.children) visit(child);
    };
    visit(rootObj);
    return list;
  };

  const raycastVisibleScene = (
    clientX: number,
    clientY: number,
  ): { worldPointECEF: THREE.Vector3; inspectMeta: InspectMeta | null } | null => {
    const rect = canvas.getBoundingClientRect();
    ndc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    ndc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(ndc, camera);

    const targets: THREE.Object3D[] = [
      vehiclesSystem.group,
      stationSystem.group,
      ringSystem.group,
      earthSystem.group,
    ];
    for (const rootObj of targets) {
      const meshes = collectVisibleMeshes(rootObj);
      if (meshes.length === 0) continue;
      const hits = raycaster.intersectObjects(meshes, false);
      if (hits.length === 0) continue;
      const h = hits[0];
      // Convert hit.point (floating-origin relative to camera) back to authoritative float64 ECEF meters
      const worldPointECEF = cameraCtrl.cameraWorldPos.clone().add(h.point);
      let inspectMeta: InspectMeta | null = null;
      let inspectNode: THREE.Object3D | null = h.object;
      while (inspectNode) {
        if (inspectNode.userData?.inspectId) {
          inspectMeta = inspectNode.userData as InspectMeta;
          break;
        }
        inspectNode = inspectNode.parent;
      }
      return { worldPointECEF, inspectMeta };
    }
    return null;
  };

  const activeCanvasPointers = new Set<number>();
  let multiTouchInSequence = false;

  canvas.addEventListener('pointerdown', (e) => {
    activeCanvasPointers.add(e.pointerId);
    if (activeCanvasPointers.size > 1) {
      multiTouchInSequence = true;
    } else {
      multiTouchInSequence = false;
    }
    if (e.button !== 0 && e.pointerType !== 'touch') return;
    clickDownX = e.clientX;
    clickDownY = e.clientY;
  });

  canvas.addEventListener('pointercancel', (e) => {
    activeCanvasPointers.delete(e.pointerId);
    if (activeCanvasPointers.size === 0) multiTouchInSequence = false;
  });

  canvas.addEventListener('pointermove', (e) => {
    if (!measureMode || groundSkyActive || !measureTool.hasAnyPoint() || measureTool.hasCompleteMeasurement()) {
      return;
    }
    const hit = raycastVisibleScene(e.clientX, e.clientY);
    if (hit) {
      measureTool.setHover(hit.worldPointECEF, getInspectLabel(hit.inspectMeta));
    } else {
      measureTool.setHover(null);
    }
  });

  canvas.addEventListener('pointerup', (e) => {
    const wasMultiTouch = multiTouchInSequence;
    activeCanvasPointers.delete(e.pointerId);
    if (activeCanvasPointers.size === 0) multiTouchInSequence = false;

    if (wasMultiTouch) return;
    if (e.button !== 0 && e.pointerType !== 'touch') return;
    if (groundSkyActive) return;
    const slopPx = e.pointerType === 'touch' ? 10 : 5;
    if (Math.hypot(e.clientX - clickDownX, e.clientY - clickDownY) > slopPx) return;

    if (pickMode) {
      const rect = canvas.getBoundingClientRect();
      ndc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      ndc.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(ndc, camera);
      const hit = raycastEarthSphere(cameraCtrl.cameraWorldPos, raycaster.ray.direction);
      if (!hit) return;

      obsLatDeg = hit.latDeg;
      obsLonDeg = hit.lonDeg;
      beltOverlay.setSelectedLocation(obsLatDeg, obsLonDeg);
      groundSky.setObserver(obsLatDeg, obsLonDeg);
      hud.setSkyLocationUI(obsLatDeg, obsLonDeg);
      return;
    }

    const hit = raycastVisibleScene(e.clientX, e.clientY);

    if (measureMode) {
      if (hit) {
        measureTool.placePoint(hit.worldPointECEF, getInspectLabel(hit.inspectMeta));
      }
      return;
    }

    if (hit && hit.inspectMeta) {
      inspector?.show(hit.inspectMeta, e.clientX, e.clientY);
    } else {
      inspector?.hide();
    }
  });

  // 7. Markers & HUD
  const markers = new ScreenMarkers(markerLayer, registry, (kind, st) => {
    if (kind === 'hub' && st) {
      exitGroundSky();
      focusStation = st;
      cameraCtrl.flyTo(createStationHubPreset(st.lonRad));
      hud.setFollowState(false);
    } else if (kind === 'vehicle') {
      exitGroundSky();
      cameraCtrl.setFollowEnabled(true);
      hud.setFollowState(true);
    } else if (kind === 'sled') {
      exitGroundSky();
      const next = scenarios.getCatchFollowTarget() === 'sled' ? 'spacecraft' : 'sled';
      scenarios.setCatchFollowTarget(next);
      hud.setCatchFollowTargetUI(next);
      cameraCtrl.setFollowEnabled(true);
      cameraCtrl.setChaseDistance(next === 'sled' ? 145 : 195, -2.25, 0.24);
      hud.setFollowState(true);
    }
  });

  const hud = new HudUI(hudRoot, registry, {
    onTimeWarpChange(warp) {
      timeWarp = warp;
    },
    onPauseToggle() {
      isPaused = !isPaused;
    },
    onSetCustomUTC(utcMs) {
      useLiveClock = false;
      simUtcMs = utcMs;
    },
    onReturnLiveUTC() {
      useLiveClock = true;
      simUtcMs = Date.now();
    },
    onStartClimber(stationId) {
      exitGroundSky();
      const st = registry.getById(stationId) ?? defaultStation;
      if (!st.active) registry.setActive(st.id, true);
      focusStation = st;
      scenarios.startClimber(st);
      cameraCtrl.setFollowEnabled(true);
      cameraCtrl.setChaseDistance(72, -0.95, 0.25);
      hud.setFollowState(true);
    },
    onStartTransit(fromId, toId, cruiseSpeedKMS) {
      exitGroundSky();
      const from = registry.getById(fromId) ?? defaultStation;
      const to = registry.getById(toId) ?? registry.getById('gabon') ?? defaultStation;
      if (!from.active) registry.setActive(from.id, true);
      if (!to.active) registry.setActive(to.id, true);
      focusStation = from;
      scenarios.startTransit(from, to, cruiseSpeedKMS * 1000);
      cameraCtrl.setFollowEnabled(true);
      cameraCtrl.setChaseDistance(95, -1.35, 0.3);
      hud.setFollowState(true);
    },
    onStartLaunch(stationId, mode) {
      exitGroundSky();
      const st = registry.getById(stationId) ?? defaultStation;
      if (!st.active) registry.setActive(st.id, true);
      focusStation = st;
      scenarios.startLaunch(st, mode);
      cameraCtrl.setFollowEnabled(true);
      cameraCtrl.setChaseDistance(110, -2.35, 0.32);
      hud.setFollowState(true);
    },
    onStartCatch(stationId) {
      exitGroundSky();
      const st = registry.getById(stationId) ?? defaultStation;
      if (!st.active) registry.setActive(st.id, true);
      focusStation = st;
      scenarios.startCatchLanding(st);
      hud.setCatchFollowTargetUI('spacecraft');
      cameraCtrl.setFollowEnabled(true);
      cameraCtrl.setChaseDistance(195, -2.25, 0.24);
      hud.setFollowState(true);
    },
    onStopScenario() {
      scenarios.stop();
      cameraCtrl.setFollowEnabled(false);
      hud.setFollowState(false);
    },
    onToggleFollow(enabled) {
      exitGroundSky();
      cameraCtrl.setFollowEnabled(enabled);
    },
    onCatchFollowTargetChange(target) {
      exitGroundSky();
      scenarios.setCatchFollowTarget(target);
      cameraCtrl.setFollowEnabled(true);
      cameraCtrl.setChaseDistance(target === 'sled' ? 145 : 195, -2.25, 0.24);
      hud.setFollowState(true);
    },
    onFlyToStationHub(st) {
      exitGroundSky();
      focusStation = st;
      cameraCtrl.flyTo(createStationHubPreset(st.lonRad));
      hud.setFollowState(false);
    },
    onFlyToPlatform(st) {
      exitGroundSky();
      focusStation = st;
      cameraCtrl.flyTo(createOffshorePlatformPreset(st.lonRad));
      hud.setFollowState(false);
    },
    onFlyToRotorCloseUp(st) {
      exitGroundSky();
      focusStation = st;
      cameraCtrl.flyTo(createRotorCloseUpPreset(st.lonRad));
      hud.setFollowState(false);
    },
    onFlyToGlobalOverview() {
      exitGroundSky();
      cameraCtrl.flyTo(createGlobalOverviewAtLon(focusStation.lonRad), 1.35);
      hud.setFollowState(false);
    },
    onResetNorth() {
      cameraCtrl.resetNorth();
    },
    onResetTilt() {
      cameraCtrl.resetTilt();
    },
    onResetView() {
      cameraCtrl.resetView();
    },
    onToggleMarkers(visible) {
      markers.setVisible(visible);
    },
    onToggleGuideLines(visible) {
      ringSystem.setGuideVisible(visible);
      stationSystem.setGuideVisible(visible);
    },
    onToggleMeasure(enabled) {
      measureMode = enabled;
      if (enabled) {
        exitGroundSky();
        pickMode = false;
        hud.setPickModeUI(false);
        beltOverlay.setVisible(false);
        inspector?.hide();
      }
      canvas.classList.toggle('pick-cursor', measureMode || pickMode);
    },
    onQualityChange(tier) {
      applyQualityTier(tier, true);
    },
    onTogglePickMode(enabled) {
      pickMode = enabled;
      if (enabled) {
        measureMode = false;
        hud.setMeasureUI(false);
      }
      canvas.classList.toggle('pick-cursor', pickMode || measureMode);
      beltOverlay.setVisible(enabled && !groundSkyActive);
      beltOverlay.setSelectedLocation(obsLatDeg, obsLonDeg);
      if (enabled && !groundSkyActive && cameraCtrl.cameraWorldPos.length() - R_EARTH < 4_000_000) {
        cameraCtrl.flyTo(createGlobalOverviewAtLon(obsLonDeg * DEG2RAD), 1.15);
      }
    },
    onGroundLocationChange(latDeg, lonDeg) {
      obsLatDeg = latDeg;
      obsLonDeg = lonDeg;
      beltOverlay.setSelectedLocation(obsLatDeg, obsLonDeg);
      groundSky.setObserver(obsLatDeg, obsLonDeg);
      if (groundSkyActive) {
        cameraCtrl.setGroundObserverLocation(obsLatDeg, obsLonDeg);
      }
    },
    onEnterGroundSky() {
      if (!computeRingVisibility(obsLatDeg, obsLonDeg).hasLineOfSight) return;
      pickMode = false;
      measureMode = false;
      hud.setMeasureUI(false);
      inspector?.hide();
      canvas.classList.remove('pick-cursor');
      beltOverlay.setVisible(false);

      groundSkyActive = true;
      earthSystem.group.visible = false;
      skySystem.group.visible = false;
      ringSystem.group.visible = false;
      groundSky.setVisible(true);
      groundSky.setObserver(obsLatDeg, obsLonDeg);
      cameraCtrl.enterGroundSkyView(obsLatDeg, obsLonDeg);
      hud.setGroundSkyModeUI(true);
    },
    onExitGroundSky() {
      exitGroundSky();
    },
    onGroundLookAt(target) {
      if (!groundSkyActive) return;
      if (target === 'ring') cameraCtrl.lookAtRingPeak();
      else if (target === 'sun') cameraCtrl.lookAtDirectionECEF(lastSunDirECEF);
      else if (target === 'moon') cameraCtrl.lookAtDirectionECEF(lastMoonDirECEF);
    },
    onSetLocalSolarHours(hours) {
      useLiveClock = false;
      simUtcMs = setLocalSolarHours(simUtcMs, obsLonDeg, hours);
    },
    onToggleSkyCompass(visible) {
      skyCompassVisible = visible;
    },
  });
  const applyQualityTier = (tier: QualityTier, persist: boolean) => {
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, tierPixelCap(tier)));
    const info = earthSystem.setQuality(tier);
    hud.setQualityUI(tier, info.clampedFrom8K);
    if (persist) {
      try {
        window.localStorage.setItem('orbitalring_quality', tier);
      } catch {
        // Ignore storage errors in private browsing
      }
    }
  };
  hudRef = hud;
  hud.setQualityUI(initialQuality, earthSystem.getQualityInfo().clampedFrom8K);

  cameraCtrl.setOnFollowChange((enabled) => hud.setFollowState(enabled));
  // Create ElementInspector & MeasureUI AFTER HudUI so HudUI's innerHTML does not overwrite them
  inspector = new ElementInspector(hudRoot);
  measureUI = new MeasureUI(hudRoot, markerLayer, {
    onClear() {
      measureTool.clear();
    },
    onDone() {
      measureMode = false;
      hud.setMeasureUI(false);
      canvas.classList.toggle('pick-cursor', pickMode);
    },
  });

  // Keyboard shortcuts for Measure Mode (M toggle, Escape exit)
  window.addEventListener('keydown', (e) => {
    const el = document.activeElement;
    if (el && (['input', 'textarea', 'select'].includes(el.tagName.toLowerCase()) || (el as HTMLElement).isContentEditable)) {
      return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key.toLowerCase() === 'm' && !groundSkyActive) {
      e.preventDefault();
      measureMode = !measureMode;
      hud.setMeasureUI(measureMode);
      if (measureMode) {
        pickMode = false;
        hud.setPickModeUI(false);
        beltOverlay.setVisible(false);
        inspector?.hide();
      }
      canvas.classList.toggle('pick-cursor', measureMode || pickMode);
    } else if (e.key === 'Escape' && measureMode) {
      measureMode = false;
      hud.setMeasureUI(false);
      canvas.classList.toggle('pick-cursor', pickMode);
    }
  });

  // Resize handler
  const onResize = () => {
    const w = window.innerWidth;
    const h = window.innerHeight;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h);
  };
  window.addEventListener('resize', onResize);

  // Fade out loading screen once first frames start
  requestAnimationFrame(() => {
    setTimeout(() => {
      loadingOverlay.classList.add('fade-out');
      setTimeout(() => loadingOverlay.remove(), 500);
    }, 250);
  });

  // 8. Main 60 FPS Simulation Loop
  let lastNow = performance.now();
  let lastHudUpdate = 0;

  const animate = (now: number) => {
    requestAnimationFrame(animate);
    const dtReal = Math.min(0.05, Math.max(0.001, (now - lastNow) / 1000));
    lastNow = now;

    const dtSim = isPaused ? 0 : dtReal * timeWarp;
    if (!isPaused) {
      if (useLiveClock && timeWarp === 1) {
        simUtcMs = Date.now();
      } else {
        simUtcMs += dtSim * 1000;
      }
    }

    // Astronomical ephemeris (UTC -> GMST, Sun, Moon)
    const gmstRad = computeGMST(simUtcMs);
    const sun = computeSunECEF(simUtcMs);
    const moon = computeMoonECEF(simUtcMs, sun.dirECEF);
    lastSunDirECEF.copy(sun.dirECEF);
    lastMoonDirECEF.copy(moon.dirECEF);

    // Step active scenario physics (allow up to 25 s per frame so 1000× stays synced at 60 FPS)
    if (dtSim > 0) {
      scenarios.step(Math.min(dtSim, 25.0), gmstRad);
    }
    const renderState = scenarios.getRenderState(gmstRad);

    // Update camera (floating origin)
    cameraCtrl.update(dtReal, renderState.primaryVehiclePos);
    const camWorldPos = cameraCtrl.cameraWorldPos;

    // Update directional sunlight using analytical Earth umbra/penumbra at camera region
    const shadowFactor = computeEarthShadowIllumination(camWorldPos, sun.dirECEF);
    sunLight.position.copy(sun.dirECEF).multiplyScalar(1000);
    sunLight.intensity = 0.08 + 3.05 * shadowFactor;
    earthshineLight.intensity = 0.62 + 0.35 * shadowFactor;

    // Update floating-origin 3D subsystems
    if (groundSkyActive) {
      groundSky.update(gmstRad, sun.dirECEF, moon.dirECEF, moon.illumination, dtReal);
    } else {
      skySystem.update(camWorldPos, gmstRad, sun.dirECEF, moon.dirECEF, dtReal);
      earthSystem.update(camWorldPos, sun.dirECEF, dtSim);
      const activeStationLons = registry.getActive().map((s) => s.lonRad);
      ringSystem.update(camWorldPos, sun.dirECEF, dtReal, isPaused ? 0 : dtSim, activeStationLons);
      beltOverlay.update(camWorldPos, dtReal);
    }
    stationSystem.update(camWorldPos, sun.dirECEF, dtReal);
    vehiclesSystem.update(renderState, camWorldPos);
    measureTool.group.visible = !groundSkyActive;
    measureTool.update(camWorldPos);

    // Render frame
    renderer.render(scene, camera);

    // Update Measure UI & projected 2D midpoint badge every frame for smooth tracking while orbiting
    measureUI?.update(
      measureMode,
      measureTool.hasAnyPoint(),
      measureTool.hasCompleteMeasurement(),
      measureTool.getMeasurement(),
      camera,
      camWorldPos,
      window.innerWidth,
      window.innerHeight,
      groundSkyActive,
    );

    // Update 2D markers & HUD telemetry (~20–60 Hz)
    if (groundSkyActive) {
      markers.updateGroundCompass(
        camera,
        obsLatDeg,
        obsLonDeg,
        window.innerWidth,
        window.innerHeight,
        sun.dirECEF,
        moon.dirECEF,
        skyCompassVisible,
      );
    } else {
      const isCatchSledFocus = renderState.activeType === 'catch' && scenarios.getCatchFollowTarget() === 'sled';
      const activeLabel =
        renderState.activeType === 'climber'
          ? 'Tether Climber'
          : renderState.activeType === 'transit'
            ? 'Maglev Capsule'
            : renderState.activeType === 'launch'
              ? 'Launch Spacecraft'
              : renderState.activeType === 'catch'
                ? isCatchSledFocus
                  ? 'Catch-Sled'
                  : 'Incoming OTV'
                : '';
      let secondaryPos: THREE.Vector3 | null = null;
      let secondaryLabel = '';
      let secondarySub = '';
      if (renderState.activeType === 'catch' && renderState.catchState && !renderState.catchState.locked) {
        const cs = renderState.catchState;
        const sepText = cs.separationM >= 1000
          ? `${(cs.separationM / 1000).toFixed(1)} km`
          : `${cs.separationM.toFixed(0)} m`;
        const dvText = `Δv ${cs.closingSpeedMS.toFixed(0)} m/s`;
        if (isCatchSledFocus) {
          secondaryPos = cs.spacecraft.worldPos;
          secondaryLabel = 'Incoming OTV';
        } else {
          secondaryPos = cs.sled.worldPos;
          secondaryLabel = 'Catch-Sled';
        }
        secondarySub = `${sepText} · ${dvText}`;
      }
      markers.update(
        camera,
        camWorldPos,
        window.innerWidth,
        window.innerHeight,
        renderState.primaryVehiclePos,
        activeLabel,
        secondaryPos,
        secondaryLabel,
        secondarySub,
      );
    }

    if (now - lastHudUpdate > 50) {
      lastHudUpdate = now;
      const tel = scenarios.getTelemetry(focusStation, gmstRad);
      let groundSkyTel;
      if (groundSkyActive) {
        const look = cameraCtrl.getGroundLookAzEl();
        const sunAzEl = ecefDirToLocalAzEl(sun.dirECEF, obsLatDeg * DEG2RAD, obsLonDeg * DEG2RAD);
        const moonAzEl = ecefDirToLocalAzEl(moon.dirECEF, obsLatDeg * DEG2RAD, obsLonDeg * DEG2RAD);
        const vis = computeRingVisibility(obsLatDeg, obsLonDeg);
        groundSkyTel = {
          active: true,
          latDeg: obsLatDeg,
          lonDeg: obsLonDeg,
          lookAzDeg: look.azimuthDeg,
          lookElDeg: look.elevationDeg,
          fovDeg: look.fovDeg,
          sunElDeg: sunAzEl.elevationDeg,
          sunAzDeg: sunAzEl.azimuthDeg,
          moonElDeg: moonAzEl.elevationDeg,
          moonAzDeg: moonAzEl.azimuthDeg,
          moonIllumPct: Math.round(moon.illumination * 100),
          ringPeakElDeg: vis.peakElevationDeg,
          ringSunlitPct: Math.round(groundSky.getRingSunlitFraction(sun.dirECEF) * 100),
          localSolarHours: getLocalSolarHours(simUtcMs, obsLonDeg),
        };
      }
      hud.update(
        simUtcMs,
        sun.subLatDeg,
        sun.subLonDeg,
        moon.illumination,
        shadowFactor,
        tel,
        scenarios.getActiveType(),
        groundSkyTel,
      );
    }
  };

  requestAnimationFrame(animate);
}

bootstrap();
