/**
 * Phantom Movies — Live Last-Hop Resolver & Direct Download Worker
 *
 * Endpoints:
 *   GET /dl?url=<encoded_gateway_or_media_url>&name=<clean_filename>[&mode=stream|json|redirect]
 *   GET /resolve?url=<...>&name=<...>   (alias for mode=json)
 *   GET /health                         (returns { ok: true, service: "phantom-dl-worker" })
 *
 * Features:
 *   - Strict SSRF host allowlist (never acts as an open proxy for arbitrary targets)
 *   - Unwraps HubCDN/HubWiki, HubDrive, HubCloud, GamerXYT, VCloud, FastDL, NexDrive,
 *     VegaDrive, MagicLinks, KMCloud, Cryptonewz, InventoryIdea in ~300-800ms
 *   - Probes & verifies binary video/archive MIME (never serves HTML as a .mkv file!)
 *   - Forwards HTTP Range / If-Range headers (pause/resume & multi-thread downloaders)
 *   - Strips competitor branding and injects clean Content-Disposition filenames
 */

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const RESOLVED_URL_CACHE = new Map();
const RESOLVED_CACHE_TTL_MS = 10 * 60 * 1000;

function getCachedResolvedUrl(key) {
  const entry = RESOLVED_URL_CACHE.get(key);
  if (!entry) return null;
  if (Date.now() - entry.ts > RESOLVED_CACHE_TTL_MS) {
    RESOLVED_URL_CACHE.delete(key);
    return null;
  }
  return entry;
}

function setCachedResolvedUrl(key, resolvedUrl, lastGatewayUrl = '') {
  if (!key || !resolvedUrl) return;
  if (RESOLVED_URL_CACHE.size >= 200) {
    const oldestKey = RESOLVED_URL_CACHE.keys().next().value;
    if (oldestKey) RESOLVED_URL_CACHE.delete(oldestKey);
  }
  RESOLVED_URL_CACHE.set(key, { resolvedUrl, lastGatewayUrl, ts: Date.now() });
}

const BRAND_REGEX = /[-_.\s]*(\[[^\]]*(?:KatDrama|KatmovieHD|KatMovie|VegaMovies|VegaMoviez|KMMOVIES|HDHub4u|HDHub|MoviesMod|BollyFlix|Bolly4u|Rogmovies|Dotmovies|HubCloud|SkymoviesHD|SkyMovies|UHDMovies|Olamovies|MkvCinemas|SSRMovies|123MKV|SDMoviesPoint|DownloadHub|TamilRockers|TamilBlasters|MovieRulz|9xmovies|Filmyzilla|ExtraMovies|AllMoviesHub|Cinevood|Worldfree4u|Movies4u|Khatrimaza|Desiremovies)[^\]]*\]|\([^\)]*(?:KatDrama|KatmovieHD|KatMovie|VegaMovies|VegaMoviez|KMMOVIES|HDHub4u|HDHub|MoviesMod|BollyFlix|Bolly4u|Rogmovies|Dotmovies|HubCloud|SkymoviesHD|SkyMovies|UHDMovies|Olamovies|MkvCinemas|SSRMovies|123MKV|SDMoviesPoint|DownloadHub|TamilRockers|TamilBlasters|MovieRulz|9xmovies|Filmyzilla|ExtraMovies|AllMoviesHub|Cinevood|Worldfree4u|Movies4u|Khatrimaza|Desiremovies)[^\)]*\)|(?:KatDrama|KatmovieHD|KatMovie|VegaMovies(?:\.to|\.is|\.tv)?|VegaMoviez(?:\.tv|\.is)?|KMMOVIES(?:\.COM|\.VIP)?|HDHub4u(?:\.Tv|\.ms|\.one|\.Ag)?|HDHub|MoviesMod(?:\.org)?|BollyFlix(?:\.org)?|Bolly4u(?:\.org)?|Rogmovies(?:\.autos)?|Dotmovies(?:\.today)?|SkymoviesHD|SkyMovies|UHDMovies|Olamovies|MkvCinemas|SSRMovies|123MKV|SDMoviesPoint|DownloadHub|TamilRockers|TamilBlasters|MovieRulz|HubCloud|9xmovies|Filmyzilla|ExtraMovies|AllMoviesHub|Cinevood|Worldfree4u|Movies4u|Khatrimaza|Desiremovies))(?=[-_\.\s]|\.(?:mkv|mp4|avi|zip|rar)|$)/gi;
const DOMAIN_IN_NAME_REGEX = /(?:^|[-_.\s])(?:www\.[a-zA-Z0-9\-]+\.[a-z]{2,}|[a-zA-Z0-9\-]+\.(?:com|org|net|lol|club|autos|pics|beer|cam|xyz|wiki|blog|vip))(?=[-_\.\s]|\.(?:mkv|mp4|avi|zip|rar)|$)/gi;
const EXT_REGEX = /\.(mkv|mp4|avi|webm|m4v|ts|zip|rar|7z)$/i;

