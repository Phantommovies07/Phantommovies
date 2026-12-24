import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const code = fs.readFileSync(new URL('../js/filename-sanitizer.js', import.meta.url), 'utf8');
const playerCode = fs.readFileSync(new URL('../js/player-enhanced.js', import.meta.url), 'utf8');
const sandbox = {
  window: { location: { href: 'https://phantommovies.online/movie.html', protocol: 'https:', hostname: 'phantommovies.online' } },
  sessionStorage: {
    _m: new Map(),
    getItem(k) { return this._m.get(k) ?? null; },
    setItem(k, v) { this._m.set(k, String(v)); },
    removeItem(k) { this._m.delete(k); }
  },
  localStorage: {
    _m: new Map(),
    getItem(k) { return this._m.get(k) ?? null; },
    setItem(k, v) { this._m.set(k, String(v)); }
  },
  URL,
  Blob,
  AbortController,
  AbortSignal,
  setTimeout,
  clearTimeout
};
sandbox.window.window = sandbox.window;
sandbox.window.localStorage = sandbox.localStorage;
vm.runInNewContext(code, sandbox);
vm.runInNewContext(playerCode, sandbox);

const ps = sandbox.window.PhantomSanitizer;
const pp = sandbox.window.PhantomPlayer;
assert.ok(ps, 'PhantomSanitizer must attach to window');
assert.ok(pp, 'PhantomPlayer must attach to window');

// Brand stripping without breaking movie/series words
assert.equal(ps.cleanFilename('The.Great.Indian.Kapil.Show.S05E05.1080p-HDHub4u.Ag.mkv'), 'The.Great.Indian.Kapil.Show.S05E05.1080p.mkv');
assert.equal(ps.cleanFilename('How.To.Train.Your.Dragon.2025.1080p-SkymoviesHD.mkv'), 'How.To.Train.Your.Dragon.2025.1080p.mkv');
assert.equal(ps.cleanFilename('Movie.2024.[VegaMovies.to].KMMOVIES.COM.mp4'), 'Movie.2024.mp4');
assert.equal(ps.cleanFilename('Pradhama.Drishtiya.Kuttakkar.2026.480p SD.mkv'), 'Pradhama.Drishtiya.Kuttakkar.2026.480p.SD.mkv');

// Blacklist & allowlist parity
assert.equal(ps.isValidDownloadUrl('https://fastdl.beer/embed?download=abc'), true);
assert.equal(ps.isValidDownloadUrl('https://hubcloud.mov/drive/xyz'), true);
assert.equal(ps.isValidDownloadUrl('https://pub-49bc80d5bfe4414dade93b4212e38c77.r2.dev/4ad1362f'), true);
assert.equal(ps.isValidDownloadUrl('download.html?id=123'), false);
assert.equal(ps.isValidDownloadUrl('https://greenmotors.club/?id=123'), false);
assert.equal(ps.isValidDownloadUrl('https://hubdrive.bar/file/123'), false);
assert.equal(ps.isValidDownloadUrl('https://linkrit.com/linkspw/drive/embed.php?id=123'), false);
assert.equal(ps.isValidDownloadUrl('https://z1.kmphotos.cv/file.mkv'), false);
assert.equal(ps.isValidDownloadUrl('https://hubcloud.mov/tg/go?id=abc'), false);
assert.equal(ps.isValidDownloadUrl('https://t.me/some_bot'), false);
assert.equal(ps.isValidDownloadUrl('https://vidlink.pro/movie/tt12345'), false);

assert.equal(ps.isDirectMediaUrl('https://storage.googleapis.com/photos-web-downloads-anonymous/abc/def'), true);
assert.equal(ps.isStreamingUrl('https://storage.googleapis.com/photos-web-downloads-anonymous/abc/def'), false);

// Without Worker: permanent R2 isDirect, gateway opens in new tab
let a1 = ps.buildDirectDownloadAction('https://pub-49bc80d5bfe4414dade93b4212e38c77.r2.dev/4ad1362f', 'Movie.2026.480p.mkv');
assert.equal(a1.isDirect, true);
assert.equal(a1.isWorker, false);

let a2 = ps.buildDirectDownloadAction('https://hubcloud.mov/drive/abc', 'Movie.2026.720p.mkv');
assert.equal(a2.isDirect, false);
assert.equal(a2.target, '_blank');

