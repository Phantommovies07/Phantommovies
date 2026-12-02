#!/usr/bin/env python3
"""
═══════════════════════════════════════════════════════════════════════════════
PHANTOM MOVIES - CATALOG REPAIR, GATEWAY UNWRAP, & SERIES EPISODE ENGINE
═══════════════════════════════════════════════════════════════════════════════
Performs deep repair & enrichment across data/content.json, data/index.json,
and data/items/*.json:
  1. Reclassifies misclassified feature films incorrectly tagged as series.
  2. Purges dead/trap links (z1.kmphotos.cv, hubdrive.bar, linkrit.com,
     explorclk.com, 4khdhub.one, greenmotors, azonahub, hdhub4u, download.html).
  3. Verifies & unwraps existing gateway URLs concurrently:
     - Unwraps hubcdn.wiki / hubcdn.club -> permanent pub-*.r2.dev URLs.
     - Unwraps hubdrive.blog -> direct hubcloud.mov/drive/... URLs.
     - Prunes dead hubcdn ("Something went wrong"), dead magiclinks, and
       wrong-movie mismatched releases (via strict title/year checks).
  4. Sanitizes all filenames (zero spaces, zero competitor brand watermarks)
     across top-level, season-level, and episode-level downloads.
  5. Enriches unenriched movies AND per-season/per-episode TV series downloads
     concurrently using direct_resolver.
  6. Rebuilds sharded data/index.json and data/items/*.json.
═══════════════════════════════════════════════════════════════════════════════
"""

import os
import sys
import re
import json
import glob
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor, as_completed
from typing import Dict, List, Any, Tuple

if hasattr(sys.stdout, 'reconfigure'):
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')

SITE_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
if SITE_DIR not in sys.path:
    sys.path.insert(0, SITE_DIR)

DATA_DIR = os.path.join(SITE_DIR, 'data')
CONTENT_PATH = os.path.join(DATA_DIR, 'content.json')
ITEMS_DIR = os.path.join(DATA_DIR, 'items')

from scrapers.filename_sanitizer import sanitize_filename
from scrapers.direct_resolver import (
    is_trap_or_dead,
    is_strict_title_match,
    resolve_gateway_for_catalog,
    fetch_movie_downloads_verified,
    fetch_series_downloads_verified,
    merge_series_downloads,
    get_hubcloud_recover_token,
)
from scripts.auto_sync import generate_tv_stream_servers
from scripts.build_shards import build_catalog_shards


def clean_server_label(server: str) -> str:
    if not server:
        return 'Fast Cloud'
    s = re.sub(r'HDHub4u(?:\s*Cloud\s*Mirror)?', 'Fast Cloud Mirror', server, flags=re.I)
    s = re.sub(r'KatDrama(?:\s*VIP)?', 'VIP Direct Cloud', s, flags=re.I)
    s = re.sub(r'VegaMovies(?:\s*Fast\s*Cloud)?', 'V-Cloud Fast', s, flags=re.I)
    s = re.sub(r'KMMOVIES(?:\s*Cloud\s*Fast)?', 'High Speed Cloud', s, flags=re.I)
    s = re.sub(r'Rogmovies', 'Ultra Cloud', s, flags=re.I)
    s = re.sub(r'BollyFlix', 'Direct Cloud', s, flags=re.I)
    return s.strip() or 'Fast Cloud'


def _sanitize_dl_entry(
    d: Dict,
    title: str,
    year: int = None,
    season: int = None,
    episode: int = None,
) -> Dict:
    item = dict(d)
    item['server'] = clean_server_label(item.get('server', 'Fast Cloud'))
    q = item.get('quality', '1080p')
    codec = item.get('codec', '')
    raw_fn = item.get('filename', '')
    item['filename'] = sanitize_filename(
        raw_fn,
        fallback_title=title or 'Movie',
        year=year,
        quality=q,
        codec=codec or 'WEB-DL',
        season=season,
        episode=episode,
    )
    return item


