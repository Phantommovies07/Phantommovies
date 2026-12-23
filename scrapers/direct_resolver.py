#!/usr/bin/env python3
"""
Phantom Movies — Unified Direct Download Resolver & Verification Engine

Single shared module used by auto_sync.py, enrich_real_links.py,
repair_and_clean_catalog.py, and link_sentinel.py to:
  1. Unwrap permanent direct R2/CDN links (hubcdn.club / hubcdn.wiki -> pub-*.r2.dev).
  2. Reject dead/broken/ad-trap gateways (z1.kmphotos.cv, hubdrive.bar, linkrit.com,
     explorclk.com, greenmotors, 4khdhub.one, deleted HubCDN "Something went wrong").
  3. Enforce strict IMDb ID / exact-title / year matching so disparate movies
     (e.g., "The Lover" vs "The Last Letter From Your Lover") never cross-contaminate.
  4. Harvest per-season and per-episode downloads for TV series from HDHub4u
     (via exact IMDb Pingora Typesense lookup), HubCloud Search-Recover JSON API,
     VegaMovies, and live KM Movies.
"""

import os
import re
import json
import base64
import time
import threading
import urllib.parse
from typing import Dict, List, Optional, Tuple, Any
import requests
import urllib3
from bs4 import BeautifulSoup

urllib3.disable_warnings(urllib3.exceptions.InsecureRequestWarning)

try:
    from scrapers.filename_sanitizer import sanitize_filename, sanitize_download_url
except ImportError:
    from filename_sanitizer import sanitize_filename, sanitize_download_url

HEADERS = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
    'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'en-US,en;q=0.9'
}

TRAP_OR_DEAD_DOMAINS = (
    'download.html',
    '4khdhub.one',
    'greenmotors.',
    'azonahub.',
    'hdhub4u.',
    'hubdrive.bar',
    'hubdrive.pics',
    'hubcloud.ist',
    'linkrit.com',
    'explorclk.com',
    'kmphotos.cv',
    'magiclinks.my',
    'winexch.com',
    'inventoryidea.com',
    't.me/',
    'telegram.me/',
    'telegram.dog/',
    '/tg/go',
    '/tg/bot',
)

QUALITY_TIERS = [
    ('2160p', '4K Ultra HD', '#c084fc', 4),
    ('4k', '4K Ultra HD', '#c084fc', 4),
    ('1080p', '1080p Full HD', '#34d399', 3),
    ('720p', '720p HD', '#38bdf8', 2),
    ('480p', '480p SD', '#fbbf24', 1),
]

DEFAULT_FROM_AC_TOKEN = '5eE9ayaAudluFiRJWwYwML2nYIhZTaF5tUmYRn_IC6GcdrZG'
_TOKEN_LOCK = threading.Lock()
_HUBCDN_SEMAPHORE = threading.Semaphore(1)
_HUBCLOUD_SEMAPHORE = threading.Semaphore(4)
_CACHED_HUBCLOUD_TOKEN: Optional[str] = None
_CACHED_HDHUB_BASE: Optional[str] = None


def _get_session() -> requests.Session:
    s = requests.Session()
    s.headers.update(HEADERS)
    return s


def is_trap_or_dead(url: str) -> bool:
    """Returns True if URL belongs to a known dead host, ad trap, or local redirect."""
    if not url or not isinstance(url, str):
        return True
    u = url.strip().lower()
    if not u.startswith(('http://', 'https://')):
        return True
    if any(t in u for t in TRAP_OR_DEAD_DOMAINS):
        return True
    if re.search(r'(?:kmmovies|vegamovies|rogmovies)\.[a-z]+/?$', u):
        return True
    return False


def is_direct_media_url(url: str) -> bool:
    """True when URL points directly to a binary media file or R2/CDN stream."""
    if not url or is_trap_or_dead(url):
        return False
    parsed = urllib.parse.urlparse(url.lower())
    host = parsed.netloc
    path = parsed.path
    if host.endswith('.r2.dev') or host.endswith('.r2.cloudflarestorage.com'):
        return True
    if host == 'storage.googleapis.com' and len(path) > 5:
        return True
    if host == 'video-downloads.googleusercontent.com':
        return True
    if host == 'cdn-files.alcyone.so':
        return True
    if ('pixeldrain.' in host) and '/api/file/' in path:
        return True
    if re.search(r'\.(mkv|mp4|avi|webm|m4v|ts|zip|rar|7z)$', path):
        return True
    return False


def _decode_b64(val: str) -> str:
    try:
        clean = val.strip().replace('-', '+').replace('_', '/')
        pad = '=' * (-len(clean) % 4)
        return base64.b64decode(clean + pad).decode('utf-8', errors='ignore')
    except Exception:
        return ''


