# Phantom Movies — Direct Download Worker (Cloudflare Workers Free Tier)

Resolves final direct video URLs live (`hubcdn.wiki`, `hubcdn.club`, `hubdrive.blog`, `hubcloud.mov`, `gamerxyt.com`, `vcloud.my`, `fastdl.beer`, `nexdrive.beer`, `one.vegadrive.me`, `magiclinks.lol`), validates binary streams, supports HTTP `Range` pause/resume, and enforces clean competitor-free `Content-Disposition` filenames without redirect pages or expiring links.

## Quick Deploy (Cloudflare Dashboard — 1 Minute, Zero CLI Required)

1. Log in to your Cloudflare Dashboard (same account managing `phantommovies.online`).
2. Go to **Workers & Pages** → **Create** → **Create Worker** → name it `phantom-dl-worker` → click **Deploy**.
3. Click **Edit code**, paste the entire contents of `worker.js`, and click **Deploy**.
4. **Option A (Recommended — Custom Route on `phantommovies.online`):**
   - Open your `phantommovies.online` zone in Cloudflare → **Workers Routes** → **Add route**:
   - Route: `phantommovies.online/api/dl*` (or `dl.phantommovies.online/*`)
   - Worker: `phantom-dl-worker`
   - Failure mode: `Fail closed`
   - Once attached on `phantommovies.online/api/dl*`, the site automatically detects `/api/dl?health=1` and enables 1-click direct downloads immediately!
5. **Option B (`workers.dev` subdomain):**
   - Copy your deployed Worker URL (e.g. `https://phantom-dl-worker.<subdomain>.workers.dev/dl`) into `data/mirrors.json`:
     ```json
     "downloadWorker": {
       "enabled": true,
       "url": "https://phantom-dl-worker.<subdomain>.workers.dev/dl",
       "healthUrl": "https://phantom-dl-worker.<subdomain>.workers.dev/health"
     }
     ```

## CLI Deploy (Optional)

```bash
cd phantommovies_site/cloudflare_worker
npx wrangler login
npx wrangler deploy
```

## Verify Deployment

Open in your browser or test with curl:
```bash
curl "https://phantommovies.online/api/dl?health=1"
```
Expected response: `{"ok":true,"service":"phantom-dl-worker","version":"1.0.0"}`