def _iter_download_lists(item: Dict):
    """Yields (owner_dict, key, season_num_or_None, ep_num_or_None) for every downloads list."""
    if isinstance(item.get('downloads'), list):
        yield item, 'downloads', None, None
    for s_idx, s in enumerate(item.get('seasons') or []):
        if not isinstance(s, dict):
            continue
        s_num = s.get('seasonNumber', s_idx + 1)
        if isinstance(s.get('downloads'), list):
            yield s, 'downloads', s_num, None
        for e_idx, ep in enumerate(s.get('episodes') or []):
            if not isinstance(ep, dict):
                continue
            ep_num = ep.get('episodeNumber', e_idx + 1)
            if isinstance(ep.get('downloads'), list):
                yield ep, 'downloads', s_num, ep_num


def repair_catalog(verify_existing: bool = True, enrich_missing: bool = True, unwrap_hubcdn_only: bool = False):
    if not os.path.exists(CONTENT_PATH):
        print(f"Error: {CONTENT_PATH} not found!")
        return

    with open(CONTENT_PATH, 'r', encoding='utf-8') as f:
        data = json.load(f)

    movies = data.get('movies', [])
    print(f"Loaded {len(movies)} titles from catalog.")

    # Pass 1: Fix misclassified feature films + deduplicate
    fixed_misclassified = 0
    for m in movies:
        if not isinstance(m, dict):
            continue
        genre = str(m.get('genre', '')).lower()
        title = str(m.get('title', '')).lower()
        if m.get('type') == 'series' and (
            'feature' in genre or 'movie' in title or 'film' in genre or title.endswith('the movie')
        ):
            fixed_misclassified += 1
            m['type'] = 'movie'
            m['category'] = 'movie'
            m['badge'] = 'HD'
            gathered = list(m.get('downloads') or [])
            for s in (m.get('seasons') or []):
                if isinstance(s, dict):
                    gathered.extend(s.get('downloads') or [])
                    for ep in (s.get('episodes') or []):
                        if isinstance(ep, dict):
                            gathered.extend(ep.get('downloads') or [])
            m['downloads'] = [d for d in gathered if isinstance(d, dict)]
            m.pop('seasons', None)
            imdb = m.get('imdb_id', '')
            tmdb = m.get('tmdb_id', '')
            id_ref = tmdb or imdb or m.get('id', '')
            m['streams'] = [
                {"name": "Server 1 (VIP Ultra HD)", "url": f"https://vidlink.pro/movie/{imdb}?primaryColor=0284c7&autoplay=false" if imdb else f"https://cinesrc.st/embed/movie/{id_ref}"},
                {"name": "Server 2 (High Speed HD)", "url": f"https://cinesrc.st/embed/movie/{id_ref}"},
                {"name": "Server 3 (Backup Server)", "url": f"https://autoembed.co/movie/imdb/{imdb}" if imdb else f"https://autoembed.co/movie/tmdb/{tmdb or id_ref}"},
            ]
            m['streamLink'] = m['streams'][0]['url']

    print(f"Pass 1: Fixed {fixed_misclassified} misclassified feature films.")

    # Deduplicate
    def get_dedup_key(item):
        imdb = (item.get('imdb_id') or '').strip().lower()
        tmdb = str(item.get('tmdb_id') or '').strip()
        title = re.sub(r'[^a-zA-Z0-9]', '', (item.get('title') or '')).lower()
        m_type = item.get('type', 'movie')
        year = str(item.get('year') or '')
        if imdb.startswith('tt'):
            return f"imdb_{imdb}_{m_type}"
        if tmdb and tmdb not in ('None', '0', ''):
            return f"tmdb_{tmdb}_{m_type}"
        return f"title_{title}_{year}_{m_type}"

    grouped = defaultdict(list)
    for item in movies:
        grouped[get_dedup_key(item)].append(item)

    deduped = []
    merged_aliases = {}
    for _, items in grouped.items():
        if len(items) == 1:
            deduped.append(items[0])
            continue
        items.sort(key=lambda x: (
            len(x.get('downloads') or []),
            len(x.get('streams') or []),
            len(x.get('seasons') or []),
            len(x.get('description') or ''),
        ), reverse=True)
        primary = items[0]
        pid = str(primary.get('id', ''))
        seen_u = {(d.get('url') or '') + (d.get('direct_url') or '') for d in (primary.get('downloads') or [])}
        for other in items[1:]:
            oid = str(other.get('id', ''))
            if oid and oid != pid:
                merged_aliases[oid] = primary
            for d in (other.get('downloads') or []):
                u = (d.get('url') or '') + (d.get('direct_url') or '')
                if u and u not in seen_u:
                    primary.setdefault('downloads', []).append(d)
                    seen_u.add(u)
        deduped.append(primary)

    movies = deduped
    data['movies'] = movies
    print(f"Pass 1b: Consolidated catalog to {len(movies)} unique titles.")

    # Pass 2: Collect unique gateway URLs across catalog for fast parallel unwrapping & dead-link detection
    url_results: Dict[str, Dict] = {}
    if verify_existing:
        unique_urls = set()
        for m in movies:
            for owner, key, _, _ in _iter_download_lists(m):
                for d in owner.get(key) or []:
                    if not isinstance(d, dict):
                        continue
                    for fld in ('direct_url', 'url'):
                        u = (d.get(fld) or '').strip()
                        if u and not is_trap_or_dead(u) and (not unwrap_hubcdn_only or 'hubcdn.' in u.lower()):
                            unique_urls.add(u)

        print(f"Pass 2: Probing & unwrapping {len(unique_urls)} unique download URLs...")
        pool_size = 1 if unwrap_hubcdn_only else 8
        with ThreadPoolExecutor(max_workers=pool_size) as ex:
            fut_map = {ex.submit(resolve_gateway_for_catalog, u, 5.5): u for u in unique_urls}
            done_n = 0
            for fut in as_completed(fut_map):
                u = fut_map[fut]
                done_n += 1
                try:
                    url_results[u] = fut.result()
                except Exception:
                    url_results[u] = {'alive': False}
                step_print = 25 if unwrap_hubcdn_only else 200
                if done_n % step_print == 0 or done_n == len(unique_urls):
                    alive_cnt = sum(1 for v in url_results.values() if v.get('alive'))
                    perm_cnt = sum(1 for v in url_results.values() if v.get('permanent_direct'))
                    print(f"  Verified {done_n}/{len(unique_urls)} | Alive: {alive_cnt} | Permanent R2: {perm_cnt}")

    # Pass 3: Apply URL cleanups, unwrap permanent R2 links, strip wrong-movie/dead links, sanitize filenames
    purged_count = 0
    unwrapped_count = 0
    for m in movies:
        title = m.get('title', 'Movie')
        year = m.get('year')
        is_series = m.get('type') == 'series'

        for owner, key, s_num, ep_num in _iter_download_lists(m):
            cleaned = []
            seen_q_u = set()
            for d in owner.get(key) or []:
                if not isinstance(d, dict):
                    continue
                raw_u = (d.get('direct_url') or d.get('url') or '').strip()
                if is_trap_or_dead(raw_u):
                    purged_count += 1
                    continue

                # Check wrong-title filename contamination if explicit scene filename exists
                raw_fn = d.get('filename', '')
                if raw_fn and title and len(raw_fn) > 8:
                    # Only enforce when raw_fn contains a distinct movie year or words
                    if re.search(r'\.(?:mkv|mp4|avi|zip)$', raw_fn, re.I) and not raw_fn.lower().startswith(re.sub(r'[^a-z0-9]+', '.', title.lower()).strip('.')[:4]):
                        if not is_strict_title_match(title, raw_fn, expected_year=year if not is_series else None, expect_series=is_series):
                            purged_count += 1
                            continue

                new_d = dict(d)
                if verify_existing and raw_u in url_results:
                    res = url_results[raw_u]
                    if not res.get('alive'):
                        # If primary direct_url died, see if multi_url still works
                        alt_u = (d.get('multi_url') or '').strip()
                        alt_res = url_results.get(alt_u)
                        if alt_res and alt_res.get('alive'):
                            new_d['url'] = alt_res['url']
                            new_d['direct_url'] = alt_res['direct_url']
                            if alt_res.get('permanent_direct'):
                                new_d['server'] = 'R2 Direct CDN'
                                unwrapped_count += 1
                        else:
                            purged_count += 1
                            continue
                    else:
                        new_d['url'] = res['url']
                        new_d['direct_url'] = res['direct_url']
                        if res.get('permanent_direct') and res['direct_url'] != raw_u:
                            new_d['server'] = 'R2 Direct CDN'
                            unwrapped_count += 1

                final_u = new_d.get('direct_url') or new_d.get('url') or ''
                dedup_tag = f"{new_d.get('quality','')}|{final_u}"
                if not final_u or dedup_tag in seen_q_u:
                    continue
                seen_q_u.add(dedup_tag)
                cleaned.append(_sanitize_dl_entry(new_d, title, year=year, season=s_num, episode=ep_num))
            owner[key] = cleaned

    print(f"Pass 3: Purged {purged_count} dead/trap/mismatched links | Unwrapped {unwrapped_count} direct R2/CDN links.")

    # Pass 4: Enrich movies lacking working downloads AND series lacking per-episode downloads
    if enrich_missing:
        need_movies = []
        need_series = []
        for idx, m in enumerate(movies):
            if m.get('type') == 'series':
                seasons = m.get('seasons') or []
                has_ep = any(ep.get('downloads') for s in seasons for ep in (s.get('episodes') or []))
                if not has_ep:
                    need_series.append(idx)
            else:
                if not (m.get('downloads') or []):
                    need_movies.append(idx)

        print(f"Pass 4: Enriching {len(need_movies)} movies + {len(need_series)} series with verified direct/episode links...")
        get_hubcloud_recover_token()

        def _enrich_one(idx: int) -> Tuple[int, Any]:
            m = movies[idx]
            t = m.get('title', '')
            y = m.get('year')
            imdb_id = m.get('imdb_id', '') or ''
            if m.get('type') == 'series':
                seasons = m.get('seasons') or [{'seasonNumber': 1}]
                s_nums = [s.get('seasonNumber', i + 1) for i, s in enumerate(seasons)]
                return idx, ('series', fetch_series_downloads_verified(t, imdb_id=imdb_id, seasons_needed=s_nums))
            return idx, ('movie', fetch_movie_downloads_verified(t, year=y, imdb_id=imdb_id))

        targets = need_movies + need_series
        enriched_m, enriched_s = 0, 0
        with ThreadPoolExecutor(max_workers=8) as ex:
            futs = {ex.submit(_enrich_one, idx): idx for idx in targets}
            done_e = 0
            for fut in as_completed(futs):
                done_e += 1
                try:
                    idx, (kind, res) = fut.result()
                    m = movies[idx]
                    if kind == 'movie' and res:
                        m['downloads'] = res
                        enriched_m += 1
                    elif kind == 'series' and res:
                        if merge_series_downloads(m, res, generate_tv_stream_servers):
                            enriched_s += 1
                except Exception:
                    pass
                if done_e % 25 == 0 or done_e == len(targets):
                    print(f"  Enriched {done_e}/{len(targets)} (Movies: +{enriched_m}, Series: +{enriched_s})")

    # Update settings totals & save
    total_m = sum(1 for x in movies if x.get('type') != 'series')
    total_s = sum(1 for x in movies if x.get('type') == 'series')
    if 'settings' in data:
        data['settings']['totalMovies'] = total_m
        data['settings']['totalSeries'] = total_s
        data['settings']['totalTitles'] = len(movies)

    with open(CONTENT_PATH, 'w', encoding='utf-8') as f:
        json.dump(data, f, indent=2, ensure_ascii=False)
    print(f"✅ Saved content.json ({total_m} movies, {total_s} series)")

    # Clean orphaned shards and rebuild index + shards
    keep_ids = {str(m.get('id', '')) for m in movies} | set(merged_aliases.keys())
    for sp in glob.glob(os.path.join(ITEMS_DIR, '*.json')):
        bname = os.path.splitext(os.path.basename(sp))[0]
        if bname not in keep_ids:
            try:
                os.remove(sp)
            except Exception:
                pass

    build_catalog_shards(data, DATA_DIR)

    for alias_id, primary_item in merged_aliases.items():
        try:
            with open(os.path.join(ITEMS_DIR, f"{alias_id}.json"), 'w', encoding='utf-8') as af:
                json.dump(primary_item, af, ensure_ascii=False, separators=(',', ':'))
        except Exception:
            pass
    print(f"✅ Rebuilt catalog index, {len(movies)} item shards, and {len(merged_aliases)} compatibility alias shards.")


if __name__ == '__main__':
    unwrap_only = '--unwrap-hubcdn' in sys.argv
    repair_catalog(verify_existing=True, enrich_missing=not unwrap_only, unwrap_hubcdn_only=unwrap_only)