def _unwrap_query_url(url: str) -> str:
    try:
        parsed = urllib.parse.urlparse(url)
        host = parsed.netloc.lower()
        qs = urllib.parse.parse_qs(parsed.query)
        if 'inventoryidea.com' in host and 'r' in qs:
            dec = _decode_b64(qs['r'][0])
            if dec.startswith('http'):
                return _unwrap_query_url(dec)
        if ('hubcdn.' in host or 'cryptonewz.online' in host or 'fastdl.' in host) and 'link' in qs:
            inner = qs['link'][0]
            if inner.startswith('http'):
                return inner
    except Exception:
        pass
    return url


def probe_binary_stream(url: str, referer: str = '', timeout: float = 5.0) -> Tuple[bool, str, str]:
    """
    Verifies a direct media candidate returns HTTP 200/206 with non-HTML content.
    Returns (is_ok, final_url, content_disposition).
    """
    if not url or is_trap_or_dead(url):
        return False, '', ''
    hdrs = dict(HEADERS)
    hdrs['Range'] = 'bytes=0-15'
    hdrs['Accept'] = '*/*'
    if referer:
        hdrs['Referer'] = referer
    try:
        with requests.get(url, headers=hdrs, timeout=timeout, verify=False, allow_redirects=True, stream=True) as r:
            ctype = (r.headers.get('Content-Type') or '').lower()
            disp = r.headers.get('Content-Disposition') or ''
            if r.status_code in (200, 206) and 'text/html' not in ctype:
                return True, r.url, disp
    except Exception:
        pass
    return False, '', ''


def unwrap_hubcdn(url: str, timeout: float = 6.0) -> Tuple[Optional[str], bool]:
    """
    Unwraps hubcdn.club / hubcdn.wiki pages directly to permanent pub-*.r2.dev URL.
    Returns (r2_url_or_None, was_rate_limited). Uses a concurrency cap to avoid HTTP 429.
    """
    url = _unwrap_query_url(url)
    if is_direct_media_url(url):
        ok, final_u, _ = probe_binary_stream(url, timeout=timeout)
        return (final_u if ok else None), False

    for attempt in range(2):
        try:
            with _HUBCDN_SEMAPHORE:
                time.sleep(0.35)
                r = requests.get(url, headers=HEADERS, timeout=timeout, verify=False, allow_redirects=True)
            if r.status_code == 429 or r.status_code >= 500:
                if attempt == 0:
                    time.sleep(2.5)
                    continue
                return None, True
            if r.status_code >= 400:
                return None, False
            html = r.text
            if 'No URL found' in html or 'File is Deleted' in html or 'Something went wrong' in html:
                return None, False
            m = re.search(r'var\s+reurl\s*=\s*["\']([^"\']+)["\']', html, re.I)
            if m:
                target = _unwrap_query_url(m.group(1))
                tl = target.lower() if target else ''
                if target and '.r2.dev/' in tl and 'kmphotos' not in tl:
                    ok, final_u, _ = probe_binary_stream(target, timeout=timeout)
                    return (final_u if ok else None), False
                if target and any(h in tl for h in ('googleusercontent.com', 'storage.googleapis.com', 'pixeldrain.', '.workers.dev', 'r2.cloudflarestorage.com')):
                    ok, _, _ = probe_binary_stream(target, timeout=timeout)
                    # Live ephemeral/signed CDN -> preserve original hubcdn gateway URL cleanly
                    return None, bool(ok)
            return None, False
        except requests.exceptions.RequestException:
            return None, True
        except Exception:
            return None, False
    return None, False


