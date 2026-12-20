import {
  formatDuration,
  formatLonDeg,
  formatNumber,
  formatScientific,
  formatUTCISO,
} from '../physics/constants';
import {
  GROUND_PRESETS,
  MAX_RING_VISIBLE_LAT_DEG,
  computeRingVisibility,
  formatLatDeg,
} from '../physics/groundObserver';
import { LaunchMode, ScenarioType, TelemetrySnapshot } from '../physics/scenarios';
import { StationDef, StationRegistry } from '../physics/stations';
import { QualityTier } from '../scene/earth';

export interface GroundSkyTelemetry {
  active: boolean;
  latDeg: number;
  lonDeg: number;
  lookAzDeg: number;
  lookElDeg: number;
  fovDeg: number;
  sunElDeg: number;
  sunAzDeg: number;
  moonElDeg: number;
  moonAzDeg: number;
  moonIllumPct: number;
  ringPeakElDeg: number;
  ringSunlitPct: number;
  localSolarHours: number;
}

export interface HudCallbacks {
  onTimeWarpChange(warp: number): void;
  onPauseToggle(): void;
  onSetCustomUTC(utcMs: number): void;
  onReturnLiveUTC(): void;

  onStartClimber(stationId: string): void;
  onStartTransit(fromId: string, toId: string, cruiseSpeedKMS: number): void;
  onStartLaunch(stationId: string, mode: LaunchMode): void;
  onStartCatch(stationId: string): void;
  onStopScenario(): void;
  onToggleFollow(enabled: boolean): void;
  onCatchFollowTargetChange(target: 'spacecraft' | 'sled'): void;

  onFlyToStationHub(station: StationDef): void;
  onFlyToPlatform(station: StationDef): void;
  onFlyToRotorCloseUp(station: StationDef): void;
  onFlyToGlobalOverview(): void;

  onResetNorth(): void;
  onResetTilt(): void;
  onResetView(): void;

  onToggleMarkers(visible: boolean): void;
  onToggleGuideLines(visible: boolean): void;
  onToggleMeasure(enabled: boolean): void;
  onQualityChange(tier: QualityTier): void;

  // Ground Sky View callbacks
  onTogglePickMode(enabled: boolean): void;
  onGroundLocationChange(latDeg: number, lonDeg: number): void;
  onEnterGroundSky(): void;
  onExitGroundSky(): void;
  onGroundLookAt(target: 'ring' | 'sun' | 'moon'): void;
  onSetLocalSolarHours(hours: number): void;
  onToggleSkyCompass(visible: boolean): void;
}

