import { Readable } from 'node:stream';
import { handleRequest } from '../cloudflare_worker/worker.js';

const CF_HANDOFF_SAFE_HOST_RE =
  /(?:^|\.)(?:r2\.dev|r2\.cloudflarestorage\.com|storage\.googleapis\.com|googleusercontent\.com|workers\.dev|pixeldrain\.(?:dev|com)|alcyone\.so)$/i;

export function isCloudflareHandoffSafeUrl(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && CF_HANDOFF_SAFE_HOST_RE.test(u.hostname);
  } catch {
    return false;
  }
}

export async function serveNodeRequest(req, res, options = {}) {
  try {
    const proto = String(req.headers['x-forwarded-proto'] || 'http').split(',')[0].trim();
    const host = String(req.headers['x-forwarded-host'] || req.headers.host || 'localhost');
    const fullUrl = new URL(req.url || '/', `${proto}://${host}`);

    const reqHeaders = new Headers();
    for (const [k, v] of Object.entries(req.headers)) {
      if (v === undefined) continue;
      if (Array.isArray(v)) reqHeaders.set(k, v.join(', '));
      else reqHeaders.set(k, String(v));
    }

    const handoffBase = (options.handoffBase || '').trim();
    const path = (fullUrl.pathname.replace(/\.js$/i, '').replace(/\/+$/, '')) || '/';
    const modeParam = (path === '/resolve' ? 'json' : (fullUrl.searchParams.get('mode') || 'stream')).toLowerCase();
    const dispParam = (fullUrl.searchParams.get('disposition') || '').toLowerCase();
    const isInlinePlay = dispParam === 'inline' || modeParam === 'play';
    const rawTarget = fullUrl.searchParams.get('url') || '';

    // When hosted on serverless (e.g. Vercel with 30s execution cap), resolve the
    // Cloudflare-blocked gateway (HubCloud/HubDrive/HubCDN) in ~1-2s and issue a 302
    // handoff straight to Cloudflare /api/d1 for multi-GB Range streaming.
    if (
      handoffBase &&
      req.method !== 'OPTIONS' &&
      !fullUrl.searchParams.has('direct') &&
      !fullUrl.searchParams.has('sub') &&
      path !== '/health' &&
      !fullUrl.searchParams.has('health') &&
      path !== '/sub' &&
      modeParam === 'stream' &&
      rawTarget &&
      !isCloudflareHandoffSafeUrl(rawTarget)
    ) {
      const resolveUrl = new URL(fullUrl.toString());
      resolveUrl.searchParams.set('mode', 'json');
      const resolveRes = await handleRequest(new Request(resolveUrl.toString(), { method: 'GET', headers: reqHeaders }));
      if (resolveRes.status === 200) {
        const j = await resolveRes.json().catch(() => null);
        if (j?.ok && j.resolvedUrl && !/\/tg\/(?:go|bot)\b|(?:t\.me|telegram\.me)/i.test(j.resolvedUrl)) {
          if (isInlinePlay && /\.(zip|rar|7z)$/i.test(j.filename || '')) {
            res.writeHead(502, {
              'Content-Type': 'application/json; charset=utf-8',
              'Access-Control-Allow-Origin': '*'
            });
            res.end(JSON.stringify({
              ok: false,
              error: 'Archive package cannot be played inline; use Download instead',
              resolvedUrl: j.resolvedUrl
            }));
            return;
          }
          if (isCloudflareHandoffSafeUrl(j.resolvedUrl)) {
            const cfUrl = new URL(handoffBase);
            cfUrl.searchParams.set('url', j.resolvedUrl);
            if (j.filename) cfUrl.searchParams.set('name', j.filename);
            if (isInlinePlay) cfUrl.searchParams.set('disposition', 'inline');
            
            // Determine Cache-Control: no-store if ?nocache present, otherwise cache at edge
            const hasNocache = fullUrl.searchParams.has('nocache');
            const cacheControl = hasNocache ? 'no-store' : 'public, s-maxage=180, stale-while-revalidate=60';
            
            res.writeHead(302, {
              Location: cfUrl.toString(),
              'Access-Control-Allow-Origin': '*',
              'Cache-Control': cacheControl
            });
            res.end();
            return;
          }
        }
      }
    }

    const webReq = new Request(fullUrl.toString(), {
      method: req.method || 'GET',
      headers: reqHeaders
    });

    const webRes = await handleRequest(webReq);
    const outHeaders = {};
    webRes.headers.forEach((value, key) => {
      outHeaders[key] = value;
    });

    res.writeHead(webRes.status, outHeaders);

    if (req.method === 'HEAD' || !webRes.body) {
      res.end();
      return;
    }

    const nodeStream = Readable.fromWeb(webRes.body);
    const cleanup = () => {
      try { nodeStream.destroy(); } catch {}
    };
    req.on('close', cleanup);
    nodeStream.on('error', () => {
      if (!res.writableEnded) res.end();
    });
    nodeStream.pipe(res);
  } catch (err) {
    if (!res.headersSent) {
      res.writeHead(500, {
        'Content-Type': 'application/json; charset=utf-8',
        'Access-Control-Allow-Origin': '*'
      });
    }
    res.end(JSON.stringify({ ok: false, error: err?.message || 'Relay internal error' }));
  }
}