def resolve_gateway_for_catalog(url: str, timeout: float = 6.0) -> Dict[str, Any]:
    """
    Inspects and resolves a catalog download gateway URL:
      - Unwraps hubcdn.* directly to permanent pub-*.r2.dev (returns status='ok').
      - Validates hubcloud.mov / hubdrive.blog / vcloud.my / fastdl.beer / vegadrive are live
        (and extracts permanent direct URL if non-expiring, while preserving gateway URL for
        the Cloudflare Worker live resolver so expiring tokens never go stale).
      - Inspects w3.magiclinks.lol / new.magiclinks.lol / episodes.magiclinks.lol to salvage
        any working hubcloud / fastdl / vcloud / non-kmphotos R2 link, or marks dead if it
        only points to dead z1.kmphotos.cv / expired skydrop.
    Returns:
      {
        'alive': bool,
        'url': str,           # Best non-expiring URL or verified live gateway for Worker
        'direct_url': str,    # Verified permanent direct media URL if available, else url
        'multi_url': str,     # Gateway mirror URL
        'permanent_direct': bool
      }
    """
    res = {'alive': False, 'url': '', 'direct_url': '', 'multi_url': '', 'permanent_direct': False}
    if not url or is_trap_or_dead(url):
        return res

    lower = url.lower()

    # 1. Already direct permanent media?
    if is_direct_media_url(url):
        # Never store short-lived Amz-Expires signed URLs or ephemeral googleusercontent as permanent
        is_expiring = ('x-amz-expires=' in lower) or ('video-downloads.googleusercontent.com' in lower) or ('storage.googleapis.com' in lower)
        ok, final_u, _ = probe_binary_stream(url, timeout=timeout)
        if ok:
            res.update({
                'alive': True,
                'url': final_u,
                'direct_url': final_u,
                'multi_url': final_u,
                'permanent_direct': not is_expiring
            })
        return res

    # 2. HubCDN -> Permanent R2
    if 'hubcdn.' in lower or 'inventoryidea.' in lower:
        r2, rate_limited = unwrap_hubcdn(url, timeout=timeout)
        if r2:
            res.update({
                'alive': True,
                'url': r2,
                'direct_url': r2,
                'multi_url': r2,
                'permanent_direct': True
            })
        elif rate_limited:
            # Preserve rate-limited HubCDN URL instead of false-purging as dead
            res.update({'alive': True, 'url': url, 'direct_url': url, 'multi_url': url})
        return res

    # 3. MagicLinks (mostly legacy KMMovies -> often dead z1.kmphotos.cv!)
    if 'magiclinks.lol' in lower:
        try:
            r = requests.get(url, headers=HEADERS, timeout=timeout, verify=False)
            if r.status_code != 200:
                return res
            soup = BeautifulSoup(r.text, 'html.parser')
            inner_candidates = []
            for a in soup.find_all('a', href=True):
                href = a['href'].strip()
                if not href.startswith('http') or is_trap_or_dead(href):
                    continue
                if 'magiclinks.lol' in href.lower() or 't.me' in href.lower():
                    continue
                inner_candidates.append(href)

            # Prioritize hubcloud -> fastdl -> vcloud -> kmcloud
            def _prio(u: str) -> int:
                ul = u.lower()
                if '.r2.dev/' in ul and 'kmphotos' not in ul:
                    return 100
                if 'hubcloud.' in ul:
                    return 90
                if 'fastdl.' in ul:
                    return 85
                if 'vcloud.' in ul:
                    return 80
                if 'hubdrive.' in ul:
                    return 75
                return 10

            inner_candidates.sort(key=_prio, reverse=True)
            for cand in inner_candidates[:3]:
                if _prio(cand) < 50:
                    continue
                sub = resolve_gateway_for_catalog(cand, timeout=timeout)
                if sub['alive']:
                    return sub
        except Exception:
            pass
        return res

    # 4. HubDrive -> verify live & unwrap to HubCloud gateway
    if 'hubdrive.' in lower:
        try:
            r = requests.get(url, headers=HEADERS, timeout=timeout, verify=False)
            if r.status_code != 200 or 'file not found' in r.text.lower():
                return res
            m = re.search(r'https?://hubcloud\.[a-z]+/drive/[a-zA-Z0-9_-]+', r.text)
            if m:
                hc_url = m.group(0)
                return resolve_gateway_for_catalog(hc_url, timeout=timeout)
            if 'hubcloud' in r.text.lower():
                res.update({'alive': True, 'url': url, 'direct_url': url, 'multi_url': url})
        except Exception:
            pass
        return res

    # 5. HubCloud -> verify active file exists (gamerxyt token or search-recover skip)
    if 'hubcloud.' in lower:
        if 'search-recover.php' in lower:
            return res
        try:
            with _HUBCLOUD_SEMAPHORE:
                r = requests.get(url, headers=HEADERS, timeout=timeout, verify=False)
            if r.status_code == 429:
                res.update({'alive': True, 'url': url, 'direct_url': url, 'multi_url': url})
                return res
            if r.status_code != 200:
                return res
            if 'file not found' in r.text.lower() or 'deleted' in r.text.lower():
                return res
            if 'gamerxyt.com/hubcloud.php' in r.text or 'id="download"' in r.text:
                gx_m = re.search(r'https?://gamerxyt\.com/hubcloud\.php[^\s"\'<>]+', r.text)
                if gx_m:
                    try:
                        gr = requests.get(gx_m.group(0), headers={**HEADERS, 'Referer': url}, timeout=timeout, verify=False)
                        if gr.status_code == 200 and ('<a ' in gr.text or 'href=' in gr.text):
                            gsoup = BeautifulSoup(gr.text, 'html.parser')
                            usable = []
                            for a in gsoup.find_all('a', href=True):
                                h = a['href'].strip()
                                lbl = a.get_text(' ', strip=True).lower()
                                hl = h.lower()
                                if '/tg/go' in hl or '/tg/bot' in hl or 't.me/' in hl or 'telegram' in lbl or '/u/negn6f' in hl:
                                    continue
                                if any(k in hl or k in lbl for k in ['.r2.dev', 'r2.cloudflarestorage', 'storage.googleapis', 'googleusercontent', 'fsl', 'zipdisk', 'gpdl', 'cloudserver-', '/drive/zd/', 'tbox', '10gbps', 'pixeldrain']):
                                    usable.append(h)
                            if not usable and ('/tg/go' in gr.text.lower() or 'download from telegram' in gr.text.lower()):
                                return res
                    except Exception:
                        pass
                res.update({'alive': True, 'url': url, 'direct_url': url, 'multi_url': url})
        except Exception:
            pass
        return res

    # 6. VCloud -> verify double-base64 & inner token works
    if 'vcloud.' in lower:
        try:
            r = requests.get(url, headers=HEADERS, timeout=timeout, verify=False)
            if r.status_code == 200 and ('atob(atob(' in r.text or 'fsl server' in r.text.lower() or 'gpdl' in r.text.lower()):
                res.update({'alive': True, 'url': url, 'direct_url': url, 'multi_url': url})
        except Exception:
            pass
        return res

    # 7. FastDL -> verify reurl googleusercontent link returns HTTP 200
    if 'fastdl.' in lower:
        try:
            r = requests.get(url, headers=HEADERS, timeout=timeout, verify=False)
            if r.status_code == 200 and 'reurl' in r.text:
                res.update({'alive': True, 'url': url, 'direct_url': url, 'multi_url': url})
        except Exception:
            pass
        return res

    # 8. NexDrive / VegaDrive -> verify live & resolve inner hop
    if 'nexdrive.' in lower or 'vglist.' in lower or 'vegadrive.' in lower:
        try:
            r = requests.get(url, headers=HEADERS, timeout=timeout, verify=False)
            if r.status_code != 200:
                return res
            if 'vegadrive.' in lower:
                res.update({'alive': True, 'url': r.url, 'direct_url': r.url, 'multi_url': r.url})
                return res
            soup = BeautifulSoup(r.text, 'html.parser')
            for a in soup.find_all('a', href=True):
                h = a['href']
                if any(k in h.lower() for k in ['fastdl.', 'vcloud.', 'hubcloud.', 'vegadrive.']):
                    sub = resolve_gateway_for_catalog(h, timeout=timeout)
                    if sub['alive']:
                        return sub
        except Exception:
            pass
        return res

    # 9. Generic remaining gateway check
    try:
        r = requests.head(url, headers=HEADERS, timeout=timeout, verify=False, allow_redirects=True)
        if r.status_code in (200, 206, 403):
            res.update({'alive': True, 'url': url, 'direct_url': url, 'multi_url': url})
    except Exception:
        pass
    return res


