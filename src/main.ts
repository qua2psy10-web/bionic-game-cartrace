import * as THREE from 'three';
import './style.css';
import {
  createTrack, buildTrackMeshes, buildDecorations, locateOnTrack, forwardDelta,
  type TrackData,
} from './track';
import { COURSES, type CourseDef } from './courses';
import { buildKart, createKartState, KART_COLORS, type KartState, type KartVisual } from './kart';
import { RACERS, DIFFICULTY_SKILL, type RacerDef, type Mode, type Difficulty } from './racers';
import { ITEM_DEFS, drawItem } from './items';
import { createInput, bindKeyboard, bindTouchButton, bindAxisLever, isTouchDevice, type InputState } from './input';
import { AiDriver } from './ai';
import { SoundEngine } from './audio';

const LAPS = 3;
const DRAG = 1.6; // passive deceleration (m/s^2)
const BRAKE_DECEL = 36;
const OFFROAD_MAX_FACTOR = 0.55;
const GP_POINTS = [10, 9, 8, 7, 6, 5, 4, 3];

interface Racer {
  state: KartState;
  ai: AiDriver | null;
}

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

let track: TrackData = createTrack(COURSES[0]);
const input: InputState = createInput();
const sound = new SoundEngine();

// ---------- Selection (setup screen) ----------
let selectedRacer: RacerDef = RACERS[0];
let selectedCourse: CourseDef = COURSES[0];
let selectedMode: Mode = 'quick';
let selectedDifficulty: Difficulty = 'normal';
let selectedColorIndex = 0; // index into KART_COLORS; kept in sync with the racer by default
let touchSteerMode: 'lever' | 'buttons' = (localStorage.getItem('turbo-circuit-steer-mode') as 'lever' | 'buttons') === 'buttons' ? 'buttons' : 'lever';
let touchSteerTarget = 0; // raw lever value, smoothed into touchSteer each frame
let throttleTarget = 0; // vertical lever: + gas, - brake
let throttle = 0; // smoothed throttle/brake (-1..1)

// ---------- Renderer / scene ----------
const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
const isMobile = isTouchDevice() || window.innerWidth < 900;
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
document.getElementById('game')!.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(selectedCourse.skyColor);
scene.fog = new THREE.Fog(selectedCourse.fogColor, 140, 380);

const camera = new THREE.PerspectiveCamera(62, window.innerWidth / window.innerHeight, 0.1, 800);

const hemi = new THREE.HemisphereLight(0xbfe3ff, 0x7dbb5a, selectedCourse.hemiIntensity);
scene.add(hemi);
const sun = new THREE.DirectionalLight(selectedCourse.sunColor, selectedCourse.sunIntensity);
sun.castShadow = true;
sun.shadow.mapSize.setScalar(isMobile ? 1024 : 2048);
sun.shadow.camera.left = -55; sun.shadow.camera.right = 55;
sun.shadow.camera.top = 55; sun.shadow.camera.bottom = -55;
sun.shadow.camera.near = 10;
sun.shadow.camera.far = 260;
sun.shadow.bias = -0.0004;
scene.add(sun, sun.target);

// ---------- Player / AI visuals ----------
let playerVisual: KartVisual = buildKart(selectedRacer.bodyColor, selectedRacer.driverColor);
scene.add(playerVisual.group);

const aiVisuals: KartVisual[] = KART_COLORS.map((c) => {
  const v = buildKart(c.body, c.driver);
  v.group.visible = false;
  scene.add(v.group);
  return v;
});

function setPlayerVisual(): void {
  const palette = KART_COLORS[selectedColorIndex];
  scene.remove(playerVisual.group);
  playerVisual = buildKart(palette.body, selectedRacer.driverColor);
  scene.add(playerVisual.group);
}

let worldGroup: THREE.Group | null = null;
let itemBoxes: { mesh: THREE.Mesh; index: number; cooldown: number }[] = [];
let hazards: { kind: 'banana' | 'oil'; mesh: THREE.Mesh; active: boolean }[] = [];
let zap: { mesh: THREE.Mesh; target: Racer | null; dir: THREE.Vector3; life: number } | null = null;

function disposeGroup(group: THREE.Group): void {
  group.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (mesh.geometry) mesh.geometry.dispose();
    const mat = (mesh.material as THREE.Material | THREE.Material[] | undefined);
    if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
    else if (mat) mat.dispose();
  });
}

function loadCourse(def: CourseDef): void {
  track = createTrack(def);
  if (worldGroup) { scene.remove(worldGroup); disposeGroup(worldGroup); }
  worldGroup = new THREE.Group();
  worldGroup.add(buildTrackMeshes(track));
  worldGroup.add(buildDecorations(track));
  scene.add(worldGroup);
  scene.background = new THREE.Color(def.skyColor);
  scene.fog = new THREE.Fog(def.fogColor, 140, 380);
  sun.intensity = def.sunIntensity;
  sun.color.set(def.sunColor);
  hemi.intensity = def.hemiIntensity;
  buildItemBoxes();
  updateMinimapBounds();
}

// ---------- Race state ----------
type Phase = 'title' | 'setup' | 'countdown' | 'racing' | 'paused' | 'finished';
let phase: Phase = 'title';
let phaseBeforePause: Phase = 'racing';
let countdownLeft = 0;
let lastCountdownShown = -1;
let raceTime = 0;
let lapStartTime = 0;
let bestLap: number | null = null;
let touchSteer = 0;
let smoothedSteer = 0; // lag-filtered steering: makes turning feel gradual, not snappy
let fpsAccum = 0; let fpsFrames = 0; let fpsTimer = 0;

let racers: Racer[] = [];
let player: KartState = createKartState(new THREE.Vector3(), 0, playerVisual);
let gpLeg = 0;
let gpPoints: number[] = [];

