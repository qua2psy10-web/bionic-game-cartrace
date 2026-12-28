import * as THREE from 'three';
import './style.css';
import { createTrack, buildTrackMeshes, buildDecorations, locateOnTrack, forwardDelta, type TrackData } from './track';
import { buildKart, createKartState, KART_COLORS, type KartState, type KartVisual } from './kart';
import { createInput, bindKeyboard, bindTouchButton, isTouchDevice, type InputState } from './input';
import { AiDriver } from './ai';
import { SoundEngine } from './audio';

const LAPS = 3;
const PLAYER_MAX_SPEED = 38; // m/s ≈ 137 km/h
const ACCEL = 24;
const BRAKE_DECEL = 36;
const DRAG = 1.6; // passive deceleration (m/s^2)
const OFFROAD_MAX_FACTOR = 0.55;

interface Racer {
  state: KartState;
  ai: AiDriver | null;
}

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const track: TrackData = createTrack();
const input: InputState = createInput();
const sound = new SoundEngine();

const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
const isMobile = isTouchDevice() || window.innerWidth < 900;
renderer.setPixelRatio(Math.min(window.devicePixelRatio, isMobile ? 2 : 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
document.getElementById('game')!.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x87c5eb);
scene.fog = new THREE.Fog(0x87c5eb, 140, 380);

const camera = new THREE.PerspectiveCamera(62, window.innerWidth / window.innerHeight, 0.1, 800);

const hemi = new THREE.HemisphereLight(0xbfe3ff, 0x7dbb5a, 1.15);
scene.add(hemi);
const sun = new THREE.DirectionalLight(0xfff2d0, 2.4);
sun.castShadow = true;
sun.shadow.mapSize.setScalar(isMobile ? 1024 : 2048);
sun.shadow.camera.left = -55; sun.shadow.camera.right = 55;
sun.shadow.camera.top = 55; sun.shadow.camera.bottom = -55;
sun.shadow.camera.near = 10;
sun.shadow.camera.far = 260;
sun.shadow.bias = -0.0004;
scene.add(sun, sun.target);

scene.add(buildTrackMeshes(track));
scene.add(buildDecorations(track));

// ---------- Racers ----------
const playerVisual: KartVisual = buildKart(KART_COLORS[0].body, KART_COLORS[0].driver);
scene.add(playerVisual.group);

interface AiSpec { colorIndex: number; skill: number; lane: number }
const AI_SPECS: AiSpec[] = [
  { colorIndex: 1, skill: 0.55, lane: -2.6 },
  { colorIndex: 2, skill: 0.45, lane: 2.6 },
  { colorIndex: 3, skill: 0.7, lane: -1.2 },
  { colorIndex: 4, skill: 0.6, lane: 1.2 },
  { colorIndex: 5, skill: 0.8, lane: -3.4 },
  { colorIndex: 6, skill: 0.5, lane: 3.4 },
  { colorIndex: 7, skill: 0.65, lane: 0 },
];
const aiVisuals: KartVisual[] = AI_SPECS.map((spec) => {
  const v = buildKart(KART_COLORS[spec.colorIndex].body, KART_COLORS[spec.colorIndex].driver);
  scene.add(v.group);
  return v;
});

let racers: Racer[] = [];
let player: KartState = createKartState(new THREE.Vector3(), 0, playerVisual);

type Phase = 'title' | 'countdown' | 'racing' | 'paused' | 'finished';
let phase: Phase = 'title';
let phaseBeforePause: Phase = 'racing';
let countdownLeft = 0;
let lastCountdownShown = -1;
let raceTime = 0;
let lapStartTime = 0;
let bestLap: number | null = null;
let touchSteer = 0;
let fpsAccum = 0; let fpsFrames = 0; let fpsTimer = 0;

function placeOnGrid(state: KartState, gridIndex: number): void {
  const n = track.sampleCount;
  const idx = (n - 16 - gridIndex * 8) % n;
  const lateral = gridIndex % 2 === 0 ? -2.6 : 2.6;
  const p = track.points[idx];
  const nrm = track.normals[idx];
  state.position.set(p.x + nrm.x * lateral, 0, p.z + nrm.z * lateral);
  state.heading = Math.atan2(track.tangents[idx].x, track.tangents[idx].z);
  state.speed = 0; state.driftCharge = 0; state.boostTime = 0; state.finished = false;
  state.totalProgress = idx - n; // just behind the start line
  state.lap = 1; state.trackIndex = idx; state.padCooldown.clear();
}

function setupRace(): void {
  player = createKartState(new THREE.Vector3(), 0, playerVisual);
  racers = [{ state: player, ai: null }];
  AI_SPECS.forEach((spec, i) => {
    const state = createKartState(new THREE.Vector3(), 0, aiVisuals[i]);
    // Player takes grid slot 3; AIs fill the rest in order.
    const gridSlot = i < 3 ? i : i + 1;
    placeOnGrid(state, gridSlot);
    const driver = new AiDriver(track, state.trackIndex, spec.skill, spec.lane);
    racers.push({ state, ai: driver });
  });
  placeOnGrid(player, 3);
  raceTime = 0; lapStartTime = 0; bestLap = null;
  syncVisual(player);
  for (const r of racers) if (r.ai) syncVisual(r.state);
  updateHud();
}

function syncVisual(state: KartState): void {
  state.visual.group.position.copy(state.position);
  state.visual.group.rotation.set(0, state.heading, 0);
}

// ---------- Player physics ----------
let playerStuckTime = 0;

function updatePlayer(dt: number): void {
  const steerInput = input.steer !== 0 ? input.steer : touchSteer;

  // Boost timers / pad cooldowns tick down.
  if (player.boostTime > 0) player.boostTime -= dt;
  for (const [k, v] of [...player.padCooldown]) {
    const remaining = v - dt;
    if (remaining <= 0) player.padCooldown.delete(k); else player.padCooldown.set(k, remaining);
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
  const maxSpeed = PLAYER_MAX_SPEED * (boosting ? player.boostPower : 1) * (onRoad ? 1 : OFFROAD_MAX_FACTOR);

  if (input.accel && !player.finished) {
    player.speed += (boosting ? ACCEL * 1.5 : ACCEL) * dt;
  }
  if (input.brake) {
    player.speed -= BRAKE_DECEL * dt;
  }
  // Passive drag, stronger off-road and while drifting.
  const drag = DRAG + (onRoad ? 0 : 6) + (player.drifting ? 2.2 : 0);
  player.speed -= Math.sign(player.speed) * Math.min(Math.abs(player.speed), drag * dt);
  player.speed = THREE.MathUtils.clamp(player.speed, -6, maxSpeed);

  const speedFactor = THREE.MathUtils.clamp(Math.abs(player.speed) / PLAYER_MAX_SPEED, 0, 1);
  const steerRate = (1.85 - speedFactor * 0.55) * (player.drifting ? 1.5 : 1);
  if (Math.abs(player.speed) > 0.5) {
    // NOTE: the camera looks along +Z, so on screen "right" is world -X.
    // Increasing heading turns forward toward +X (screen-left), so the
    // steering input must be subtracted to make right turn right.
    player.heading -= steerInput * steerRate * dt * Math.sign(player.speed);
  }

  const forward = new THREE.Vector3(Math.sin(player.heading), 0, Math.cos(player.heading));
  player.position.addScaledVector(forward, player.speed * dt);

  // Re-locate after moving: update progress / lap / barriers.
  const after = locateOnTrack(track, player.position, loc.index);
  const delta = forwardDelta(loc.index, after.index, track.sampleCount);
  if (Math.abs(delta) <= track.sampleCount / 4) player.totalProgress += delta;
  player.trackIndex = after.index;
  const newLap = Math.min(LAPS, Math.max(1, Math.floor(player.totalProgress / track.sampleCount) + 1));
  if (newLap !== player.lap) {
    const lapTime = raceTime - lapStartTime;
    if (newLap > 1 && lapTime > 5) bestLap = bestLap === null ? lapTime : Math.min(bestLap, lapTime);
    lapStartTime = raceTime;
    player.lap = newLap;
  }

  // Barrier: never leave the road edge by more than 1.2 m.
  if (Math.abs(after.lateral) > track.halfWidth + 1.2) {
    const centre = track.points[after.index];
    const nrm = track.normals[after.index];
    const clamped = track.halfWidth + 1.2;
    player.position.set(centre.x + nrm.x * clamped * Math.sign(after.lateral), 0, centre.z + nrm.z * clamped * Math.sign(after.lateral));
    if (player.speed > 14) sound.bump();
    player.speed = Math.min(player.speed, 11);
  }

  // Boost pads.
  for (const pad of track.boostPads) {
    if (player.padCooldown.has(pad.index) || !onRoad) continue;
    const dist = Math.abs(forwardDelta(pad.index, after.index, track.sampleCount));
    if (dist <= pad.halfLength) {
      player.boostTime = 1.4; player.boostPower = 1.3; player.padCooldown.set(pad.index, 2.5); sound.boost();
    }
  }

  if (player.speed < 0.5 && input.accel) playerStuckTime += dt; else playerStuckTime = 0;

  syncVisual(player);
  player.visual.setSteer(-steerInput * 0.45); // wheel pivot: +rotation = screen-left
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

// Kart-vs-kart: simple circle push-out against AIs (player is the only interactive kart).
function resolveKartCollisions(): void {
  for (const r of racers) {
    if (!r.ai) continue;
    const d = player.position.distanceTo(r.state.position);
    if (d > 0.01 && d < 2.1) {
      const push = player.position.clone().sub(r.state.position).normalize().multiplyScalar(2.1 - d);
      player.position.add(push);
      player.speed *= 0.82;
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
const minimap = $('minimap') as HTMLCanvasElement;
const centerMsg = $('center-msg');
const titleEl = $('title-screen');
const finishEl = $('finish-screen');
const pauseEl = $('pause-screen');
const finishTitle = $('finish-title');
const finishDetail = $('finish-detail');
const hintEl = $('hint');
const bestLapEl = $('best-lap');

const mmCtx = minimap.getContext('2d')!;
const mmBounds = track.points.reduce(
  (b, p) => ({ minX: Math.min(b.minX, p.x), maxX: Math.max(b.maxX, p.x), minZ: Math.min(b.minZ, p.z), maxZ: Math.max(b.maxZ, p.z) }),
  { minX: Infinity, maxX: -Infinity, minZ: Infinity, maxZ: -Infinity },
);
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
  posEl.textContent = `${rank} / ${racers.length}`;
  lapEl.textContent = `${Math.min(player.lap, LAPS)} / ${LAPS}`;
  speedEl.textContent = String(Math.round(Math.abs(player.speed) * 3.6));
  timeEl.textContent = formatTime(raceTime);
  bestLapEl.textContent = bestLap !== null ? `ベストラップ ${formatTime(bestLap)}` : '';

  if (player.boostTime > 0) {
    gaugeEl.style.width = `${Math.min(100, (player.boostTime / 3.2) * 100)}%`;
    gaugeEl.style.background = player.boostPower >= 1.4 ? '#ff7a1a' : '#ffb830';
    gaugeLabelEl.textContent = player.boostPower >= 1.4 ? 'SUPER TURBO!' : 'ターボ！';
  } else if (player.drifting) {
    gaugeEl.style.width = `${player.driftCharge * 100}%`;
    gaugeEl.style.background = player.driftCharge >= 0.85 ? '#ff7a1a' : '#35c4ff';
    gaugeLabelEl.textContent = player.driftCharge >= 0.85 ? 'スーパーターボ準備OK！' : 'ドリフト中…';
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
  finishTitle.textContent = rank === 1 ? '🏆 優勝！' : `ゴール！ ${rankText}`;
  finishDetail.textContent = `タイム ${formatTime(raceTime)}${bestLap !== null ? ` ・ ベストラップ ${formatTime(bestLap)}` : ''}`;
  const prevBest = Number(localStorage.getItem('turbo-circuit-best') ?? 'Infinity');
  if (raceTime < prevBest) {
    localStorage.setItem('turbo-circuit-best', String(raceTime));
    finishDetail.textContent += ' ・ 新記録！';
  }
  finishEl.classList.remove('hidden');
  hudEl.classList.add('hidden');
}

function startRace(): void {
  sound.init();
  finishEl.classList.add('hidden');
  titleEl.classList.add('hidden');
  pauseEl.classList.add('hidden');
  setupRace();
  phase = 'countdown';
  countdownLeft = 3.4;
  lastCountdownShown = -1;
  hudEl.classList.remove('hidden');
}

function showTitle(): void {
  phase = 'title';
  titleEl.classList.remove('hidden');
  finishEl.classList.add('hidden');
  pauseEl.classList.add('hidden');
  hudEl.classList.add('hidden');
  centerMsg.classList.add('hidden');
  // Park the player kart on the grid for a nice backdrop.
  setupRace();
}

// ---------- Input bindings ----------
bindKeyboard(input);
if (isTouchDevice()) document.body.classList.add('touch');

const touchFlags: Record<string, boolean> = {};
const touchSteerFromFlags = () => { touchSteer = (touchFlags.right ? 1 : 0) - (touchFlags.left ? 1 : 0); };

bindTouchButton($('btn-left'), () => { touchFlags.left = true; touchSteerFromFlags(); }, () => { touchFlags.left = false; touchSteerFromFlags(); });
bindTouchButton($('btn-right'), () => { touchFlags.right = true; touchSteerFromFlags(); }, () => { touchFlags.right = false; touchSteerFromFlags(); });
bindTouchButton($('btn-gas'), () => { input.accel = true; }, () => { input.accel = false; });
bindTouchButton($('btn-brake'), () => { input.brake = true; }, () => { input.brake = false; });
bindTouchButton($('btn-drift'), () => { input.drift = true; }, () => { input.drift = false; });
bindTouchButton($('btn-item'), () => { input.item = true; });
bindTouchButton($('btn-pause'), () => { input.pause = true; });

$('btn-start').addEventListener('click', startRace);
$('btn-again').addEventListener('click', startRace);
$('btn-title').addEventListener('click', showTitle);
$('btn-resume').addEventListener('click', () => { phase = phaseBeforePause; pauseEl.classList.add('hidden'); });
$('btn-restart').addEventListener('click', startRace);
$('btn-quit').addEventListener('click', showTitle);
$('btn-mute').addEventListener('click', () => {
  sound.init();
  sound.muted = !sound.muted;
  $('btn-mute').textContent = sound.muted ? '🔇' : '🔊';
});

hintEl.textContent = isTouchDevice()
  ? '左: ステアリング / 右: GAS・DRIFT を押してください'
  : 'W: アクセル / S: ブレーキ / A・D: 旋回 / Space: ドリフト / R: リスポーン';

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
  // Keep the shadow frustum centred on the player.
  sun.position.copy(player.position).add(new THREE.Vector3(60, 110, 40));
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
  if (input.item) input.item = false; // Phase 0: no items yet (Phase 1)
  if (input.respawn) { input.respawn = false; if (phase === 'racing') respawnPlayer(); }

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
    raceTime += phase === 'racing' ? dt : 0;
    const playerProgress = player.totalProgress;
    for (const r of racers) {
      if (r.ai && phase === 'racing') r.ai.update(dt, r.state, playerProgress);
      else if (r.ai) syncVisual(r.state);
    }
    if (phase === 'racing') {
      updatePlayer(dt);
      resolveKartCollisions();
      updateHud();
    }
    drawMinimap();
  } else if (phase === 'title') {
    // Slowly orbit the parked kart as a menu backdrop.
    const t = clock.elapsedTime;
    camera.position.set(player.position.x + Math.sin(t * 0.15) * 11, 4.5, player.position.z + Math.cos(t * 0.15) * 11);
    camera.lookAt(player.position.x, 1, player.position.z);
    camera.fov += (55 - camera.fov) * Math.min(1, dt * 3);
    camera.updateProjectionMatrix();
    sun.position.set(player.position.x + 60, 110, player.position.z + 40);
    sun.target.position.copy(player.position);
    sun.target.updateMatrixWorld();
  }

  updateCamera(phase === 'title' ? 0 : dt);
  if (phase === 'title') {
    // updateCamera overrides the orbit above; restore it.
    const t = clock.elapsedTime;
    camera.position.set(player.position.x + Math.sin(t * 0.15) * 11, 4.5, player.position.z + Math.cos(t * 0.15) * 11);
    camera.lookAt(player.position.x, 1, player.position.z);
  }

  sound.setEngine(
    Math.abs(player.speed) / PLAYER_MAX_SPEED,
    player.drifting,
    phase === 'racing',
  );

  // Adaptive quality: step the pixel ratio down if we are struggling.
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

// Debug hook (also handy for automated steering tests): window.__turboCircuit
(window as unknown as { __turboCircuit: unknown }).__turboCircuit = {
  get player() { return player; },
  get phase() { return phase; },
  track,
};

showTitle();
animate();

