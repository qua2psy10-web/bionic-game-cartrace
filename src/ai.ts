import * as THREE from 'three';
import type { KartState } from './kart';
import type { TrackData } from './track';

/**
 * CPU drivers follow the pre-sampled spline, slowing for curvature and using a
 * gentle rubber-band relative to the player so races stay competitive.
 */
export class AiDriver {
  /** Continuous track position, in samples (unwrapped). */
  progress = 0;
  /** Lateral lane offset in metres. */
  laneOffset: number;
  maxSpeed: number;
  aggression: number;
  /** Seconds of "boost" remaining (triggered on straights). */
  private boostTime = 0;
  private boostCooldown = 0;
  /** Seconds of Lightning slow remaining. */
  slowTime = 0;
  /** Cooldown for the AI's own simple item behaviour. */
  itemCooldown = 8 + Math.random() * 8;

  constructor(private track: TrackData, startIndex: number, skill: number, laneOffset: number) {
    this.progress = startIndex;
    this.laneOffset = laneOffset;
    this.maxSpeed = 34 + skill * 3.2; // m/s
    this.aggression = skill; // 0 (easy) .. 1 (hard)
    this._lastProgress = startIndex;
  }

  /** Advance the driver; returns current speed for collision checks. */
  update(dt: number, state: KartState, playerProgress: number): number {
    // Spun out: stop, wobble the visual, and wait it out.
    if (state.spinTime > 0) {
      state.spinTime -= dt;
      state.spinAngle += dt * 12;
      state.speed = 0;
      state.visual.group.position.copy(state.position);
      state.visual.group.rotation.y = state.heading + state.spinAngle;
      if (state.spinTime <= 0) state.spinAngle = 0;
      return 0;
    }
    if (this.slowTime > 0) this.slowTime -= dt;
    const n = this.track.sampleCount;
    const idx = Math.floor(this.progress) % n;

    // Corner speed: curvature at the upcoming point sets the target speed.
    const lookIdx = (idx + 18) % n;
    const targetCorner = this.maxSpeed * THREE.MathUtils.clamp(1 - this.track.curvature[lookIdx] * 55, 0.42, 1);

    // Rubber-band: chase when behind the player, ease off when far ahead.
    const gap = playerProgress - this.progress; // samples
    const rubber = gap > 40 ? 1 + Math.min(0.07, gap * 0.0006) * this.aggression
      : gap < -80 ? 1 - Math.min(0.05, -gap * 0.0004) * this.aggression : 1;

    let target = Math.min(targetCorner, this.maxSpeed * rubber);
    if (this.slowTime > 0) target *= 0.55;
    if (this.boostTime > 0) { this.boostTime -= dt; target *= 1.22; }
    else if ((this.boostCooldown -= dt) <= 0 && this.track.curvature[lookIdx] < 0.012) {
      this.boostTime = 1.1; this.boostCooldown = 4 + Math.random() * 4;
    }

    // Smooth approach to the target speed.
    const current = (this.progress - this._lastProgress) / Math.max(dt, 1e-4) * (this.track.length / n);
    this._lastProgress = this.progress;
    const speed = THREE.MathUtils.lerp(current, target, 1 - Math.exp(-dt * (target > current ? 1.4 : 3.2)));
    this.progress += (speed / (this.track.length / n)) * dt;

    // Place the kart on the track with a wandering lane offset.
    const p = this.track.points[idx];
    const nrm = this.track.normals[idx];
    const wander = Math.sin(this.progress * 0.02 + this.laneOffset * 3) * 1.2;
    const lateral = THREE.MathUtils.clamp(this.laneOffset + wander, -this.track.halfWidth + 1.2, this.track.halfWidth - 1.2);
    state.position.set(p.x + nrm.x * lateral, 0, p.z + nrm.z * lateral);
    state.heading = Math.atan2(this.track.tangents[idx].x, this.track.tangents[idx].z);
    state.speed = speed;
    state.trackIndex = idx;
    state.totalProgress = this.progress;
    state.lap = Math.floor(this.progress / n) + 1;
    state.finished = this.progress >= n * 3;
    state.visual.group.position.copy(state.position);
    state.visual.group.rotation.y = state.heading + state.spinAngle;
    state.visual.setSteer(Math.sin(this.progress * 0.02 + 1) * 0.25);
    state.visual.setFlames(this.boostTime > 0, false);
    return speed;
  }

  private _lastProgress = 0;
}