function placeOnGrid(state: KartState, gridIndex: number): void {
  const n = track.sampleCount;
  const idx = (n - 16 - gridIndex * 8) % n;
  const lateral = gridIndex % 2 === 0 ? -2.6 : 2.6;
  const p = track.points[idx];
  const nrm = track.normals[idx];
  state.position.set(p.x + nrm.x * lateral, 0, p.z + nrm.z * lateral);
  state.heading = Math.atan2(track.tangents[idx].x, track.tangents[idx].z);
  state.speed = 0; state.driftCharge = 0; state.boostTime = 0; state.finished = false;
  smoothedSteer = 0;
  state.spinTime = 0; state.spinAngle = 0; state.starTime = 0; state.coinTime = 0; state.item = null;
  state.totalProgress = idx - n; // just behind the start line
  state.lap = 1; state.trackIndex = idx; state.padCooldown.clear();
}

function currentCourse(): CourseDef {
  return selectedMode === 'grandprix' ? COURSES[gpLeg] : selectedCourse;
}

function setupRace(): void {
  const def = currentCourse();
  loadCourse(def);
  player = createKartState(new THREE.Vector3(), 0, playerVisual);
  playerVisual.group.visible = true;
  racers = [{ state: player, ai: null }];

  if (selectedMode !== 'timeattack') {
    const [lo, hi] = selectedMode === 'cpu'
      ? DIFFICULTY_SKILL[selectedDifficulty]
      : DIFFICULTY_SKILL.normal;
    const lanes = [-2.6, 2.6, -1.2, 1.2, -3.4, 3.4, 0];
    for (let i = 0; i < 7; i++) {
      const visual = aiVisuals[(i + 1) % aiVisuals.length];
      visual.group.visible = true;
      const state = createKartState(new THREE.Vector3(), 0, visual);
      const gridSlot = i < 3 ? i : i + 1; // player takes slot 3
      placeOnGrid(state, gridSlot);
      const skill = lo + Math.random() * (hi - lo);
      racers.push({ state, ai: new AiDriver(track, state.trackIndex, skill, lanes[i]) });
    }
  } else {
    for (const v of aiVisuals) v.group.visible = false;
  }

  placeOnGrid(player, 3);
  hazards = [];
  zap = null;
  raceTime = 0; lapStartTime = 0; bestLap = null;
  syncVisual(player);
  for (const r of racers) if (r.ai) syncVisual(r.state);
  updateHud();
}

function parkPlayerOnGrid(): void {
  // Menu backdrop: park the player kart at the start line.
  const state = createKartState(new THREE.Vector3(), 0, playerVisual);
  placeOnGrid(state, 3);
  player = state;
  playerVisual.group.visible = true;
  for (const v of aiVisuals) v.group.visible = false;
  syncVisual(player);
}

function syncVisual(state: KartState): void {
  state.visual.group.position.copy(state.position);
  state.visual.group.rotation.set(0, state.heading + state.spinAngle, 0);
}

// ---------- Player physics ----------
function spinPlayer(seconds: number): void {
  if (player.starTime > 0 || player.spinTime > 0) return;
  player.spinTime = seconds;
  sound.bump();
}