// Verify probeWorker detects /api/d1 automatically when /api/dl returns HTML
sandbox.fetch = async (url) => {
  if (url === '/api/d1?health=1') {
    return { ok: true, async json() { return { ok: true, service: 'phantom-dl-worker' }; } };
  }
  return { ok: true, async json() { throw new Error('not json'); } };
};
const detectedUrl = await ps.probeWorker({ downloadWorker: { enabled: false, url: '/api/d1', healthUrl: '/api/d1?health=1', autoDetectPath: '/api/d1' } });
assert.equal(detectedUrl, '/api/d1');

// With Worker enabled: ONLY Worker-compatible hosts (.r2.dev, vcloud, fastdl, pixeldrain) route via Worker;
// Cloudflare-Worker-blocked gateways (hubcloud, hubcdn, hubdrive, kmcloud) open safely in _blank instead of 502!
ps.configureWorker({ downloadWorker: { enabled: true, url: 'https://phantom-dl.workers.dev/dl/' } });
let a3 = ps.buildDirectDownloadAction('https://vcloud.my/u_gu5x1-h_uugbl', 'Dark.S01E01.480p.mkv');
assert.equal(a3.isWorker, true);
assert.equal(a3.isDirect, true);
assert.equal(a3.target, '_self');
assert.equal(a3.href, 'https://phantom-dl.workers.dev/dl?url=https%3A%2F%2Fvcloud.my%2Fu_gu5x1-h_uugbl&name=Dark.S01E01.480p.mkv');

let a4 = ps.buildDirectDownloadAction('https://pub-49bc80d5bfe4414dade93b4212e38c77.r2.dev/b507a4e8', 'Movie.2026.720p.mkv');
assert.equal(a4.isWorker, true);
assert.equal(a4.isDirect, true);

let a5 = ps.buildDirectDownloadAction('https://fastdl.beer/embed?download=abc', 'Movie.2026.1080p.mkv');
assert.equal(a5.isWorker, true);
assert.equal(a5.isDirect, true);

let a6 = ps.buildDirectDownloadAction('https://hubcloud.mov/drive/abc', 'Panchayat.S04E01.1080p.mkv');
assert.equal(a6.isWorker, false);
assert.equal(a6.isDirect, false);
assert.equal(a6.target, '_blank');
assert.equal(a6.href, 'https://hubcloud.mov/drive/abc');

let a7 = ps.buildDirectDownloadAction('https://hubcdn.club/file/xyz', 'Movie.2026.480p.mkv');
assert.equal(a7.isWorker, false);
assert.equal(a7.target, '_blank');

// Inline playback & Subtitle Worker URL builders
let aInline = ps.buildDirectDownloadAction('https://vcloud.my/u_gu5x1-h_uugbl', 'Dark.S01E01.480p.mkv', { disposition: 'inline' });
assert.equal(aInline.href, 'https://phantom-dl.workers.dev/dl?url=https%3A%2F%2Fvcloud.my%2Fu_gu5x1-h_uugbl&name=Dark.S01E01.480p.mkv&disposition=inline');
assert.equal(
  ps.buildSubtitleUrl('https://subs5.strem.io/en/file/123', 'Dark', 'vtt'),
  'https://phantom-dl.workers.dev/dl?sub=https%3A%2F%2Fsubs5.strem.io%2Fen%2Ffile%2F123&format=vtt&name=Dark'
);

// When non-Cloudflare gatewayWorker is also configured: HubCloud & HubCDN become 1-click streams too!
ps.configureWorker({
  downloadWorker: { enabled: true, url: '/api/d1' },
  gatewayWorker: { enabled: true, url: 'https://phantom-gateway.vercel.app/api/dl' }
});
let a8 = ps.buildDirectDownloadAction('https://hubcloud.mov/drive/abc', 'Panchayat.S04E01.1080p.mkv');
assert.equal(a8.isWorker, true);
assert.equal(a8.isDirect, true);
assert.equal(a8.href, 'https://phantom-gateway.vercel.app/api/dl?url=https%3A%2F%2Fhubcloud.mov%2Fdrive%2Fabc&name=Panchayat.S04E01.1080p.mkv');
let a9 = ps.buildDirectDownloadAction('https://pub-49bc80d5bfe4414dade93b4212e38c77.r2.dev/abc', 'Movie.2026.720p.mkv');
assert.equal(a9.href.startsWith('/api/d1?'), true);
let a10 = ps.buildDirectDownloadAction('https://one.kmcloud.lol/file/xyz', 'Movie.2026.1080p.mkv');
assert.equal(a10.isWorker, false);
assert.equal(a10.target, '_blank');

