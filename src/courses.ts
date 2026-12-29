/** Course definitions. Track geometry is generated from the control points. */
export type CourseTheme = 'beach' | 'night' | 'snow' | 'jungle';

export interface CourseDef {
  id: string;
  name: string;
  japaneseName: string;
  theme: CourseTheme;
  controlPoints: [number, number][];
  groundColor: number;
  shoulderColor: number;
  skyColor: number;
  fogColor: number;
  /** Directional light intensity (night courses are dimmer). */
  sunIntensity: number;
  sunColor: number;
  hemiIntensity: number;
  blurb: string;
}

export const COURSES: CourseDef[] = [
  {
    id: 'sunshine-beach',
    name: 'Sunshine Beach',
    japaneseName: 'サンシャインビーチ',
    theme: 'beach',
    controlPoints: [
      [0, 0], [70, 10], [130, 45], [145, 105], [110, 160],
      [55, 175], [0, 155], [-55, 165], [-115, 130], [-135, 70],
      [-105, 10], [-60, -25], [-15, -15], [30, -30], [75, -20],
    ],
    groundColor: 0x7dbb5a,
    shoulderColor: 0xe8d199,
    skyColor: 0x87c5eb,
    fogColor: 0x87c5eb,
    sunIntensity: 2.4,
    sunColor: 0xfff2d0,
    hemiIntensity: 1.15,
    blurb: '直線が多く、序盤のブーストパッドで差がつくビーチコース。',
  },
  {
    id: 'neon-city',
    name: 'Neon City',
    japaneseName: 'ネオンスパークシティ',
    theme: 'night',
    controlPoints: [
      [0, 0], [55, 5], [95, 35], [100, 85], [70, 120], [20, 125],
      [-30, 110], [-70, 75], [-85, 25], [-55, -15], [-10, -25], [35, -18],
    ],
    groundColor: 0x2a3247,
    shoulderColor: 0x39435c,
    skyColor: 0x10182e,
    fogColor: 0x10182e,
    sunIntensity: 0.9,
    sunColor: 0xa8c8ff,
    hemiIntensity: 0.55,
    blurb: '夜景とネオンの市街戦。S字コーナーが続くドリフト練習コース。',
  },
  {
    id: 'snow-ridge',
    name: 'Snow Ridge',
    japaneseName: 'スノーモードリッジ',
    theme: 'snow',
    controlPoints: [
      [0, 0], [45, -35], [95, -20], [110, 25], [80, 70], [35, 60],
      [-10, 80], [-60, 60], [-105, 85], [-125, 35], [-100, -10], [-55, -35], [-15, -20],
    ],
    groundColor: 0xeef4fb,
    shoulderColor: 0xcfe2f2,
    skyColor: 0xbcd8f0,
    fogColor: 0xbcd8f0,
    sunIntensity: 2.0,
    sunColor: 0xffffff,
    hemiIntensity: 1.0,
    blurb: '雪道の滑りやすい路面と、ショートカットで逆転可能。',
  },
  {
    id: 'jungle-river',
    name: 'Jungle River',
    japaneseName: 'ジャングルリバー',
    theme: 'jungle',
    controlPoints: [
      [0, 0], [60, 20], [115, 10], [130, 60], [95, 110], [45, 125],
      [-5, 105], [-55, 120], [-110, 85], [-135, 30], [-110, -25], [-60, -45], [-10, -30], [40, -40],
    ],
    groundColor: 0x4f9e44,
    shoulderColor: 0xc9b458,
    skyColor: 0x8fd0a8,
    fogColor: 0x8fd0a8,
    sunIntensity: 2.2,
    sunColor: 0xfff6d8,
    hemiIntensity: 1.1,
    blurb: 'うねる熱帯の川沿いコース。アイテムボックスが多めに配置。',
  },
];