function updatePlayer(dt: number): void {
  const steerInput = input.steer !== 0 ? input.steer : touchSteer;
  const stats = selectedRacer;

  if (player.boostTime > 0) player.boostTime -= dt;
  if (player.starTime > 0) player.starTime -= dt;
  if (player.coinTime > 0) player.coinTime -= dt;
  for (const [k, v] of [...player.padCooldown]) {
    const remaining = v - dt;
    if (remaining <= 0) player.padCooldown.delete(k); else player.padCooldown.set(k, remaining);
  }

  // Spinning: no control, decay to a stop, visual whirl.
  if (player.spinTime > 0) {
    player.spinTime -= dt;
    player.spinAngle += dt * 12;
    player.speed = Math.max(0, player.speed - 40 * dt);
    syncVisual(player);
    if (player.spinTime <= 0) player.spinAngle = 0;
    return;
  }

  const wantsDrift = input.drift && Math.abs(steerInput) > 0.15 && player.speed > 8 && !player.finished;
  if (wantsDrift && !player.drifting) player.drifting = true;
  if (!wantsDrift && player.drifting) {
    player.drifting = false;
    if (player.driftCharge >= 0.85) { player.boostTime = 3.2; player.boostPower = 1.45; sound.boost(); }
    else if (player.driftCharge >= 0.35) { player.boostTime = 1.8; player.boostPower = 1.28; sound.boost(); }
    player.driftCharge = 0;
  }
  if (player.drifting) player.driftCharge = Math.min(1, player.driftCharge + dt / 1.1);

  const boosting = player.boostTime > 0;
  const loc = locateOnTrack(track, player.position, player.trackIndex);
  const onRoad = Math.abs(loc.lateral) <= track.halfWidth;
  const maxSpeed = stats.maxSpeed * (boosting ? player.boostPower : 1) * (player.coinTime > 0 ? 1.08 : 1) * (onRoad ? 1 : OFFROAD_MAX_FACTOR);
  const accel = stats.accel * (boosting ? 1.5 : 1) * (player.coinTime > 0 ? 1.15 : 1);

  // Merge keyboard (binary) and the vertical throttle lever (analog).
  const gasInput = Math.max(input.accel ? 1 : 0, Math.max(0, throttle));
  const brakeInput = Math.max(input.brake ? 1 : 0, Math.max(0, -throttle));
  if (gasInput > 0 && !player.finished) player.speed += accel * gasInput * dt;
  if (brakeInput > 0) player.speed -= BRAKE_DECEL * brakeInput * dt;
  const drag = DRAG + (onRoad ? 0 : 6) + (player.drifting ? 2.2 : 0);
  player.speed -= Math.sign(player.speed) * Math.min(Math.abs(player.speed), drag * dt);
  player.speed = THREE.MathUtils.clamp(player.speed, -6, maxSpeed);

  // Steering lag: the effective steer angle eases toward the input instead of
  // snapping, so the kart feels heavier and turns gradually.
  smoothedSteer += (steerInput - smoothedSteer) * (1 - Math.exp(-dt * 3.0));
  const speedFactor = THREE.MathUtils.clamp(Math.abs(player.speed) / stats.maxSpeed, 0, 1);
  // Strong speed falloff: steering fades out as speed rises, so full-lock
  // at high speed no longer whips the kart around.
  const steerRate = stats.steer * (1 - 0.65 * Math.pow(speedFactor, 1.2)) * (player.drifting ? 1.1 : 1);
  if (Math.abs(player.speed) > 0.5) {
    // Camera looks along forward, so on screen "right" is the -perpendicular
    // side: increasing heading turns screen-left, hence subtract.
    player.heading -= smoothedSteer * steerRate * dt * Math.sign(player.speed);
  }

  const forward = new THREE.Vector3(Math.sin(player.heading), 0, Math.cos(player.heading));
  player.position.addScaledVector(forward, player.speed * dt);

  const after = locateOnTrack(track, player.position, loc.index);
  const delta = forwardDelta(loc.index, after.index, track.sampleCount);
  if (Math.abs(delta) <= track.sampleCount / 4) player.totalProgress += delta;
  player.trackIndex = after.index;
  const newLap = Math.min(LAPS, Math.max(1, Math.floor(player.totalProgress / track.sampleCount) + 1));
  if (newLap !== player.lap) {
    const lapTime = raceTime - lapStartTime;
    if (newLap > 1 && lapTime > 5) {
      bestLap = bestLap === null ? lapTime : Math.min(bestLap, lapTime);
      const key = `turbo-circuit-best-lap-${track.def.id}`;
      const prev = Number(localStorage.getItem(key) ?? 'Infinity');
      if (lapTime < prev) localStorage.setItem(key, String(lapTime));
    }
    lapStartTime = raceTime;
    player.lap = newLap;
  }

  if (Math.abs(after.lateral) > track.halfWidth + 1.2) {
    const centre = track.points[after.index];
    const nrm = track.normals[after.index];
    const clamped = track.halfWidth + 1.2;
    player.position.set(centre.x + nrm.x * clamped * Math.sign(after.lateral), 0, centre.z + nrm.z * clamped * Math.sign(after.lateral));
    if (player.speed > 14) sound.bump();
    player.speed = Math.min(player.speed, 11);
  }

  for (const pad of track.boostPads) {
    if (player.padCooldown.has(pad.index) || !onRoad) continue;
    const dist = Math.abs(forwardDelta(pad.index, after.index, track.sampleCount));
    if (dist <= pad.halfLength) {
      player.boostTime = 1.4; player.boostPower = 1.3; player.padCooldown.set(pad.index, 2.5); sound.boost();
    }
  }

  syncVisual(player);
  player.visual.setSteer(-smoothedSteer * 0.45); // wheel pivot: +rotation = screen-left
  player.visual.setFlames(player.drifting || boosting, player.drifting ? player.driftCharge >= 0.85 : player.boostPower >= 1.4);
  player.visual.group.rotation.z = player.drifting ? -steerInput * 0.14 : 0;

  if (!player.finished && player.totalProgress >= track.sampleCount * LAPS) {
    player.finished = true;
    player.finishTime = raceTime;
    finishRace();
  }
}

function respawnPlayer(): void {
  const loc = locateOnTrack(track, player.position, player.trackIndex);
  player.position.copy(track.points[loc.index]);
  player.heading = Math.atan2(track.tangents[loc.index].x, track.tangents[loc.index].z);
  player.speed = 0; player.driftCharge = 0; player.boostTime = 0;
  syncVisual(player);
}

// ---------- Items ----------
function buildItemBoxes(): void {
  itemBoxes = [];
  const fractions = [0.06, 0.18, 0.32, 0.45, 0.58, 0.7, 0.83, 0.94];
  for (const f of fractions) {
    const index = Math.round(f * track.sampleCount) % track.sampleCount;
    const mesh = new THREE.Mesh(
      new THREE.BoxGeometry(1.7, 1.7, 0.45),
      new THREE.MeshBasicMaterial({ color: 0xffc93c, transparent: true, opacity: 0.9 }),
    );
    mesh.position.copy(track.points[index]).y = 1.25;
    worldGroup?.add(mesh);
    itemBoxes.push({ mesh, index, cooldown: 0 });
  }
}

function playerRank(): number {
  return [...racers].sort((a, b) => b.state.totalProgress - a.state.totalProgress).indexOf(racers[0]) + 1;
}

function updateItemBoxes(dt: number, elapsed: number): void {
  for (const [i, box] of itemBoxes.entries()) {
    if (box.cooldown > 0) {
      box.cooldown -= dt;
      box.mesh.visible = box.cooldown <= 0;
      continue;
    }
    box.mesh.rotation.y += dt * 2;
    box.mesh.position.y = 1.25 + Math.sin(elapsed * 3 + i) * 0.15;
    if (player.position.distanceTo(box.mesh.position) < 2.3 && player.item === null) {
      player.item = drawItem(playerRank());
      box.cooldown = 3;
      box.mesh.visible = false;
      sound.pickup();
    }
  }
}

