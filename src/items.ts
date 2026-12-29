/** Item definitions and position-based draws (Phase 1). */

export type ItemType = 'turbo' | 'star' | 'zap' | 'banana' | 'lightning' | 'oil' | 'coin';

export interface ItemDef {
  icon: string;
  name: string;
  japaneseName: string;
  description: string;
}

export const ITEM_DEFS: Record<ItemType, ItemDef> = {
  turbo: { icon: '💨', name: 'Turbo Dash', japaneseName: 'ターボダッシュ', description: 'しばらく加速する' },
  star: { icon: '⭐', name: 'Starlight', japaneseName: 'スターライト', description: '無敵化＋加速。他車を跳ね飛ばす' },
  zap: { icon: '⚡', name: 'Zap Ball', japaneseName: 'ザップボール', description: '前方を追尾して当たった車をスピンさせる' },
  banana: { icon: '🍌', name: 'Banana', japaneseName: 'バナナ', description: '落としておくと踏んだ車が滑る' },
  lightning: { icon: '⛈️', name: 'Lightning', japaneseName: 'ライティング', description: '全車が遅くなり、自分は加速' },
  oil: { icon: '🛢️', name: 'Oil Slick', japaneseName: 'オイルスリック', description: '範囲で滑る黒いシミを落とす' },
  coin: { icon: '🪙', name: 'Coin', japaneseName: 'コイン', description: '10秒間、速度と加速が少し上がる' },
};

/** Weighted draw: the worse the rank, the stronger the item pool. */
const POOLS: Record<string, [ItemType, number][]> = {
  low: [['turbo', 5], ['coin', 3], ['banana', 2], ['zap', 1]],
  mid: [['turbo', 4], ['coin', 3], ['banana', 2], ['zap', 2], ['oil', 1], ['star', 1]],
  high: [['turbo', 3], ['zap', 3], ['banana', 2], ['coin', 2], ['oil', 1], ['star', 2], ['lightning', 1]],
  top: [['star', 3], ['lightning', 2], ['zap', 3], ['turbo', 2], ['coin', 2]],
};

export function drawItem(rank: number): ItemType {
  const pool = rank <= 2 ? POOLS.low : rank <= 4 ? POOLS.mid : rank <= 6 ? POOLS.high : POOLS.top;
  const total = pool.reduce((sum, [, w]) => sum + w, 0);
  let roll = Math.random() * total;
  for (const [type, w] of pool) {
    roll -= w;
    if (roll <= 0) return type;
  }
  return 'turbo';
}