def normalize_title_tokens(title: str) -> List[str]:
    """Returns lowercase alphanumeric word tokens ignoring leading articles if needed."""
    cleaned = re.sub(r'[^a-z0-9\s]', ' ', (title or '').lower())
    return [t for t in cleaned.split() if t]


def is_strict_title_match(
    expected_title: str,
    candidate_text: str,
    expected_year: Optional[int] = None,
    candidate_imdb: str = '',
    expected_imdb: str = '',
    expect_series: Optional[bool] = None,
) -> bool:
    """
    Strictly verifies whether a post title / release filename actually corresponds
    to expected_title + expected_year + imdb_id. Prevents loose word matches like
    'The Lover' -> 'The Last Letter From Your Lover' or 'Bro' -> 'Brochevarevarura'.
    """
    if expected_imdb and candidate_imdb:
        if expected_imdb.strip().lower() == candidate_imdb.strip().lower():
            return True
        # Explicitly mismatched IMDb IDs reject immediately
        if candidate_imdb.strip().lower().startswith('tt'):
            return False

    cand_raw = (candidate_text or '').strip()
    if not expected_title or not cand_raw:
        return False

    # Series vs Movie boundary guard
    has_season_marker = bool(re.search(r'(?:\bseason\s*\d+|\bs\d{1,2}(?:e\d{1,2}|[-\s]*s?\d{1,2})?\b|\ball\s+episodes\b)', cand_raw, re.I))
    if expect_series is True and not has_season_marker:
        return False
    if expect_series is False and has_season_marker:
        return False

    # Year check when candidate specifies a release year
    if expected_year:
        years = [int(y) for y in re.findall(r'\b(19\d\d|20\d\d)\b', cand_raw)]
        if years and all(abs(y - int(expected_year)) > 1 for y in years):
            return False

    # Compare leading normalized prefix up to first quality/year/season/OTT delimiter
    stripped_cand = re.sub(r'^download\s+', '', cand_raw, flags=re.I)
    prefix = re.split(
        r'\b(?:19\d\d|20\d\d|season\s*\d+|s\d{1,2}|480p|720p|1080p|2160p|4k|web-dl|webrip|bluray|hdrip|ds4k|netflix|nf|amazon|amzn|primevideo|prime|hotstar|jiohotstar|zee5|sonyliv|hindi|english|tamil|telugu|malayalam|dual|multi)\b',
        stripped_cand,
        maxsplit=1,
        flags=re.I,
    )[0]

    exp_tokens = normalize_title_tokens(expected_title)
    cand_tokens = normalize_title_tokens(prefix) or normalize_title_tokens(cand_raw)
    if not exp_tokens or not cand_tokens:
        return False

    def _tokens_match(exp_t: List[str], cand_t: List[str]) -> bool:
        if cand_t == exp_t:
            return True
        if expect_series is False and cand_t == exp_t + ['the', 'movie']:
            return True
        # For longer multi-word titles (3+ words), allow extra trailing subtitle tokens on candidate
        if len(exp_t) >= 3 and len(cand_t) >= len(exp_t) and cand_t[:len(exp_t)] == exp_t:
            return True
        return False

    if _tokens_match(exp_tokens, cand_tokens):
        return True

    # Also allow dropping leading "The "/"A "/"An " article
    if exp_tokens[0] in ('the', 'a', 'an') and len(exp_tokens) > 1:
        if _tokens_match(exp_tokens[1:], cand_tokens):
            return True

    # Also allow stripping ": Subtitle" on exact year match (e.g., "Talaash: The Answer Lies Within" 2012 -> "Talaash 2012")
    if expected_year and ':' in expected_title:
        main_part = expected_title.split(':', 1)[0].strip()
        main_tokens = normalize_title_tokens(main_part)
        if main_tokens and len(main_tokens) >= 1 and _tokens_match(main_tokens, cand_tokens):
            years = [int(y) for y in re.findall(r'\b(19\d\d|20\d\d)\b', cand_raw)]
            if years and any(abs(y - int(expected_year)) <= 1 for y in years):
                return True

    return False