function dropHazard(kind: 'banana' | 'oil', position: THREE.Vector3): void {
  const mesh = kind === 'banana'
    ? new THREE.Mesh(new THREE.TorusGeometry(0.45, 0.16, 8, 12, Math.PI), new THREE.MeshLambertMaterial({ color: 0xffd23c }))
    : new THREE.Mesh(new THREE.CylinderGeometry(1.5, 1.5, 0.08, 16), new THREE.MeshLambertMaterial({ color: 0x1a1a1f }));
  if (kind === 'banana') { mesh.rotation.x = Math.PI / 2; mesh.position.y = 0.35; }
  else mesh.position.y = 0.06;
  mesh.position.x = position.x;
  mesh.position.z = position.z;
  scene.add(mesh);
  hazards.push({ kind, mesh, active: true });
}

function dropBehind(kind: 'banana' | 'oil'): void {
  const back = new THREE.Vector3(Math.sin(player.heading), 0, Math.cos(player.heading)).multiplyScalar(-2.2);
  dropHazard(kind, player.position.clone().add(back));
}

function spawnZap(): void {
  if (zap) return;
  const mesh = new THREE.Mesh(
    new THREE.SphereGeometry(0.45, 12, 10),
    new THREE.MeshBasicMaterial({ color: 0xffd23c }),
  );
  mesh.position.copy(player.position).y = 1;
  scene.add(mesh);
  // Target the nearest AI ahead (within 200 samples), else fly straight.
  const candidates = racers
    .filter((r) => r.ai && r.state.totalProgress > player.totalProgress && r.state.totalProgress - player.totalProgress < 200)
    .sort((a, b) => a.state.totalProgress - b.state.totalProgress);
  zap = {
    mesh,
    target: candidates[0] ?? null,
    dir: new THREE.Vector3(Math.sin(player.heading), 0, Math.cos(player.heading)),
    life: 4,
  };
}

function updateZap(dt: number): void {
  if (!zap) return;
  zap.life -= dt;
  const speed = 30;
  if (zap.target && zap.target.state.spinTime <= 0) {
    const toTarget = zap.target.state.position.clone().sub(zap.mesh.position);
    toTarget.y = 0;
    if (toTarget.lengthSq() > 0.01) zap.dir.copy(toTarget.normalize());
  }
  zap.mesh.position.addScaledVector(zap.dir, speed * dt);
  zap.mesh.position.y = 1 + Math.sin(zap.mesh.position.x * 2) * 0.1;
  for (const r of racers) {
    if (r.ai && r.state.position.distanceTo(zap.mesh.position) < 1.8) {
      r.state.spinTime = 1.2;
      scene.remove(zap.mesh);
      zap = null;
      sound.bump();
      return;
    }
  }
  if (zap.life <= 0) { scene.remove(zap.mesh); zap = null; }
}

function updateHazards(): void {
  for (const h of hazards) {
    if (!h.active) continue;
    const hitRadius = h.kind === 'banana' ? 1.3 : 1.7;
    if (player.starTime <= 0 && player.position.distanceTo(h.mesh.position) < hitRadius) {
      spinPlayer(h.kind === 'banana' ? 1.1 : 0.9);
      h.active = false;
      scene.remove(h.mesh);
      continue;
    }
    for (const r of racers) {
      if (r.ai && r.state.position.distanceTo(h.mesh.position) < hitRadius) {
        r.state.spinTime = 1.1;
        h.active = false;
        scene.remove(h.mesh);
        break;
      }
    }
  }
}

function useItem(): void {
  if (!player.item || phase !== 'racing') return;
  const item = player.item;
  player.item = null;
  sound.boost();
  switch (item) {
    case 'turbo': player.boostTime = 2.2; player.boostPower = 1.35; break;
    case 'star': player.starTime = 3.5; player.boostTime = 1.5; player.boostPower = 1.25; break;
    case 'zap': spawnZap(); break;
    case 'banana': dropBehind('banana'); break;
    case 'lightning':
      for (const r of racers) if (r.ai) r.ai.slowTime = 2.5;
      player.boostTime = 1.5; player.boostPower = 1.3;
      break;
    case 'oil': dropBehind('oil'); break;
    case 'coin': player.coinTime = 10; break;
  }
}

/** Simple AI item behaviour: zap the player when close behind, drop bananas when ahead. */
function updateAiItems(dt: number): void {
  if (selectedMode === 'timeattack') return;
  for (const r of racers) {
    if (!r.ai) continue;
    r.ai.itemCooldown -= dt;
    if (r.ai.itemCooldown > 0) continue;
    r.ai.itemCooldown = 9 + Math.random() * 9;
    const gap = player.totalProgress - r.state.totalProgress; // >0: AI is behind
    if (gap > 15 && gap < 160 && player.starTime <= 0) {
      spinPlayer(1.1);
    } else if (gap < -20 && gap > -90) {
      const behind = new THREE.Vector3(Math.sin(r.state.heading), 0, Math.cos(r.state.heading)).multiplyScalar(-5);
      dropHazard('banana', r.state.position.clone().add(behind));
    }
  }
}

function resolveKartCollisions(): void {
  for (const r of racers) {
    if (!r.ai) continue;
    const d = player.position.distanceTo(r.state.position);
    if (d > 0.01 && d < 2.1) {
      if (player.starTime > 0) {
        // Starlight: shove the AI backwards.
        r.ai!.progress -= 4;
        r.state.speed = Math.max(0, r.state.speed - 8);
      } else {
        const push = player.position.clone().sub(r.state.position).normalize().multiplyScalar(2.1 - d);
        player.position.add(push);
        player.speed *= 0.82;
      }
    }
  }
}

// ---------- HUD / overlays ----------
const hudEl = $('hud');
const posEl = $('pos');
const lapEl = $('lap');
const speedEl = $('speed');
const timeEl = $('time');
const gaugeEl = $('gauge-fill');
const gaugeLabelEl = $('gauge-label');
const itemSlotEl = $('item-slot');
const minimap = $('minimap') as HTMLCanvasElement;
const centerMsg = $('center-msg');
const titleEl = $('title-screen');
const setupEl = $('setup-screen');
const finishEl = $('finish-screen');
const pauseEl = $('pause-screen');
const finishTitle = $('finish-title');
const finishDetail = $('finish-detail');
const standingsEl = $('standings');
const hintEl = $('hint');
const bestLapEl = $('best-lap');

