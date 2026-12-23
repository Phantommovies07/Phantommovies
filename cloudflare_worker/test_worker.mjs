import assert from 'node:assert/strict';
import http from 'node:http';
import {
  isAllowedTargetUrl,
  isTelegramOrTrapUrl,
  sanitizeFilename,
  isDirectMediaCandidate,
  detectArchiveExtension,
  inferInlineMime,
  convertSrtToVtt,
  handleRequest,
  handleScheduled
} from './worker.js';
import { serveNodeRequest, isCloudflareHandoffSafeUrl } from '../non_cloudflare_resolver/node_adapter.mjs';

async function readFirstChunkAndCancel(res) {
  if (!res.body) return Buffer.alloc(0);
  const reader = res.body.getReader();
  const { value } = await reader.read();
  try {
    await reader.cancel();
  } catch {}
  return value ? Buffer.from(value) : Buffer.alloc(0);
}

const UNIT_ONLY = process.argv.includes('--unit');

async function runTests() {
  console.log('=== 1. Unit Tests: SSRF Allowlist & Sanitizer ===');
  assert.equal(isAllowedTargetUrl('https://127.0.0.1/secret'), false);
  assert.equal(isAllowedTargetUrl('http://169.254.169.254/latest/meta-data/'), false);
  assert.equal(isAllowedTargetUrl('https://localhost:8080/test'), false);
  assert.equal(isAllowedTargetUrl('https://evil.com/?url=hubcloud.mov'), false);
  assert.equal(isAllowedTargetUrl('https://4khdhub.one/file/123'), false);
  assert.equal(isAllowedTargetUrl('https://greenmotors.club/?id=abc'), false);
  assert.equal(isAllowedTargetUrl('https://z1.kmphotos.cv/file.mkv'), false);
  assert.equal(isAllowedTargetUrl('https://hubcloud.mov/tg/go?id=abc'), false);
  assert.equal(isAllowedTargetUrl('https://hubcloud.mov/tg/bot/?start=abc'), false);
  assert.equal(isAllowedTargetUrl('https://t.me/somebot?start=xyz'), false);
  assert.equal(isTelegramOrTrapUrl('https://hubcloud.mov/tg/go?id=abc'), true);
  assert.equal(isTelegramOrTrapUrl('https://ddl2.cloudserver-1692962394.workers.dev/123/file.zip', 'Download From Telegram'), true);
  assert.equal(isDirectMediaCandidate('https://ddl2.cloudserver-1692962394.workers.dev/1398024387/abc/file'), true);
  assert.equal(isAllowedTargetUrl('https://hubcloud.mov/drive/5xpf1qrnoepcpzu'), true);
  assert.equal(isAllowedTargetUrl('https://pub-49bc80d5bfe4414dade93b4212e38c77.r2.dev/abc'), true);
  assert.equal(isAllowedTargetUrl('https://storage.googleapis.com/photos-web-downloads-anonymous/abc/file'), true);

  assert.equal(
    sanitizeFilename('Pradhama.Drishtiya.Kuttakkar.2026.720p-HDHub4u.Ag.mkv'),
    'Pradhama.Drishtiya.Kuttakkar.2026.720p.mkv'
  );
  assert.equal(
    sanitizeFilename('The.Great.Indian.Kapil.Show.S05E05.1080p.mkv'),
    'The.Great.Indian.Kapil.Show.S05E05.1080p.mkv'
  );
  assert.equal(
    sanitizeFilename('How.To.Train.Your.Dragon.2025.1080p.mkv'),
    'How.To.Train.Your.Dragon.2025.1080p.mkv'
  );
  assert.equal(
    sanitizeFilename('Ethos.S02E01.1080p.WEB-DL-KatDrama.mkv'),
    'Ethos.S02E01.1080p.WEB-DL.mkv'
  );
  assert.equal(
    sanitizeFilename('Movie.2024.[VegaMovies.to].KMMOVIES.COM.mp4'),
    'Movie.2024.mp4'
  );
  assert.equal(
    isDirectMediaCandidate('https://pub-49bc80d5bfe4414dade93b4212e38c77.r2.dev/4ad1362f'),
    true
  );
  assert.equal(
    isDirectMediaCandidate('https://storage.googleapis.com/photos-web-downloads-anonymous/abc/file'),
    true
  );
  assert.equal(
    isDirectMediaCandidate('https://hubdrive.blog/file/1979153863'),
    false
  );
  assert.equal(detectArchiveExtension('application/x-zip', '', ''), '.zip');
  assert.equal(detectArchiveExtension('application/octet-stream', 'attachment; filename="Season1.rar"', ''), '.rar');
  assert.equal(detectArchiveExtension('video/x-matroska', 'attachment; filename="Ep1.mkv"', ''), '');
  assert.equal(inferInlineMime('video/mkv', 'Aavesham.mkv', ''), 'video/x-matroska');
  assert.equal(inferInlineMime('application/octet-stream', 'Ep1.mkv', ''), 'video/x-matroska');
  assert.equal(inferInlineMime('video/mp4', 'Ep1.mp4', ''), 'video/mp4');
  const vttOut = convertSrtToVtt('1\r\n00:00:01,250 --> 00:00:03,500\r\nLine 1\r\n');
  assert.ok(vttOut.startsWith('WEBVTT\n\n') && vttOut.includes('00:00:01.250 --> 00:00:03.500'));
  console.log('  [PASS] SSRF, Sanitizer & SRT->VTT unit tests');

  console.log('\n=== 2. Health, Auth & Subtitle Guard Handler Tests ===');
  const hRes = await handleRequest(new Request('https://dl.phantommovies.online/health'));
  assert.equal(hRes.status, 200);
  const hJson = await hRes.json();
  assert.equal(hJson.ok, true);
  assert.equal(hJson.service, 'phantom-dl-worker');
  assert.equal(typeof handleScheduled, 'function');

  const blockedRes = await handleRequest(new Request('https://dl.phantommovies.online/dl?url=https://127.0.0.1/test'));
  assert.equal(blockedRes.status, 403);
  const blockedD1Res = await handleRequest(new Request('https://phantommovies.online/api/d1?url=https://127.0.0.1/test'));
  assert.equal(blockedD1Res.status, 403);
  const blockedSubRes = await handleRequest(new Request('https://phantommovies.online/api/d1?sub=https://evil.example/sub.srt'));
  assert.equal(blockedSubRes.status, 403);
  const blockedTgRes = await handleRequest(new Request('https://phantommovies.online/api/d1?url=' + encodeURIComponent('https://hubcloud.mov/tg/go?id=abc')));
  assert.equal(blockedTgRes.status, 403);
  console.log('  [PASS] Health & 403 SSRF/subtitle guard tests (/dl and /api/d1)');

  assert.equal(isCloudflareHandoffSafeUrl('https://storage.googleapis.com/bucket/file'), true);
  assert.equal(isCloudflareHandoffSafeUrl('https://abc.r2.cloudflarestorage.com/hub/file'), true);
  assert.equal(isCloudflareHandoffSafeUrl('https://hubcloud.mov/drive/abc'), false);

  const handoffSrv = http.createServer((req, res) => serveNodeRequest(req, res, { handoffBase: 'https://phantommovies.online/api/d1' }));
  await new Promise((resolve) => handoffSrv.listen(0, '127.0.0.1', resolve));
  try {
    const hPort = handoffSrv.address().port;
    const hHealth = await fetch(`http://127.0.0.1:${hPort}/api/dl?health=1`);
    assert.equal(hHealth.status, 200);
    const hJson = await hHealth.json();
    assert.equal(hJson.service, 'phantom-dl-worker');
  } finally {
    await new Promise((resolve) => handoffSrv.close(resolve));
  }

  // Mocked TBOX vs Telegram HubCloud resolution tests (runs in --unit mode)
  const origFetch = globalThis.fetch;
  const tboxCdnUrl = 'https://ddl2.cloudserver-1692962394.workers.dev/1398024387/hash/Killer.Soup.S01E01.720p.mkv.zip';
  try {
    globalThis.fetch = async (input) => {
      const u = typeof input === 'string' ? input : input.url;
      if (u === 'https://hubcloud.mov/drive/mocktbox01') {
        return new Response('<a id="download" href="https://gamerxyt.com/hubcloud.php?host=hubcloud&id=mocktbox01">Download</a>', {
          status: 200,
          headers: { 'content-type': 'text/html' }
        });
      }
      if (u.startsWith('https://gamerxyt.com/hubcloud.php?host=hubcloud&id=mocktbox01')) {
        return new Response(
          '<a href="https://pixeldrain.dev/u/negn6f">Download [PixelServer : 2]</a>' +
          '<a href="https://hubcloud.mov/drive/zd/mockzd01">Download [TBOX Server]</a>' +
          '<a href="https://hubcloud.mov/tg/go?id=mocktg">Download From Telegram</a>',
          { status: 200, headers: { 'content-type': 'text/html' } }
        );
      }
      if (u === 'https://hubcloud.mov/drive/zd/mockzd01') {
        return new Response(
          '<script>var T = "mockzd01", S = {"state":"ready","link":"' + tboxCdnUrl.replace(/\//g, '\\/') + '"};</script>',
          { status: 200, headers: { 'content-type': 'text/html' } }
        );
      }
      if (u === 'https://hubcloud.mov/drive/mocktgonly01') {
        return new Response('<a id="download" href="https://gamerxyt.com/hubcloud.php?host=hubcloud&id=mocktgonly01">Download</a>', {
          status: 200,
          headers: { 'content-type': 'text/html' }
        });
      }
      if (u.startsWith('https://gamerxyt.com/hubcloud.php?host=hubcloud&id=mocktgonly01')) {
        return new Response(
          '<a href="https://hubcloud.mov/tg/go?id=mocktg">Download From Telegram</a>',
          { status: 200, headers: { 'content-type': 'text/html' } }
        );
      }
      if (u === tboxCdnUrl) {
        return new Response(new Uint8Array([0x50, 0x4b, 0x03, 0x04]), {
          status: 206,
          headers: {
            'content-type': 'application/x-zip',
            'content-range': 'bytes 0-3/100',
            'content-length': '4'
          }
        });
      }
      return new Response('Not Found', { status: 404, headers: { 'content-type': 'text/html' } });
    };

    const mockTboxJson = await (await handleRequest(new Request('https://dl.phantommovies.online/dl?url=' + encodeURIComponent('https://hubcloud.mov/drive/mocktbox01') + '&name=Killer.Soup.S01E01.720p.mkv&mode=json&nocache=1'))).json();
    assert.equal(mockTboxJson.ok, true);
    assert.equal(mockTboxJson.resolvedUrl, tboxCdnUrl);
    assert.equal(mockTboxJson.filename, 'Killer.Soup.S01E01.720p.zip');

    const mockTgOnlyRes = await handleRequest(new Request('https://dl.phantommovies.online/dl?url=' + encodeURIComponent('https://hubcloud.mov/drive/mocktgonly01') + '&name=Fallback.Test.mkv&nocache=1'));
    assert.equal(mockTgOnlyRes.status, 302);
    assert.equal(mockTgOnlyRes.headers.get('location'), 'https://hubcloud.mov/drive/mocktgonly01', 'Fallback must never overwrite lastGatewayUrl with /tg/go');
    console.log('  [PASS] Mocked TBOX unwrap & Telegram-skip regression tests');
  } finally {
    globalThis.fetch = origFetch;
  }

  if (UNIT_ONLY) {
    console.log('\n[PASS] Worker unit suite passed (--unit mode; live external probes skipped).');
    return;
  }

  console.log('\n=== 3. Live End-to-End Resolution & Range Stream Tests ===');
  const liveSamples = [
    {
      label: 'HubCDN Club -> Permanent R2',
      url: 'https://hubcdn.club/file/2uDwQchcNYYZfqirx9tIQBgpl',
      name: 'Pradhama.Drishtiya.Kuttakkar.2026.480p.mkv'
    },
    {
      label: 'HubDrive Blog -> HubCloud -> GamerXYT -> R2/FSL',
      url: 'https://hubdrive.blog/file/1979153863',
      name: 'Pradhama.Drishtiya.Kuttakkar.2026.720p.mkv'
    },
    {
      label: 'HubCloud Kapil S05E05',
      url: 'https://hubcloud.mov/drive/ybhmpryo1wphgpm',
      name: 'The.Great.Indian.Kapil.Show.S05E05.1080p.mkv'
    },
    {
      label: 'VCloud Double Base64 -> R2',
      url: 'https://vcloud.my/u_gu5x1-h_uugbl',
      name: 'Dark.S01E01.480p.mkv'
    },
    {
      label: 'FastDL -> Googleusercontent',
      url: 'https://fastdl.beer/embed?download=VLTwfG9pc32EzAIhUEXw98KyM',
      name: 'Ghoul.2020.1080p.mkv'
    },
    {
      label: 'HubCloud -> GamerXYT ZipDisk (storage.googleapis.com)',
      url: 'https://hubcloud.mov/drive/i3ok5onru5yvqy1',
      name: 'Oh.My.Ghost.Clients.2025.1080p.Full.HD.mkv',
      expectName: 'Oh.My.Ghost.Clients.2025.1080p.Full.HD.zip'
    }
  ];

  let passedLive = 0;
  for (const sample of liveSamples) {
    const apiUrl = `https://dl.phantommovies.online/dl?url=${encodeURIComponent(sample.url)}&name=${encodeURIComponent(sample.name)}&mode=stream`;
    const req = new Request(apiUrl, { headers: { Range: 'bytes=0-15' } });
    const res = await handleRequest(req);
    const disp = res.headers.get('content-disposition') || '';
    const ctype = res.headers.get('content-type') || '';
    const chunk = await readFirstChunkAndCancel(res);
    console.log(`  [${sample.label}] status=${res.status} type=${ctype} bytes=${chunk.length} disp=${disp}`);
    assert.ok(res.status === 200 || res.status === 206, `Expected 200/206, got ${res.status}`);
    assert.ok(!ctype.includes('text/html'), `Must not serve HTML: ${ctype}`);
    const expectedDispName = sample.expectName || sample.name;
    assert.ok(disp.includes(expectedDispName), `Missing expected filename (${expectedDispName}) in Content-Disposition: ${disp}`);
    assert.ok(chunk.length > 0, 'Empty binary stream chunk');
    passedLive++;
  }
  console.log(`\nSummary: ${passedLive}/${liveSamples.length} live end-to-end binary streams verified.`);

  console.log('\n=== 3b. ZipDisk JSON, Inline Archive Guard & Fallback Redirect Tests ===');
  const panJsonRes = await handleRequest(new Request('https://dl.phantommovies.online/dl?url=' + encodeURIComponent('https://hubcloud.mov/drive/hli2on0d402ko0o') + '&name=Panchayat.S01.1080p.mkv&mode=json'));
  assert.equal(panJsonRes.status, 200);
  const panJson = await panJsonRes.json();
  console.log(`  [Panchayat 1080p Pack JSON] ok=${panJson.ok} verified=${panJson.verifiedBinary} file=${panJson.filename} host=${new URL(panJson.resolvedUrl).hostname}`);
  assert.equal(panJson.ok, true);
  assert.equal(panJson.verifiedBinary, true);
  assert.ok(panJson.resolvedUrl.includes('storage.googleapis.com'));
  assert.ok(panJson.filename.endsWith('.zip'));

  const zipInlineRes = await handleRequest(new Request('https://dl.phantommovies.online/dl?url=' + encodeURIComponent('https://hubcloud.mov/drive/i3ok5onru5yvqy1') + '&name=Oh.My.Ghost.Clients.mkv&disposition=inline'));
  assert.equal(zipInlineRes.status, 502, 'Inline <video> must reject .zip archive with 502 so failover runs');

  const clickFallbackRes = await handleRequest(new Request('https://dl.phantommovies.online/dl?url=' + encodeURIComponent('https://hubcloud.mov/drive/nonexistent000000') + '&name=Missing.File.mkv'));
  console.log(`  [Fallback 302 on missing mirror] status=${clickFallbackRes.status} location=${clickFallbackRes.headers.get('location')}`);
  assert.equal(clickFallbackRes.status, 302);
  assert.equal(clickFallbackRes.headers.get('location'), 'https://hubcloud.mov/drive/nonexistent000000');

  const strictFailRes = await handleRequest(new Request('https://dl.phantommovies.online/dl?url=' + encodeURIComponent('https://hubcloud.mov/drive/nonexistent000000') + '&name=Missing.File.mkv&strict=1'));
  assert.equal(strictFailRes.status, 502);

  console.log('\n=== 4. Non-Cloudflare Node Relay & Inline Playback Header Test ===');
  const srv = http.createServer((req, res) => serveNodeRequest(req, res));
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  try {
    const port = srv.address().port;
    const h = await fetch(`http://127.0.0.1:${port}/api/dl?health=1`);
    assert.equal(h.status, 200);
    const hj = await h.json();
    assert.equal(hj.ok, true);

    const inlineUrl = `http://127.0.0.1:${port}/api/dl?url=${encodeURIComponent('https://hubcloud.mov/drive/ybhmpryo1wphgpm')}&name=Kapil.S05E05.1080p.mkv&disposition=inline`;
    const rInline = await fetch(inlineUrl, { headers: { Range: 'bytes=0-15' } });
    const inlineDisp = rInline.headers.get('content-disposition') || '';
    const inlineType = rInline.headers.get('content-type') || '';
    const bytes = new Uint8Array(await rInline.arrayBuffer());
    console.log(`  [Non-Cloudflare Relay -> Inline HubCloud] status=${rInline.status} type=${inlineType} bytes=${bytes.length} disp=${inlineDisp}`);
    assert.ok(rInline.status === 200 || rInline.status === 206, `Expected 200/206, got ${rInline.status}`);
    assert.ok(inlineDisp.startsWith('inline;'), `Expected inline Content-Disposition, got: ${inlineDisp}`);
    assert.ok(inlineType.startsWith('video/'), `Expected video/* MIME for inline play, got: ${inlineType}`);
    assert.ok(bytes.length > 0, 'Empty stream from Node relay');

    const subTestUrl = `http://127.0.0.1:${port}/api/dl?sub=${encodeURIComponent('https://subs5.strem.io/en/download/subencoding-stremio-utf8/src-api/file/1956732257')}&format=vtt&name=Panchayat`;
    const rSub = await fetch(subTestUrl);
    const subType = rSub.headers.get('content-type') || '';
    const subText = await rSub.text();
    console.log(`  [Subtitle SRT->VTT Proxy] status=${rSub.status} type=${subType} len=${subText.length}`);
    assert.equal(rSub.status, 200);
    assert.ok(subType.includes('text/vtt'));
    assert.ok(subText.startsWith('WEBVTT'));

  // Test Vercel->Cloudflare 302 handoff mode directly
  const handoffLiveSrv = http.createServer((req, res) => serveNodeRequest(req, res, { handoffBase: 'https://phantommovies.online/api/d1' }));
  await new Promise((resolve) => handoffLiveSrv.listen(0, '127.0.0.1', resolve));
  try {
    const hlPort = handoffLiveSrv.address().port;
    const rHandoff = await fetch(`http://127.0.0.1:${hlPort}/api/dl?url=${encodeURIComponent('https://hubcloud.mov/drive/ybhmpryo1wphgpm')}&name=Kapil.S05E05.1080p.mkv&disposition=inline`, { redirect: 'manual' });
    const loc = rHandoff.headers.get('location') || '';
    const cc = rHandoff.headers.get('cache-control') || '';
    console.log(`  [Vercel->CF 302 Handoff HubCloud] status=${rHandoff.status} loc=${loc.slice(0, 75)} cc=${cc}`);
    assert.equal(rHandoff.status, 302);
    assert.ok(loc.startsWith('https://phantommovies.online/api/d1?url='), 'Must hand off resolved CDN stream to /api/d1');
    assert.ok(loc.includes('disposition=inline'));
    assert.ok(cc.includes('s-maxage=180'), 'Must cache 302 at edge with s-maxage=180');
    assert.ok(!cc.includes('no-store'), 'Must not be no-store when nocache absent');

    const rHandoffZip = await fetch(`http://127.0.0.1:${hlPort}/api/dl?url=${encodeURIComponent('https://hubcloud.mov/drive/i3ok5onru5yvqy1')}&name=Oh.My.Ghost.Clients.mkv&disposition=inline`, { redirect: 'manual' });
    assert.equal(rHandoffZip.status, 502, 'Handoff must reject .zip inline playback cleanly with 502');

    // Test nocache parameter forces no-store
    const rHandoffNocache = await fetch(`http://127.0.0.1:${hlPort}/api/dl?url=${encodeURIComponent('https://hubcloud.mov/drive/ybhmpryo1wphgpm')}&name=Kapil.S05E05.1080p.mkv&disposition=inline&nocache=1`, { redirect: 'manual' });
    const ccNocache = rHandoffNocache.headers.get('cache-control') || '';
    console.log(`  [Vercel->CF 302 Handoff with nocache] status=${rHandoffNocache.status} cc=${ccNocache}`);
    assert.equal(rHandoffNocache.status, 302);
    assert.ok(ccNocache.includes('no-store'), 'Must be no-store when nocache=1 present');
  } finally {
    await new Promise((resolve) => handoffLiveSrv.close(resolve));
  }
  } finally {
    await new Promise((resolve) => srv.close(resolve));
  }
}

runTests().catch((err) => {
  console.error('Worker test suite failed:', err);
  process.exit(1);
});