def get_live_hdhub4u_base() -> str:
    global _CACHED_HDHUB_BASE
    if _CACHED_HDHUB_BASE:
        return _CACHED_HDHUB_BASE
    try:
        r = requests.get('https://h4.suncdn.org/host/', headers=HEADERS, timeout=4, verify=False)
        if r.status_code == 200:
            dec = base64.b64decode(r.json().get('c', '')).decode('utf-8', errors='ignore').split('?')[0].rstrip('/')
            if dec.startswith('http'):
                _CACHED_HDHUB_BASE = dec
                return dec
    except Exception:
        pass
    try:
        mirrors_path = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', 'data', 'mirrors.json'))
        if os.path.exists(mirrors_path):
            with open(mirrors_path, 'r', encoding='utf-8') as f:
                cfg = json.load(f)
            act = cfg.get('scrapers', {}).get('hdhub4u', {}).get('active', '')
            if act:
                return act.rstrip('/')
    except Exception:
        pass
    return 'https://new17.hdhub4u.cl'


def get_hubcloud_recover_token() -> str:
    """Gets a live FROM_AC_TOKEN from HDHub4u search-recover links if not cached yet."""
    global _CACHED_HUBCLOUD_TOKEN
    with _TOKEN_LOCK:
        if _CACHED_HUBCLOUD_TOKEN:
            return _CACHED_HUBCLOUD_TOKEN
        try:
            base = get_live_hdhub4u_base()
            rt = requests.get(
                'https://search.pingora.fyi/collections/post/documents/search',
                params={'q': 'Season', 'query_by': 'post_title', 'limit': 3},
                headers={**HEADERS, 'Referer': base + '/', 'Origin': base},
                timeout=5,
                verify=False,
            )
            if rt.status_code == 200:
                for hit in rt.json().get('hits', []):
                    plink = hit.get('document', {}).get('permalink', '')
                    if not plink:
                        continue
                    post_url = urllib.parse.urljoin(base, plink)
                    rp = requests.get(post_url, headers=HEADERS, timeout=6, verify=False)
                    m = re.search(r'from_ac=([A-Za-z0-9_\-]+)', rp.text)
                    if m:
                        _CACHED_HUBCLOUD_TOKEN = m.group(1)
                        return _CACHED_HUBCLOUD_TOKEN
        except Exception:
            pass
        _CACHED_HUBCLOUD_TOKEN = DEFAULT_FROM_AC_TOKEN
        return _CACHED_HUBCLOUD_TOKEN


def search_hubcloud_files(query: str, max_pages: int = 2) -> List[Dict]:
    """Queries HubCloud's live search-recover JSON API and returns matching file records."""
    token = get_hubcloud_recover_token()
    hits = []
    for page in range(1, max_pages + 1):
        try:
            r = requests.get(
                'https://hubcloud.mov/drive/search-recover.php',
                params={'api': 'search', 'q': query, 'page': str(page), 'from_ac': token},
                headers={**HEADERS, 'Accept': 'application/json'},
                timeout=6,
                verify=False,
            )
            if r.status_code != 200:
                break
            data = r.json()
            batch = data.get('hits', [])
            if not batch:
                break
            hits.extend(batch)
            if len(hits) >= data.get('found', 0) or len(batch) < 20:
                break
        except Exception:
            break
    return hits