let mmBounds = { minX: 0, maxX: 1, minZ: 0, maxZ: 1 };
function updateMinimapBounds(): void {
  mmBounds = track.points.reduce(
    (b, p) => ({ minX: Math.min(b.minX, p.x), maxX: Math.max(b.maxX, p.x), minZ: Math.min(b.minZ, p.z), maxZ: Math.max(b.maxZ, p.z) }),
    { minX: Infinity, maxX: -Infinity, minZ: Infinity, maxZ: -Infinity },
  );
}
const mmCtx = minimap.getContext('2d')!;
function mmPoint(p: THREE.Vector3): [number, number] {
  const pad = 10;
  const x = pad + ((p.x - mmBounds.minX) / (mmBounds.maxX - mmBounds.minX)) * (minimap.width - pad * 2);
  const y = pad + ((p.z - mmBounds.minZ) / (mmBounds.maxZ - mmBounds.minZ)) * (minimap.height - pad * 2);
  return [x, y];
}

function drawMinimap(): void {
  mmCtx.clearRect(0, 0, minimap.width, minimap.height);
  mmCtx.beginPath();
  for (let i = 0; i <= track.sampleCount; i += 8) {
    const [x, y] = mmPoint(track.points[i % track.sampleCount]);
    if (i === 0) mmCtx.moveTo(x, y); else mmCtx.lineTo(x, y);
  }
  mmCtx.strokeStyle = 'rgba(255,255,255,0.85)';
  mmCtx.lineWidth = 3;
  mmCtx.stroke();
  for (const r of racers) {
    if (r === racers[0]) continue;
    const [x, y] = mmPoint(r.state.position);
    mmCtx.fillStyle = '#f59e0b';
    mmCtx.beginPath(); mmCtx.arc(x, y, 3.5, 0, Math.PI * 2); mmCtx.fill();
  }
  const [px, py] = mmPoint(player.position);
  mmCtx.fillStyle = '#fff';
  mmCtx.strokeStyle = '#111';
  mmCtx.lineWidth = 2;
  mmCtx.beginPath(); mmCtx.arc(px, py, 5, 0, Math.PI * 2); mmCtx.fill(); mmCtx.stroke();
}

function formatTime(s: number): string {
  const m = Math.floor(s / 60);
  return `${m}:${(s % 60).toFixed(2).padStart(5, '0')}`;
}

function updateHud(): void {
  const sorted = [...racers].sort((a, b) => b.state.totalProgress - a.state.totalProgress);
  const rank = sorted.indexOf(racers[0]) + 1;
  posEl.textContent = selectedMode === 'timeattack' ? 'TIME ATTACK' : `${rank} / ${racers.length}`;
  lapEl.textContent = `${Math.min(player.lap, LAPS)} / ${LAPS}`;
  speedEl.textContent = String(Math.round(Math.abs(player.speed) * 3.6));
  timeEl.textContent = formatTime(raceTime);
  bestLapEl.textContent = bestLap !== null ? `ベストラップ ${formatTime(bestLap)}` : '';

  if (player.item) {
    itemSlotEl.innerHTML = `${ITEM_DEFS[player.item].icon}<small>${ITEM_DEFS[player.item].japaneseName}</small>`;
  } else {
    itemSlotEl.innerHTML = '🎁<small>空</small>';
  }

  if (player.spinTime > 0) {
    gaugeEl.style.width = '100%'; gaugeEl.style.background = '#ff5d5d';
    gaugeLabelEl.textContent = 'スピン中…！';
  } else if (player.starTime > 0) {
    gaugeEl.style.width = `${(player.starTime / 3.5) * 100}%`; gaugeEl.style.background = '#ffd23c';
    gaugeLabelEl.textContent = '⭐ スターライト！';
  } else if (player.boostTime > 0) {
    gaugeEl.style.width = `${Math.min(100, (player.boostTime / 3.2) * 100)}%`;
    gaugeEl.style.background = player.boostPower >= 1.4 ? '#ff7a1a' : '#ffb830';
    gaugeLabelEl.textContent = player.boostPower >= 1.4 ? 'SUPER TURBO!' : 'ターボ！';
  } else if (player.drifting) {
    gaugeEl.style.width = `${player.driftCharge * 100}%`;
    gaugeEl.style.background = player.driftCharge >= 0.85 ? '#ff7a1a' : '#35c4ff';
    gaugeLabelEl.textContent = player.driftCharge >= 0.85 ? 'スーパーターボ準備OK！' : 'ドリフト中…';
  } else if (player.coinTime > 0) {
    gaugeEl.style.width = `${(player.coinTime / 10) * 100}%`; gaugeEl.style.background = '#ffd23c';
    gaugeLabelEl.textContent = '🪙 コイン効果中';
  } else {
    gaugeEl.style.width = '0%';
    gaugeLabelEl.textContent = '';
  }
}

