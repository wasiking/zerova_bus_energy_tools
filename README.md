# ZEROVA 儲能投資效益與 ROI 評估工具（GitHub Pages 靜態專屬版）

專為「**僅使用 GitHub Pages（無後端）**」情境整理：所有計算公式與設定值都已抽離出 `index.html`，解壓後**直接覆蓋放進專案資料夾根目錄**即可推送部署，不會發生 `public/` 巢狀路徑造成的 404 問題。

## 目錄結構（直接對齊 GitHub Pages 根目錄）

```text
Bus_Energy_tool/              # 你的 Git 專案根目錄
├── index.html                # 純網頁骨架（0 公式、0 內嵌 CSS、0 內嵌業務 JS）
├── assets/
│   ├── styles.css            # 樣式、深淺色模式與 A4 PDF 列印排版
│   ├── calc-engine.js        # 【獨立公式檔】所有 TOU / CC / CV / ROI 計算公式
│   └── app.js                # 【獨立介面檔】表單互動、SVG 圖表、分享連結、本機參數載入
├── data/
│   ├── tariffs.json          # 台電電動車電價表與月工作日數
│   ├── templates.json        # 通用示範場域（無特定客戶資訊）
│   └── default-params.json   # 公開參考預設值（勿填入真實底價）
├── .nojekyll                 # GitHub Pages 靜態部署標記
├── .gitignore                # 防止 private-params*.json 誤上傳
└── README.md
```

## 保護公司真實成本的做法（無後端替代方案）

GitHub Pages 本身會把所有 `.html`、`.js`、`.json` 傳送到瀏覽器，因此**切勿把真實底價或毛利寫進公開的 `data/default-params.json`**：

1. 在公開 GitHub repo 的 `data/default-params.json` 保留**中性參考值**。
2. 業務主管在本機打開網頁 → 展開左側 **「系統與成本參數設定」** → 修改為核定數值 → 點選 **「匯出參數檔」**，會下載 `private-params.local.json`（已被 `.gitignore` 忽略）。
3. 透過內部管道將該檔提供給業務同仁；同仁各自點 **「匯入本機參數 JSON」**，參數**只存在自己的瀏覽器 `localStorage`**，完全不會出現在 GitHub 公開網頁程式碼中。
