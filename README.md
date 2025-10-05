# Chrome Extension (MV3) with React + TypeScript + Vite

This is a minimal MV3 Chrome extension scaffold using React, TypeScript, Vite, and the CRX plugin.

## Features
- Popup UI (`src/popup/*`)
- Background service worker (`src/background/index.ts`)
- Content script with an example widget (`src/content/*`)
- Manifest V3 defined in TypeScript (`src/manifest.ts`)

## Prerequisites
- Node 18+ and npm

## Install
```bash
npm install
```

## Development
- Start the dev server and watch builds:
```bash
npm run dev
```
- Load the extension in Chrome:
  1. Build artifacts are generated in `dist/`
  2. Open Chrome > Extensions > Enable Developer mode
  3. Load unpacked → select the `dist/` directory

Hot reload is supported via the CRX plugin during `npm run dev`.

## Build
```bash
npm run build
```
Outputs production build to `dist/`.

## Structure
```
src/
  manifest.ts              # Manifest V3 (TS)
  popup/
    index.html             # Popup HTML (entry)
    main.tsx               # Renders React app
    ui/App.tsx             # Popup component
    style.css              # Popup styles
  background/
    index.ts               # Service worker
  content/
    index.tsx              # Content script (React widget)
    style.css              # Content styles
public/
  icons/                   # Extension icons
```

## Notes
- `host_permissions` is `<all_urls>` for convenience; restrict for production.
- Popup button demonstrates executing a script in the active tab.
- Content script demonstrates messaging with background via `chrome.runtime.sendMessage`.