function finishRace(): void {
  phase = 'finished';
  sound.finish();
  const sorted = [...racers].sort((a, b) => b.state.totalProgress - a.state.totalProgress);
  const rank = sorted.indexOf(racers[0]) + 1;
  const rankText = ['1st', '2nd', '3rd'][rank - 1] ?? `${rank}th`;
  $('btn-next').classList.add('hidden');
  standingsEl.innerHTML = '';

  if (selectedMode === 'grandprix') {
    if (gpPoints.length !== racers.length) gpPoints = racers.map(() => 0);
    sorted.forEach((r, i) => { gpPoints[racers.indexOf(r)] += GP_POINTS[i] ?? 1; });
    if (gpLeg < COURSES.length - 1) {
      finishTitle.textContent = `${rankText} ・ ${track.def.japaneseName} 終了！`;
      finishDetail.textContent = `タイム ${formatTime(raceTime)} ・ 次: ${COURSES[gpLeg + 1].japaneseName}`;
      $('btn-next').classList.remove('hidden');
    } else {
      const order = racers.map((r, i) => ({ r, pts: gpPoints[i] })).sort((a, b) => b.pts - a.pts);
      const playerPts = gpPoints[0];
      const champion = order[0].r === racers[0];
      finishTitle.textContent = champion ? '🏆 グランプリ優勝！' : `グランプリ終了（${playerPts}点）`;
      finishDetail.textContent = `全 ${COURSES.length} コースの合計ポイント`;
      standingsEl.innerHTML = order.map(({ r, pts }, i) =>
        `<div class="standing-row${r === racers[0] ? ' you' : ''}">${i + 1}. ${r === racers[0] ? '▶ YOU' : 'CPU'} — ${pts}点</div>`,
      ).join('');
    }
  } else if (selectedMode === 'timeattack') {
    finishTitle.textContent = '🏁 ゴール！';
    finishDetail.textContent = `タイム ${formatTime(raceTime)}${bestLap !== null ? ` ・ ベストラップ ${formatTime(bestLap)}` : ''}`;
    const prevBest = Number(localStorage.getItem('turbo-circuit-best') ?? 'Infinity');
    if (raceTime < prevBest) {
      localStorage.setItem('turbo-circuit-best', String(raceTime));
      finishDetail.textContent += ' ・ 新記録！';
    }
  } else {
    finishTitle.textContent = rank === 1 ? '🏆 優勝！' : `ゴール！ ${rankText}`;
    finishDetail.textContent = `タイム ${formatTime(raceTime)}${bestLap !== null ? ` ・ ベストラップ ${formatTime(bestLap)}` : ''}`;
  }
  finishEl.classList.remove('hidden');
  hudEl.classList.add('hidden');
}

function startRace(): void {
  sound.init();
  finishEl.classList.add('hidden');
  titleEl.classList.add('hidden');
  setupEl.classList.add('hidden');
  pauseEl.classList.add('hidden');
  if (selectedMode === 'grandprix') { gpLeg = 0; gpPoints = []; }
  setupRace();
  phase = 'countdown';
  countdownLeft = 3.0;
  lastCountdownShown = -1;
  hudEl.classList.remove('hidden');
}

function showTitle(): void {
  phase = 'title';
  titleEl.classList.remove('hidden');
  setupEl.classList.add('hidden');
  finishEl.classList.add('hidden');
  pauseEl.classList.add('hidden');
  hudEl.classList.add('hidden');
  centerMsg.classList.add('hidden');
  loadCourse(COURSES[0]);
  parkPlayerOnGrid();
}

function showSetup(): void {
  sound.init();
  phase = 'setup';
  titleEl.classList.add('hidden');
  setupEl.classList.remove('hidden');
  loadCourse(selectedMode === 'grandprix' ? COURSES[0] : selectedCourse);
  parkPlayerOnGrid();
}

// ---------- Setup screen ----------
function makeCardButton(label: string, sub: string, selected: boolean): HTMLButtonElement {
  const btn = document.createElement('button');
  btn.className = `card-btn${selected ? ' selected' : ''}`;
  btn.innerHTML = `<strong>${label}</strong><span>${sub}</span>`;
  return btn;
}

function renderSetup(): void {
  const racerWrap = $('racer-cards'); racerWrap.innerHTML = '';
  RACERS.forEach((r) => {
    const btn = makeCardButton(`${r.name}（${r.animal}）`, `最高速 ${Math.round(r.maxSpeed * 3.6)} km/h ・ 加速 ${r.accel} ・ ${r.description}`, r === selectedRacer);
    btn.addEventListener('click', () => {
      selectedRacer = r;
      selectedColorIndex = KART_COLORS.findIndex((c) => c.body === r.bodyColor);
      if (selectedColorIndex < 0) selectedColorIndex = 0;
      setPlayerVisual();
      renderSetup();
      parkPlayerOnGrid();
    });
    racerWrap.appendChild(btn);
  });

  const modeWrap = $('mode-cards'); modeWrap.innerHTML = '';
  const modes: [Mode, string, string][] = [
    ['quick', 'クイックレース', 'コースを1つ選んで即レース'],
    ['grandprix', 'グランプリ', '全4コースを回って合計ポイント制'],
    ['timeattack', 'タイムトライアル', 'CPUなし。自己ベストを狙う'],
    ['cpu', 'CPU対戦', '難易度を選んで8台対戦'],
  ];
  modes.forEach(([id, label, sub]) => {
    const btn = makeCardButton(label, sub, id === selectedMode);
    btn.addEventListener('click', () => { selectedMode = id; renderSetup(); });
    modeWrap.appendChild(btn);
  });

  const courseWrap = $('course-cards'); courseWrap.innerHTML = '';
  COURSES.forEach((c) => {
    const btn = makeCardButton(c.japaneseName, c.blurb, c === selectedCourse);
    btn.addEventListener('click', () => {
      selectedCourse = c;
      renderSetup();
      loadCourse(c);
      parkPlayerOnGrid();
    });
    courseWrap.appendChild(btn);
  });
  $('course-section').style.display = selectedMode === 'grandprix' ? 'none' : '';
  $('difficulty-section').style.display = selectedMode === 'cpu' ? '' : 'none';

  const diffWrap = $('difficulty-cards'); diffWrap.innerHTML = '';
  const diffs: [Difficulty, string, string][] = [
    ['easy', 'やさしい', 'CPUがのんびり走る'],
    ['normal', 'ふつう', '標準的なペース'],
    ['hard', 'むずかしい', '積極的に追い抜いてくる'],
  ];
  diffs.forEach(([id, label, sub]) => {
    const btn = makeCardButton(label, sub, id === selectedDifficulty);
    btn.addEventListener('click', () => { selectedDifficulty = id; renderSetup(); });
    diffWrap.appendChild(btn);
  });

  const steerModeWrap = $('steer-mode-cards'); steerModeWrap.innerHTML = '';
  const steerModes: ['lever' | 'buttons', string, string][] = [
    ['lever', 'レバー（推奨）', 'ドラッグで連続的に旋回。離すと中央に戻る'],
    ['buttons', 'ボタン', '◀ ▶ を押して旋回（従来方式）'],
  ];
  steerModes.forEach(([id, label, sub]) => {
    const btn = makeCardButton(label, sub, id === touchSteerMode);
    btn.addEventListener('click', () => { touchSteerMode = id; applySteerMode(); renderSetup(); });
    steerModeWrap.appendChild(btn);
  });

  const swatchWrap = $('color-swatches'); swatchWrap.innerHTML = '';
  KART_COLORS.forEach((c, i) => {
    const sw = document.createElement('button');
    sw.className = `swatch${i === selectedColorIndex ? ' selected' : ''}`;
    sw.style.background = `#${c.body.toString(16).padStart(6, '0')}`;
    sw.setAttribute('aria-label', c.name);
    sw.addEventListener('click', () => { selectedColorIndex = i; setPlayerVisual(); renderSetup(); parkPlayerOnGrid(); });
    swatchWrap.appendChild(sw);
  });
}

