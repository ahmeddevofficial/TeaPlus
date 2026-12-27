<div align="center">

![Tea+ galaxy banner](public/images/readme-banner.svg)

**A cinematic home for discovering movies, TV shows, and anime.**

[![Next.js](https://img.shields.io/badge/Next.js-16-black?style=flat-square&logo=next.js)](https://nextjs.org/) [![React](https://img.shields.io/badge/React-19-20232a?style=flat-square&logo=react&logoColor=61dafb)](https://react.dev/) [![TypeScript](https://img.shields.io/badge/TypeScript-5-3178c6?style=flat-square&logo=typescript&logoColor=white)](https://www.typescriptlang.org/) [![MIT](https://img.shields.io/badge/License-MIT-444?style=flat-square)](LICENSE)

[Features](#features) · [Getting started](#getting-started) · [Playback](#playback-and-ffmpeg) · [Project layout](#project-layout)

</div>

---

Tea+ is a Next.js media discovery and playback interface with a dark, cinematic design. Browse titles, search the catalog, manage a local library, and resume watching from your saved position.

## Features

- **Discover** — Browse movies, TV series, anime, and genres with title details and search.
- **Watch** — Play supported direct and HLS sources, switch available sources, and navigate TV episodes.
- **Library** — Save titles and track viewing progress on this device.
- **Extensions** — Manage installed sources, add repositories, and check provider availability.
- **Profile and settings** — Customize your local profile, playback defaults, motion preferences, language, and library view.
- **Help and passes** — Browse support topics and compare locally saved subscription previews.

## Getting started

### Requirements

- Node.js 22.13 or newer (provider isolation uses Node's permission model)
- npm
- FFmpeg and FFprobe for browser transcoding and duration detection

### Install

```bash
git clone https://github.com/Dattebayoolo/TeaPlus.git
cd TeaPlus
npm ci
```

### Configure

Copy `.env.example` to `.env.local` and set the values you need.

```env
# Optional TMDB API v3 key for live catalog data
TMDB_API_KEY=your_tmdb_api_key

# Optional absolute path to the FFmpeg executable
# FFMPEG_PATH=C:/ffmpeg/bin/ffmpeg.exe

# Optional: enable the local media page with a folder and a random 32+ character token
# MEDIA_STORAGE_DIR=D:/Videos
# MEDIA_ACCESS_TOKEN=replace-with-a-long-random-secret

# Set a random 32+ character secret in production for encrypted provider stream headers
# TEA_PROXY_SESSION_SECRET=replace-with-another-long-random-secret

# Optional semicolon-separated GitHub repos permitted to run custom providers
# TEA_TRUSTED_PROVIDER_REPOS=https://github.com/owner/provider-repo
```

Without a TMDB key, Tea+ uses its bundled fallback catalog. Get a key from [TMDB](https://www.themoviedb.org/settings/api) if you want live metadata. Keep keys in your local environment file.

TMDB requests go through the same-origin server API, so the key is never sent to the browser. Local media is optional: set both `MEDIA_STORAGE_DIR` and `MEDIA_ACCESS_TOKEN`, restart the server, and open **Library → Local media**. The media page supports MP4, MKV, MOV, AVI, MPEG, and WebM files. The token is used to unlock a short lived browser session; it is not stored in browser local storage.

Provider scripts run in a child process with filesystem and network permissions restricted. The built-in provider repository is trusted by default. Custom repositories must be listed in `TEA_TRUSTED_PROVIDER_REPOS` before their code can execute. In production, set `TEA_PROXY_SESSION_SECRET` so provider-specific stream headers can be carried in encrypted, expiring tokens.

### Run

```bash
npm run dev
```

Open [http://localhost:3000](http://localhost:3000). Restart the development server after changing environment variables.

## Playback and FFmpeg

Tea+ can convert supported sources to fragmented MP4 with H.264 video and AAC audio for browser playback. Install FFmpeg with `libx264` and AAC support, and make sure `ffmpeg` and `ffprobe` are on your PATH. Alternatively, set `FFMPEG_PATH` to the FFmpeg executable with FFprobe in the same directory.

Transcoding uses server CPU. Seeking starts a new conversion at the requested position when duration is available. HDR output is converted to 8-bit without HDR tone mapping. Use only sources you are authorized to access.

Profile, library, preferences, and pass selections are stored in the browser. Subscription passes are free previews and do not process payments.

## Commands

| Command                | Purpose                      |
| ---------------------- | ---------------------------- |
| `npm run dev`          | Start the development server |
| `npm run build`        | Create a production build    |
| `npm run start`        | Serve the production build   |
| `npm run type-check`   | Check TypeScript types       |
| `npm run lint`         | Run ESLint                   |
| `npm run format:check` | Check formatting             |
| `npm test`             | Run provider runtime regression tests |

## Project layout

```text
src/
  app/          Pages and API routes
  components/   Shared UI and landing sections
  context/      Local profile, library, language, and extension state
  services/     Catalog and playback source services
  styles/       Page styles and design tokens
  types/        Shared TypeScript types
public/         Static artwork and assets
```

## License and attribution

Tea+ is released under the [MIT License](LICENSE).

This product uses the TMDB API but is not endorsed or certified by TMDB.
