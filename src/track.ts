import * as THREE from 'three';
import type { CourseDef } from './courses';

/**
 * Track definition: a closed Catmull-Rom spline, pre-sampled into a fixed
 * number of points so the game loop can find the nearest point (and hence
 * lateral distance / lap progress) cheaply. Phase 1 courses are flat.
 */
export interface BoostPad {
  /** Sample index the pad is centred on. */
  index: number;
  /** Half-length of the pad along the track, in samples. */
  halfLength: number;
}

export interface TrackData {
  def: CourseDef;
  curve: THREE.CatmullRomCurve3;
  points: THREE.Vector3[];
  tangents: THREE.Vector3[];
  /** Perpendicular (right-hand) unit vectors at each sample. */
  normals: THREE.Vector3[];
  /** Approximate curvature (1/radius) per sample, used for AI corner speed. */
  curvature: number[];
  length: number;
  sampleCount: number;
  halfWidth: number;
  boostPads: BoostPad[];
}

export function createTrack(def: CourseDef, halfWidth = 7): TrackData {
  const curve = new THREE.CatmullRomCurve3(
    def.controlPoints.map(([x, z]) => new THREE.Vector3(x, 0, z)),
    true,
    'catmullrom',
    0.6,
  );

  const sampleCount = 1200;
  const points = curve.getSpacedPoints(sampleCount); // last point duplicates the first
  points.pop();
  const tangents: THREE.Vector3[] = [];
  const normals: THREE.Vector3[] = [];
  const curvature: number[] = [];

  for (let i = 0; i < sampleCount; i++) {
    const prev = points[(i - 1 + sampleCount) % sampleCount];
    const next = points[(i + 1) % sampleCount];
    const tangent = next.clone().sub(prev).normalize();
    tangents.push(tangent);
    normals.push(new THREE.Vector3(-tangent.z, 0, tangent.x)); // right-hand normal
    const chord = prev.distanceTo(next);
    const angle = prev.clone().sub(points[i]).angleTo(next.clone().sub(points[i]));
    curvature.push(chord > 0 ? angle / chord : 0);
  }

  // Six boost pads spread around the circuit (indices chosen by lap fraction).
  const boostPads: BoostPad[] = [0.08, 0.24, 0.38, 0.52, 0.68, 0.86].map((f) => ({
    index: Math.round(f * sampleCount) % sampleCount,
    halfLength: 6,
  }));

  return { def, curve, points, tangents, normals, curvature, length: curve.getLength(), sampleCount, halfWidth, boostPads };
}

/** Result of locating a position on the track. */
export interface TrackLocation {
  /** Nearest sample index. */
  index: number;
  /** Signed lateral offset from the centre line (metres, + = right). */
  lateral: number;
  /** Distance along the track from the start line, in samples. */
  distance: number;
  /** True when the kart is on the drivable surface. */
  onRoad: boolean;
}

/**
 * Find the nearest sample, searching a window around the previous index first
 * (the kart moves only a few samples per frame) and falling back to a full scan.
 */
export function locateOnTrack(track: TrackData, pos: THREE.Vector3, hintIndex: number): TrackLocation {
  const n = track.sampleCount;
  let best = hintIndex;
  let bestDist = Infinity;

  for (let k = -30; k <= 30; k++) {
    const i = (hintIndex + k + n) % n;
    const d = pos.distanceToSquared(track.points[i]);
    if (d < bestDist) { bestDist = d; best = i; }
  }
  if (bestDist > 400) {
    // Far from the hint (respawn, first frame): scan everything once.
    for (let i = 0; i < n; i++) {
      const d = pos.distanceToSquared(track.points[i]);
      if (d < bestDist) { bestDist = d; best = i; }
    }
  }

  const centre = track.points[best];
  const lateral = pos.clone().sub(centre).dot(track.normals[best]);
  return {
    index: best,
    lateral,
    distance: best,
    onRoad: Math.abs(lateral) <= track.halfWidth,
  };
}