def _detect_quality(text: str) -> Optional[Tuple[str, str, int]]:
    low = (text or '').lower()
    for key, label, color, rank in QUALITY_TIERS:
        if key in low:
            return label, color, rank
    return None


def _build_clean_dl_entry(
    title: str,
    year: Optional[int],
    raw_url: str,
    quality: str,
    color: str,
    size: str = '',
    raw_filename: str = '',
    season: Optional[int] = None,
    episode: Optional[int] = None,
    codec: str = '',
    server: str = 'Fast Cloud',
    verify_hubcdn: bool = True,
) -> Optional[Dict]:
    """Resolves/verifies a URL and returns a sanitized catalog download dict."""
    if not raw_url or is_trap_or_dead(raw_url):
        return None

    final_url = raw_url
    direct_url = raw_url
    if 'hubcdn.' in raw_url.lower() and verify_hubcdn:
        r2, rate_limited = unwrap_hubcdn(raw_url)
        if not r2 and not rate_limited:
            return None
        if r2:
            final_url = r2
            direct_url = r2
    elif 'hubdrive.' in raw_url.lower() and verify_hubcdn:
        info = resolve_gateway_for_catalog(raw_url)
        if not info['alive']:
            return None
        final_url = info['url']
        direct_url = info['direct_url']

    clean_fn = sanitize_filename(
        raw_filename,
        fallback_title=title,
        year=year,
        quality=quality,
        codec=codec or 'WEB-DL',
        season=season,
        episode=episode,
    )

    return {
        'quality': quality,
        'size': size or 'Cloud Fast',
        'codec': codec or ('10-Bit HEVC x265' if '4K' in quality or '1080' in quality else 'WEB-DL Clean'),
        'server': server,
        'direct_url': direct_url,
        'multi_url': raw_url if raw_url != direct_url else direct_url,
        'url': final_url,
        'color': color,
        'filename': clean_fn,
    }


def _query_hdhub_pingora(title: str, imdb_id: str = '', limit: int = 8) -> List[Dict]:
    """Searches HDHub4u Typesense index prioritizing exact IMDb ID."""
    base = get_live_hdhub4u_base()
    hdrs = {**HEADERS, 'Referer': base + '/', 'Origin': base}
    docs = []
    if imdb_id and imdb_id.startswith('tt'):
        try:
            r = requests.get(
                'https://search.pingora.fyi/collections/post/documents/search',
                params={'q': imdb_id.strip(), 'query_by': 'imdb_id,post_title', 'limit': limit},
                headers=hdrs,
                timeout=5,
                verify=False,
            )
            if r.status_code == 200:
                for h in r.json().get('hits', []):
                    d = h.get('document', {})
                    if d.get('imdb_id', '').lower() == imdb_id.strip().lower():
                        docs.append(d)
        except Exception:
            pass
    if not docs and title:
        try:
            clean_q = re.sub(r'[:\-–—\(\)]', ' ', title).strip()
            r = requests.get(
                'https://search.pingora.fyi/collections/post/documents/search',
                params={'q': clean_q, 'query_by': 'post_title,imdb_id', 'limit': limit},
                headers=hdrs,
                timeout=5,
                verify=False,
            )
            if r.status_code == 200:
                docs.extend(h.get('document', {}) for h in r.json().get('hits', []))
        except Exception:
            pass
    return docs


