# HerdVision (Pixel Nomads)

Livestock counting and pasture record-keeping web app built with TanStack Start, React, Tailwind CSS, Supabase, and a Python YOLO-World + ByteTrack vision service.

## Features

- **Live & video counting**: Single or dual-camera livestock counting with ground-plane homography calibration and cross-camera ID fusion.
- **Photo counting**: Upload pasture photos for automatic animal detection (in-browser computer vision or external YOLO-World service) with interactive verification and manual adjustment.
- **Herder accounts & history**: Save pasture records and photos to Supabase with Row Level Security.

## Local Development

```sh
cp .env.example .env
# Fill in your Supabase project URL and publishable key in .env
npm install
npm run dev
```

## Build & Deploy

```sh
npm test
npm run build
firebase deploy --only hosting
```