function toDatetimeLocalValue(utcMs: number): string {
  const d = new Date(utcMs);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

export class HudUI {
  private root: HTMLElement;
  private drawerCollapsed = false;
  private telemetryCollapsed = false;
  private topbarCompact = false;
  private hudHidden = false;
  private currentQuality: QualityTier = 'low';
  private qualityClampedFrom8K = false;
  private activeTab: 'scenarios' | 'stations' | 'sky' | 'view' = 'scenarios';
  private isLiveUTC = true;
  private isPaused = false;
  private timeWarp = 1;
  private followEnabled = false;
  private markersVisible = true;
  private guidesVisible = true;
  private measureActive = false;
  private pickMode = false;
  private groundSkyActive = false;
  private skyCompassVisible = true;
  private skyLatDeg = -0.18;
  private skyLonDeg = -78.47;

  // Dynamic DOM refs
  private utcTextEl!: HTMLElement;
  private utcInputEl!: HTMLInputElement;
  private warpSliderEl!: HTMLInputElement;
  private warpValueEl!: HTMLElement;
  private pauseBtnEl!: HTMLButtonElement;
  private liveBtnEl!: HTMLButtonElement;
  private sunInfoEl!: HTMLElement;
  private moonInfoEl!: HTMLElement;
  private shadowBadgeEl!: HTMLElement;

  private followBtnEl!: HTMLButtonElement;
  private stopBtnEl!: HTMLButtonElement;
  private catchTargetRowEl!: HTMLElement;
  private catchTrackScBtn!: HTMLButtonElement;
  private catchTrackSledBtn!: HTMLButtonElement;
  private scenarioStatusEl!: HTMLElement;
  private progressBarEl!: HTMLElement;
  private stationListEl!: HTMLElement;

  // Selects
  private climberStationSel!: HTMLSelectElement;
  private transitFromSel!: HTMLSelectElement;
  private transitToSel!: HTMLSelectElement;
  private transitSpeedSlider!: HTMLInputElement;
  private transitSpeedLabel!: HTMLElement;
  private launchStationSel!: HTMLSelectElement;
  private launchModeSel!: HTMLSelectElement;
  private catchStationSel!: HTMLSelectElement;

  // Telemetry values
  private telTitleEl!: HTMLElement;
  private telPhaseEl!: HTMLElement;
  private telElapsedEl!: HTMLElement;
  private telVelMS!: HTMLElement;
  private telVelSub!: HTMLElement;
  private telAccel!: HTMLElement;
  private telAlt!: HTMLElement;
  private telLocalG!: HTMLElement;
  private telPerceivedG!: HTMLElement;
  private telRho!: HTMLElement;
  private telPress!: HTMLElement;
  private telDynQ!: HTMLElement;
  private telDynQRow!: HTMLElement;
  private telRotor!: HTMLElement;
  private telExtraSection!: HTMLElement;
  private telGridEl!: HTMLElement;
  private skyTelGridEl!: HTMLElement;

  // Sky View controls
  private pickGlobeBtnEl!: HTMLButtonElement;
  private pickBannerEl!: HTMLElement;
  private pickWarningEl!: HTMLElement;
  private skyLatInputEl!: HTMLInputElement;
  private skyLonInputEl!: HTMLInputElement;
  private skyLosStatusEl!: HTMLElement;
  private skyLosPeakEl!: HTMLElement;
  private skyLosArcEl!: HTMLElement;
  private skyLosRangeEl!: HTMLElement;
  private skyEnterBtnEl!: HTMLButtonElement;
  private skyActiveControlsEl!: HTMLElement;
  private skySolarSliderEl!: HTMLInputElement;
  private skySolarTextEl!: HTMLElement;
  private skyCompassBtnEl!: HTMLButtonElement;
  private skyTelCoordsEl!: HTMLElement;
  private skyTelLookEl!: HTMLElement;
  private skyTelSunEl!: HTMLElement;
  private skyTelMoonEl!: HTMLElement;
  private skyTelRingEl!: HTMLElement;
  private skyTelFovEl!: HTMLElement;

  private topQualitySelectEl!: HTMLSelectElement;
  private qualityStatusEl!: HTMLElement;
  private toggleTopbarBtnEl!: HTMLButtonElement;
  private mainHudWrap!: HTMLElement;
  private restoreHudBtn!: HTMLButtonElement;

  constructor(
    root: HTMLElement,
    private registry: StationRegistry,
    private cb: HudCallbacks,
  ) {
    this.root = root;
    this.buildDOM();
    this.refreshStationControls();
    this.registry.onChange(() => this.refreshStationControls());
  }

  private buildDOM(): void {
    this.root.innerHTML = `
      <button id="restore-hud-btn" class="restore-hud-btn" title="Show HUD">Show HUD</button>
      <div id="main-hud-wrap" class="hud-wrap">
        <!-- TOP BAR -->
        <header id="hud-topbar" class="hud-topbar glass">
          <div class="brand">
            <span class="brand-dot"></span>
            <div>
              <div class="brand-title">Earth Orbital Ring</div>
              <div class="brand-sub">1:1 True-Scale · R = 6,521 km · 150 km Alt</div>
            </div>
          </div>

          <div class="topbar-center">
            <div class="utc-block">
              <span class="utc-label">UTC</span>
              <span id="utc-text" class="mono utc-text">--</span>
              <button id="live-utc-btn" class="chip active" title="Snap to live system UTC time">LIVE</button>
              <input id="utc-input" class="utc-input" type="datetime-local" title="Set custom UTC Date & Time" />
            </div>
            <div class="warp-block">
              <button id="pause-btn" class="icon-btn" title="Pause / Resume simulation">❚❚</button>
              <span class="warp-label">Time Warp</span>
              <input id="warp-slider" type="range" min="0" max="3" step="0.01" value="0" title="Logarithmic time warp: 1× to 1000×" />
              <span id="warp-value" class="mono warp-value">1×</span>
              <div class="warp-chips">
                <button class="chip warp-chip active" data-warp="1">1×</button>
                <button class="chip warp-chip" data-warp="10">10×</button>
                <button class="chip warp-chip" data-warp="100">100×</button>
                <button class="chip warp-chip" data-warp="1000">1000×</button>
              </div>
            </div>
          </div>

          <div class="topbar-actions">
            <select id="top-quality-select" class="chip-select" title="Graphics & Earth texture quality">
              <option value="low">2K · Std</option>
              <option value="high">4K · High</option>
              <option value="ultra">8K · Ultra</option>
            </select>
            <button id="top-markers-btn" class="chip active" title="Toggle floating station & active vehicle HUD labels">Markers</button>
            <button id="top-guides-btn" class="chip active" title="Toggle cyan orbital highlight line for the 1:1 ring and vertical tethers (helps locate the ring from far orbit)">Ring Line</button>
            <button id="top-measure-btn" class="chip" title="Measure point-to-point 3D distances in SI units (M)">Measure</button>
            <button id="hide-hud-btn" class="chip" title="Hide interface">Hide HUD</button>
          </div>
          <button id="toggle-topbar-btn" class="icon-btn sm topbar-collapse-btn" title="Minimize / expand top bar">▴</button>
        </header>

        <div class="hud-stage">
        <!-- LEFT DRAWER -->
        <aside id="left-drawer" class="hud-drawer glass">
          <div class="drawer-header">
            <div class="tabs">
              <button class="tab active" data-tab="scenarios">Scenarios</button>
              <button class="tab" data-tab="stations">Stations</button>
              <button class="tab" data-tab="sky">Sky View</button>
              <button class="tab" data-tab="view">Camera</button>
            </div>
            <button id="collapse-drawer-btn" class="icon-btn sm" title="Collapse panel">◀</button>
          </div>

          <div class="drawer-body">
            <!-- SCENARIOS TAB -->
            <div id="tab-scenarios" class="tab-panel active">
              <div class="active-banner">
                <div class="active-banner-top">
                  <span id="scenario-status-text">Idle — Only inner rotor active (8.5 km/s)</span>
                  <div class="active-banner-btns">
                    <button id="follow-btn" class="chip" disabled title="Chase active vehicle while still allowing orbit">Follow Cam</button>
                    <button id="stop-scenario-btn" class="chip danger" disabled>Stop</button>
                  </div>
                </div>
                <div id="catch-target-row" class="catch-target-row" style="display:none">
                  <span class="catch-target-lbl">Track:</span>
                  <button id="catch-track-sc" class="chip sm active" type="button">Spacecraft</button>
                  <button id="catch-track-sled" class="chip sm" type="button">Catch-Sled</button>
                </div>
                <div class="progress-track"><div id="scenario-progress" class="progress-fill"></div></div>
              </div>

              <!-- 1. Climber -->
              <section class="scenario-card">
                <div class="sc-title">1. Ground-to-Ring Elevator (Climber)</div>
                <div class="sc-desc">Atmosphere-aware tether ascent: ≤ 300 km/h below 20 km, accelerating to 700 m/s in near-vacuum, docking at ≤ 1.2 g.</div>
                <div class="sc-row">
                  <select id="climber-station" class="select"></select>
                  <button id="launch-climber-btn" class="btn primary">Launch</button>
                </div>
              </section>

              <!-- 2. Maglev Transit -->
              <section class="scenario-card">
                <div class="sc-title">2. Ring Maglev Transit (Earth-to-Earth)</div>
                <div class="sc-desc">Hypersonic vacuum maglev along the stator showing centrifugal gravity relief.</div>
                <div class="sc-row">
                  <label class="mini-label">From</label>
                  <select id="transit-from" class="select"></select>
                </div>
                <div class="sc-row">
                  <label class="mini-label">To</label>
                  <select id="transit-to" class="select"></select>
                </div>
                <div class="sc-row">
                  <label class="mini-label">Cruise</label>
                  <input id="transit-speed" type="range" min="5" max="7" step="0.2" value="6" />
                  <span id="transit-speed-label" class="mono small-val">6.0 km/s</span>
                  <button id="launch-transit-btn" class="btn primary">Depart</button>
                </div>
              </section>

              <!-- 3. Orbital / Escape Launch -->
              <section class="scenario-card">
                <div class="sc-title">3. Maglev Orbital / Escape Launch</div>
                <div class="sc-desc">Accelerate along the decoupled launch track at 2.0 g (19.6 m/s²) and release into Keplerian trajectory.</div>
                <div class="sc-row">
                  <select id="launch-station" class="select"></select>
                  <select id="launch-mode" class="select">
                    <option value="leo">LEO (~7.95 km/s)</option>
                    <option value="escape">Escape (11.2 km/s)</option>
                  </select>
                </div>
                <div class="sc-row end">
                  <button id="launch-orbital-btn" class="btn primary">Launch Spacecraft</button>
                </div>
              </section>

              <!-- 4. Catch-Sled Landing -->
              <section class="scenario-card">
                <div class="sc-title">4. Orbital Catch-Sled Landing</div>
                <div class="sc-desc">Catch-sled launches from the hub to match 0 m/s relative speed before touchdown, then brakes at −2.0 g with regenerative energy recovery.</div>
                <div class="sc-row">
                  <select id="catch-station" class="select"></select>
                  <button id="launch-catch-btn" class="btn primary">Start Approach</button>
                </div>
              </section>
            </div>

            <!-- STATIONS TAB -->
            <div id="tab-stations" class="tab-panel">
              <div class="panel-row between">
                <span class="section-label">Equatorial Anchor Stations</span>
                <button id="enable-all-btn" class="chip">Enable All</button>
              </div>
              <div id="station-list" class="station-list"></div>

              <div class="divider"></div>
              <div class="section-label">Add Custom Equatorial Anchor</div>
              <form id="custom-station-form" class="custom-form">
                <input id="custom-name" class="input" type="text" placeholder="Station name (e.g. Galapagos)" maxlength="28" />
                <div class="sc-row">
                  <input id="custom-lon" class="input" type="number" min="-180" max="180" step="0.1" value="-90" placeholder="Longitude (°)" />
                  <button type="submit" class="btn primary">Add</button>
                </div>
                <div class="hint">East is positive (+°), West is negative (−°). Latitude = 0° (Equator).</div>
              </form>
            </div>

            <!-- SKY VIEW TAB -->
            <div id="tab-sky" class="tab-panel">
              <div class="section-label">Ground Observer Location</div>
              <button id="sky-pick-btn" class="btn primary full">Pick Point on Globe (±12.3° Band)</button>
              <div id="sky-pick-banner" class="pick-banner" style="display:none">
                Click any point inside the highlighted cyan equatorial band on Earth.
              </div>
              <div id="sky-pick-warning" class="pick-warning" style="display:none">
                <span>Selected latitude is outside the ±12.31° line-of-sight zone.</span>
                <button id="sky-clamp-btn" class="chip sm active">Clamp to ±12.2°</button>
              </div>

              <div class="preset-chips" id="sky-city-presets">
                ${GROUND_PRESETS.map(
                  (p) => `<button class="chip sm sky-city-chip" data-lat="${p.latDeg}" data-lon="${p.lonDeg}">${p.name}</button>`,
                ).join('')}
              </div>

              <div class="sc-row">
                <label class="mini-label">Lat °</label>
                <input id="sky-lat-input" class="input mono" type="number" min="-12.31" max="12.31" step="0.01" value="-0.18" />
                <label class="mini-label">Lon °</label>
                <input id="sky-lon-input" class="input mono" type="number" min="-180" max="180" step="0.01" value="-78.47" />
              </div>

              <div class="ephem-box">
                <div class="ephem-row"><span>Line of Sight</span><span id="sky-los-status" class="mono green">Visible</span></div>
                <div class="ephem-row"><span>Ring Peak</span><span id="sky-los-peak" class="mono">--</span></div>
                <div class="ephem-row"><span>Visible Arc</span><span id="sky-los-arc" class="mono">--</span></div>
                <div class="ephem-row"><span>Min Slant Range</span><span id="sky-los-range" class="mono">--</span></div>
              </div>

              <button id="sky-enter-btn" class="btn primary full">Enter Ground Sky View</button>

              <div id="sky-active-controls" class="sky-active-controls" style="display:none">
                <div class="divider"></div>
                <div class="section-label">Quick Look</div>
                <div class="orient-grid">
                  <button id="sky-look-ring" class="btn sm">Ring Peak</button>
                  <button id="sky-look-sun" class="btn sm">Sun</button>
                  <button id="sky-look-moon" class="btn sm">Moon</button>
                </div>

                <div class="section-label" style="margin-top:4px">Local Solar Time (Selected Date)</div>
                <div class="sc-row">
                  <input id="sky-solar-slider" type="range" min="0" max="24" step="0.05" value="12" style="flex:1;accent-color:var(--accent)" />
                  <span id="sky-solar-text" class="mono small-val" style="text-align:right">12:00</span>
                </div>
                <div class="orient-grid quad">
                  <button class="chip sm sky-time-chip" data-hr="6">Dawn</button>
                  <button class="chip sm sky-time-chip" data-hr="12">Noon</button>
                  <button class="chip sm sky-time-chip" data-hr="18.1">Sunset</button>
                  <button class="chip sm sky-time-chip" data-hr="22.5">Night</button>
                </div>

                <div class="section-label" style="margin-top:4px">Sky Time-Lapse</div>
                <div class="orient-grid quad">
                  <button class="chip sm sky-warp-chip" data-warp="1">1×</button>
                  <button class="chip sm sky-warp-chip" data-warp="60">60×</button>
                  <button class="chip sm sky-warp-chip" data-warp="600">600×</button>
                  <button class="chip sm sky-warp-chip" data-warp="1800">1800×</button>
                </div>

                <div class="sc-row between" style="margin-top:2px">
                  <span class="hint">Left-drag: look · Scroll: zoom FOV · R: Ring</span>
                  <button id="sky-compass-btn" class="chip sm active">Compass</button>
                </div>
              </div>
            </div>

            <!-- VIEW / CAMERA TAB -->
            <div id="tab-view" class="tab-panel">
              <div class="section-label">Camera Presets</div>
              <div class="preset-grid">
                <button id="cam-guayaquil-hub" class="btn">Guayaquil Ring Hub</button>
                <button id="cam-rotor-closeup" class="btn">Rotor Cutaway (8.5 km/s)</button>
                <button id="cam-platform" class="btn">Offshore Ocean Platform</button>
                <button id="cam-global" class="btn">Global Orbit Overview</button>
              </div>
              <div class="divider"></div>
              <div class="section-label">Orientation</div>
              <div class="orient-grid">
                <button id="cam-reset-north" class="btn sm" title="Reset view to North-up (N)">North-Up (N)</button>
                <button id="cam-reset-tilt" class="btn sm" title="Reset tilt to top-down view (U)">Top-Down (U)</button>
                <button id="cam-reset-view" class="btn sm" title="Reset North and tilt (R)">Reset (R)</button>
              </div>
              <div class="divider"></div>
              <div class="section-label">Graphics & Texture Quality</div>
              <div class="quality-grid">
                <button class="chip quality-btn active" data-quality="low" type="button">Standard 2K</button>
                <button class="chip quality-btn" data-quality="high" type="button">High 4K</button>
                <button class="chip quality-btn" data-quality="ultra" type="button">Ultra 8K</button>
              </div>
              <div id="quality-status-text" class="quality-status">2K textures (~1.6 MB) · Smooth on all devices</div>
              <div class="divider"></div>
              <div class="section-label">Google Earth Web Controls</div>
              <ul class="hint-list">
                <li><strong>Left-drag / Arrows:</strong> Pan across Earth & ring</li>
                <li><strong>Shift + Left-drag / Middle-drag:</strong> Tilt & rotate</li>
                <li><strong>Ctrl/Cmd + Left-drag / Arrows:</strong> Look around</li>
                <li><strong>Right-drag (vertical):</strong> Smooth zoom in / out</li>
                <li><strong>Scroll / Pinch:</strong> Log zoom (6 m – 42,000 km)</li>
                <li><strong>Double-click:</strong> Left zoom in · Right zoom out</li>
                <li><strong>Shift + Arrows:</strong> Rotate (←/→) & tilt (↑/↓)</li>
                <li><strong>+ / − (or PgUp / PgDn):</strong> Zoom in / out</li>
                <li><strong>Hold Alt:</strong> 0.25× slow precision movement</li>
                <li><strong>N / U / R / Space:</strong> North / Top-down / Reset / Stop</li>
              </ul>
              <div class="divider"></div>
              <div class="section-label">Touchscreen Gestures (Phone / Tablet)</div>
              <ul class="hint-list">
                <li><strong>1-finger drag:</strong> Pan (or look around in Sky View)</li>
                <li><strong>2-finger pinch:</strong> Smooth zoom in / out</li>
                <li><strong>2-finger drag ↑ / ↓:</strong> Tilt camera pitch</li>
                <li><strong>2-finger twist:</strong> Rotate around target</li>
                <li><strong>Double-tap / 2-finger tap:</strong> Zoom in / out</li>
                <li><strong>Tap object:</strong> Inspect details</li>
              </ul>
              <div class="divider"></div>
              <div class="section-label">Astronomical Ephemeris</div>
              <div class="ephem-box">
                <div class="ephem-row"><span>Subsolar Point</span><span id="sun-info" class="mono">--</span></div>
                <div class="ephem-row"><span>Moon Phase</span><span id="moon-info" class="mono">--</span></div>
                <div class="ephem-row"><span>Ring Illumination</span><span id="shadow-badge" class="mono badge">--</span></div>
              </div>
            </div>
          </div>
        </aside>

        <!-- BOTTOM-RIGHT TELEMETRY -->
        <section id="telemetry-card" class="hud-telemetry glass">
          <div class="tel-header">
            <div>
              <div id="tel-title" class="tel-title">Guayaquil Ring Station</div>
              <div id="tel-phase" class="tel-phase">Idle — Inner Rotor Active</div>
            </div>
            <div class="tel-header-right">
              <span id="tel-elapsed" class="mono tel-elapsed">T+00:00</span>
              <button id="collapse-tel-btn" class="icon-btn sm" title="Collapse telemetry">▼</button>
            </div>
          </div>
          <div id="tel-body" class="tel-body">
            <div id="tel-grid-orbit" class="tel-grid">
              <div class="tel-cell wide">
                <span class="tel-k">Velocity</span>
                <span id="tel-vel-ms" class="mono tel-v">8,500.0 m/s</span>
                <span id="tel-vel-sub" class="mono tel-sub">30,600 km/h · 8.500 km/s</span>
              </div>
              <div class="tel-cell">
                <span class="tel-k">Acceleration</span>
                <span id="tel-accel" class="mono tel-v">0.00 m/s² (0.00 g)</span>
              </div>
              <div class="tel-cell">
                <span class="tel-k">Altitude</span>
                <span id="tel-alt" class="mono tel-v">150.00 km</span>
              </div>
              <div class="tel-cell">
                <span class="tel-k">Local Gravity</span>
                <span id="tel-local-g" class="mono tel-v">9.36 m/s² (0.95 g)</span>
              </div>
              <div class="tel-cell">
                <span class="tel-k">Perceived g-Load</span>
                <span id="tel-perceived-g" class="mono tel-v highlight">9.33 m/s² (0.95 g)</span>
              </div>
              <div class="tel-cell">
                <span class="tel-k">Air Density (ρ)</span>
                <span id="tel-rho" class="mono tel-v">2.08×10⁻⁹ kg/m³</span>
              </div>
              <div class="tel-cell">
                <span class="tel-k">Air Pressure (P)</span>
                <span id="tel-press" class="mono tel-v">4.54×10⁻⁴ Pa</span>
              </div>
              <div id="tel-dynq-row" class="tel-cell wide" style="display:none">
                <span class="tel-k">Dynamic Pressure (q = ½ρv²)</span>
                <span id="tel-dynq" class="mono tel-v">0 Pa</span>
              </div>
              <div class="tel-cell wide tel-rotor-row">
                <span class="tel-k">Active Inner Rotor</span>
                <span id="tel-rotor" class="mono tel-v cyan">8.500 km/s (Eastward)</span>
              </div>
            </div>
            <div id="tel-grid-sky" class="tel-grid" style="display:none">
              <div class="tel-cell wide">
                <span class="tel-k">Observer Coordinates</span>
                <span id="sky-tel-coords" class="mono tel-v">--</span>
              </div>
              <div class="tel-cell">
                <span class="tel-k">Look Az / El</span>
                <span id="sky-tel-look" class="mono tel-v">--</span>
              </div>
              <div class="tel-cell">
                <span class="tel-k">Optical FOV</span>
                <span id="sky-tel-fov" class="mono tel-v">--</span>
              </div>
              <div class="tel-cell">
                <span class="tel-k">Sun Elevation</span>
                <span id="sky-tel-sun" class="mono tel-v">--</span>
              </div>
              <div class="tel-cell">
                <span class="tel-k">Moon El / Phase</span>
                <span id="sky-tel-moon" class="mono tel-v">--</span>
              </div>
              <div class="tel-cell wide">
                <span class="tel-k">Orbital Ring Peak & Sunlit Arc</span>
                <span id="sky-tel-ring" class="mono tel-v cyan">--</span>
              </div>
            </div>
            <div id="tel-extra" class="tel-extra"></div>
          </div>
        </section>
        </div>
      </div>
    `;

    this.mainHudWrap = this.q('#main-hud-wrap');
    this.restoreHudBtn = this.q('#restore-hud-btn') as HTMLButtonElement;
    this.topQualitySelectEl = this.q('#top-quality-select') as HTMLSelectElement;
    this.qualityStatusEl = this.q('#quality-status-text');
    this.toggleTopbarBtnEl = this.q('#toggle-topbar-btn') as HTMLButtonElement;
    this.utcTextEl = this.q('#utc-text');
    this.utcInputEl = this.q('#utc-input') as HTMLInputElement;
    this.warpSliderEl = this.q('#warp-slider') as HTMLInputElement;
    this.warpValueEl = this.q('#warp-value');
    this.pauseBtnEl = this.q('#pause-btn') as HTMLButtonElement;
    this.liveBtnEl = this.q('#live-utc-btn') as HTMLButtonElement;
    this.sunInfoEl = this.q('#sun-info');
    this.moonInfoEl = this.q('#moon-info');
    this.shadowBadgeEl = this.q('#shadow-badge');

    this.followBtnEl = this.q('#follow-btn') as HTMLButtonElement;
    this.stopBtnEl = this.q('#stop-scenario-btn') as HTMLButtonElement;
    this.catchTargetRowEl = this.q('#catch-target-row');
    this.catchTrackScBtn = this.q('#catch-track-sc') as HTMLButtonElement;
    this.catchTrackSledBtn = this.q('#catch-track-sled') as HTMLButtonElement;
    this.scenarioStatusEl = this.q('#scenario-status-text');
    this.progressBarEl = this.q('#scenario-progress');
    this.stationListEl = this.q('#station-list');

    this.climberStationSel = this.q('#climber-station') as HTMLSelectElement;
    this.transitFromSel = this.q('#transit-from') as HTMLSelectElement;
    this.transitToSel = this.q('#transit-to') as HTMLSelectElement;
    this.transitSpeedSlider = this.q('#transit-speed') as HTMLInputElement;
    this.transitSpeedLabel = this.q('#transit-speed-label');
    this.launchStationSel = this.q('#launch-station') as HTMLSelectElement;
    this.launchModeSel = this.q('#launch-mode') as HTMLSelectElement;
    this.catchStationSel = this.q('#catch-station') as HTMLSelectElement;

    this.telTitleEl = this.q('#tel-title');
    this.telPhaseEl = this.q('#tel-phase');
    this.telElapsedEl = this.q('#tel-elapsed');
    this.telVelMS = this.q('#tel-vel-ms');
    this.telVelSub = this.q('#tel-vel-sub');
    this.telAccel = this.q('#tel-accel');
    this.telAlt = this.q('#tel-alt');
    this.telLocalG = this.q('#tel-local-g');
    this.telPerceivedG = this.q('#tel-perceived-g');
    this.telRho = this.q('#tel-rho');
    this.telPress = this.q('#tel-press');
    this.telDynQ = this.q('#tel-dynq');
    this.telDynQRow = this.q('#tel-dynq-row');
    this.telRotor = this.q('#tel-rotor');
    this.telExtraSection = this.q('#tel-extra');
    this.telGridEl = this.q('#tel-grid-orbit');
    this.skyTelGridEl = this.q('#tel-grid-sky');

    this.pickGlobeBtnEl = this.q('#sky-pick-btn') as HTMLButtonElement;
    this.pickBannerEl = this.q('#sky-pick-banner');
    this.pickWarningEl = this.q('#sky-pick-warning');
    this.skyLatInputEl = this.q('#sky-lat-input') as HTMLInputElement;
    this.skyLonInputEl = this.q('#sky-lon-input') as HTMLInputElement;
    this.skyLosStatusEl = this.q('#sky-los-status');
    this.skyLosPeakEl = this.q('#sky-los-peak');
    this.skyLosArcEl = this.q('#sky-los-arc');
    this.skyLosRangeEl = this.q('#sky-los-range');
    this.skyEnterBtnEl = this.q('#sky-enter-btn') as HTMLButtonElement;
    this.skyActiveControlsEl = this.q('#sky-active-controls');
    this.skySolarSliderEl = this.q('#sky-solar-slider') as HTMLInputElement;
    this.skySolarTextEl = this.q('#sky-solar-text');
    this.skyCompassBtnEl = this.q('#sky-compass-btn') as HTMLButtonElement;
    this.skyTelCoordsEl = this.q('#sky-tel-coords');
    this.skyTelLookEl = this.q('#sky-tel-look');
    this.skyTelSunEl = this.q('#sky-tel-sun');
    this.skyTelMoonEl = this.q('#sky-tel-moon');
    this.skyTelRingEl = this.q('#sky-tel-ring');
    this.skyTelFovEl = this.q('#sky-tel-fov');

    this.bindEvents();
    this.refreshSkyLos();
  }

  private q(sel: string): HTMLElement {
    const el = this.root.querySelector(sel);
    if (!el) throw new Error(`HUD element missing: ${sel}`);
    return el as HTMLElement;
  }

  private bindEvents(): void {
    // Tabs
    this.root.querySelectorAll('.tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = (btn as HTMLElement).dataset.tab as 'scenarios' | 'stations' | 'sky' | 'view';
        this.activeTab = tab;
        this.root.querySelectorAll('.tab').forEach((b) => b.classList.toggle('active', b === btn));
        this.root.querySelectorAll('.tab-panel').forEach((p) => {
          p.classList.toggle('active', p.id === `tab-${tab}`);
        });
      });
    });

    const isCompactViewport = () => window.innerWidth <= 768;

    // Top bar minimize / expand
    const topbar = this.q('#hud-topbar');
    const syncTopbarUI = () => {
      topbar.classList.toggle('topbar-compact', this.topbarCompact);
      this.toggleTopbarBtnEl.textContent = this.topbarCompact ? '▾' : '▴';
      this.toggleTopbarBtnEl.title = this.topbarCompact ? 'Expand top bar' : 'Minimize top bar';
    };
    this.toggleTopbarBtnEl.addEventListener('click', () => {
      this.topbarCompact = !this.topbarCompact;
      syncTopbarUI();
    });

    // Collapse drawer
    const drawer = this.q('#left-drawer');
    const collapseDrawerBtn = this.q('#collapse-drawer-btn');
    const telCard = this.q('#telemetry-card');
    const collapseTelBtn = this.q('#collapse-tel-btn');

    const syncDrawerUI = () => {
      drawer.classList.toggle('collapsed', this.drawerCollapsed);
      if (this.drawerCollapsed) {
        collapseDrawerBtn.textContent = isCompactViewport() ? '☰ Menu' : '▶';
        collapseDrawerBtn.classList.toggle('pill-toggle', isCompactViewport());
      } else {
        collapseDrawerBtn.textContent = '◀';
        collapseDrawerBtn.classList.remove('pill-toggle');
      }
    };

    const syncTelUI = () => {
      telCard.classList.toggle('collapsed', this.telemetryCollapsed);
      collapseTelBtn.textContent = this.telemetryCollapsed ? '▲' : '▼';
    };

    collapseDrawerBtn.addEventListener('click', () => {
      this.drawerCollapsed = !this.drawerCollapsed;
      if (!this.drawerCollapsed && isCompactViewport()) {
        this.telemetryCollapsed = true;
        syncTelUI();
      }
      syncDrawerUI();
    });

    // Collapse telemetry
    collapseTelBtn.addEventListener('click', () => {
      this.telemetryCollapsed = !this.telemetryCollapsed;
      if (!this.telemetryCollapsed && isCompactViewport()) {
        this.drawerCollapsed = true;
        syncDrawerUI();
      }
      syncTelUI();
    });

    // Auto-minimize panels on smartphones so ~85-90% of the 3D scene is immediately visible
    if (isCompactViewport()) {
      this.topbarCompact = true;
      this.drawerCollapsed = true;
      this.telemetryCollapsed = true;
      syncTopbarUI();
      syncDrawerUI();
      syncTelUI();
    }

    // Quality tier controls (top bar select + Camera tab buttons)
    this.topQualitySelectEl.addEventListener('change', () => {
      const tier = this.topQualitySelectEl.value as QualityTier;
      this.cb.onQualityChange(tier);
    });
    this.root.querySelectorAll('.quality-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tier = (btn as HTMLElement).dataset.quality as QualityTier;
        this.cb.onQualityChange(tier);
      });
    });

    // Hide / Show HUD
    this.q('#hide-hud-btn').addEventListener('click', () => {
      this.hudHidden = true;
      this.mainHudWrap.style.display = 'none';
      this.restoreHudBtn.style.display = 'block';
    });
    this.restoreHudBtn.addEventListener('click', () => {
      this.hudHidden = false;
      this.mainHudWrap.style.display = '';
      this.restoreHudBtn.style.display = 'none';
      void this.hudHidden;
    });

    // Topbar toggles
    const topMarkers = this.q('#top-markers-btn');
    topMarkers.addEventListener('click', () => {
      this.markersVisible = !this.markersVisible;
      topMarkers.classList.toggle('active', this.markersVisible);
      this.cb.onToggleMarkers(this.markersVisible);
    });
    const topGuides = this.q('#top-guides-btn');
    topGuides.addEventListener('click', () => {
      this.guidesVisible = !this.guidesVisible;
      topGuides.classList.toggle('active', this.guidesVisible);
      this.cb.onToggleGuideLines(this.guidesVisible);
    });
    const topMeasure = this.q('#top-measure-btn');
    topMeasure.addEventListener('click', () => {
      this.setMeasureUI(!this.measureActive);
      this.cb.onToggleMeasure(this.measureActive);
    });

    // Time controls
    this.pauseBtnEl.addEventListener('click', () => {
      this.isPaused = !this.isPaused;
      this.pauseBtnEl.textContent = this.isPaused ? '▶' : '❚❚';
      this.pauseBtnEl.classList.toggle('active', this.isPaused);
      this.cb.onPauseToggle();
    });

    const applyWarp = (w: number) => {
      const clamped = Math.max(1, Math.round(w));
      this.timeWarp = clamped;
      this.warpSliderEl.value = String(Math.log10(Math.max(1, Math.min(1000, clamped))));
      this.warpValueEl.textContent = `${clamped}×`;
      this.root.querySelectorAll('.warp-chip').forEach((c) => {
        c.classList.toggle('active', Number((c as HTMLElement).dataset.warp) === clamped);
      });
      this.root.querySelectorAll('.sky-warp-chip').forEach((c) => {
        c.classList.toggle('active', Number((c as HTMLElement).dataset.warp) === clamped);
      });
      this.cb.onTimeWarpChange(clamped);
    };

    this.warpSliderEl.addEventListener('input', () => {
      const exp = Number(this.warpSliderEl.value);
      applyWarp(Math.max(1, Math.round(Math.pow(10, exp))));
    });
    this.root.querySelectorAll('.warp-chip').forEach((c) => {
      c.addEventListener('click', () => applyWarp(Number((c as HTMLElement).dataset.warp)));
    });

    this.liveBtnEl.addEventListener('click', () => {
      this.isLiveUTC = true;
      this.liveBtnEl.classList.add('active');
      this.cb.onReturnLiveUTC();
    });

    this.utcInputEl.addEventListener('change', () => {
      const val = this.utcInputEl.value;
      if (!val) return;
      const ms = Date.parse(`${val}:00Z`);
      if (Number.isFinite(ms)) {
        this.isLiveUTC = false;
        this.liveBtnEl.classList.remove('active');
        this.cb.onSetCustomUTC(ms);
      }
    });

    // Transit speed label
    this.transitSpeedSlider.addEventListener('input', () => {
      this.transitSpeedLabel.textContent = `${Number(this.transitSpeedSlider.value).toFixed(1)} km/s`;
    });

    // Scenario launch buttons
    this.q('#launch-climber-btn').addEventListener('click', () => {
      this.cb.onStartClimber(this.climberStationSel.value);
    });
    this.q('#launch-transit-btn').addEventListener('click', () => {
      this.cb.onStartTransit(
        this.transitFromSel.value,
        this.transitToSel.value,
        Number(this.transitSpeedSlider.value),
      );
    });
    this.q('#launch-orbital-btn').addEventListener('click', () => {
      this.cb.onStartLaunch(
        this.launchStationSel.value,
        this.launchModeSel.value as LaunchMode,
      );
    });
    this.q('#launch-catch-btn').addEventListener('click', () => {
      this.cb.onStartCatch(this.catchStationSel.value);
    });

    this.followBtnEl.addEventListener('click', () => {
      this.setFollowState(!this.followEnabled);
      this.cb.onToggleFollow(this.followEnabled);
    });
    this.stopBtnEl.addEventListener('click', () => {
      this.cb.onStopScenario();
    });
    this.catchTrackScBtn.addEventListener('click', () => {
      this.setCatchFollowTargetUI('spacecraft');
      this.cb.onCatchFollowTargetChange('spacecraft');
    });
    this.catchTrackSledBtn.addEventListener('click', () => {
      this.setCatchFollowTargetUI('sled');
      this.cb.onCatchFollowTargetChange('sled');
    });

    // Enable all preset stations
    this.q('#enable-all-btn').addEventListener('click', () => {
      this.registry.activateAllPresets();
    });

    // Custom equatorial anchor form
    const form = this.q('#custom-station-form') as HTMLFormElement;
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const nameEl = this.q('#custom-name') as HTMLInputElement;
      const lonEl = this.q('#custom-lon') as HTMLInputElement;
      const lon = Number(lonEl.value);
      if (!Number.isFinite(lon)) return;
      const created = this.registry.addCustom(nameEl.value, lon);
      nameEl.value = '';
      this.cb.onFlyToStationHub(created);
    });

    // Camera presets
    const getFocusStation = () =>
      this.registry.getById('guayaquil') ?? this.registry.getActive()[0] ?? this.registry.getAll()[0];
    this.q('#cam-guayaquil-hub').addEventListener('click', () => {
      this.cb.onFlyToStationHub(getFocusStation());
    });
    this.q('#cam-rotor-closeup').addEventListener('click', () => {
      this.cb.onFlyToRotorCloseUp(getFocusStation());
    });
    this.q('#cam-platform').addEventListener('click', () => {
      this.cb.onFlyToPlatform(getFocusStation());
    });
    this.q('#cam-global').addEventListener('click', () => {
      this.cb.onFlyToGlobalOverview();
    });
    this.q('#cam-reset-north').addEventListener('click', () => {
      this.cb.onResetNorth();
    });
    this.q('#cam-reset-tilt').addEventListener('click', () => {
      this.cb.onResetTilt();
    });
    this.q('#cam-reset-view').addEventListener('click', () => {
      this.cb.onResetView();
    });

    // Sky View controls
    this.pickGlobeBtnEl.addEventListener('click', () => {
      this.setPickModeUI(!this.pickMode);
      this.cb.onTogglePickMode(this.pickMode);
    });

    this.q('#sky-clamp-btn').addEventListener('click', () => {
      const clamped = Math.sign(this.skyLatDeg || 1) * 12.2;
      this.setSkyLocationUI(clamped, this.skyLonDeg);
      this.cb.onGroundLocationChange(clamped, this.skyLonDeg);
    });

    this.root.querySelectorAll('.sky-city-chip').forEach((chip) => {
      chip.addEventListener('click', () => {
        const lat = Number((chip as HTMLElement).dataset.lat);
        const lon = Number((chip as HTMLElement).dataset.lon);
        this.setSkyLocationUI(lat, lon);
        this.cb.onGroundLocationChange(lat, lon);
      });
    });

    const onLatLonInput = () => {
      const lat = Number(this.skyLatInputEl.value);
      const lon = Number(this.skyLonInputEl.value);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;
      this.setSkyLocationUI(Math.max(-90, Math.min(90, lat)), Math.max(-180, Math.min(180, lon)));
      this.cb.onGroundLocationChange(this.skyLatDeg, this.skyLonDeg);
    };
    this.skyLatInputEl.addEventListener('change', onLatLonInput);
    this.skyLonInputEl.addEventListener('change', onLatLonInput);

    this.skyEnterBtnEl.addEventListener('click', () => {
      if (this.groundSkyActive) {
        this.cb.onExitGroundSky();
      } else {
        this.cb.onEnterGroundSky();
      }
    });

    this.q('#sky-look-ring').addEventListener('click', () => this.cb.onGroundLookAt('ring'));
    this.q('#sky-look-sun').addEventListener('click', () => this.cb.onGroundLookAt('sun'));
    this.q('#sky-look-moon').addEventListener('click', () => this.cb.onGroundLookAt('moon'));

    this.skySolarSliderEl.addEventListener('input', () => {
      this.isLiveUTC = false;
      this.liveBtnEl.classList.remove('active');
      this.cb.onSetLocalSolarHours(Number(this.skySolarSliderEl.value));
    });
    this.root.querySelectorAll('.sky-time-chip').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.isLiveUTC = false;
        this.liveBtnEl.classList.remove('active');
        this.cb.onSetLocalSolarHours(Number((btn as HTMLElement).dataset.hr));
      });
    });

    this.root.querySelectorAll('.sky-warp-chip').forEach((btn) => {
      btn.addEventListener('click', () => {
        const w = Number((btn as HTMLElement).dataset.warp);
        this.setTimeWarpUI(w);
        this.cb.onTimeWarpChange(w);
      });
    });

    this.skyCompassBtnEl.addEventListener('click', () => {
      this.skyCompassVisible = !this.skyCompassVisible;
      this.skyCompassBtnEl.classList.toggle('active', this.skyCompassVisible);
      this.cb.onToggleSkyCompass(this.skyCompassVisible);
    });
  }

  setPickModeUI(enabled: boolean): void {
    this.pickMode = enabled;
    this.pickGlobeBtnEl.classList.toggle('active', enabled);
    this.pickGlobeBtnEl.textContent = enabled ? 'Picking on Globe… (Click to Done)' : 'Pick Point on Globe (±12.3° Band)';
    this.pickBannerEl.style.display = enabled ? 'block' : 'none';
  }

  setSkyLocationUI(latDeg: number, lonDeg: number): void {
    this.skyLatDeg = latDeg;
    this.skyLonDeg = lonDeg;
    this.skyLatInputEl.value = latDeg.toFixed(2);
    this.skyLonInputEl.value = lonDeg.toFixed(2);
    this.refreshSkyLos();
  }

  setGroundSkyModeUI(active: boolean): void {
    this.groundSkyActive = active;
    this.skyEnterBtnEl.textContent = active ? 'Exit to Orbit View' : 'Enter Ground Sky View';
    this.skyEnterBtnEl.classList.toggle('danger-btn', active);
    this.skyActiveControlsEl.style.display = active ? 'flex' : 'none';
    this.pickGlobeBtnEl.disabled = active;
    if (active) {
      this.setPickModeUI(false);
    }
    this.telGridEl.style.display = active ? 'none' : 'grid';
    this.skyTelGridEl.style.display = active ? 'grid' : 'none';
    if (active) {
      this.telExtraSection.innerHTML = '';
    }
  }

  private refreshSkyLos(): void {
    const vis = computeRingVisibility(this.skyLatDeg, this.skyLonDeg);
    if (vis.hasLineOfSight) {
      this.pickWarningEl.style.display = 'none';
      this.skyLosStatusEl.textContent = 'Line of Sight OK';
      this.skyLosStatusEl.className = 'mono green';
      this.skyLosPeakEl.textContent = `${vis.peakElevationDeg.toFixed(1)}° ${vis.directionLabel}`;
      this.skyLosArcEl.textContent = `${formatNumber(vis.visibleArcKm, 0)} km (±${vis.visibleLonHalfSpanDeg.toFixed(1)}°)`;
      this.skyLosRangeEl.textContent = `${formatNumber(vis.minSlantRangeKm, 1)} km`;
      this.skyEnterBtnEl.disabled = false;
    } else {
      this.pickWarningEl.style.display = 'flex';
      this.skyLosStatusEl.textContent = `Below Horizon (> ${MAX_RING_VISIBLE_LAT_DEG.toFixed(2)}°)`;
      this.skyLosStatusEl.className = 'mono danger-text';
      this.skyLosPeakEl.textContent = `${vis.peakElevationDeg.toFixed(1)}° (Hidden)`;
      this.skyLosArcEl.textContent = '0 km';
      this.skyLosRangeEl.textContent = `${formatNumber(vis.minSlantRangeKm, 1)} km`;
      this.skyEnterBtnEl.disabled = true;
    }
  }

  setFollowState(enabled: boolean): void {
    this.followEnabled = enabled;
    this.followBtnEl.classList.toggle('active', enabled);
  }

  setCatchFollowTargetUI(target: 'spacecraft' | 'sled'): void {
    this.catchTrackScBtn.classList.toggle('active', target === 'spacecraft');
    this.catchTrackSledBtn.classList.toggle('active', target === 'sled');
  }

  setMeasureUI(active: boolean): void {
    this.measureActive = active;
    const btn = this.root.querySelector('#top-measure-btn');
    if (btn) btn.classList.toggle('active', active);
  }

  private refreshQualityStatus(loading: boolean): void {
    if (loading) {
      const lbl = this.currentQuality === 'low' ? '2K' : this.currentQuality === 'high' ? '4K' : this.qualityClampedFrom8K ? '4K' : '8K';
      this.qualityStatusEl.textContent = `Loading ${lbl} Earth textures…`;
      return;
    }
    if (this.currentQuality === 'low') {
      this.qualityStatusEl.textContent = '2K textures (~1.6 MB) · Smooth on all devices';
    } else if (this.currentQuality === 'high') {
      this.qualityStatusEl.textContent = '4K textures (~4.0 MB) · Crisp tablet & laptop detail';
    } else if (this.qualityClampedFrom8K) {
      this.qualityStatusEl.textContent = 'GPU max texture < 8K · using 4K instead';
    } else {
      this.qualityStatusEl.textContent = '8K textures (~19.2 MB) · Full desktop detail';
    }
  }

  setQualityUI(tier: QualityTier, clampedFrom8K: boolean): void {
    this.currentQuality = tier;
    this.qualityClampedFrom8K = clampedFrom8K;
    this.topQualitySelectEl.value = tier;
    this.root.querySelectorAll('.quality-btn').forEach((btn) => {
      btn.classList.toggle('active', (btn as HTMLElement).dataset.quality === tier);
    });
    this.refreshQualityStatus(false);
  }

  setQualityLoading(loading: boolean, tier: QualityTier): void {
    this.currentQuality = tier;
    this.refreshQualityStatus(loading);
  }

  setTimeWarpUI(warp: number): void {
    this.timeWarp = warp;
    this.warpSliderEl.value = String(Math.log10(Math.max(1, Math.min(1000, warp))));
    this.warpValueEl.textContent = `${warp}×`;
    this.root.querySelectorAll('.warp-chip').forEach((c) => {
      c.classList.toggle('active', Number((c as HTMLElement).dataset.warp) === warp);
    });
    this.root.querySelectorAll('.sky-warp-chip').forEach((c) => {
      c.classList.toggle('active', Number((c as HTMLElement).dataset.warp) === warp);
    });
    void this.activeTab;
    void this.timeWarp;
  }

  private refreshStationControls(): void {
    const all = this.registry.getAll();
    const active = all.filter((s) => s.active);

    const populateSelect = (sel: HTMLSelectElement, list: readonly StationDef[], defaultId?: string) => {
      const prev = sel.value;
      sel.innerHTML = '';
      for (const s of list) {
        const opt = document.createElement('option');
        opt.value = s.id;
        opt.textContent = `${s.name} (${formatLonDeg(s.lonDeg)})${s.active ? '' : ' [auto-enable]'}`;
        sel.appendChild(opt);
      }
      if (list.some((s) => s.id === prev)) sel.value = prev;
      else if (defaultId && list.some((s) => s.id === defaultId)) sel.value = defaultId;
    };

    populateSelect(this.climberStationSel, active.length ? active : all, 'guayaquil');
    populateSelect(this.transitFromSel, active.length ? active : all, 'guayaquil');
    populateSelect(this.transitToSel, all, 'gabon');
    populateSelect(this.launchStationSel, active.length ? active : all, 'guayaquil');
    populateSelect(this.catchStationSel, active.length ? active : all, 'guayaquil');

    // Render station toggle cards
    this.stationListEl.innerHTML = '';
    for (const s of all) {
      const card = document.createElement('div');
      card.className = `station-item ${s.active ? 'is-active' : ''}`;
      card.innerHTML = `
        <div class="station-info">
          <div class="station-name">${s.name} <span class="mono station-lon">${formatLonDeg(s.lonDeg)}</span></div>
          <div class="station-region">${s.region}</div>
        </div>
        <div class="station-actions">
          <button class="chip sm" data-act="hub" title="Fly to Ring Station Hub">Hub</button>
          <button class="chip sm" data-act="sea" title="Fly to Offshore Ocean Platform">Sea</button>
          <button class="chip sm ${s.active ? 'active' : ''}" data-act="toggle">${s.active ? 'ON' : 'OFF'}</button>
          ${s.isCustom ? '<button class="chip sm danger" data-act="del" title="Remove custom anchor">×</button>' : ''}
        </div>
      `;
      card.querySelector('[data-act="toggle"]')?.addEventListener('click', () => {
        // Always keep at least 1 station active so scene has an anchor
        if (s.active && this.registry.getActive().length <= 1) return;
        this.registry.toggleActive(s.id);
      });
      card.querySelector('[data-act="hub"]')?.addEventListener('click', () => {
        if (!s.active) this.registry.setActive(s.id, true);
        this.cb.onFlyToStationHub(s);
      });
      card.querySelector('[data-act="sea"]')?.addEventListener('click', () => {
        if (!s.active) this.registry.setActive(s.id, true);
        this.cb.onFlyToPlatform(s);
      });
      card.querySelector('[data-act="del"]')?.addEventListener('click', () => {
        this.registry.removeCustom(s.id);
      });
      this.stationListEl.appendChild(card);
    }
  }

  update(
    simUtcMs: number,
    sunSubLatDeg: number,
    sunSubLonDeg: number,
    moonIllum: number,
    shadowFactor: number,
    tel: TelemetrySnapshot,
    activeScenario: ScenarioType | null,
    groundSkyTel?: GroundSkyTelemetry,
  ): void {
    this.utcTextEl.textContent = formatUTCISO(simUtcMs);
    if (this.isLiveUTC && document.activeElement !== this.utcInputEl) {
      this.utcInputEl.value = toDatetimeLocalValue(simUtcMs);
    }

    this.sunInfoEl.textContent = `${sunSubLatDeg.toFixed(1)}°, ${formatLonDeg(sunSubLonDeg)}`;
    this.moonInfoEl.textContent = `${Math.round(moonIllum * 100)}% lit`;
    if (shadowFactor > 0.85) {
      this.shadowBadgeEl.textContent = 'Sunlight';
      this.shadowBadgeEl.style.color = '#fbbf24';
    } else if (shadowFactor > 0.05) {
      this.shadowBadgeEl.textContent = 'Penumbra';
      this.shadowBadgeEl.style.color = '#fb923c';
    } else {
      this.shadowBadgeEl.textContent = 'Earth Umbra';
      this.shadowBadgeEl.style.color = '#60a5fa';
    }

    if (groundSkyTel && groundSkyTel.active) {
      const hr = Math.floor(groundSkyTel.localSolarHours);
      const min = Math.floor((groundSkyTel.localSolarHours - hr) * 60);
      const pad = (n: number) => String(n).padStart(2, '0');
      if (document.activeElement !== this.skySolarSliderEl) {
        this.skySolarSliderEl.value = groundSkyTel.localSolarHours.toFixed(2);
      }
      this.skySolarTextEl.textContent = `${pad(hr)}:${pad(min)}`;

      this.telTitleEl.textContent = 'Ground Sky View';
      this.telPhaseEl.textContent =
        groundSkyTel.sunElDeg > 6
          ? 'Daylight'
          : groundSkyTel.sunElDeg > -6
            ? 'Golden Hour / Civil Twilight'
            : groundSkyTel.sunElDeg > -18
              ? 'Nautical / Astronomical Twilight'
              : 'Night Sky';
      this.telElapsedEl.textContent = `${pad(hr)}:${pad(min)} LST`;

      this.skyTelCoordsEl.textContent = `${formatLatDeg(groundSkyTel.latDeg)}, ${formatLonDeg(groundSkyTel.lonDeg)}`;
      this.skyTelLookEl.textContent = `${groundSkyTel.lookAzDeg.toFixed(0)}° / ${groundSkyTel.lookElDeg.toFixed(1)}°`;
      this.skyTelFovEl.textContent = `${groundSkyTel.fovDeg.toFixed(1)}°`;
      this.skyTelSunEl.textContent = `${groundSkyTel.sunElDeg.toFixed(1)}° (Az ${groundSkyTel.sunAzDeg.toFixed(0)}°)`;
      this.skyTelMoonEl.textContent = `${groundSkyTel.moonElDeg.toFixed(1)}° (${groundSkyTel.moonIllumPct}% lit)`;
      this.skyTelRingEl.textContent = `Peak ${groundSkyTel.ringPeakElDeg.toFixed(1)}° · ${groundSkyTel.ringSunlitPct}% Sunlit`;
      return;
    }

    const active = activeScenario !== null;
    this.followBtnEl.disabled = !active;
    this.stopBtnEl.disabled = !active;
    this.catchTargetRowEl.style.display = activeScenario === 'catch' ? 'flex' : 'none';
    this.scenarioStatusEl.textContent = active
      ? tel.phaseLabel
      : 'Idle — Only inner rotor active (8.5 km/s)';
    this.progressBarEl.style.width = `${(Math.max(0, Math.min(1, tel.progress01)) * 100).toFixed(1)}%`;

    // Telemetry card
    this.telTitleEl.textContent = tel.sourceLabel;
    this.telPhaseEl.textContent = tel.phaseLabel;
    this.telElapsedEl.textContent = active ? `T+${formatDuration(tel.elapsedS)}` : 'LIVE';

    this.telVelMS.textContent = `${formatNumber(tel.speedMS, 1)} m/s`;
    this.telVelSub.textContent = `${formatNumber(tel.speedKMH, 0)} km/h · ${tel.speedKMS.toFixed(3)} km/s`;
    this.telAccel.textContent = `${tel.accelMS2.toFixed(2)} m/s² (${tel.accelG.toFixed(2)} g)`;
    this.telAlt.textContent = tel.altitudeKM >= 1000
      ? `${formatNumber(tel.altitudeKM, 1)} km`
      : `${tel.altitudeKM.toFixed(2)} km (${Math.round(tel.altitudeM).toLocaleString('en-US')} m)`;

    this.telLocalG.textContent = `${tel.localGravityMS2.toFixed(2)} m/s² (${tel.localGravityG.toFixed(2)} g)`;
    this.telPerceivedG.textContent = `${tel.perceivedAccelMS2.toFixed(2)} m/s² (${tel.perceivedG.toFixed(2)} g)`;
    this.telRho.textContent = `${formatScientific(tel.densityKgM3, 3)} kg/m³`;
    this.telPress.textContent = `${formatScientific(tel.pressurePa, 3)} Pa`;
    this.telRotor.textContent = `${tel.rotorSpeedKMS.toFixed(3)} km/s (Eastward)`;

    if (tel.scenarioType === 'climber') {
      this.telDynQRow.style.display = '';
      this.telDynQ.textContent = `${formatNumber(tel.dynamicPressurePa, 0)} Pa`;
    } else {
      this.telDynQRow.style.display = 'none';
    }

    // Extra scenario telemetry blocks
    if (tel.scenarioType === 'catch') {
      const eGJ = (tel.regeneratedEnergyJ ?? 0) / 1e9;
      const eMWh = (tel.regeneratedEnergyJ ?? 0) / 3.6e9;
      const pGW = (tel.regenPowerW ?? 0) / 1e9;
      const closingMS = tel.closingSpeedMS ?? 0;
      const sepM = tel.separationM ?? 0;
      const vertM = tel.verticalClearanceM ?? 0;
      const sledMS = tel.sledSpeedMS ?? 0;
      const sepText = sepM >= 1000 ? `${formatNumber(sepM / 1000, 2)} km` : `${formatNumber(sepM, 1)} m`;
      const vertText = vertM >= 1000 ? `${formatNumber(vertM / 1000, 2)} km` : `${formatNumber(vertM, 1)} m`;
      const dvClass = closingMS < 0.5 ? 'mono green' : 'mono';
      this.telExtraSection.innerHTML = `
        <div class="extra-row"><span>Catch-Sled Speed</span><span class="mono">${formatNumber(sledMS, 1)} m/s (${(sledMS / 1000).toFixed(3)} km/s)</span></div>
        <div class="extra-row"><span>Closing Speed (Δv)</span><span class="${dvClass}">${formatNumber(closingMS, 1)} m/s</span></div>
        <div class="extra-row"><span>Track Separation</span><span class="mono">${sepText}</span></div>
        <div class="extra-row"><span>Vertical Clearance</span><span class="mono">${vertText}</span></div>
        <div class="extra-row"><span>Regen Power</span><span class="mono green">${pGW.toFixed(2)} GW</span></div>
        <div class="extra-row"><span>Energy Recuperated</span><span class="mono green">${eGJ.toFixed(1)} GJ (${eMWh.toFixed(1)} MWh)</span></div>
      `;
    } else if (tel.orbitalRegime) {
      this.telExtraSection.innerHTML = `
        <div class="extra-row"><span>Regime</span><span class="mono cyan">${tel.orbitalRegime}</span></div>
        <div class="extra-row"><span>Periapsis</span><span class="mono">${formatNumber(tel.periapsisKm ?? 0, 1)} km</span></div>
        <div class="extra-row"><span>Apoapsis</span><span class="mono">${tel.apoapsisKm === null || tel.apoapsisKm === undefined ? '∞ (Escape)' : `${formatNumber(tel.apoapsisKm, 1)} km`}</span></div>
        <div class="extra-row"><span>Eccentricity</span><span class="mono">${(tel.eccentricity ?? 0).toFixed(4)}</span></div>
      `;
    } else if (tel.remainingDistanceKM !== undefined) {
      this.telExtraSection.innerHTML = `
        <div class="extra-row"><span>Remaining Distance</span><span class="mono">${formatNumber(tel.remainingDistanceKM, 1)} km</span></div>
      `;
    } else {
      this.telExtraSection.innerHTML = '';
    }
  }
}
