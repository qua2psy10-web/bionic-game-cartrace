/** Unified input: keyboard + gamepad + on-screen touch buttons. */

export interface InputState {
  accel: boolean;
  brake: boolean;
  steer: number; // -1 (left) .. +1 (right)
  drift: boolean;
  item: boolean; // edge-triggered, handled by the consumer
  pause: boolean; // edge-triggered
  respawn: boolean; // edge-triggered
}

export function createInput(): InputState {
  return { accel: false, brake: false, steer: 0, drift: false, item: false, pause: false, respawn: false };
}

const KEYMAP: Record<string, 'accel' | 'brake' | 'drift' | 'item' | 'pause' | 'respawn' | 'left' | 'right'> = {
  KeyW: 'accel', ArrowUp: 'accel',
  KeyS: 'brake', ArrowDown: 'brake',
  Space: 'drift',
  KeyE: 'item', Enter: 'item',
  Escape: 'pause', KeyP: 'pause',
  KeyR: 'respawn',
  KeyA: 'left', ArrowLeft: 'left',
  KeyD: 'right', ArrowRight: 'right',
};

export function bindKeyboard(input: InputState): void {
  const pressed = new Set<string>();

  const recomputeSteer = () => {
    input.steer = (pressed.has('KeyD') || pressed.has('ArrowRight') ? 1 : 0)
      - (pressed.has('KeyA') || pressed.has('ArrowLeft') ? 1 : 0);
  };

  window.addEventListener('keydown', (e) => {
    if (e.repeat) { if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)) e.preventDefault(); return; }
    const action = KEYMAP[e.code];
    if (!action) return;
    pressed.add(e.code);
    switch (action) {
      case 'accel': input.accel = true; break;
      case 'brake': input.brake = true; break;
      case 'drift': input.drift = true; break;
      case 'left': case 'right': recomputeSteer(); break;
      case 'item': input.item = true; break;
      case 'pause': input.pause = true; break;
      case 'respawn': input.respawn = true; break;
    }
    if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)) e.preventDefault();
  });

  window.addEventListener('keyup', (e) => {
    const action = KEYMAP[e.code];
    if (!action) return;
    pressed.delete(e.code);
    switch (action) {
      case 'accel': input.accel = false; break;
      case 'brake': input.brake = false; break;
      case 'drift': input.drift = false; break;
      case 'left': case 'right': recomputeSteer(); break;
    }
  });
  window.addEventListener('blur', () => { pressed.clear(); input.accel = input.brake = input.drift = false; input.steer = 0; });
}

/** Poll a connected gamepad (standard mapping) and fold it into the input state. */
export function pollGamepad(input: InputState): void {
  const pads = navigator.getGamepads?.() ?? [];
  const gp = pads.find((p) => p && p.connected);
  if (!gp) return;
  const btn = (i: number) => gp.buttons[i]?.pressed ?? false;
  const axis = (i: number) => (Math.abs(gp.axes[i] ?? 0) > 0.18 ? gp.axes[i] : 0);

  input.accel = input.accel || btn(7); // RT
  input.brake = input.brake || btn(6); // LT
  input.drift = input.drift || btn(1); // B
  if (axis(0) !== 0) input.steer = axis(0);
  else if (btn(14) || btn(15)) input.steer = (btn(15) ? 1 : 0) - (btn(14) ? 1 : 0);
  if (btn(0)) input.item = true; // A
}

/** Bind an on-screen touch button: `action` while pressed (or tapped for `edge`). */
export function bindTouchButton(
  element: HTMLElement,
  onDown: () => void,
  onUp?: () => void,
): void {
  const down = (e: Event) => { e.preventDefault(); element.setPointerCapture?.((e as PointerEvent).pointerId); onDown(); };
  const up = (e: Event) => { e.preventDefault(); onUp?.(); };
  element.addEventListener('pointerdown', down);
  element.addEventListener('pointerup', up);
  element.addEventListener('pointercancel', up);
  element.addEventListener('lostpointercapture', up);
  // Block context menus / double-tap zoom on the buttons.
  element.addEventListener('contextmenu', (e) => e.preventDefault());
}

/**
 * Continuous lever: drag the knob along one axis for a -1..1 value
 * (dead zone + response curve), spring back to centre on release.
 * Axis 'x': right is +. Axis 'y': up is + (gas), down is - (brake).
 */
export function bindAxisLever(
  track: HTMLElement,
  knob: HTMLElement,
  axis: 'x' | 'y',
  onValue: (value: number) => void,
): void {
  let activePointer: number | null = null;

  const apply = (clientX: number, clientY: number) => {
    const r = track.getBoundingClientRect();
    const size = axis === 'x' ? r.width : r.height;
    const knobSize = axis === 'x' ? knob.offsetWidth : knob.offsetHeight;
    const maxOffset = Math.max(20, size / 2 - knobSize / 2);
    const along = axis === 'x' ? clientX - (r.left + r.width / 2) : clientY - (r.top + r.height / 2);
    const offset = Math.max(-maxOffset, Math.min(maxOffset, along));
    knob.style.transition = 'none';
    knob.style.transform = axis === 'x'
      ? `translate(calc(-50% + ${offset}px), -50%)`
      : `translate(-50%, calc(-50% + ${offset}px))`;
    const raw = axis === 'x' ? offset / maxOffset : -offset / maxOffset; // y: up is +
    const dead = 0.12;
    const value = Math.abs(raw) <= dead
      ? 0
      : Math.sign(raw) * Math.pow((Math.abs(raw) - dead) / (1 - dead), 1.15);
    onValue(value);
  };

  const release = (pointerId: number) => {
    if (activePointer !== pointerId) return;
    activePointer = null;
    knob.style.transition = 'transform 0.15s ease-out';
    knob.style.transform = 'translate(-50%, -50%)';
    onValue(0);
  };

  track.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    activePointer = e.pointerId;
    track.setPointerCapture?.(e.pointerId);
    apply(e.clientX, e.clientY);
  });
  track.addEventListener('pointermove', (e) => {
    if (e.pointerId === activePointer) apply(e.clientX, e.clientY);
  });
  track.addEventListener('pointerup', (e) => release(e.pointerId));
  track.addEventListener('pointercancel', (e) => release(e.pointerId));
  track.addEventListener('lostpointercapture', (e) => release(e.pointerId));
  track.addEventListener('contextmenu', (e) => e.preventDefault());
}

export function isTouchDevice(): boolean {
  return window.matchMedia('(pointer: coarse)').matches || 'ontouchstart' in window;
}