// Exact/suffix hostname allowlist to prevent SSRF or open-proxy abuse
const ALLOWED_HOST_SUFFIXES = [
  'r2.dev',
  'r2.cloudflarestorage.com',
  'storage.googleapis.com',
  'video-downloads.googleusercontent.com',
  'googleusercontent.com',
  'cdn-files.alcyone.so',
  'alcyone.so',
  'hubcdn.wiki',
  'hubcdn.club',
  'hubcdn.foo',
  'hubdrive.blog',
  'hubdrive.me',
  'hubdrive.space',
  'hubcloud.mov',
  'hubcloud.foo',
  'hubcloud.lol',
  'hubcloud.cx',
  'hubcloud.ink',
  'gamerxyt.com',
  'cryptonewz.online',
  'inventoryidea.com',
  'vcloud.my',
  'vcloud.lol',
  'fastdl.beer',
  'fastdl.my',
  'nexdrive.beer',
  'nexdrive.lol',
  'vglist.cv',
  'vglist.lol',
  'vglist.pics',
  'vegadrive.me',
  'vegadrive.app',
  'vegadrive.xyz',
  'magiclinks.lol',
  'kmcloud.lol',
  'md2stream.site',
  'pixeldrain.dev',
  'pixeldrain.com',
  'skydrop.sbs',
  'gofile.io',
  'buzzheavier.com',
  'vikingfile.com',
  'fuckingfast.net',
  'abscloud.org',
  'gdtot.dad',
  'filebee.live',
  'strem.io',
  'opensubtitles.org',
  'workers.dev'
];

export function isTelegramOrTrapUrl(rawUrl, label = '') {
  const u = String(rawUrl || '').trim().toLowerCase();
  const l = String(label || '').trim().toLowerCase();
  if (!u && !l) return false;
  if (/\/tg\/(?:go|bot)\b/i.test(u)) return true;
  if (/(?:^|\/\/)(?:[a-z0-9-]+\.)*(?:t\.me|telegram\.me|telegram\.dog|tx\.me)(?:\/|$)/i.test(u)) return true;
  if (/\btelegram\b/i.test(l)) return true;
  return false;
}

export function isAllowedTargetUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  if (isTelegramOrTrapUrl(rawUrl)) return false;
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;

  const host = parsed.hostname.toLowerCase().replace(/\.+$/, '');
  if (!host || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) return false;
  // Block raw IPv4 / IPv6 literals
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(':')) return false;

  // Reject known dead/ad-trap domains explicitly
  if (
    host.endsWith('4khdhub.one') ||
    host.endsWith('greenmotors.club') ||
    host.endsWith('azonahub.one') ||
    host.endsWith('explorclk.com') ||
    host.endsWith('kmphotos.cv')
  ) {
    return false;
  }

  return ALLOWED_HOST_SUFFIXES.some((suffix) => host === suffix || host.endsWith('.' + suffix));
}

