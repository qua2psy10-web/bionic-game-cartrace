import * as THREE from 'three';
import type { ItemType } from './items';

export interface KartVisual {
  group: THREE.Group;
  wheels: THREE.Mesh[];
  flameL: THREE.Mesh;
  flameR: THREE.Mesh;
  body: THREE.Mesh;
  /** Rotate the wheels to match steering while driving. */
  setSteer(angle: number): void;
  /** Show/hide and colour the drift / boost flames. */
  setFlames(visible: boolean, superTurbo: boolean): void;
}

/**
 * Build a low-poly kart + driver from primitives (no external models).
 * The kart faces +Z when `heading` is 0, matching the physics convention
 * forward = (sin(heading), 0, cos(heading)).
 */
export function buildKart(color: number, driverColor: number): KartVisual {
  const group = new THREE.Group();
  const paint = new THREE.MeshLambertMaterial({ color });
  const dark = new THREE.MeshLambertMaterial({ color: 0x22242c });
  const metal = new THREE.MeshLambertMaterial({ color: 0xb8bec9 });

  // Body: floor pan + nose + rear wing.
  const floorPan = new THREE.Mesh(new THREE.BoxGeometry(1.35, 0.22, 2.3), paint);
  floorPan.position.y = 0.32;
  floorPan.castShadow = true;
  group.add(floorPan);

  const nose = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.34, 0.7), paint);
  nose.position.set(0, 0.48, 1.25);
  nose.castShadow = true;
  group.add(nose);

  const wing = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.1, 0.42), dark);
  wing.position.set(0, 0.78, -1.15);
  wing.castShadow = true;
  group.add(wing);
  for (const sx of [-0.6, 0.6]) {
    const strut = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.4, 0.12), dark);
    strut.position.set(sx, 0.55, -1.15);
    group.add(strut);
  }

  // Seat + driver.
  const seat = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.55, 0.25), dark);
  seat.position.set(0, 0.55, -0.35);
  group.add(seat);

  const driver = new THREE.Group();
  const torso = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.55, 0.4), new THREE.MeshLambertMaterial({ color: driverColor }));
  torso.position.y = 0.85;
  torso.castShadow = true;
  driver.add(torso);
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.32, 12, 10), new THREE.MeshLambertMaterial({ color: 0xffd9b3 }));
  head.position.y = 1.35;
  head.castShadow = true;
  driver.add(head);
  const helmet = new THREE.Mesh(new THREE.SphereGeometry(0.36, 12, 8, 0, Math.PI * 2, 0, Math.PI / 2), paint);
  helmet.position.y = 1.38;
  driver.add(helmet);
  const brim = new THREE.Mesh(new THREE.CylinderGeometry(0.46, 0.46, 0.07, 12), paint);
  brim.position.y = 1.38;
  driver.add(brim);
  driver.position.z = -0.35;
  group.add(driver);

  // Steering wheel.
  const wheel = new THREE.Mesh(new THREE.TorusGeometry(0.24, 0.05, 8, 16), dark);
  wheel.position.set(0, 0.85, 0.32);
  wheel.rotation.x = -0.5;
  group.add(wheel);

  // Wheels.
  const wheels: THREE.Mesh[] = [];
  const wheelGeo = new THREE.CylinderGeometry(0.34, 0.34, 0.28, 12);
  const hubGeo = new THREE.CylinderGeometry(0.16, 0.16, 0.3, 10);
  const positions: [number, number][] = [[-0.72, 0.95], [0.72, 0.95], [-0.72, -0.95], [0.72, -0.95]];
  for (const [x, z] of positions) {
    const pivot = new THREE.Group();
    pivot.position.set(x, 0.34, z);
    const tyre = new THREE.Mesh(wheelGeo, dark);
    tyre.rotation.z = Math.PI / 2;
    tyre.castShadow = true;
    const hub = new THREE.Mesh(hubGeo, metal);
    hub.rotation.z = Math.PI / 2;
    pivot.add(tyre, hub);
    group.add(pivot);
    wheels.push(tyre); // steer rotation applied to pivot below via userData
    pivot.userData.isFront = z > 0;
    (pivot as THREE.Group).userData.spin = tyre;
    group.userData.pivots = [...((group.userData.pivots as THREE.Group[]) ?? []), pivot];
  }

  // Drift / boost flames at the rear.
  const flameMat = new THREE.MeshBasicMaterial({ color: 0x35c4ff, transparent: true, opacity: 0.95 });
  const makeFlame = (x: number) => {
    const f = new THREE.Mesh(new THREE.ConeGeometry(0.18, 1.0, 8), flameMat.clone());
    f.position.set(x, 0.32, -1.45);
    f.rotation.x = Math.PI / 2 + 0.15; // pointing backwards
    f.visible = false;
    group.add(f);
    return f;
  };
  const flameL = makeFlame(-0.5);
  const flameR = makeFlame(0.5);

  return {
    group,
    wheels,
    flameL,
    flameR,
    body: floorPan,
    setSteer(angle: number) {
      for (const pivot of (group.userData.pivots as THREE.Group[]) ?? []) {
        if (pivot.userData.isFront) pivot.rotation.y = angle;
      }
    },
    setFlames(visible: boolean, superTurbo: boolean) {
      for (const f of [flameL, flameR]) {
        f.visible = visible;
        const mat = f.material as THREE.MeshBasicMaterial;
        mat.color.set(superTurbo ? 0xff7a1a : 0x35c4ff);
        f.scale.set(1, visible ? 1 : 0.001, 1);
      }
    },
  };
}