// PhantomPlayer MovieBox helpers (stream extraction priority, Pack/.zip exclusion, SRT->VTT, resume time)
const extracted = pp.extractDirectPlayableStreams([
  { quality: '1080p Full HD Pack', size: '6.1 GB', url: 'https://hubcloud.mov/drive/i3ok5onru5yvqy1', filename: 'Season1.1080p.zip' },
  { quality: '480p SD', size: '350 MB', url: 'https://pub-49bc80d5bfe4414dade93b4212e38c77.r2.dev/480' },
  { quality: '1080p Full HD', size: '1.8 GB', url: 'https://vcloud.my/1080' },
  { quality: '720p HD', size: '850 MB', url: 'https://fastdl.beer/embed?download=720' }
], { title: 'Test Movie', year: 2026 });
assert.equal(extracted.hasDirect, true);
assert.equal(extracted.options.length, 3);
assert.ok(!extracted.options.some((o) => o.rawUrl.includes('i3ok5onru5yvqy1')), 'Season zip packs must never enter native <video>');
assert.equal(extracted.defaultOption.shortLabel, '720p');
assert.ok(extracted.defaultOption.streamUrl.includes('&disposition=inline'));

const vtt = pp.srtToVtt('1\r\n00:01:23,456 --> 00:01:25,789\r\nHello Phantom!\r\n');
assert.ok(vtt.startsWith('WEBVTT\n\n'));
assert.ok(vtt.includes('00:01:23.456 --> 00:01:25.789'));

assert.equal(pp.formatClockTime(1617), '26:57');
assert.equal(pp.formatClockTime(3912), '1:05:12');
pp.saveTime('movie:101', 1617, 7200, { title: 'Test Movie' });
assert.equal(pp.getSavedTime('movie:101').timeSec, 1617);

const mirrorsCfg = JSON.parse(fs.readFileSync(new URL('../data/mirrors.json', import.meta.url), 'utf8'));
const streamProviders = mirrorsCfg?.streaming?.providers || [];
assert.ok(!streamProviders.some((p) => (p.domains || []).some((d) => d.includes('vidsrc.pm'))), 'Dead vidsrc.pm must not exist in mirrors.json');
assert.ok(streamProviders.some((p) => p.id === 'vidlink' && p.tvTemplate), 'vidlink must define tvTemplate');
assert.ok(streamProviders.some((p) => p.id === 'vidsrc_tv' && (p.domains || []).includes('https://vidsrc.sh')), 'vidsrc_tv must use direct vidsrc.sh');

// Fail-safe test: unhealthy/HTML gatewayWorker clears cache and falls back to _blank direct link
const suspendedSandbox = {
  window: { location: { href: 'https://phantommovies.online/movie.html', protocol: 'https:', hostname: 'phantommovies.online' } },
  sessionStorage: {
    _m: new Map([['phantom_gateway_worker_url', 'https://stale-gateway.example.invalid/dl'], ['phantom_gateway_worker_ts', String(Date.now())]]),
    getItem(k) { return this._m.get(k) ?? null; },
    setItem(k, v) { this._m.set(k, String(v)); },
    removeItem(k) { this._m.delete(k); }
  },
  localStorage: { _m: new Map(), getItem() { return null; }, setItem() {} },
  URL,
  Blob,
  AbortController,
  AbortSignal,
  setTimeout,
  clearTimeout,
  fetch: async (url) => {
    if (url.includes('stale-gateway.example.invalid/health')) {
      return { ok: true, async json() { throw new SyntaxError('Unexpected token < Service Unavailable'); } };
    }
    if (url === '/api/d1?health=1') {
      return { ok: true, async json() { return { ok: true, service: 'phantom-dl-worker' }; } };
    }
    return { ok: false, async json() { return null; } };
  }
};
suspendedSandbox.window.window = suspendedSandbox.window;
vm.runInNewContext(code, suspendedSandbox);
const psSusp = suspendedSandbox.window.PhantomSanitizer;
await psSusp.probeWorker({
  downloadWorker: { enabled: false, url: '/api/d1', healthUrl: '/api/d1?health=1', autoDetectPath: '/api/d1' },
  gatewayWorker: { enabled: false, autoDetect: true, url: 'https://stale-gateway.example.invalid/dl', healthUrl: 'https://stale-gateway.example.invalid/health' }
});
assert.equal(psSusp.getActiveGatewayWorkerUrl(), '', 'Unhealthy gateway must clear activeGatewayWorkerUrl');
const suspAction = psSusp.buildDirectDownloadAction('https://hubcloud.mov/drive/i4iyd3pin40yzy4', 'Endgame.mkv');
assert.equal(suspAction.isWorker, false);
assert.equal(suspAction.target, '_blank');
assert.equal(suspAction.href, 'https://hubcloud.mov/drive/i4iyd3pin40yzy4');