export function sanitizeFilename(rawName, fallback = 'PhantomMovies.Download.mkv') {
  const safeInput = String(rawName || '').replace(/[\r\n"/\\<>:*?|]/g, ' ').trim();
  const baseSource = safeInput || fallback;
  const extMatch = baseSource.match(EXT_REGEX);
  const ext = extMatch ? extMatch[0].toLowerCase() : '.mkv';
  let base = extMatch ? baseSource.slice(0, -ext.length) : baseSource;

  base = base.replace(BRAND_REGEX, '');
  base = base.replace(DOMAIN_IN_NAME_REGEX, '');
  base = base.replace(/@\w+/g, '');
  base = base.replace(/[-_.\s]+$/g, '');
  base = base.replace(/^[-_.\s]+/g, '');
  base = base.replace(/\s+/g, '.');
  base = base.replace(/[-_.]{2,}/g, '.');
  base = base.replace(/-\.|\.-/g, '.').trim();

  if (base.length < 3) {
    const cleanFallback = fallback.replace(EXT_REGEX, '').replace(/[^a-zA-Z0-9]+/g, '.').replace(/^\.+|\.+$/g, '') || 'PhantomMovies';
    return `${cleanFallback}${ext}`;
  }
  return `${base}${ext}`;
}

export function isDirectMediaCandidate(rawUrl) {
  if (!rawUrl || !isAllowedTargetUrl(rawUrl)) return false;
  const u = new URL(rawUrl);
  const host = u.hostname.toLowerCase();
  const path = u.pathname.toLowerCase();

  if (host === 'cdn-files.alcyone.so') return true;
  if (host === 'video-downloads.googleusercontent.com') return true;
  if (host === 'storage.googleapis.com' && path.length > 5) return true;
  if (host.endsWith('.r2.dev') || host.endsWith('.r2.cloudflarestorage.com')) return true;
  if (/^pixeldrain\.(dev|com)$/.test(host) && path.startsWith('/api/file/')) return true;
  if (host.endsWith('.workers.dev') && /cloudserver-/i.test(host)) return true;
  if (/\.(mkv|mp4|avi|webm|m4v|ts|zip|rar|7z)$/i.test(path)) return true;
  return false;
}

export function detectArchiveExtension(contentType = '', disposition = '', resolvedUrl = '') {
  const ct = String(contentType || '').toLowerCase();
  const disp = String(disposition || '').toLowerCase();
  const ref = String(resolvedUrl || '').toLowerCase();
  if (ct.includes('zip') || /\.zip(?:["';\s]|$)/.test(disp) || /\.zip(\?|#|$)/.test(ref)) return '.zip';
  if (ct.includes('rar') || /\.rar(?:["';\s]|$)/.test(disp) || /\.rar(\?|#|$)/.test(ref)) return '.rar';
  if (ct.includes('7z') || /\.7z(?:["';\s]|$)/.test(disp) || /\.7z(\?|#|$)/.test(ref)) return '.7z';
  return '';
}

function applyArchiveExtension(filename, archiveExt) {
  if (!archiveExt) return filename;
  const clean = String(filename || 'PhantomMovies.Download.mkv');
  if (EXT_REGEX.test(clean)) {
    return clean.replace(EXT_REGEX, archiveExt);
  }
  return `${clean}${archiveExt}`;
}

function decodeBase64Safe(str) {
  try {
    const clean = str.replace(/-/g, '+').replace(/_/g, '/');
    const pad = clean.length % 4 === 0 ? '' : '='.repeat(4 - (clean.length % 4));
    return atob(clean + pad);
  } catch {
    return '';
  }
}

function extractUrlQueryParam(rawUrl, key) {
  try {
    const u = new URL(rawUrl);
    return u.searchParams.get(key) || '';
  } catch {
    return '';
  }
}

async function fetchHtml(url, referer = '') {
  if (!isAllowedTargetUrl(url)) throw new Error(`Disallowed URL host: ${url}`);
  const headers = {
    'User-Agent': UA,
    'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'en-US,en;q=0.9'
  };
  if (referer) headers['Referer'] = referer;
  let resp = await fetch(url, { headers, redirect: 'follow', signal: AbortSignal.timeout(8000) });
  if (resp.status === 429) {
    await new Promise((r) => setTimeout(r, 800));
    resp = await fetch(url, { headers, redirect: 'follow', signal: AbortSignal.timeout(8000) });
  }
  const text = await resp.text();
  return { status: resp.status, finalUrl: resp.url || url, contentType: resp.headers.get('content-type') || '', text };
}

function extractHrefCandidates(html, baseUrl) {
  const results = [];
  const regex = /<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = regex.exec(html)) !== null) {
    let href = (m[1] || '').trim().replace(/&amp;/g, '&');
    const label = (m[2] || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    if (!href || href.startsWith('#') || href.startsWith('javascript:')) continue;
    try {
      href = new URL(href, baseUrl).toString();
    } catch {
      continue;
    }
    results.push({ href, label });
  }
  return results;
}

async function probeBinaryUrl(url, referer = '') {
  if (!isAllowedTargetUrl(url)) return { ok: false };
  try {
    const headers = { 'User-Agent': UA, 'Range': 'bytes=0-15', 'Accept': '*/*' };
    if (referer) headers['Referer'] = referer;
    const resp = await fetch(url, { headers, redirect: 'follow', signal: AbortSignal.timeout(6000) });
    const ctype = (resp.headers.get('content-type') || '').toLowerCase();
    // Cancel body immediately to avoid leaking connection/body
    if (resp.body) {
      try { await resp.body.cancel(); } catch {}
    }
    if ((resp.status === 200 || resp.status === 206) && !ctype.includes('text/html')) {
      return {
        ok: true,
        url: resp.url || url,
        contentType: ctype,
        contentLength: resp.headers.get('content-length') || '',
        contentRange: resp.headers.get('content-range') || '',
        disposition: resp.headers.get('content-disposition') || ''
      };
    }
  } catch {}
  return { ok: false };
}

function unwrapDirectParamUrl(rawUrl) {
  try {
    const u = new URL(rawUrl);
    const host = u.hostname.toLowerCase();
    if (host.includes('inventoryidea.com') && u.searchParams.has('r')) {
      const dec = decodeBase64Safe(u.searchParams.get('r') || '');
      if (dec.startsWith('http')) return unwrapDirectParamUrl(dec);
    }
    if ((host.includes('hubcdn.') || host.includes('cryptonewz.online') || host.includes('fastdl.')) && u.searchParams.has('link')) {
      const inner = u.searchParams.get('link') || '';
      if (inner.startsWith('http')) return inner;
    }
  } catch {}
  return rawUrl;
}

async function resolveTboxPage(html, pageUrl) {
  const parseStateObj = (src) => {
    const sMatch = src.match(/(?:var\s+)?S\s*=\s*(\{[\s\S]*?\})\s*(?:,|;|\n)/);
    if (sMatch && sMatch[1]) {
      try {
        return JSON.parse(sMatch[1]);
      } catch {}
    }
    const linkMatch = src.match(/["']link["']\s*:\s*["'](https?:\\?\/\\?\/[^"']+)["']/i);
    if (linkMatch && linkMatch[1]) {
      return { state: 'ready', link: linkMatch[1].replace(/\\\//g, '/') };
    }
    return null;
  };

  const pickLink = (st) => {
    if (!st) return '';
    const arr = Array.isArray(st.links) ? st.links : [];
    const cand = arr[0] || st.link || '';
    return typeof cand === 'string' ? cand.replace(/\\\//g, '/').trim() : '';
  };

  let stateObj = parseStateObj(html);
  let candidate = pickLink(stateObj);
  if (candidate && isAllowedTargetUrl(candidate) && !isTelegramOrTrapUrl(candidate)) {
    return candidate;
  }

  // If TBOX is still preparing a small file (eta <= 4s), poll api.php once
  const tMatch = html.match(/var\s+T\s*=\s*["']([^"']+)["']/);
  if (tMatch && tMatch[1] && stateObj && stateObj.state === 'working') {
    const eta = Number(stateObj.eta || 0);
    if (eta >= 0 && eta <= 4) {
      await new Promise((resolve) => setTimeout(resolve, Math.min(3500, Math.max(800, eta * 1000))));
    }
    try {
      const apiUrl = new URL(`/drive/zd/api.php?t=${encodeURIComponent(tMatch[1])}&_=${Date.now()}`, pageUrl).toString();
      const resp = await fetch(apiUrl, { headers: { 'User-Agent': UA, 'Referer': pageUrl }, signal: AbortSignal.timeout(6000) });
      if (resp.ok) {
        const nextState = await resp.json().catch(() => null);
        candidate = pickLink(nextState);
        if (candidate && isAllowedTargetUrl(candidate) && !isTelegramOrTrapUrl(candidate)) return candidate;
      }
    } catch {}
  }

  return '';
}

export async function resolveFinalMediaUrl(startUrl, depth = 0, visited = new Set(), referer = '', tracker = null) {
  if (!startUrl || depth > 7) throw new Error('Resolution depth exceeded');
  let url = unwrapDirectParamUrl(startUrl.trim());
  if (!isAllowedTargetUrl(url) || isTelegramOrTrapUrl(url)) throw new Error('Blocked or unsupported host');
  if (visited.has(url)) throw new Error('Redirect loop detected');
  visited.add(url);

  if (isDirectMediaCandidate(url)) {
    return url;
  }

  const u = new URL(url);
  const host = u.hostname.toLowerCase();
  if (
    tracker &&
    !isTelegramOrTrapUrl(url) &&
    !/\/drive\/zd\//i.test(u.pathname) &&
    /^(?:[a-z0-9-]+\.)*(?:hubcloud|hubdrive|hubcdn|vcloud|fastdl|vegadrive|nexdrive)\./i.test(host) &&
    !host.startsWith('gpdl') &&
    !host.startsWith('pixel.')
  ) {
    tracker.lastGatewayUrl = url;
  }

  // HubCloud TBOX /drive/zd/<token> -> extract ddl*.cloudserver-*.workers.dev direct file
  if (host.includes('hubcloud.') && /^\/drive\/zd\//i.test(u.pathname)) {
    const { status: zdStatus, finalUrl: zdFinal, text: zdText } = await fetchHtml(url, referer || 'https://gamerxyt.com/');
    if (zdStatus < 400 && zdText) {
      const tboxUrl = await resolveTboxPage(zdText, zdFinal);
      if (tboxUrl && isAllowedTargetUrl(tboxUrl) && !isTelegramOrTrapUrl(tboxUrl)) {
        const check = await probeBinaryUrl(tboxUrl, zdFinal);
        if (check.ok) return check.url;
      }
    }
    throw new Error('TBOX download link not ready or unavailable');
  }

  // Pixeldrain view page -> API direct download endpoint
  if (/^pixeldrain\.(dev|com)$/.test(host) && u.pathname.startsWith('/u/')) {
    const fileId = u.pathname.split('/u/')[1].split('/')[0];
    if (fileId) {
      return `https://pixeldrain.dev/api/file/${encodeURIComponent(fileId)}?download`;
    }
  }

  // VegaDrive gateway API / mirror hop
  if (host.includes('vegadrive.')) {
    const parts = u.pathname.split('/').filter(Boolean);
    const idIdx = parts.indexOf('s');
    const fileId = idIdx >= 0 ? parts[idIdx + 1] : parts[parts.length - 1];
    if (fileId) {
      const { finalUrl, text } = await fetchHtml(url, referer);
      const links = extractHrefCandidates(text, finalUrl);
      const candidates = [];
      for (const l of links) {
        if (/\/d\/[^/]+\/(buzzheavier|gofile|skydrop|vikingfile|pixeldrain)/i.test(l.href)) {
          candidates.push(l.href);
        }
      }
      for (const c of candidates) {
        try {
          const r = await fetch(c, { headers: { 'User-Agent': UA, 'Referer': finalUrl }, redirect: 'manual' });
          const loc = r.headers.get('location');
          if (loc && isAllowedTargetUrl(loc)) {
            return await resolveFinalMediaUrl(loc, depth + 1, visited, finalUrl, tracker);
          }
        } catch {}
      }
    }
  }

  // gpdl*.hubcloud.* or pixel.hubcloud.* -> often redirects to cryptonewz.online/dl.php?link=...
  if ((host.startsWith('gpdl') || host.startsWith('pixel.hubcloud')) && host.includes('hubcloud')) {
    const { finalUrl, text } = await fetchHtml(url, referer || 'https://gamerxyt.com/');
    const unwrapped = unwrapDirectParamUrl(finalUrl);
    if (unwrapped !== finalUrl && isAllowedTargetUrl(unwrapped)) return unwrapped;
    const directMatches = text.match(/https?:\/\/(?:video-downloads\.googleusercontent\.com|storage\.googleapis\.com)\/[^\s"'<>\\]+/i);
    if (directMatches) return directMatches[0];
  }

  // Fetch HTML page and inspect gateway patterns
  const { status, finalUrl, contentType, text } = await fetchHtml(url, referer);
  const unwrappedFinal = unwrapDirectParamUrl(finalUrl);
  if (unwrappedFinal !== finalUrl && isAllowedTargetUrl(unwrappedFinal)) {
    return await resolveFinalMediaUrl(unwrappedFinal, depth + 1, visited, finalUrl, tracker);
  }

  if (status >= 400) {
    throw new Error(`Upstream HTTP ${status} from ${host}`);
  }
  if (!contentType.toLowerCase().includes('text/html') && isDirectMediaCandidate(finalUrl)) {
    return finalUrl;
  }

  // Check dead HubCDN error page
  if (/No URL found|File is Deleted or UnAvailable|Something went wrong/i.test(text)) {
    throw new Error('Upstream file unavailable or deleted');
  }

  // 1) reurl = "..." pattern (HubCDN, FastDL)
  const reurlMatch = text.match(/var\s+reurl\s*=\s*["']([^"']+)["']/i);
  if (reurlMatch && reurlMatch[1]) {
    const nextUrl = unwrapDirectParamUrl(reurlMatch[1]);
    if (isAllowedTargetUrl(nextUrl)) {
      if (isDirectMediaCandidate(nextUrl)) return nextUrl;
      return await resolveFinalMediaUrl(nextUrl, depth + 1, visited, finalUrl, tracker);
    }
  }

  // 2) atob(atob('...')) double-base64 redirect (VCloud)
  const doubleB64 = text.match(/atob\s*\(\s*atob\s*\(\s*['"]([A-Za-z0-9+/=]+)['"]\s*\)\s*\)/i);
  if (doubleB64 && doubleB64[1]) {
    const decodedOnce = decodeBase64Safe(doubleB64[1]);
    const decodedTwice = decodeBase64Safe(decodedOnce);
    if (decodedTwice.startsWith('http') && isAllowedTargetUrl(decodedTwice)) {
      return await resolveFinalMediaUrl(decodedTwice, depth + 1, visited, finalUrl, tracker);
    }
  }

  // 3) Single var url = 'https://gamerxyt.com/...' (HubCloud)
  const varUrlMatch = text.match(/var\s+url\s*=\s*['"](https?:\/\/[^'"]+)['"]/i);
  if (varUrlMatch && varUrlMatch[1] && varUrlMatch[1] !== finalUrl && isAllowedTargetUrl(varUrlMatch[1])) {
    return await resolveFinalMediaUrl(varUrlMatch[1], depth + 1, visited, finalUrl, tracker);
  }

  // 4) Collect button links and prioritize permanent R2 / Google Storage / FSL / Googleusercontent / HubCloud
  const links = extractHrefCandidates(text, finalUrl);
  const scored = [];
  for (const { href, label } of links) {
    if (!isAllowedTargetUrl(href) || visited.has(href)) continue;
    const hLow = href.toLowerCase();
    const lLow = label.toLowerCase();

    // Skip dead/blog nav/tutorial/Telegram links
    if (isTelegramOrTrapUrl(href, label)) continue;
    if (/kmphotos\.cv|winexch|tinyurl|\/terms|\/dmca|\/contact|\/admin|signup\.php/i.test(hLow)) continue;
    if (hLow.endsWith('.ms') || hLow.endsWith('.lol/') || hLow.endsWith('.blog')) continue;

    let score = 0;
    if (hLow.includes('.r2.dev/') && !hLow.includes('kmphotos')) score = 100;
    else if (hLow.includes('r2.cloudflarestorage.com')) score = 95;
    else if (hLow.includes('storage.googleapis.com/')) score = 93;
    else if (hLow.includes('video-downloads.googleusercontent.com')) score = 92;
    else if (hLow.includes('cdn-files.alcyone.so')) score = 90;
    else if (hLow.includes('gamerxyt.com/hubcloud.php')) score = 88;
    else if (lLow.includes('fsl') || lLow.includes('zipdisk')) score = 85;
    else if (hLow.includes('gpdl') && hLow.includes('hubcloud')) score = 80;
    else if (hLow.includes('.workers.dev/') && (hLow.includes('cloudserver-') || lLow.includes('tbox'))) score = 78;
    else if (hLow.includes('/drive/zd/') || lLow.includes('tbox')) score = 76;
    else if (lLow.includes('10gbps') || lLow.includes('direct download') || lLow.includes('generate direct')) score = 75;
    else if (hLow.includes('hubcloud.') || lLow.includes('hubcloud')) score = 70;
    else if (hLow.includes('fastdl.') || lLow.includes('g-direct') || lLow.includes('instant')) score = 68;
    else if (hLow.includes('vcloud.') || lLow.includes('v-cloud')) score = 65;
    else if (hLow.includes('hubcdn.')) score = 60;
    else if (hLow.includes('pixeldrain.') && !hLow.includes('/u/negn6f')) score = 50;
    else if (hLow.includes('md2stream.site')) score = 55;
    else if (hLow.includes('vegadrive.')) score = 45;

    if (score > 0) scored.push({ href, label, score });
  }

  scored.sort((a, b) => b.score - a.score);

  for (const cand of scored) {
    try {
      const nextHref = unwrapDirectParamUrl(cand.href);
      if (isTelegramOrTrapUrl(nextHref)) continue;
      if (isDirectMediaCandidate(nextHref)) {
        const check = await probeBinaryUrl(nextHref, finalUrl);
        if (check.ok) return check.url;
        continue;
      }
      const resolved = await resolveFinalMediaUrl(nextHref, depth + 1, visited, finalUrl, tracker);
      if (resolved && !isTelegramOrTrapUrl(resolved)) {
        const check = await probeBinaryUrl(resolved, finalUrl);
        if (check.ok) return check.url;
        continue;
      }
    } catch {
      continue;
    }
  }

  // Fallback check: embedded direct URL inside script text
  const rawDirect = text.match(/https?:\/\/(?:pub-[a-z0-9]+\.r2\.dev|[a-z0-9.-]+\.r2\.cloudflarestorage\.com|storage\.googleapis\.com|video-downloads\.googleusercontent\.com|cdn-files\.alcyone\.so|ddl[0-9]*\.cloudserver-[0-9]+\.workers\.dev)\/[^\s"'<>\\]+/gi);
  if (rawDirect) {
    for (const candidate of rawDirect) {
      if (isAllowedTargetUrl(candidate)) {
        const check = await probeBinaryUrl(candidate, finalUrl);
        if (check.ok) return check.url;
      }
    }
  }

  throw new Error(`No active direct download mirror found on ${host}`);
}

function corsHeaders(extra = {}) {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
    'Access-Control-Allow-Headers': 'Range, If-Range, Content-Type',
    'Access-Control-Expose-Headers': 'Content-Disposition, Content-Length, Content-Range, Accept-Ranges',
    ...extra
  };
}

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload, null, 2), {
    status,
    headers: corsHeaders({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
  });
}

export function convertSrtToVtt(srtText) {
  const raw = String(srtText || '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  if (/^WEBVTT\b/i.test(raw.trimStart())) return raw;
  const converted = raw.replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2');
  return `WEBVTT\n\n${converted.trim()}\n`;
}

export function inferInlineMime(upstreamType, cleanName, resolvedUrl) {
  const baseType = (upstreamType || '').split(';')[0].trim().toLowerCase();
  if (baseType === 'video/mkv' || baseType === 'video/matroska' || baseType === 'application/x-matroska') {
    return 'video/x-matroska';
  }
  if (baseType && baseType !== 'application/octet-stream' && !baseType.includes('binary')) {
    return baseType;
  }
  const ref = `${cleanName || ''} ${resolvedUrl || ''}`.toLowerCase();
  if (/\.mp4\b|\.m4v\b/.test(ref)) return 'video/mp4';
  if (/\.webm\b/.test(ref)) return 'video/webm';
  if (/\.mkv\b/.test(ref)) return 'video/x-matroska';
  return 'video/mp4';
}

async function handleSubtitleRequest(reqUrl) {
  const subUrl = reqUrl.searchParams.get('sub') || '';
  if (!subUrl || !isAllowedTargetUrl(subUrl)) {
    return jsonResponse({ ok: false, error: 'Subtitle host not in allowlist' }, 403);
  }
  const format = (reqUrl.searchParams.get('format') || 'vtt').toLowerCase();
  const subName = sanitizeFilename((reqUrl.searchParams.get('name') || 'Subtitles.srt').replace(/\.(mkv|mp4|avi)$/i, '')).replace(/\.[^.]+$/, '') + `.${format === 'srt' ? 'srt' : 'vtt'}`;
  const resp = await fetch(subUrl, { headers: { 'User-Agent': UA, 'Accept': '*/*' }, redirect: 'follow', signal: AbortSignal.timeout(15000) });
  if (!resp.ok) {
    const errText = await resp.text().catch(() => '');
    return jsonResponse({ ok: false, error: `Upstream subtitle HTTP ${resp.status}: ${errText.slice(0, 200)}` }, 502);
  }
  const text = await resp.text();
  if (format === 'srt') {
    return new Response(text, {
      status: 200,
      headers: corsHeaders({
        'Content-Type': 'application/x-subrip; charset=utf-8',
        'Content-Disposition': `attachment; filename="${subName}"; filename*=UTF-8''${encodeURIComponent(subName)}`,
        'Cache-Control': 'public, max-age=3600'
      })
    });
  }
  return new Response(convertSrtToVtt(text), {
    status: 200,
    headers: corsHeaders({
      'Content-Type': 'text/vtt; charset=utf-8',
      'Cache-Control': 'public, max-age=3600'
    })
  });
}

async function fetchMediaStreamWithRedirects(mediaUrl, reqHeaders) {
  let current = mediaUrl;
  for (let i = 0; i < 4; i++) {
    if (!isAllowedTargetUrl(current)) throw new Error('Disallowed redirect host');
    const resp = await fetch(current, { headers: reqHeaders, redirect: 'manual' });
    if (resp.status >= 300 && resp.status < 400 && resp.headers.get('location')) {
      current = new URL(resp.headers.get('location'), current).toString();
      continue;
    }
    return resp;
  }
  return fetch(current, { headers: reqHeaders, redirect: 'follow' });
}

export async function handleRequest(request) {
  const reqUrl = new URL(request.url);
  const path = (reqUrl.pathname.replace(/\.js$/i, '').replace(/\/+$/, '')) || '/';

  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders() });
  }

  if (path === '/health' || reqUrl.searchParams.get('health') === '1') {
    return jsonResponse({ ok: true, service: 'phantom-dl-worker', version: '1.0.0' });
  }

  if (path !== '/' && path !== '/dl' && path !== '/d1' && path !== '/api/dl' && path !== '/api/d1' && path !== '/resolve' && path !== '/sub') {
    return jsonResponse({ ok: false, error: 'Not Found' }, 404);
  }

  if (path === '/sub' || reqUrl.searchParams.has('sub')) {
    try {
      return await handleSubtitleRequest(reqUrl);
    } catch (err) {
      return jsonResponse({ ok: false, error: err?.message || 'Subtitle fetch failed' }, 502);
    }
  }

  const rawTarget = reqUrl.searchParams.get('url') || '';
  if (!rawTarget) {
    return jsonResponse({ ok: false, error: 'Missing ?url= parameter' }, 400);
  }

  if (!isAllowedTargetUrl(rawTarget)) {
    return jsonResponse({ ok: false, error: 'Target host not in allowlist' }, 403);
  }

  const rawName = reqUrl.searchParams.get('name') || reqUrl.searchParams.get('filename') || '';
  const mode = (path === '/resolve' ? 'json' : (reqUrl.searchParams.get('mode') || 'stream')).toLowerCase();
  const dispParam = (reqUrl.searchParams.get('disposition') || '').toLowerCase();
  const isInlinePlay = dispParam === 'inline' || mode === 'play';

  const tracker = { lastGatewayUrl: '' };
  const rangeHdr = request.headers.get('range');
  const strictMode = reqUrl.searchParams.has('strict');

  try {
    const bypassCache = reqUrl.searchParams.has('nocache');
    const cached = !bypassCache ? getCachedResolvedUrl(rawTarget) : null;
    if (cached?.lastGatewayUrl) tracker.lastGatewayUrl = cached.lastGatewayUrl;
    const resolvedUrl = cached?.resolvedUrl || await resolveFinalMediaUrl(rawTarget, 0, new Set(), '', tracker);
    if (!cached && resolvedUrl) {
      setCachedResolvedUrl(rawTarget, resolvedUrl, tracker.lastGatewayUrl);
    }
    const urlDerivedName = (() => {
      try {
        const u = new URL(resolvedUrl);
        return u.searchParams.get('filename') || decodeURIComponent(u.pathname.split('/').pop() || '');
      } catch {
        return '';
      }
    })();
    const cleanName = sanitizeFilename(rawName || urlDerivedName || 'PhantomMovies.Download.mkv');

    if (mode === 'json') {
      const probe = await probeBinaryUrl(resolvedUrl);
      const archiveExt = detectArchiveExtension(probe.contentType, probe.disposition, resolvedUrl);
      const jsonFilename = applyArchiveExtension(cleanName, archiveExt);
      return jsonResponse({
        ok: true,
        resolvedUrl,
        filename: jsonFilename,
        verifiedBinary: probe.ok,
        contentType: probe.contentType || '',
        contentLength: probe.contentLength || ''
      });
    }

    if (mode === 'redirect') {
      return Response.redirect(resolvedUrl, 302);
    }

    // Stream mode: zero-copy pass-through with Range forwarding & clean Content-Disposition
    const forwardHeaders = { 'User-Agent': UA, 'Accept': '*/*' };
    const ifRangeHdr = request.headers.get('if-range');
    if (rangeHdr) forwardHeaders['Range'] = rangeHdr;
    if (ifRangeHdr) forwardHeaders['If-Range'] = ifRangeHdr;

    const upstream = await fetchMediaStreamWithRedirects(resolvedUrl, forwardHeaders);
    const upType = (upstream.headers.get('content-type') || '').toLowerCase();
    const upDisp = upstream.headers.get('content-disposition') || '';

    // Never serve an upstream HTML page disguised as a video download
    if (!upstream.ok || upType.includes('text/html')) {
      RESOLVED_URL_CACHE.delete(rawTarget);
      const safeGateway = (tracker.lastGatewayUrl && isAllowedTargetUrl(tracker.lastGatewayUrl) && !isTelegramOrTrapUrl(tracker.lastGatewayUrl))
        ? tracker.lastGatewayUrl
        : '';
      const fallbackTarget = safeGateway || (!isTelegramOrTrapUrl(rawTarget) ? rawTarget : '');
      if (mode === 'stream' && !isInlinePlay && !rangeHdr && !strictMode && fallbackTarget && isAllowedTargetUrl(fallbackTarget)) {
        return Response.redirect(fallbackTarget, 302);
      }
      return jsonResponse({
        ok: false,
        error: `Upstream media stream unavailable (status ${upstream.status})`,
        resolvedUrl
      }, 502);
    }

    const archiveExt = detectArchiveExtension(upType, upDisp, resolvedUrl);
    // Reject archives (.zip/.rar/.7z) on inline <video> playback so player triggers backup server cleanly
    if (archiveExt && isInlinePlay) {
      return jsonResponse({
        ok: false,
        error: `Archive package (${archiveExt}) cannot be played inline; use Download instead`,
        resolvedUrl
      }, 502);
    }

    const finalFilename = isInlinePlay ? cleanName : applyArchiveExtension(cleanName, archiveExt);
    const dispositionType = isInlinePlay ? 'inline' : 'attachment';
    const outContentType = isInlinePlay
      ? inferInlineMime(upType, finalFilename, resolvedUrl)
      : (upType || 'application/octet-stream');

    const upstreamAcceptRanges = (upstream.headers.get('accept-ranges') || '').trim().toLowerCase();
    // Only advertise Accept-Ranges: bytes when upstream genuinely serves Range/206;
    // otherwise Chromium aborts initial MKV playback trying to seek to end-of-file Cues.
    const supportsRanges = upstream.status === 206 || upstreamAcceptRanges === 'bytes';
    const outHeaders = new Headers(corsHeaders({
      'Content-Type': outContentType,
      'Content-Disposition': `${dispositionType}; filename="${finalFilename}"; filename*=UTF-8''${encodeURIComponent(finalFilename)}`,
      'Accept-Ranges': supportsRanges ? 'bytes' : 'none',
      'Cache-Control': 'private, max-age=300'
    }));

    for (const h of ['content-length', 'content-range', 'etag', 'last-modified']) {
      const val = upstream.headers.get(h);
      if (val) outHeaders.set(h, val);
    }

    return new Response(request.method === 'HEAD' ? null : upstream.body, {
      status: upstream.status,
      headers: outHeaders
    });
  } catch (err) {
    const safeGateway = (tracker.lastGatewayUrl && isAllowedTargetUrl(tracker.lastGatewayUrl) && !isTelegramOrTrapUrl(tracker.lastGatewayUrl))
      ? tracker.lastGatewayUrl
      : '';
    const fallbackTarget = safeGateway || (!isTelegramOrTrapUrl(rawTarget) ? rawTarget : '');
    if (mode === 'stream' && !isInlinePlay && !rangeHdr && !strictMode && fallbackTarget && isAllowedTargetUrl(fallbackTarget)) {
      return Response.redirect(fallbackTarget, 302);
    }
    return jsonResponse({
      ok: false,
      error: err?.message || 'Failed to resolve final download link'
    }, 502);
  }
}

export async function handleScheduled(event, env, ctx) {
  const target = (env && typeof env.KEEPALIVE_URL === 'string') ? env.KEEPALIVE_URL.trim() : '';
  if (!target || !isAllowedTargetUrl(target)) {
    return null;
  }
  const task = fetch(target, {
    method: 'GET',
    headers: { 'User-Agent': 'PhantomMovies-KeepAlive/1.0' },
    signal: AbortSignal.timeout(10000)
  }).catch(() => null);
  if (ctx && typeof ctx.waitUntil === 'function') {
    ctx.waitUntil(task);
  }
  return task;
}

export default {
  fetch: handleRequest,
  scheduled: handleScheduled
};
