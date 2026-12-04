import { Readable } from 'node:stream';
import { handleRequest } from '../cloudflare_worker/worker.js';

export async function serveNodeRequest(req, res) {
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
