<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="public/images/readme-banner.svg">
    <img alt="Tea+" src="public/images/readme-banner.svg" width="900">
  </picture>

  # Tea+

  **A cinematic home for discovering and watching movies, TV, and anime.**

  [![Next.js](https://img.shields.io/badge/Next.js-16-000000?style=for-the-badge&logo=nextdotjs&logoColor=white)](https://nextjs.org/)
  [![React](https://img.shields.io/badge/React-19-20232A?style=for-the-badge&logo=react&logoColor=61DAFB)](https://react.dev/)
  [![TypeScript](https://img.shields.io/badge/TypeScript-5-3178C6?style=for-the-badge&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
  [![License](https://img.shields.io/badge/License-MIT-8B5CF6?style=for-the-badge)](LICENSE)

  [Features](#-features) · [Quick start](#-quick-start) · [Configuration](#-configuration) · [Commands](#-commands)
</div>

> **Tea+** is a polished Next.js media experience built for discovery, local playback, and a personalized watching library.

## ✨ Features

| Discover | Watch | Manage |
| --- | --- | --- |
| Movies, TV series, anime, and genre browsing | Direct and HLS playback with source switching | Local watchlist and viewing progress |
| Live TMDB catalog search and rich title details | Episode navigation and resumable playback | Browser-based profiles and preferences |
| Cinematic home rows and responsive layouts | FFmpeg transcoding for browser-compatible formats | Local media library and subscription previews |

## 🚀 Quick start

### Requirements

- Node.js **22.13+**
- npm
- FFmpeg and FFprobe for transcoding

### Install and run

```bash
git clone https://github.com/ahmeddevofficial/TeaPlus.git
cd TeaPlus
npm ci
cp .env.example .env.local
npm run dev
```

Open [http://localhost:3000](http://localhost:3000).

## 🔧 Configuration

Copy `.env.example` to `.env.local`, then configure only the features you need.

```dotenv
# Live catalog metadata
TMDB_API_KEY=your_tmdb_api_key

# Optional local media folder
MEDIA_STORAGE_DIR=/absolute/path/to/videos
MEDIA_ACCESS_TOKEN=replace-with-a-long-random-secret

# Production proxy session signing
TEA_PROXY_SESSION_SECRET=replace-with-another-long-random-secret

# Optional trusted custom provider repositories
TEA_TRUSTED_PROVIDER_REPOS=https://github.com/owner/provider-repo

# Optional FFmpeg executable
# FFMPEG_PATH=/absolute/path/to/ffmpeg
```

Without a TMDB key, Tea+ uses the bundled fallback catalog. Keep credentials in `.env.local`; server routes proxy TMDB requests so the API key is never exposed to the browser.

## 🎬 Playback and media

Tea+ can convert supported sources to fragmented MP4 using H.264 video and AAC audio. FFmpeg and FFprobe must be available on `PATH`, or `FFMPEG_PATH` must point to the executable.

- Transcoding is CPU-intensive and starts a seek at the requested position.
- HDR output is converted to 8-bit.
- Local media supports MP4, MKV, MOV, AVI, MPEG, and WebM.
- Provider scripts use restricted child-process permissions.
- Custom provider repositories require explicit trust configuration.

Use only media and sources you are authorized to access.

## 🧰 Commands

| Command | Purpose |
| --- | --- |
| `npm run dev` | Start the development server |
| `npm run build` | Create an optimized production build |
| `npm run start` | Serve the production build |
| `npm run type-check` | Check TypeScript types |
| `npm run lint` | Run ESLint |
| `npm run format:check` | Check Prettier formatting |

## 🗂️ Project structure

```text
src/
  app/          Pages and API routes
  components/   Shared UI and landing sections
  context/      Profiles, library, language, and provider state
  services/     Catalog, provider, and playback services
  styles/       Page styles and design tokens
  types/        Shared TypeScript types
public/         Static artwork and assets
```

## ⚖️ License

Tea+ is available under the [MIT License](LICENSE).

This product uses the TMDB API but is not endorsed or certified by TMDB.
