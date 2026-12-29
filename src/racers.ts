import type { ItemType } from './items';

/** Racer definitions. Stats are the three axes from the design proposal. */
export interface RacerDef {
  id: string;
  name: string;
  animal: string;
  /** Max speed (m/s) */
  maxSpeed: number;
  /** Acceleration (m/s^2) */
  accel: number;
  /** Steering rate (rad/s) at low speed */
  steer: number;
  /** Kart paint colour when the player uses this racer. */
  bodyColor: number;
  driverColor: number;
  description: string;
}

export const RACERS: RacerDef[] = [
  {
    id: 'mimi', name: 'ミミ', animal: 'うさぎ', maxSpeed: 36, accel: 29, steer: 2.15,
    bodyColor: 0xe23b3b, driverColor: 0xffffff,
    description: '軽やか・初心者向け。加速が速く、曲がりやすい。',
  },
  {
    id: 'leo', name: 'レオ', animal: 'ライオン', maxSpeed: 38, accel: 24, steer: 1.85,
    bodyColor: 0xf2a93b, driverColor: 0x2f7fe0,
    description: 'バランス型。全般が平均的で、誰にでも扱いやすい。',
  },
  {
    id: 'pipi', name: 'ピピ', animal: 'ペンギン', maxSpeed: 41.5, accel: 20, steer: 1.55,
    bodyColor: 0x2f7fe0, driverColor: 0xffd23c,
    description: '重め・安定型。最高速度が高いが加速は遅い。',
  },
  {
    id: 'zoro', name: 'ゾロ', animal: 'コブラ', maxSpeed: 42.5, accel: 22, steer: 1.75,
    bodyColor: 0x2b2f38, driverColor: 0xff5d5d,
    description: '高速・上級者向け。速いが安定性に欠ける。',
  },
];

export type Mode = 'quick' | 'grandprix' | 'timeattack' | 'cpu';

export type Difficulty = 'easy' | 'normal' | 'hard';

export const DIFFICULTY_SKILL: Record<Difficulty, [number, number]> = {
  easy: [0.25, 0.45],
  normal: [0.45, 0.8],
  hard: [0.75, 1.0],
};

export type { ItemType };
