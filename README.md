# LabelVex

繁體中文 | [English](./README.en.md)

一套基於 Electron、React 與 TypeScript 打造的跨平台影像標註、資料集品質分析與匯出桌面應用程式。

## 主要功能

- **多形狀影像標註**：支援矩形框（`W`）、多邊形（`P`）與旋轉框 / OBB（`O`），支援頂點編輯、LabelMe JSON 讀寫與復原／重做（Undo / Redo）歷史紀錄
- **流暢的鍵盤工作流**：透過 `labelvex-media://` 本地串流、LRU 圖片預取與虛擬化檔案列表，流暢處理大型資料集
- **資料集整理與篩選**：支援檔名與標籤狀態篩選、多選與批次複製／移動至目標資料夾
- **資料集分析套件**：提供類別統計圖表、複合鍵類別失衡熱圖與自動標註異常健檢，並可點擊異常項目直接跳回標註畫面修正
- **非同步 YOLO 匯出**：支援自動偵測資料集切分（`train` / `valid` / `val` / `test`），將矩形框標註匯出為 YOLO 格式（`images/`、`labels/`、`data.yaml`），並提供進度追蹤與中途取消
- **跨平台與個人化體驗**：支援 Windows、macOS（`arm64` / `x64`）與 Linux，內建亮／暗色主題切換與應用程式內建更新日誌檢視器

## 下載與安裝

請前往 [GitHub Releases](https://github.com/unimimic/labelvex/releases) 下載對應作業系統的安裝檔：

- **Windows**：`.exe` 安裝程式（`x64`）
- **macOS**：`.dmg` / `.zip`（支援 Apple Silicon `arm64` 與 Intel `x64`）
- **Linux**：`.AppImage` / `.deb`（`x64`）

### 下載校驗

每次正式發版皆會隨附 `SHA256SUMS.txt`，下載後可先比對雜湊值確認檔案完整性：

```bash
# macOS / Linux
shasum -a 256 -c SHA256SUMS.txt
```

### macOS 首次開啟說明

目前發版尚未啟用 Apple 程式碼簽章與公證，macOS 首次開啟時可能會提示「無法驗證開發者」或「已損毀，無法打開」。確認檔案已通過 `SHA256SUMS.txt` 校驗後，可透過下列任一方式開啟：

1. 前往「系統設定 → 隱私權與安全性」，點擊「強制打開」；或
2. 在終端機對已安裝的 App 移除隔離屬性：
   ```bash
   xattr -cr /Applications/LabelVex.app
   ```

> **應用程式內更新說明**：
>
> - **Windows（`.exe`）與 Linux（`.AppImage`）**：偵測到新版本時會在右下角與狀態列顯示更新按鈕，點擊後可在背景下載更新檔，完成後點擊「重啟並更新」即會自動儲存標註、關閉程式並重啟完成更新。
> - **macOS 與 Linux（`.deb`）**：因尚未啟用 Apple 程式碼簽章與公證（或 `.deb` 套件格式限制），偵測到新版本時會提示前往 GitHub Releases 手動下載安裝。

## 支援格式

- **圖片格式**：`.png`、`.jpg`、`.jpeg`、`.webp`
- **標註檔格式**：與圖片同名之 LabelMe `.json`（支援 `rectangle`、`polygon` 與旋轉框）
- **匯出格式**：YOLO 資料集格式（`images/`、`labels/`、`data.yaml`；目前轉換矩形框標註）

## 常用快捷鍵

| 快捷鍵                         | 功能                                                                                                     |
| ------------------------------ | -------------------------------------------------------------------------------------------------------- |
| `W`                            | 切換繪製矩形框／選取工具                                                                                 |
| `P`                            | 切換繪製多邊形／選取工具（點擊加點，點起點／雙擊／`Enter` 封閉，右鍵／`Backspace` 退回一點，`Esc` 取消） |
| `O`                            | 切換繪製旋轉框／選取工具                                                                                 |
| `V`                            | 切換至選取／編輯工具                                                                                     |
| `Q` / `E`                      | 旋轉選取中的旋轉框（搭配 `Shift` 微調／吸附）                                                            |
| `A` / `D`                      | 切換上一張／下一張圖片                                                                                   |
| `Space` + 拖曳                 | 平移畫布                                                                                                 |
| `0` / `R`                      | 縮放至適應視窗大小                                                                                       |
| `L`                            | 顯示／隱藏畫布上的類別標籤                                                                               |
| `Ctrl+Z` / `Cmd+Z`             | 復原（Undo）                                                                                             |
| `Ctrl+Shift+Z` / `Cmd+Shift+Z` | 重做（Redo）                                                                                             |
| `Delete` / `F`                 | 刪除選取中的標註                                                                                         |

## 開發指南

### 環境需求

- Node.js `>= 22.12.0`（建議搭配 `.node-version` 使用 Node 22）
- pnpm `>= 12.0.0`（可透過 `corepack enable` 或 `npm install -g pnpm` 安裝）

### 安裝相依套件

```bash
git clone https://github.com/unimimic/labelvex.git
cd labelvex
pnpm install
```

### 啟動開發模式

```bash
pnpm dev
```

### 品質檢查與測試

```bash
pnpm lint
pnpm format:check
pnpm typecheck
pnpm test
pnpm test:coverage
pnpm build
pnpm test:e2e

# 或一次執行完整 CI 品質驗證流程：
pnpm verify
```

### 本機打包

```bash
pnpm build:mac
pnpm build:win
pnpm build:linux
```

## 更新日誌

完整版本變更紀錄請參閱 [CHANGELOG.md](./CHANGELOG.md)。

## 授權條款

Copyright (C) 2026 unimimic

本專案採用 **GNU Affero General Public License v3.0（AGPL-3.0-only）** 授權，詳情請參閱 [LICENSE](./LICENSE)。