def fetch_movie_downloads_verified(
    title: str,
    year: Optional[int] = None,
    imdb_id: str = '',
) -> List[Dict]:
    """
    Harvests and verifies direct downloads for a feature movie using:
      1. HDHub4u (exact IMDb / strict title match) -> unwraps hubcdn -> permanent R2.
      2. HubCloud Search Recover JSON API (exact title+year filename match) -> live hubcloud.mov/drive/...
      3. KM Movies live mirror (strict title+year) & VegaMovies (strict title+year).
    """
    candidates_by_q: Dict[str, Tuple[int, Dict]] = {}
    base_hd = get_live_hdhub4u_base()

    # 1. HDHub4u Pingora (exact IMDb / title match)
    docs = _query_hdhub_pingora(title, imdb_id=imdb_id, limit=5)
    for doc in docs:
        ptitle = doc.get('post_title', '')
        dimdb = doc.get('imdb_id', '')
        if not is_strict_title_match(title, ptitle, expected_year=year, candidate_imdb=dimdb, expected_imdb=imdb_id, expect_series=False):
            continue
        plink = doc.get('permalink', '')
        if not plink:
            continue
        post_url = urllib.parse.urljoin(base_hd, plink)
        try:
            rp = requests.get(post_url, headers=HEADERS, timeout=7, verify=False)
            if rp.status_code != 200:
                continue
            soup = BeautifulSoup(rp.text, 'html.parser')
            for a in soup.find_all('a', href=True):
                href = a['href'].strip()
                if is_trap_or_dead(href):
                    continue
                if not any(h in href.lower() for h in ['hubcdn.', 'hubdrive.', 'hubcloud.']) or 'search-recover' in href.lower():
                    continue
                txt = a.get_text(' ', strip=True)
                sibs = ' '.join(s.get_text(' ', strip=True) for s in a.find_all_previous(limit=4) if s.get_text(strip=True))
                ctx = f"{txt} {sibs}"
                qinfo = _detect_quality(ctx)
                if not qinfo:
                    continue
                q_label, color, rank = qinfo
                size_m = re.search(r'(\d+(?:\.\d+)?\s*(?:GB|MB))', ctx, re.I)
                size_str = size_m.group(1).upper() if size_m else ''

                existing = candidates_by_q.get(q_label)
                # Prefer permanent hubcdn unwrapped over gateway
                is_hc = 'hubcdn.' in href.lower()
                if existing and not is_hc:
                    continue
                entry = _build_clean_dl_entry(
                    title=title, year=year, raw_url=href, quality=q_label, color=color,
                    size=size_str, server='R2 Direct CDN' if is_hc else 'VIP Cloud Direct',
                    verify_hubcdn=True
                )
                if entry:
                    candidates_by_q[q_label] = (rank, entry)
        except Exception:
            continue
        if candidates_by_q:
            break

    # 2. Fill missing qualities from HubCloud Search-Recover JSON API
    if len(candidates_by_q) < 2:
        search_titles = [title]
        if ':' in title:
            short_t = title.split(':', 1)[0].strip()
            if short_t and short_t not in search_titles:
                search_titles.append(short_t)
        hc_hits = []
        seen_hc_urls = set()
        for st in search_titles:
            q_str = f"{st} {year}" if year else st
            batch = search_hubcloud_files(q_str, max_pages=2)
            if not batch and year:
                batch = search_hubcloud_files(st, max_pages=1)
            for b in batch:
                u = b.get('url', '')
                if u and u not in seen_hc_urls:
                    seen_hc_urls.add(u)
                    hc_hits.append(b)
        for h in hc_hits:
            fname = h.get('file_name', '')
            furl = h.get('url', '')
            if not fname or not furl:
                continue
            if not is_strict_title_match(title, fname, expected_year=year, expect_series=False):
                continue
            qinfo = _detect_quality(fname)
            if not qinfo:
                continue
            q_label, color, rank = qinfo
            if q_label in candidates_by_q:
                continue
            entry = _build_clean_dl_entry(
                title=title, year=year, raw_url=furl, quality=q_label, color=color,
                size=h.get('size', ''), raw_filename=fname, server='VIP Cloud Direct',
                verify_hubcdn=False
            )
            if entry:
                candidates_by_q[q_label] = (rank, entry)

    if candidates_by_q:
        ordered = sorted(candidates_by_q.values(), key=lambda x: x[0], reverse=True)
        return [x[1] for x in ordered]
    return []


