# ターボサーキット / Turbo Circuit

Mac・iPhone・iPad で遊べるブラウザ製カートレースゲーム。
設計書は [design-proposal.md](design-proposal.md) を参照。

## 現在の状態: フェーズ0 プロトタイプ

- サンシャインビーチコース 1 周回（3周レース）、8台対戦（プレイヤー＋CPU 7台）
- ドリフト → ミニターボ／スーパーターボ、ブーストパッド
- キーボード／ゲームパッド／タッチ操作、カウントダウン、HUD・ミニマップ、結果画面
- まだアイテム・グランプリ・コース選択は未実装（フェーズ1）

## 遊ぶ（公開版）

https://qua2psy10-web.github.io/bionic-game-cartrace/ — `main` への push で自動デプロイされます。

## ローカルで起動

```bash
npm install
npm run dev        # http://localhost:5173/ をブラウザで開く
```

iPhone／iPad で試す場合は、同じ Wi-Fi 上で `npm run dev` した Mac の IP アドレス
（例: `http://192.168.x.x:5173/`）を Safari で開く。横画面でプレイすること。

## ビルド

```bash
npm run build      # dist/ に静的ファイルが出力される
npm run preview    # ビルド成果物をローカルで確認
```

## 操作

| 入力 | アクション |
|---|---|
| W / ↑ | アクセル |
| S / ↓ | ブレーキ |
| A・D / ←・→ | 旋回 |
| Space | ドリフト（離すとターボ） |
| R | リスポーン |
| Esc / P | ポーズ |
| ゲームパッド | RT アクセル / LT ブレーキ / B ドリフト / A アイテム |
| タッチ | 左: ◀ ▶ ／ 右: GAS・BRK・DRIFT |

## 技術

TypeScript + Vite + Three.js（WebGL 3D）。物理はカスタムアーケード方式。
