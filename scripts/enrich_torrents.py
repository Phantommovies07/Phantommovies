#!/usr/bin/env python3
"""
Enrich movies and series in data/content.json with high-speed P2P Torrent & Magnet links
using exact IMDb matching via Torrentio (torrentio.strem.fun) with APIBay fallback.
"""

import json
import os
import re
import sys
import time
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed

_SITE_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
if _SITE_DIR not in sys.path:
    sys.path.insert(0, _SITE_DIR)

try:
    from scrapers.direct_resolver import is_strict_title_match
except ImportError:
    is_strict_title_match = None

TRACKERS = [
    'udp://tracker.opentrackr.org:1337/announce',
    'udp://open.demonii.com:1337/announce',
    'udp://open.stealth.si:80/announce',
    'udp://tracker.torrent.eu.org:451/announce',
    'udp://explodie.org:6969/announce',
    'udp://tracker.coppersurfer.tk:6969/announce',
    'udp://p4p.arenabg.com:1337/announce'
]

CONTENT_PATH = os.path.join(os.path.dirname(__file__), '..', 'data', 'content.json')

def clean_title(title):
    if not title:
        return ''
    # Remove bracketed info
    t = re.sub(r'\(.*?\)|\[.*?\]', '', title)
    # Remove subtitles after colon or dash
    t = re.split(r'[:\-–—]', t)[0]
    # Remove punctuation
    t = re.sub(r'[^\w\s]', ' ', t)
    # Collapse spaces
    t = re.sub(r'\s+', ' ', t).strip()
    return t

def format_size(bytes_val):
    try:
        b = int(bytes_val)
        if b >= 1024**3:
            return f"{b / (1024**3):.1f} GB"
        elif b >= 1024**2:
            return f"{b / (1024**2):.1f} MB"
    except Exception:
        pass
    return ""

def query_apibay(search_str):
    url = f"https://apibay.org/q.php?q={urllib.parse.quote(search_str)}"
    req = urllib.request.Request(
        url,
        headers={
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36'
        }
    )
    try:
        with urllib.request.urlopen(req, timeout=5) as resp:
            data = json.loads(resp.read().decode('utf-8'))
            if isinstance(data, list) and len(data) > 0 and data[0].get('id') != '0':
                return data
    except Exception:
        pass
    return None

def query_torrentio(imdb_id, is_series=False):
    clean_imdb = (imdb_id or '').strip()
    if not clean_imdb.startswith('tt'):
        return None
    endpoint = (
        f"https://torrentio.strem.fun/stream/series/{urllib.parse.quote(clean_imdb)}:1:1.json"
        if is_series
        else f"https://torrentio.strem.fun/stream/movie/{urllib.parse.quote(clean_imdb)}.json"
    )
    req = urllib.request.Request(
        endpoint,
        headers={
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36'
        }
    )
    try:
        with urllib.request.urlopen(req, timeout=6) as resp:
            data = json.loads(resp.read().decode('utf-8'))
            streams = data.get('streams') if isinstance(data, dict) else None
            if isinstance(streams, list) and streams:
                return streams
    except Exception:
        pass
    return None


def _pick_best_torrentio(streams, fallback_title):
    candidates = []
    for s in streams:
        if not isinstance(s, dict):
            continue
        info_hash = (s.get('infoHash') or '').strip().lower()
        if not re.match(r'^[a-f0-9]{40}$', info_hash):
            continue
        t_str = str(s.get('title') or '')
        n_str = str(s.get('name') or '')
        fn_hint = str((s.get('behaviorHints') or {}).get('filename') or '')
        combined = f"{n_str} {t_str} {fn_hint}".lower()
        if re.search(r'\.(zip|rar|7z|iso|exe)(?:\s|$)', combined):
            continue
        seed_m = re.search(r'👤\s*(\d+)', t_str)
        seeders = int(seed_m.group(1)) if seed_m else 0
        size_m = re.search(r'💾\s*([0-9.]+\s*(?:GB|MB|KB))', t_str, re.I)
        size_str = size_m.group(1).upper() if size_m else ''
        is_cam = bool(re.search(r'\b(cam|camrip|hdcam|hdts|telesync|telecine|workprint)\b', combined))
        score = seeders
        if not is_cam:
            score += 2000
        if '1080p' in combined:
            score += 180
        elif '2160p' in combined or '4k' in combined:
            score += 120
        elif '720p' in combined:
            score += 90
        if 'hindi' in combined:
            score += 80
        extra_tr = [x[8:] for x in (s.get('sources') or []) if isinstance(x, str) and x.startswith('tracker:')]
        display_name = fn_hint or t_str.splitlines()[0].strip() or fallback_title
        candidates.append((score, info_hash, display_name, seeders, size_str, extra_tr))

    if not candidates:
        return None
    candidates.sort(key=lambda x: x[0], reverse=True)
    _, hash_val, name, seeders, size_str, extra_tr = candidates[0]
    merged_tr = list(dict.fromkeys(extra_tr + TRACKERS))[:8]
    tr_query = '&'.join([f"tr={urllib.parse.quote(t)}" for t in merged_tr])
    magnet = f"magnet:?xt=urn:btih:{hash_val}&dn={urllib.parse.quote(name)}&{tr_query}"
    return {
        "name": name,
        "seeders": seeders,
        "size": size_str,
        "magnet": magnet,
        "info_hash": hash_val,
        "source": "torrentio"
    }