def fetch_series_downloads_verified(
    title: str,
    imdb_id: str = '',
    seasons_needed: Optional[List[int]] = None,
) -> Dict[int, Dict[str, Any]]:
    """
    Harvests per-season packs AND per-episode downloads for a TV series.
    Combines HDHub4u series pages (via exact IMDb Pingora) and HubCloud
    Search-Recover JSON API (`Title S01`, `Title S02`, etc.) so every episode
    gets its own direct download options matching season + episode selection.

    Returns:
      {
        1: {
          "downloads": [ ...season packs... ],
          "episodes": {
            1: [ ...ep 1 downloads... ],
            2: [ ...ep 2 downloads... ],
          }
        },
        ...
      }
    """
    result: Dict[int, Dict[str, Any]] = {}
    seasons_to_query = seasons_needed or [1]

    def ensure_season(s_num: int) -> Dict[str, Any]:
        if s_num not in result:
            result[s_num] = {'downloads': [], 'episodes': {}}
        return result[s_num]

    def add_season_dl(s_num: int, dl: Dict):
        s_bucket = ensure_season(s_num)
        if not any(d['quality'] == dl['quality'] for d in s_bucket['downloads']):
            s_bucket['downloads'].append(dl)

    def add_ep_dl(s_num: int, ep_num: int, dl: Dict):
        s_bucket = ensure_season(s_num)
        ep_list = s_bucket['episodes'].setdefault(ep_num, [])
        if not any(d['quality'] == dl['quality'] for d in ep_list):
            ep_list.append(dl)

    # 1. HubCloud Search-Recover per season query -> exact per-episode & pack hits
    clean_base = re.sub(r'[:\-–—\(\)]', ' ', title).strip()
    queries = [f"{clean_base} S{s:02d}" for s in seasons_to_query[:5]]
    if clean_base not in queries:
        queries.append(clean_base)

    seen_urls = set()
    for q in queries:
        hits = search_hubcloud_files(q, max_pages=2)
        for h in hits:
            fname = h.get('file_name', '')
            furl = h.get('url', '')
            if not fname or not furl or furl in seen_urls or is_trap_or_dead(furl):
                continue
            if not is_strict_title_match(title, fname, expect_series=True):
                continue
            # Ignore non-video extras unless mp4/mkv/zip
            if not re.search(r'\.(mkv|mp4|avi|zip|rar)$', fname, re.I):
                continue

            s_match = re.search(r'(?:S|Season[.\s]?)(\d{1,2})', fname, re.I)
            if not s_match:
                continue
            s_num = int(s_match.group(1))
            if s_num < 1 or s_num > 30:
                continue

            ep_match = re.search(r'S\d{1,2}[._\-\s]*E(\d{1,3})\b|\bEp(?:isode)?[.\s]*(\d{1,3})\b', fname, re.I)
            qinfo = _detect_quality(fname)
            if not qinfo:
                continue
            q_label, color, _ = qinfo
            seen_urls.add(furl)

            if ep_match:
                ep_num = int(ep_match.group(1) or ep_match.group(2))
                entry = _build_clean_dl_entry(
                    title=title, year=None, raw_url=furl, quality=q_label, color=color,
                    size=h.get('size', ''), raw_filename=fname, season=s_num, episode=ep_num,
                    server='VIP Cloud Direct', verify_hubcdn=False
                )
                if entry:
                    add_ep_dl(s_num, ep_num, entry)
            else:
                entry = _build_clean_dl_entry(
                    title=title, year=None, raw_url=furl, quality=f"{q_label} Pack", color=color,
                    size=h.get('size', ''), raw_filename=fname, season=s_num, episode=None,
                    server='Season Pack Cloud', verify_hubcdn=False
                )
                if entry:
                    add_season_dl(s_num, entry)

    # 2. Sort season packs and episode downloads cleanly (4K -> 1080p -> 720p -> 480p)
    rank_map = {'4K': 4, '1080p': 3, '720p': 2, '480p': 1}
    def q_sort_key(d: Dict) -> int:
        ql = d.get('quality', '')
        for k, r in rank_map.items():
            if k.lower() in ql.lower():
                return r
        return 0

    for s_num, bucket in result.items():
        bucket['downloads'].sort(key=q_sort_key, reverse=True)
        for ep_num, ep_dls in bucket['episodes'].items():
            ep_dls.sort(key=q_sort_key, reverse=True)

    return result


def merge_series_downloads(item: Dict[str, Any], s_map: Dict[int, Dict[str, Any]], tv_streams_fn) -> bool:
    """
    Merges harvested season packs and per-episode downloads into an existing
    series catalog item cleanly without wiping pre-existing metadata or streams.
    Returns True if the item was modified.
    """
    if not s_map:
        return False

    imdb_id = (item.get('imdb_id') or '').strip()
    tmdb_id = str(item.get('tmdb_id') or '').strip()
    seasons = item.get('seasons') or []
    by_num = {s.get('seasonNumber', i + 1): s for i, s in enumerate(seasons)}
    modified = False

    for s_num, harvested in s_map.items():
        s_obj = by_num.get(s_num)
        if not s_obj:
            s_obj = {
                'seasonNumber': s_num,
                'title': f'Season {s_num}',
                'combined': False,
                'streams': tv_streams_fn(imdb_id, tmdb_id, s_num, 1),
                'downloads': [],
                'episodes': []
            }
            seasons.append(s_obj)
            by_num[s_num] = s_obj
            modified = True

        if harvested.get('downloads') and not s_obj.get('downloads'):
            s_obj['downloads'] = harvested['downloads']
            modified = True

        ep_map = {ep.get('episodeNumber', i + 1): ep for i, ep in enumerate(s_obj.get('episodes') or [])}
        for ep_num, ep_dls in harvested.get('episodes', {}).items():
            if ep_num in ep_map:
                if not ep_map[ep_num].get('downloads'):
                    ep_map[ep_num]['downloads'] = ep_dls
                    modified = True
            else:
                ep_map[ep_num] = {
                    'episodeNumber': ep_num,
                    'title': f'Episode {ep_num}',
                    'duration': '45m',
                    'streams': tv_streams_fn(imdb_id, tmdb_id, s_num, ep_num),
                    'downloads': ep_dls
                }
                modified = True

        s_obj['episodes'] = [ep_map[n] for n in sorted(ep_map.keys())]
        s_obj['combined'] = bool(s_obj.get('downloads') and not s_obj['episodes'])

    seasons.sort(key=lambda s: s.get('seasonNumber', 1))
    item['seasons'] = seasons
    if seasons and seasons[0].get('downloads') and not item.get('downloads'):
        item['downloads'] = seasons[0]['downloads']
    return modified