// PhantomTorrent Admin-Configured Backend & Torrentio Parser Tests
const pt = sandbox.window.PhantomTorrent;
assert.ok(pt, 'PhantomTorrent must attach to window');
assert.ok(mirrorsCfg.torrentServer && typeof mirrorsCfg.torrentServer.enabled === 'boolean', 'mirrors.json must define torrentServer config');
pt.configureTorrentBackend({ torrentServer: { enabled: false, type: 'torrserver', url: '' } });
assert.equal(pt.isBackendReady(), false);

pt.configureTorrentBackend({ torrentServer: { enabled: true, type: 'torrserver', url: 'https://torrent.example.com/', label: 'Server 7 (Torrent HD)' } });
assert.equal(pt.isBackendReady(), true);
assert.equal(pt.getTorrentBackend().type, 'torrserver');
assert.equal(pt.getTorrentBackend().url, 'https://torrent.example.com');

const parsedHash = pt.extractInfoHash('magnet:?xt=urn:btih:61065EA115B7CC3E8DB9FB5AB1F6F327F08BD1C9&dn=Matrix');
assert.equal(parsedHash, '61065ea115b7cc3e8db9fb5ab1f6f327f08bd1c9');
const builtStreamUrl = pt.buildTorrServerStreamUrl('https://torrent.example.com', {
  infoHash: parsedHash,
  fileIdx: 2,
  filename: 'Matrix.1999.1080p.mp4'
});
assert.ok(builtStreamUrl.startsWith('https://torrent.example.com/stream/Matrix.1999.1080p.mp4?link='));
assert.ok(builtStreamUrl.includes('&index=2&play'));

sandbox.fetch = async (url) => {
  if (String(url).includes('torrentio.strem.fun/stream/series/tt22297290:1:2.json')) {
    return {
      ok: true,
      async json() {
        return {
          streams: [
            { name: 'Torrentio\n4k', title: 'Killer.Soup.S01E02.2160p.mkv\n👤 12 💾 3.1 GB', infoHash: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', fileIdx: 1 },
            { name: 'Torrentio\n720p', title: 'Killer.Soup.S01E02.720p.mkv\n👤 85 💾 450 MB', infoHash: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', fileIdx: 1 },
            { name: 'Torrentio\n1080p', title: 'Killer.Soup.S01E02.1080p.zip\n👤 200 💾 1.5 GB', infoHash: 'cccccccccccccccccccccccccccccccccccccccc', fileIdx: 0 }
          ]
        };
      }
    };
  }
  return { ok: false, async json() { return null; } };
};
const tioOpts = await pt.resolveTorrentPlayableOptions({ imdbId: 'tt22297290', season: 1, episode: 2, title: 'Killer Soup' });
assert.equal(tioOpts.hasStreams, true);
assert.equal(tioOpts.options.length, 2, 'Must filter .zip archives and keep 4K & 720p');
assert.equal(tioOpts.defaultOption.shortLabel, '720p');
assert.ok(tioOpts.defaultOption.streamUrl.includes('&index=1&play'));
pt.configureTorrentBackend(null);
assert.equal(pt.isBackendReady(), false);

console.log('[PASS] Frontend PhantomSanitizer, PhantomPlayer, mirrors config & dual-worker routing unit tests passed!');