NSFW_BLOCK_RE = re.compile(r'\b(thelifeerotic|brazzers|naughtyamerica|bangbros|pornhub|xxx|jav|hentai|onlyfans|amateur.*porn|nubiles|vixen|tushy|blacked|deeper|tenoke|fitgirl|dodi|reloaded|codex|rune|elamigos|plaza|gog-games)\b', re.I)


def fetch_torrent_for_movie(movie):
    title = movie.get('title', '')
    if not title:
        return None

    imdb_id = (movie.get('imdb_id') or '').strip()
    is_series = (movie.get('type') == 'series') or (movie.get('category') == 'series')
    year = movie.get('year')
    if imdb_id:
        tio = query_torrentio(imdb_id, is_series=is_series)
        if tio:
            picked = _pick_best_torrentio(tio, title)
            if picked and not NSFW_BLOCK_RE.search(picked['name']):
                return picked

    cleaned = clean_title(title)
    if not cleaned:
        cleaned = title

    # Strategy 1: Cleaned title (strictly verified against title/year/series)
    results = query_apibay(cleaned)
    if not results and cleaned != title:
        results = query_apibay(title)

    if not results:
        return None

    filtered = []
    for item in results:
        cand_name = str(item.get('name') or '')
        if not cand_name or NSFW_BLOCK_RE.search(cand_name):
            continue
        if is_strict_title_match:
            if not is_strict_title_match(title, cand_name, expected_year=year, expect_series=is_series):
                continue
        filtered.append(item)

    if not filtered:
        return None

    # Filter items with seeders > 0
    valid = [item for item in filtered if int(item.get('seeders', 0)) > 0] or filtered

    # Sort preference: 1080p / 2160p / 4k with high seeders
    def score_item(item):
        seeders = int(item.get('seeders', 0))
        name_lower = item.get('name', '').lower()
        score = seeders
        if '1080p' in name_lower:
            score += 150
        elif '2160p' in name_lower or '4k' in name_lower:
            score += 120
        elif '720p' in name_lower:
            score += 50
        if 'hindi' in name_lower:
            score += 60
        return score

    valid.sort(key=score_item, reverse=True)
    top = valid[0]

    hash_val = top.get('info_hash')
    if not hash_val or hash_val == '0' * 40:
        return None

    name = top.get('name', cleaned)
    seeders = int(top.get('seeders', 0))
    size_str = format_size(top.get('size', 0))

    tr_query = '&'.join([f"tr={urllib.parse.quote(t)}" for t in TRACKERS])
    magnet = f"magnet:?xt=urn:btih:{hash_val}&dn={urllib.parse.quote(name)}&{tr_query}"

    return {
        "name": name,
        "seeders": seeders,
        "size": size_str,
        "magnet": magnet,
        "info_hash": hash_val,
        "source": "apibay"
    }

def enrich_all(limit=None, max_workers=6):
    print(f"Loading {CONTENT_PATH}...")
    with open(CONTENT_PATH, 'r', encoding='utf-8') as f:
        data = json.load(f)

    movies = data.get('movies', [])
    print(f"Total entries: {len(movies)}")

    to_process = []
    for idx, m in enumerate(movies):
        if not m.get('torrent'):
            to_process.append((idx, m))

    if limit:
        to_process = to_process[:limit]

    print(f"Found {len(to_process)} entries to enrich with torrents...")
    success_count = 0

    with ThreadPoolExecutor(max_workers=max_workers) as executor:
        future_to_idx = {
            executor.submit(fetch_torrent_for_movie, m): (idx, m)
            for idx, m in to_process
        }

        for future in as_completed(future_to_idx):
            idx, m = future_to_idx[future]
            try:
                torrent_info = future.result()
                if torrent_info:
                    movies[idx]['torrent'] = torrent_info
                    success_count += 1
                    print(f"[{success_count}] OK: {m.get('title')} -> {torrent_info['name'][:40]} (Seeders: {torrent_info['seeders']})")
                else:
                    pass
            except Exception as e:
                print(f"Err {m.get('title')}: {e}")

    print(f"\nSuccessfully enriched {success_count} entries with live torrents!")

    with open(CONTENT_PATH, 'w', encoding='utf-8') as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
    print("Saved updated content.json.")

if __name__ == '__main__':
    import sys
    lim = int(sys.argv[1]) if len(sys.argv) > 1 else None
    enrich_all(limit=lim)
