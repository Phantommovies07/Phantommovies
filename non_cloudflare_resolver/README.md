# Phantom Non-Cloudflare Gateway Resolver (Vercel / Docker / VPS)

Because Cloudflare Workers outbound IPs are blocked by `hubcloud.mov`, `hubcdn.club`/`hubcdn.wiki`, `hubdrive.blog`, `one.kmcloud.lol`, and `skydrop.sbs`, running this lightweight Node relay on **Vercel**, **Docker**, **Cloudflare Containers**, or any VPS lets gateway links stream natively inside `<video>` and download in 1 click.

It directly reuses `cloudflare_worker/worker.js` with zero third-party npm dependencies.

## Option A — Vercel (1-Minute GitHub Import, Free)
1. Sign in to [vercel.com/new](https://vercel.com/new) with GitHub and import the `Phantommovies` repository (`vercel.json` + `api/dl.js` are preconfigured).
2. Deploy — Vercel prints your live URL (e.g. `https://phantom-gateway.vercel.app`).
3. Verify: open `https://<your-app>.vercel.app/api/dl?health=1` -> `{"ok":true,"service":"phantom-dl-worker",...}`.
4. Enable in `data/mirrors.json`:
   ```json
   "gatewayWorker": {
     "enabled": true,
     "autoDetect": true,
     "url": "https://<your-app>.vercel.app/api/dl",
     "healthUrl": "https://<your-app>.vercel.app/api/dl?health=1"
   }
   ```

## Option B — Docker / VPS (`PORT=8787`)
```bash
node non_cloudflare_resolver/server.mjs
```
Then set `https://<your-domain>/dl` and `https://<your-domain>/health` into `data/mirrors.json` -> `gatewayWorker`.
