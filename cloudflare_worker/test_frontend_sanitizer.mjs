import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const code = fs.readFileSync(new URL('../js/filename-sanitizer.js', import.meta.url), 'utf8');
const sandbox = {
  window: { location: { href: 'https://phantommovies.online/movie.html', protocol: 'https:', hostname: 'phantommovies.online' } },
  sessionStorage: {
    _m: new Map(),
    getItem(k) { return this._m.get(k) ?? null; },
    setItem(k, v) { this._m.set(k, String(v)); }
  },
  URL,
  AbortController,
  setTimeout,
  clearTimeout
};
sandbox.window.window = sandbox.window;
vm.runInNewContext(code, sandbox);

const ps = sandbox.window.PhantomSanitizer;
assert.ok(ps, 'PhantomSanitizer must attach to window');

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
assert.equal(ps.isValidDownloadUrl('https://vidlink.pro/movie/tt12345'), false);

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

console.log('[PASS] Frontend PhantomSanitizer & Worker routing unit tests passed!');
