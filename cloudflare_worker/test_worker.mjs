import assert from 'node:assert/strict';
import {
  isAllowedTargetUrl,
  sanitizeFilename,
  isDirectMediaCandidate,
  handleRequest
} from './worker.js';

async function readFirstChunkAndCancel(res) {
  if (!res.body) return Buffer.alloc(0);
  const reader = res.body.getReader();
  const { value } = await reader.read();
  try {
    await reader.cancel();
  } catch {}
  return value ? Buffer.from(value) : Buffer.alloc(0);
}

async function runTests() {
  console.log('=== 1. Unit Tests: SSRF Allowlist & Sanitizer ===');
  assert.equal(isAllowedTargetUrl('https://127.0.0.1/secret'), false);
  assert.equal(isAllowedTargetUrl('http://169.254.169.254/latest/meta-data/'), false);
  assert.equal(isAllowedTargetUrl('https://localhost:8080/test'), false);
  assert.equal(isAllowedTargetUrl('https://evil.com/?url=hubcloud.mov'), false);
  assert.equal(isAllowedTargetUrl('https://4khdhub.one/file/123'), false);
  assert.equal(isAllowedTargetUrl('https://greenmotors.club/?id=abc'), false);
  assert.equal(isAllowedTargetUrl('https://z1.kmphotos.cv/file.mkv'), false);
  assert.equal(isAllowedTargetUrl('https://hubcloud.mov/drive/5xpf1qrnoepcpzu'), true);
  assert.equal(isAllowedTargetUrl('https://pub-49bc80d5bfe4414dade93b4212e38c77.r2.dev/abc'), true);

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
    isDirectMediaCandidate('https://hubdrive.blog/file/1979153863'),
    false
  );
  console.log('  [PASS] SSRF & Sanitizer unit tests');

  console.log('\n=== 2. Health & Auth Guard Handler Tests ===');
  const hRes = await handleRequest(new Request('https://dl.phantommovies.online/health'));
  assert.equal(hRes.status, 200);
  const hJson = await hRes.json();
  assert.equal(hJson.ok, true);
  assert.equal(hJson.service, 'phantom-dl-worker');

  const blockedRes = await handleRequest(new Request('https://dl.phantommovies.online/dl?url=https://127.0.0.1/test'));
  assert.equal(blockedRes.status, 403);
  const blockedD1Res = await handleRequest(new Request('https://phantommovies.online/api/d1?url=https://127.0.0.1/test'));
  assert.equal(blockedD1Res.status, 403);
  console.log('  [PASS] Health & 403 SSRF guard tests (/dl and /api/d1)');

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
    assert.ok(disp.includes(sample.name), `Missing clean filename in Content-Disposition: ${disp}`);
    assert.ok(chunk.length > 0, 'Empty binary stream chunk');
    passedLive++;
  }
  console.log(`\nSummary: ${passedLive}/${liveSamples.length} live end-to-end binary streams verified.`);
}

runTests().catch((err) => {
  console.error('Worker test suite failed:', err);
  process.exit(1);
});
