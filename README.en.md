# LabelVex

[繁體中文](./README.md) | English

A cross-platform desktop application for image annotation, dataset quality analysis, and dataset export, built with Electron, React, and TypeScript.

## Features

- **Multi-shape Image Annotation**: Bounding boxes (`W`), polygons (`P`), and rotated boxes / OBB (`O`) with vertex editing, LabelMe JSON persistence, and undo/redo history
- **Fast Keyboard-Driven Workflow**: Local media streaming (`labelvex-media://`), LRU image prefetching, and a virtualized file list for large datasets
- **Dataset Curation**: Filename and label filtering, multi-selection, and batch copy/move operations to target folders
- **Dataset Analysis Suite**: Class distribution charts, composite-key class imbalance heatmaps, and automated annotation health checks with direct jump-to-label navigation
- **Asynchronous YOLO Export**: Exports rectangle annotations to YOLO format (`images/`, `labels/`, `data.yaml`) with automatic split detection (`train` / `valid` / `val` / `test`), progress tracking, and cancellation
- **Cross-Platform Desktop Support**: Windows, macOS (`arm64` / `x64`), and Linux with light/dark themes and a built-in changelog viewer

## Download & Installation

Download prebuilt binaries from [GitHub Releases](https://github.com/unimimic/labelvex/releases):

- **Windows**: `.exe` installer (`x64`)
- **macOS**: `.dmg` / `.zip` (Apple Silicon `arm64` and Intel `x64`)
- **Linux**: `.AppImage` / `.deb` (`x64`)

### Checksum Verification

Each release includes `SHA256SUMS.txt`. Verify your download before opening:

```bash
# macOS / Linux
shasum -a 256 -c SHA256SUMS.txt
```

### macOS First Launch Note

Release builds are currently unsigned and not notarized. On first launch, macOS Gatekeeper may warn that the developer cannot be verified. After verifying the download against `SHA256SUMS.txt`, you can either allow the app in **System Settings → Privacy & Security** or remove the quarantine attribute:

```bash
xattr -cr /Applications/LabelVex.app
```

> **In-App Update Behavior**:
>
> - **Windows (`.exe`) & Linux (`.AppImage`)**: When a new release is detected, an update notification and status bar button appear so you can download in the background and click **Restart & Update** to flush unsaved annotations, close, update, and relaunch automatically.
> - **macOS & Linux (`.deb`)**: Because builds are unsigned/notarized (and `.deb` packages do not self-update), the update notification links to GitHub Releases for manual download.

## Supported Formats

- **Images**: `.png`, `.jpg`, `.jpeg`, `.webp`
- **Annotations**: LabelMe `.json` sidecar files (`rectangle`, `polygon`, and rotated boxes)
- **Export**: YOLO dataset format (`images/`, `labels/`, `data.yaml`; rectangle annotations)

## Keyboard Shortcuts

| Shortcut                       | Action                                                                                                                                                            |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `W`                            | Toggle rectangle tool / select tool                                                                                                                               |
| `P`                            | Toggle polygon tool / select tool (click to add vertex, click start / double-click / `Enter` to close, right-click / `Backspace` to undo vertex, `Esc` to cancel) |
| `O`                            | Toggle rotated box (OBB) tool / select tool                                                                                                                       |
| `V`                            | Switch to select / edit tool                                                                                                                                      |
| `Q` / `E`                      | Rotate selected OBB (hold `Shift` for snap / fine control)                                                                                                        |
| `A` / `D`                      | Previous / next image                                                                                                                                             |
| `Space` + drag                 | Pan canvas                                                                                                                                                        |
| `0` / `R`                      | Fit image to viewport                                                                                                                                             |
| `L`                            | Toggle label tags on canvas                                                                                                                                       |
| `Ctrl+Z` / `Cmd+Z`             | Undo                                                                                                                                                              |
| `Ctrl+Shift+Z` / `Cmd+Shift+Z` | Redo                                                                                                                                                              |
| `Delete` / `F`                 | Delete selected annotation                                                                                                                                        |

## Development

### Prerequisites

- Node.js `>= 22.12.0` (Node 22 recommended, see `.node-version`)
- pnpm `>= 12.0.0` (`corepack enable` or `npm install -g pnpm`)

### Setup

```bash
git clone https://github.com/unimimic/labelvex.git
cd labelvex
pnpm install
```

### Run in Development Mode

```bash
pnpm dev
```

### Verification & Build

```bash
pnpm lint
pnpm format:check
pnpm typecheck
pnpm test
pnpm test:coverage
pnpm build
pnpm test:e2e

# Or run all CI quality gates in one command:
pnpm verify
```

### Packaging

```bash
pnpm build:mac
pnpm build:win
pnpm build:linux
```

## Changelog

See [CHANGELOG.md](./CHANGELOG.md) for version history.

## License

Copyright (C) 2026 unimimic

Licensed under the **GNU Affero General Public License v3.0 (AGPL-3.0-only)**. See [LICENSE](./LICENSE) for details.