export interface KartState {
  position: THREE.Vector3;
  heading: number;
  speed: number; // m/s, forward positive
  driftCharge: number; // 0..1 while drifting
  drifting: boolean;
  boostTime: number; // seconds of boost remaining
  boostPower: number; // multiplier while boosting (1.25 mini / 1.45 super / 1.3 pad)
  trackIndex: number;
  totalProgress: number; // samples travelled since race start (unwrapped)
  lap: number;
  finished: boolean;
  finishTime: number;
  /** Cooldown timers for boost pads, keyed by pad index. */
  padCooldown: Map<number, number>;
  /** Held item (Phase 1), null when empty. */
  item: ItemType | null;
  /** Seconds remaining while spinning from a hazard / zap. */
  spinTime: number;
  /** Accumulated visual spin angle while spinning. */
  spinAngle: number;
  /** Seconds of Starlight invincibility remaining. */
  starTime: number;
  /** Seconds of Coin speed bonus remaining. */
  coinTime: number;
  visual: KartVisual;
}

export function createKartState(position: THREE.Vector3, heading: number, visual: KartVisual): KartState {
  return {
    position: position.clone(),
    heading,
    speed: 0,
    driftCharge: 0,
    drifting: false,
    boostTime: 0,
    boostPower: 1,
    trackIndex: 0,
    totalProgress: 0,
    lap: 1,
    finished: false,
    finishTime: 0,
    padCooldown: new Map(),
    item: null,
    spinTime: 0,
    spinAngle: 0,
    starTime: 0,
    coinTime: 0,
    visual,
  };
}

export const KART_COLORS = [
  { name: 'Ruby', body: 0xe23b3b, driver: 0xffffff },
  { name: 'Azure', body: 0x2f7fe0, driver: 0xffd23c },
  { name: 'Leaf', body: 0x3aa655, driver: 0xffffff },
  { name: 'Sunny', body: 0xffb830, driver: 0x2f7fe0 },
  { name: 'Grape', body: 0x8b5cf6, driver: 0xffffff },
  { name: 'Jet', body: 0x2b2f38, driver: 0xff5d5d },
  { name: 'Rose', body: 0xf472b6, driver: 0xffffff },
  { name: 'Teal', body: 0x17a2b8, driver: 0xffd23c },
];