// ---------- Input bindings ----------
bindKeyboard(input);
if (isTouchDevice()) document.body.classList.add('touch');

// iOS Safari: an AudioContext only starts sounding after a user gesture.
// Unlock / resume it on any tap or key press, not just the start buttons.
const unlockAudio = () => { sound.unlock(); };
window.addEventListener('pointerdown', unlockAudio, { passive: true });
window.addEventListener('touchstart', unlockAudio, { passive: true });
window.addEventListener('touchend', unlockAudio, { passive: true });
window.addEventListener('click', unlockAudio);
window.addEventListener('keydown', unlockAudio);
$('btn-sound-test')?.addEventListener('click', () => {
  sound.testSound();
  const status = $('sound-status');
  if (status) status.textContent = `音声: 初期化中…`;
  setTimeout(() => {
    const el = $('sound-status');
    if (el) el.textContent = `音声状態: ${sound.state}（running なら音が出るはずです）`;
  }, 500);
});

function applySteerMode(): void {
  document.body.classList.toggle('steer-buttons', touchSteerMode === 'buttons');
  localStorage.setItem('turbo-circuit-steer-mode', touchSteerMode);
  hintEl.textContent = isTouchDevice()
    ? (touchSteerMode === 'lever'
      ? '左のレバー: 上=GAS・下=BRK ／ 右のレバーで旋回（離すと中央に戻る）'
      : '左のレバー: 上=GAS・下=BRK ／ 右: ◀ ▶ で旋回')
    : 'W: アクセル / S: ブレーキ / A・D: 旋回 / Space: ドリフト / E: アイテム / R: リスポーン';
}
bindAxisLever($('lever-track'), $('lever-knob'), 'x', (v) => { touchSteerTarget = v; });
bindAxisLever($('throttle-track'), $('throttle-knob'), 'y', (v) => { throttleTarget = v; });

const touchFlags: Record<string, boolean> = {};
const touchSteerFromFlags = () => { touchSteer = (touchFlags.right ? 1 : 0) - (touchFlags.left ? 1 : 0); };

bindTouchButton($('btn-left'), () => { touchFlags.left = true; touchSteerFromFlags(); }, () => { touchFlags.left = false; touchSteerFromFlags(); });
bindTouchButton($('btn-right'), () => { touchFlags.right = true; touchSteerFromFlags(); }, () => { touchFlags.right = false; touchSteerFromFlags(); });
bindTouchButton($('btn-drift'), () => { input.drift = true; }, () => { input.drift = false; });
bindTouchButton($('btn-item'), () => { input.item = true; });
bindTouchButton($('btn-pause'), () => { input.pause = true; });

$('btn-start').addEventListener('click', showSetup);
$('btn-setup-start').addEventListener('click', startRace);
$('btn-back-title').addEventListener('click', showTitle);
$('btn-again').addEventListener('click', startRace);
$('btn-next').addEventListener('click', () => {
  gpLeg++;
  finishEl.classList.add('hidden');
  setupRace();
  phase = 'countdown';
  countdownLeft = 3.0;
  lastCountdownShown = -1;
  hudEl.classList.remove('hidden');
});
$('btn-finish-title').addEventListener('click', showTitle);
$('btn-resume').addEventListener('click', () => { phase = phaseBeforePause; pauseEl.classList.add('hidden'); });
$('btn-restart').addEventListener('click', startRace);
$('btn-quit').addEventListener('click', showTitle);
$('btn-mute').addEventListener('click', () => {
  sound.init();
  sound.muted = !sound.muted;
  $('btn-mute').textContent = sound.muted ? '🔇' : '🔊';
});

applySteerMode();

// ---------- Camera ----------
const camPos = new THREE.Vector3(0, 8, -12);
const camTarget = new THREE.Vector3();