/** Signed forward progress (in samples) from `from` to `to`, handling wrap-around. */
export function forwardDelta(from: number, to: number, sampleCount: number): number {
  let d = (to - from) % sampleCount;
  if (d > sampleCount / 2) d -= sampleCount;
  if (d < -sampleCount / 2) d += sampleCount;
  return d;
}

/** Build a ribbon mesh following the track. `width` is the full width in metres. */
function buildRibbon(track: TrackData, width: number, y: number, vRepeat: number): THREE.BufferGeometry {
  const n = track.sampleCount;
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const half = width / 2;

  for (let i = 0; i <= n; i++) {
    const idx = i % n;
    const p = track.points[idx];
    const nrm = track.normals[idx];
    positions.push(p.x - nrm.x * half, y, p.z - nrm.z * half);
    positions.push(p.x + nrm.x * half, y, p.z + nrm.z * half);
    uvs.push(0, (i / n) * vRepeat, 1, (i / n) * vRepeat);
    if (i < n) {
      const a = i * 2;
      indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

function asphaltTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 128; c.height = 256;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#4a4d57';
  ctx.fillRect(0, 0, 128, 256);
  for (let i = 0; i < 500; i++) {
    ctx.fillStyle = Math.random() > 0.5 ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.08)';
    ctx.fillRect(Math.random() * 128, Math.random() * 256, 2, 2);
  }
  ctx.fillStyle = '#e8e4d8';
  ctx.fillRect(62, 20, 4, 60);
  ctx.fillStyle = '#f2c14e';
  ctx.fillRect(6, 0, 3, 256);
  ctx.fillRect(119, 0, 3, 256);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 4;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function checkeredTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 128; c.height = 64;
  const ctx = c.getContext('2d')!;
  const s = 16;
  for (let y = 0; y < 4; y++) for (let x = 0; x < 8; x++) {
    ctx.fillStyle = (x + y) % 2 ? '#111' : '#fff';
    ctx.fillRect(x * s, y * s, s, s);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Create all static track meshes (road, shoulders, start line, boost pads, ground). */
export function buildTrackMeshes(track: TrackData): THREE.Group {
  const group = new THREE.Group();
  const def = track.def;

  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(600, 600),
    new THREE.MeshLambertMaterial({ color: def.groundColor }),
  );
  ground.rotation.x = -Math.PI / 2;
  ground.position.y = -0.15;
  ground.receiveShadow = true;
  group.add(ground);

  const shoulder = new THREE.Mesh(
    buildRibbon(track, track.halfWidth * 2 + 3.2, -0.05, 220),
    new THREE.MeshLambertMaterial({ color: def.shoulderColor }),
  );
  shoulder.receiveShadow = true;
  group.add(shoulder);

  const road = new THREE.Mesh(
    buildRibbon(track, track.halfWidth * 2, 0, 220),
    new THREE.MeshLambertMaterial({ map: asphaltTexture() }),
  );
  road.receiveShadow = true;
  group.add(road);

  const start = new THREE.Mesh(
    new THREE.PlaneGeometry(track.halfWidth * 2, 3),
    new THREE.MeshBasicMaterial({ map: checkeredTexture() }),
  );
  start.rotation.x = -Math.PI / 2;
  start.rotation.z = -Math.atan2(track.tangents[0].x, track.tangents[0].z) + Math.PI / 2;
  start.position.copy(track.points[0]).y = 0.03;
  group.add(start);

  for (const pad of track.boostPads) {
    const padMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(track.halfWidth * 1.6, 2.6),
      new THREE.MeshBasicMaterial({ color: 0xff8c1a, transparent: true, opacity: 0.85 }),
    );
    padMesh.rotation.x = -Math.PI / 2;
    padMesh.rotation.z = -Math.atan2(track.tangents[pad.index].x, track.tangents[pad.index].z) + Math.PI / 2;
    padMesh.position.copy(track.points[pad.index]).y = 0.06;
    group.add(padMesh);
  }

  return group;
}

function randomPointOutside(track: TrackData, margin = 7): THREE.Vector3 | null {
  for (let attempt = 0; attempt < 12; attempt++) {
    const p = new THREE.Vector3((Math.random() - 0.5) * 320, 0, (Math.random() - 0.5) * 320);
    const loc = locateOnTrack(track, p, Math.floor(Math.random() * track.sampleCount));
    if (Math.abs(loc.lateral) > track.halfWidth + margin) return p;
  }
  return null;
}

function makePalm(): THREE.Group {
  const palm = new THREE.Group();
  const trunk = new THREE.Mesh(
    new THREE.CylinderGeometry(0.22, 0.34, 4.2, 7),
    new THREE.MeshLambertMaterial({ color: 0x8a5a33 }),
  );
  trunk.position.y = 2.1; trunk.castShadow = true;
  palm.add(trunk);
  const leafMat = new THREE.MeshLambertMaterial({ color: 0x2e8b47 });
  for (let leaf = 0; leaf < 5; leaf++) {
    const frond = new THREE.Mesh(new THREE.ConeGeometry(0.55, 2.4, 4), leafMat);
    const a = (leaf / 5) * Math.PI * 2;
    frond.position.set(Math.cos(a) * 1.0, 4.3, Math.sin(a) * 1.0);
    frond.rotation.set(Math.sin(a) * 0.9, 0, -Math.cos(a) * 0.9);
    frond.castShadow = true;
    palm.add(frond);
  }
  return palm;
}

function makePine(snowy: boolean): THREE.Group {
  const tree = new THREE.Group();
  const trunk = new THREE.Mesh(
    new THREE.CylinderGeometry(0.25, 0.35, 1.6, 7),
    new THREE.MeshLambertMaterial({ color: 0x6b4423 }),
  );
  trunk.position.y = 0.8; trunk.castShadow = true;
  tree.add(trunk);
  const green = new THREE.MeshLambertMaterial({ color: snowy ? 0x2f7d4f : 0x2e7d46 });
  const layers = snowy ? [2.2, 3.2, 4.1] : [2.0, 2.9];
  layers.forEach((y, i) => {
    const cone = new THREE.Mesh(new THREE.ConeGeometry(1.7 - i * 0.45, 1.9, 8), green);
    cone.position.y = y; cone.castShadow = true;
    tree.add(cone);
  });
  if (snowy) {
    const cap = new THREE.Mesh(new THREE.ConeGeometry(0.9, 0.7, 8), new THREE.MeshLambertMaterial({ color: 0xffffff }));
    cap.position.y = layers[layers.length - 1] + 0.7;
    tree.add(cap);
  }
  return tree;
}

/** Theme-appropriate decorations, placed away from the road. */
export function buildDecorations(track: TrackData, count = 46): THREE.Group {
  const group = new THREE.Group();
  const theme = track.def.theme;

  if (theme === 'beach') {
    const umbrellaMats = [0xff5d5d, 0x3aa6ff, 0xffc93c, 0x9b5de5].map(
      (c) => new THREE.MeshLambertMaterial({ color: c }),
    );
    const poleMat = new THREE.MeshLambertMaterial({ color: 0x8a5a33 });
    for (let i = 0; i < count; i++) {
      const p = randomPointOutside(track);
      if (!p) continue;
      if (i % 3 === 0) {
        const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, 2.2, 6), poleMat);
        pole.position.set(p.x, 1.1, p.z); pole.castShadow = true;
        const canopy = new THREE.Mesh(new THREE.ConeGeometry(1.7, 0.7, 8), umbrellaMats[i % umbrellaMats.length]);
        canopy.position.set(p.x, 2.3, p.z); canopy.castShadow = true;
        group.add(pole, canopy);
      } else {
        const palm = makePalm();
        palm.position.copy(p);
        palm.rotation.y = Math.random() * Math.PI * 2;
        group.add(palm);
      }
    }
  } else if (theme === 'snow') {
    for (let i = 0; i < count; i++) {
      const p = randomPointOutside(track);
      if (!p) continue;
      const tree = makePine(true);
      tree.position.copy(p);
      tree.scale.setScalar(0.9 + Math.random() * 0.5);
      group.add(tree);
    }
  } else if (theme === 'jungle') {
    for (let i = 0; i < count; i++) {
      const p = randomPointOutside(track);
      if (!p) continue;
      if (i % 4 === 0) {
        const bush = new THREE.Mesh(
          new THREE.SphereGeometry(1.1 + Math.random() * 0.7, 8, 6),
          new THREE.MeshLambertMaterial({ color: 0x3d9e4d }),
        );
        bush.position.set(p.x, 0.7, p.z);
        bush.scale.y = 0.75; bush.castShadow = true;
        group.add(bush);
      } else {
        const tree = makePine(false);
        tree.position.copy(p);
        tree.scale.setScalar(1.1 + Math.random() * 0.4);
        group.add(tree);
      }
    }
  } else {
    // Neon city: buildings with glowing neon tops + street lamps along the road.
    const neonColors = [0xff2e88, 0x00e5ff, 0xffd23c, 0x9b5de5, 0x2ee6a8];
    for (let i = 0; i < 18; i++) {
      const p = randomPointOutside(track, 12);
      if (!p) continue;
      const h = 6 + Math.random() * 12;
      const building = new THREE.Mesh(
        new THREE.BoxGeometry(6 + Math.random() * 5, h, 6 + Math.random() * 5),
        new THREE.MeshLambertMaterial({ color: 0x232b3d }),
      );
      building.position.set(p.x, h / 2, p.z);
      building.castShadow = true;
      const glow = new THREE.Mesh(
        new THREE.BoxGeometry(building.geometry.parameters.width + 0.4, 0.4, building.geometry.parameters.depth + 0.4),
        new THREE.MeshBasicMaterial({ color: neonColors[i % neonColors.length] }),
      );
      glow.position.set(p.x, h + 0.2, p.z);
      group.add(building, glow);
    }
    const lampMat = new THREE.MeshLambertMaterial({ color: 0x9aa3b2 });
    for (let s = 0; s < track.sampleCount; s += 90) {
      const side = (s / 90) % 2 === 0 ? 1 : -1;
      const p = track.points[s];
      const nrm = track.normals[s];
      const x = p.x + nrm.x * side * (track.halfWidth + 3.5);
      const z = p.z + nrm.z * side * (track.halfWidth + 3.5);
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 4.2, 6), lampMat);
      pole.position.set(x, 2.1, z);
      const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.35, 10, 8), new THREE.MeshBasicMaterial({ color: 0xfff2b0 }));
      lamp.position.set(x, 4.3, z);
      group.add(pole, lamp);
    }
  }

  // Clouds (not for the night course).
  if (theme !== 'night') {
    const cloudMat = new THREE.MeshLambertMaterial({ color: 0xffffff, transparent: true, opacity: 0.92 });
    for (let i = 0; i < 7; i++) {
      const cloud = new THREE.Group();
      for (let j = 0; j < 3; j++) {
        const puff = new THREE.Mesh(new THREE.SphereGeometry(3 + Math.random() * 2, 10, 8), cloudMat);
        puff.position.set(j * 4 - 4, Math.random() * 0.8, Math.random() * 2);
        puff.scale.y = 0.55;
        cloud.add(puff);
      }
      cloud.position.set((Math.random() - 0.5) * 400, 42 + Math.random() * 10, (Math.random() - 0.5) * 400);
      group.add(cloud);
    }
  }
  return group;
}
