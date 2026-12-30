# 左營核心區立體都市模型與交通即時資訊系統 (v4.0)

涵蓋**南至大順路、北至新莊仔路、西至中華路、東至自由路**（東西約 2.0 公里 × 南北約 1.5 公里），以 OpenStreetMap 真實道路與輕軌／捷運軌道幾何驅動，讓公車、輕軌列車與路況色帶 100% 沿地圖真實道路與軌道行駛，並搭配 Zoom 分級細節（LOD）OSM 3D 建物、GPU 叢集標記與六列總覽儀表板。

## 線上展示（GitHub Pages）
- https://tsai-py.github.io/zuoying-core-mobility-twin/

## 本機執行與串接交通部 TDX 真實即時資料

```bash
npm install
cp .env.example .env
# 於 .env 填入 TDX_CLIENT_ID 與 TDX_CLIENT_SECRET（僅存於後端）
npm start
```

開啟 `http://localhost:3080`。若未設定 TDX 金鑰或於 GitHub Pages 純靜態執行，系統會自動以真實 OSM 路網（`public/data/osm-network.json`）呈現沿路貼合行駛之即時模擬展示。