function updateCamera(dt: number): void {
  const forward = new THREE.Vector3(Math.sin(player.heading), 0, Math.cos(player.heading));
  const desired = player.position.clone().addScaledVector(forward, -9.5).add(new THREE.Vector3(0, 4.4, 0));
  camPos.lerp(desired, 1 - Math.exp(-dt * 4.2));
  camera.position.copy(camPos);
  camTarget.copy(player.position).addScaledVector(forward, 6).add(new THREE.Vector3(0, 1.1, 0));
  camera.lookAt(camTarget);
  const targetFov = player.boostTime > 0 ? 70 : 62;
  camera.fov += (targetFov - camera.fov) * Math.min(1, dt * 5);
  camera.updateProjectionMatrix();
  sun.position.copy(player.position).add(new THREE.Vector3(60, 110, 40));
  sun.target.position.copy(player.position);
  sun.target.updateMatrixWorld();
}

function orbitCamera(dt: number): void {
  const t = performance.now() / 1000;
  camera.position.set(player.position.x + Math.sin(t * 0.15) * 11, 4.5, player.position.z + Math.cos(t * 0.15) * 11);
  camera.lookAt(player.position.x, 1, player.position.z);
  camera.fov += (55 - camera.fov) * Math.min(1, dt * 3);
  camera.updateProjectionMatrix();
  sun.position.set(player.position.x + 60, 110, player.position.z + 40);
  sun.target.position.copy(player.position);
  sun.target.updateMatrixWorld();
}

// ---------- Main loop ----------
const clock = new THREE.Clock();

function animate(): void {
  requestAnimationFrame(animate);
  const dt = Math.min(clock.getDelta(), 0.05);

  if (input.pause) {
    input.pause = false;
    if (phase === 'racing' || phase === 'countdown') {
      phaseBeforePause = phase;
      phase = 'paused';
      pauseEl.classList.remove('hidden');
    } else if (phase === 'paused') {
      phase = phaseBeforePause;
      pauseEl.classList.add('hidden');
    }
  }
  if (input.item) { input.item = false; if (phase === 'racing') useItem(); }
  if (input.respawn) { input.respawn = false; if (phase === 'racing') respawnPlayer(); }

  // Smooth the lever input (faster when returning to centre) so steering feels analog, not binary.
  if (touchSteerMode === 'lever') {
    const steerRate = touchSteerTarget === 0 ? 12 : 5.5;
    touchSteer += (touchSteerTarget - touchSteer) * Math.min(1, dt * steerRate);
  }
  throttle += (throttleTarget - throttle) * Math.min(1, dt * (throttleTarget === 0 ? 12 : 9));

  if (phase === 'countdown') {
    countdownLeft -= dt;
    const shown = Math.ceil(countdownLeft);
    if (shown !== lastCountdownShown && shown >= 0) {
      lastCountdownShown = shown;
      if (shown > 0) {
        centerMsg.textContent = String(shown);
        centerMsg.classList.remove('hidden');
        sound.countBeep(false);
      } else {
        centerMsg.textContent = 'GO!';
        centerMsg.classList.remove('hidden');
        sound.countBeep(true);
        phase = 'racing';
        raceTime = 0; lapStartTime = 0;
        setTimeout(() => centerMsg.classList.add('hidden'), 600);
      }
    }
  }

  if (phase === 'racing' || phase === 'countdown') {
    if (phase === 'racing') raceTime += dt;
    const playerProgress = player.totalProgress;
    for (const r of racers) {
      if (r.ai && phase === 'racing') r.ai.update(dt, r.state, playerProgress);
    }
    if (phase === 'racing') {
      updatePlayer(dt);
      resolveKartCollisions();
      updateItemBoxes(dt, clock.elapsedTime);
      updateZap(dt);
      updateHazards();
      updateAiItems(dt);
      updateHud();
      drawMinimap();
    }
  }

  if (phase === 'title' || phase === 'setup') {
    orbitCamera(dt);
    if (phase === 'setup') {
      // Gentle idle animation for item boxes on the backdrop course.
      for (const [i, box] of itemBoxes.entries()) {
        box.mesh.rotation.y += dt * 2;
        box.mesh.position.y = 1.25 + Math.sin(clock.elapsedTime * 3 + i) * 0.15;
      }
    }
  } else {
    updateCamera(dt);
  }

  sound.setEngine(
    Math.abs(player.speed) / selectedRacer.maxSpeed,
    player.drifting,
    phase === 'racing',
  );

  // Keep the on-screen audio state fresh (diagnostics).
  if (fpsFrames % 30 === 0) {
    const el = $('sound-status');
    if (el && phase === 'title') el.textContent = `音声状態: ${sound.state}`;
    const hudEl2 = $('audio-state');
    if (hudEl2 && (phase === 'racing' || phase === 'countdown')) {
      hudEl2.textContent = sound.state === 'running' ? '🎵' : `⚠️ 音声: ${sound.state}`;
    }
  }

  fpsAccum += dt; fpsFrames++; fpsTimer += dt;
  if (fpsTimer > 2.5) {
    const avgFps = fpsFrames / Math.max(fpsAccum, 1e-4);
    if (avgFps < 28 && renderer.getPixelRatio() > 1) {
      renderer.setPixelRatio(Math.max(1, renderer.getPixelRatio() - 0.25));
    }
    fpsAccum = 0; fpsFrames = 0; fpsTimer = 0;
  }

  renderer.render(scene, camera);
}

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

// Debug hook (also handy for automated tests): window.__turboCircuit
(window as unknown as { __turboCircuit: unknown }).__turboCircuit = {
  get player() { return player; },
  get phase() { return phase; },
  get racers() { return racers; },
  get track() { return track; },
  get audioState() { return sound.state; },
};

// Prevent iOS Safari double-tap / pinch zoom during play (viewport meta alone
// is ignored by newer Safari for accessibility reasons).
document.addEventListener('gesturestart', (e) => e.preventDefault());
document.addEventListener('dblclick', (e) => e.preventDefault(), true);

loadCourse(COURSES[0]);
parkPlayerOnGrid();
renderSetup();
animate();
