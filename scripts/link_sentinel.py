#!/usr/bin/env python3
"""
PHANTOM MOVIES - 24x7 LINK SENTINEL & SELF-HEALING ENGINE

Continuously audits and repairs the catalog and infrastructure:
  1. Deduplicates catalog entries cleanly via catalog_core.
  2. Backfills missing numeric TMDB IDs (zero-key Wikidata SPARQL + Cinemeta)
     for BOTH TV series (P4983) and movies (P4947).
  3. Detects and repairs dead/retired/blacklisted streams using data/mirrors.json
     and single-source stream builders.
  4. Purges dead/trap download gateways and spot-checks live R2/CDN download links.
  5. Probes live infrastructure: Cloudflare Worker (/api/d1?health=1 + canary JSON),
     gatewayWorker (/health fail-safe check), and canonical streaming embed servers.
  6. Rotates download harvesting via 72h `lastHarvestAttemptAt` cooldown so it
     never gets stuck hammering the same unresolvable titles every 3 hours.
  7. Rebuilds sharded data/index.json & data/items/*.json ONLY when catalog changes
     (with automatic orphan shard pruning) and writes data/health_report.json.
"""

import argparse
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timedelta, timezone
import json
import os
import random
import ssl
import sys
import time
from typing import Any, Dict, List, Optional, Tuple
import urllib.error
import urllib.parse
import urllib.request

if hasattr(sys.stdout, 'reconfigure'):
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')
if hasattr(sys.stderr, 'reconfigure'):
    sys.stderr.reconfigure(encoding='utf-8', errors='replace')

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
SITE_DIR = os.path.abspath(os.path.join(SCRIPT_DIR, '..'))
DATA_DIR = os.path.join(SITE_DIR, 'data')
CONTENT_FILE = os.path.join(DATA_DIR, 'content.json')
MIRRORS_FILE = os.path.join(DATA_DIR, 'mirrors.json')
HEALTH_REPORT_FILE = os.path.join(DATA_DIR, 'health_report.json')

if SITE_DIR not in sys.path:
    sys.path.insert(0, SITE_DIR)

from scripts.build_shards import build_catalog_shards
from scripts.catalog_core import (
    DEAD_DOMAINS_BLACKLIST,
    build_movie_streams,
    build_tv_streams,
    deduplicate_catalog_items,
    is_stream_url_broken,
    load_mirrors_config,
    resolve_tmdb_ids_batch,
)

try:
    from scrapers.direct_resolver import (
        fetch_movie_downloads_verified,
        fetch_series_downloads_verified,
        is_trap_or_dead,
        merge_series_downloads,
        resolve_gateway_for_catalog,
    )
except ImportError:
    fetch_movie_downloads_verified = None
    fetch_series_downloads_verified = None
    merge_series_downloads = None
    is_trap_or_dead = None
    resolve_gateway_for_catalog = None

try:
    from scrapers.filename_sanitizer import sanitize_filename
except ImportError:
    sanitize_filename = None

SSL_CTX = ssl.create_default_context()
SSL_CTX.check_hostname = False
SSL_CTX.verify_mode = ssl.CERT_NONE

HEADERS = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
    'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
}

COOLDOWN_HOURS = 72
WORKER_HEALTH_URL = 'https://phantommovies.online/api/d1?health=1'
DEFAULT_WORKER_CANARY_URL = 'https://pub-49bc80d5bfe4414dade93b4212e38c77.r2.dev/b507a4e8f4aaecb9cc19a4a985e72915'


def _parse_iso(ts: str) -> float:
    if not ts:
        return 0.0
    try:
        return datetime.fromisoformat(str(ts).replace('Z', '+00:00')).timestamp()
    except Exception:
        return 0.0


def is_url_definitely_dead(url: str, timeout: float = 5.0) -> Tuple[bool, str]:
    """
    Probes a URL carefully so anti-bot 403/429 hosts are NOT falsely purged,
    while true 404/410/NXDOMAIN/HTML-error direct CDNs are flagged.
    """
    if not url or not isinstance(url, str):
        return True, 'empty'

    clean_url = url.strip()
    if not clean_url.startswith(('http://', 'https://')):
        return True, 'invalid_scheme'

    lower = clean_url.lower()
    if any(dead in lower for dead in DEAD_DOMAINS_BLACKLIST) or (is_trap_or_dead and is_trap_or_dead(clean_url)):
        return True, 'blacklisted'

    for method in ('HEAD', 'GET'):
        try:
            headers = dict(HEADERS)
            if method == 'GET':
                headers['Range'] = 'bytes=0-63'
            req = urllib.request.Request(clean_url, headers=headers, method=method)
            with urllib.request.urlopen(req, timeout=timeout, context=SSL_CTX) as resp:
                ctype = (resp.headers.get('Content-Type') or '').lower()
                if '.r2.dev/' in lower and 'text/html' in ctype:
                    return True, 'r2_html_error'
                return False, f'HTTP {resp.status}'
        except urllib.error.HTTPError as e:
            if e.code in (405, 501) and method == 'HEAD':
                continue
            if e.code in (401, 403, 429):
                return False, f'HTTP {e.code} (protected)'
            if e.code in (404, 410):
                return True, f'HTTP {e.code}'
            return False, f'HTTP {e.code}'
        except (urllib.error.URLError, TimeoutError, OSError) as e:
            if method == 'HEAD':
                continue
            return False, f'network_transient ({e})'
        except Exception as e:
            return False, f'probe_error ({e})'
    return False, 'unknown'


def probe_infrastructure(mirrors_cfg: Dict[str, Any], canary_media_url: str = '') -> Dict[str, Any]:
    """Probes Cloudflare /api/d1 worker, optional gatewayWorker /health, and primary streaming embeds."""
    infra: Dict[str, Any] = {
        'cloudflare_worker': {'ok': False, 'status': 'not_checked'},
        'gateway_worker': {'ok': False, 'status': 'disabled'},
        'streaming_providers': {},
    }

    # 1. Cloudflare Worker /api/d1 health + R2 binary canary
    try:
        req = urllib.request.Request(WORKER_HEALTH_URL, headers=HEADERS)
        with urllib.request.urlopen(req, timeout=8, context=SSL_CTX) as resp:
            body = json.loads(resp.read().decode('utf-8'))
            ok = bool(body.get('ok') and body.get('service') == 'phantom-dl-worker')
            infra['cloudflare_worker'] = {'ok': ok, 'status': 'online' if ok else 'bad_payload'}
    except Exception as e:
        infra['cloudflare_worker'] = {'ok': False, 'status': str(e)}

    canary_target = canary_media_url or DEFAULT_WORKER_CANARY_URL
    canary_json_url = (
        'https://phantommovies.online/api/d1?url='
        + urllib.parse.quote(canary_target, safe='')
        + '&name=Canary.Check.mkv&mode=json'
    )
    try:
        req = urllib.request.Request(canary_json_url, headers=HEADERS)
        with urllib.request.urlopen(req, timeout=12, context=SSL_CTX) as resp:
            canary = json.loads(resp.read().decode('utf-8'))
            infra['cloudflare_worker']['canary_ok'] = bool(canary.get('ok') and canary.get('verifiedBinary'))
            infra['cloudflare_worker']['canary_host'] = urllib.parse.urlparse(canary.get('resolvedUrl', '')).hostname or ''
    except Exception as e:
        infra['cloudflare_worker']['canary_ok'] = False
        infra['cloudflare_worker']['canary_error'] = str(e)

    # 2. Optional non-Cloudflare gatewayWorker /health
    gw = mirrors_cfg.get('gatewayWorker') or {}
    gw_health = str(gw.get('healthUrl') or '').strip()
    if not gw_health:
        infra['gateway_worker'] = {'ok': False, 'status': 'not_configured'}
    else:
        try:
            req = urllib.request.Request(gw_health, headers=HEADERS)
            with urllib.request.urlopen(req, timeout=6, context=SSL_CTX) as resp:
                raw = resp.read().decode('utf-8', errors='ignore')
                data = json.loads(raw)
                ok = bool(data.get('ok'))
                infra['gateway_worker'] = {'ok': ok, 'status': 'online' if ok else 'unhealthy'}
        except urllib.error.HTTPError as e:
            body = e.read().decode('utf-8', errors='ignore') if hasattr(e, 'read') else ''
            status = 'suspended' if 'suspended' in body.lower() else f'HTTP {e.code}'
            infra['gateway_worker'] = {'ok': False, 'status': status}
        except Exception as e:
            msg = str(e)
            infra['gateway_worker'] = {
                'ok': False,
                'status': 'suspended_or_non_json' if 'Expecting value' in msg else msg,
            }

    # 3. Canonical streaming provider probes (inception / panchayat)
    canonical_probes = {
        'vidlink_movie': 'https://vidlink.pro/movie/tt1375666?primaryColor=0284c7&autoplay=false',
        'cinesrc_movie': 'https://cinesrc.st/embed/movie/27205',
        'vidsrc_tv': 'https://vidsrc.sh/embed/tv?tmdb=101352&season=1&episode=1',
        'autoembed_movie': 'https://autoembed.co/movie/imdb/tt1375666',
        '2embed_movie': 'https://www.2embed.cc/embed/tt1375666',
    }
    with ThreadPoolExecutor(max_workers=5) as ex:
        futs = {ex.submit(is_url_definitely_dead, u, 7.0): name for name, u in canonical_probes.items()}
        for fut in as_completed(futs):
            name = futs[fut]
            try:
                dead, reason = fut.result()
                infra['streaming_providers'][name] = {'ok': not dead, 'status': reason}
            except Exception as e:
                infra['streaming_providers'][name] = {'ok': False, 'status': str(e)}

    return infra


class LinkSentinel:
    def __init__(self, content_path: str = CONTENT_FILE):
        self.content_path = content_path
        self.stats: Dict[str, Any] = {
            'total_titles': 0,
            'duplicates_merged': 0,
            'tmdb_backfilled_series': 0,
            'tmdb_backfilled_movies': 0,
            'streams_checked': 0,
            'streams_healed': 0,
            'downloads_checked': 0,
            'downloads_purged': 0,
            'downloads_spot_checked': 0,
            'downloads_spot_failed': 0,
            'downloads_harvested': 0,
            'titles_repaired': 0,
            'errors': [],
        }

    def load_content(self) -> Dict[str, Any]:
        with open(self.content_path, 'r', encoding='utf-8') as f:
            return json.load(f)

    def save_content(self, data: Dict[str, Any]):
        with open(self.content_path, 'w', encoding='utf-8') as f:
            json.dump(data, f, indent=2, ensure_ascii=False)

    def _spot_check_direct_r2_links(self, movies: List[Dict[str, Any]], sample_size: int = 20) -> int:
        """Concurrently verifies a random sample of .r2.dev URLs to catch deleted buckets early."""
        candidates: List[Tuple[Dict[str, Any], Dict[str, Any], str]] = []
        for item in movies:
            for d in (item.get('downloads') or []):
                u = (d.get('direct_url') or d.get('url') or '').strip()
                if '.r2.dev/' in u.lower():
                    candidates.append((item, d, u))
            for s in (item.get('seasons') or []):
                for d in (s.get('downloads') or []):
                    u = (d.get('direct_url') or d.get('url') or '').strip()
                    if '.r2.dev/' in u.lower():
                        candidates.append((item, d, u))

        if not candidates:
            return 0
        sample = random.sample(candidates, min(sample_size, len(candidates)))
        self.stats['downloads_spot_checked'] = len(sample)
        dead_items = 0

        with ThreadPoolExecutor(max_workers=8) as ex:
            futs = {ex.submit(is_url_definitely_dead, url, 5.0): (item, dl, url) for item, dl, url in sample}
            for fut in as_completed(futs):
                item, dl, url = futs[fut]
                dead, reason = fut.result()
                if dead:
                    self.stats['downloads_spot_failed'] += 1
                    print(f"  [Spot Check Dead] '{item.get('title')}': {url} ({reason})")
                    if dl in (item.get('downloads') or []):
                        item['downloads'].remove(dl)
                        self.stats['downloads_purged'] += 1
                        dead_items += 1
                    else:
                        for s in (item.get('seasons') or []):
                            if dl in (s.get('downloads') or []):
                                s['downloads'].remove(dl)
                                self.stats['downloads_purged'] += 1
                                dead_items += 1
        return dead_items

    def _spot_unwrap_and_clean_gateways(self, movies: List[Dict[str, Any]], sample_size: int = 25) -> int:
        """Samples hubcdn/hubdrive/magiclinks gateways: unwraps live ones to R2/HubCloud and purges dead ones."""
        if not resolve_gateway_for_catalog:
            return 0
        candidates: List[Tuple[Dict[str, Any], List[Dict[str, Any]], Dict[str, Any], str]] = []

        def _collect(item_obj, dl_list):
            if not isinstance(dl_list, list):
                return
            for d in dl_list:
                u = (d.get('direct_url') or d.get('url') or '').strip()
                ul = u.lower()
                if any(h in ul for h in ('hubcdn.', 'hubdrive.', 'magiclinks.')):
                    candidates.append((item_obj, dl_list, d, u))

        for item in movies:
            _collect(item, item.get('downloads'))
            for s in (item.get('seasons') or []):
                _collect(item, s.get('downloads'))
                for ep in (s.get('episodes') or []):
                    _collect(item, ep.get('downloads'))

        if not candidates:
            return 0

        sample = random.sample(candidates, min(sample_size, len(candidates)))
        changed = 0
        for item, owner_list, dl, url in sample:
            try:
                info = resolve_gateway_for_catalog(url, timeout=6.0)
                if not info.get('alive'):
                    if dl in owner_list:
                        owner_list.remove(dl)
                        self.stats['downloads_purged'] += 1
                        item['updatedAt'] = datetime.now(timezone.utc).isoformat()
                        changed += 1
                        print(f"  [Gateway Purged Dead] '{item.get('title')}': {url}")
                elif info.get('direct_url') and info['direct_url'] != url:
                    dl['direct_url'] = info['direct_url']
                    dl['url'] = info['url']
                    if '.r2.dev/' in info['direct_url'].lower():
                        dl['server'] = 'R2 Direct CDN'
                    item['updatedAt'] = datetime.now(timezone.utc).isoformat()
                    changed += 1
            except Exception:
                pass
        return changed

    def run_health_cycle(
        self,
        max_harvest_downloads: int = 10,
        verify_live: bool = True,
        spot_check_sample: int = 20,
    ) -> Dict[str, Any]:
        start_time = time.time()
        print(f"\n[{datetime.now(timezone.utc).strftime('%Y-%m-%d %H:%M:%S UTC')}] 🛡️ PHANTOM SENTINEL: Starting catalog & live link audit...")

        if not os.path.exists(self.content_path):
            raise FileNotFoundError(f'Content file not found at: {self.content_path}')

        data = self.load_content()
        mirrors_cfg = load_mirrors_config()
        movies = data.get('movies', [])
        catalog_modified = False

        # 0. Deduplicate automatically if any duplicate snuck in
        deduped_movies, merged_count = deduplicate_catalog_items(movies)
        if merged_count > 0:
            movies = deduped_movies
            data['movies'] = movies
            self.stats['duplicates_merged'] = merged_count
            catalog_modified = True
            print(f'🧬 Auto-merged {merged_count} duplicate catalog entry(s).')

        self.stats['total_titles'] = len(movies)
        print(f'📊 Auditing {len(movies)} unique catalog titles...')

        # 1. Zero-key TMDB ID backfill for BOTH TV series and movies
        missing_tmdb_series = [
            str(m.get('imdb_id') or '').strip()
            for m in movies
            if m.get('type') == 'series' and not str(m.get('tmdb_id') or '').strip().isdigit()
        ]
        series_tmdb_map = resolve_tmdb_ids_batch(missing_tmdb_series, is_series=True) if missing_tmdb_series else {}
        if series_tmdb_map:
            print(f'🧭 Backfilled TMDB IDs for {len(series_tmdb_map)}/{len(set(missing_tmdb_series))} IMDb-only TV series')

        missing_tmdb_movies = [
            str(m.get('imdb_id') or '').strip()
            for m in movies
            if m.get('type') != 'series' and not str(m.get('tmdb_id') or '').strip().isdigit()
        ]
        movie_tmdb_map = resolve_tmdb_ids_batch(missing_tmdb_movies[:40], is_series=False) if missing_tmdb_movies else {}
        if movie_tmdb_map:
            print(f'🧭 Backfilled TMDB IDs for {len(movie_tmdb_map)} IMDb-only movies')

        titles_with_issues = 0
        for item in movies:
            item_modified = False
            title = item.get('title') or f"Title_{item.get('id')}"
            is_series = item.get('type') == 'series'
            imdb_id = str(item.get('imdb_id') or '').strip()
            tmdb_id = str(item.get('tmdb_id') or '').strip()
            newly_backfilled_tmdb = False

            if is_series and not tmdb_id.isdigit() and imdb_id in series_tmdb_map:
                tmdb_id = series_tmdb_map[imdb_id]
                item['tmdb_id'] = tmdb_id
                newly_backfilled_tmdb = True
                self.stats['tmdb_backfilled_series'] += 1
                item_modified = True
                catalog_modified = True
            elif (not is_series) and not tmdb_id.isdigit() and imdb_id in movie_tmdb_map:
                tmdb_id = movie_tmdb_map[imdb_id]
                item['tmdb_id'] = tmdb_id
                newly_backfilled_tmdb = True
                self.stats['tmdb_backfilled_movies'] += 1
                item_modified = True
                catalog_modified = True

            # Streams audit
            if not is_series:
                stream_link = item.get('streamLink') or ''
                streams = item.get('streams') or []
                self.stats['streams_checked'] += 1
                has_ref = bool(imdb_id or tmdb_id)
                needs_repair = (
                    (has_ref and (not stream_link or not streams))
                    or is_stream_url_broken(stream_link)
                    or any(is_stream_url_broken(s.get('url', '')) for s in streams)
                    or newly_backfilled_tmdb
                )
                if needs_repair and has_ref:
                    existing_pd = next(
                        (s.get('url', '') for s in streams if 'playdrive.vip/e/' in s.get('url', '') and not is_stream_url_broken(s.get('url', ''))),
                        '',
                    )
                    if not existing_pd and 'playdrive.vip/e/' in stream_link and not is_stream_url_broken(stream_link):
                        existing_pd = stream_link
                    new_primary, new_streams = build_movie_streams(imdb_id, tmdb_id, playdrive_url=existing_pd, mirrors_cfg=mirrors_cfg)
                    if new_streams:
                        item['streamLink'] = new_primary
                        item['streams'] = new_streams
                        item_modified = True
                        catalog_modified = True
                        self.stats['streams_healed'] += 1
                        titles_with_issues += 1
                        print(f"  [Stream Healed] Movie '{title}' -> {len(new_streams)} servers")
            else:
                self.stats['streams_checked'] += 1
                has_ref = bool(imdb_id or tmdb_id)
                top_streams = item.get('streams') or []
                top_broken = (
                    newly_backfilled_tmdb
                    or (has_ref and (not item.get('streamLink') or not top_streams))
                    or is_stream_url_broken(item.get('streamLink', ''))
                    or any(is_stream_url_broken(st.get('url', '')) for st in top_streams)
                )
                if top_broken and has_ref:
                    s1_streams = build_tv_streams(imdb_id, tmdb_id, season=1, episode=1, mirrors_cfg=mirrors_cfg)
                    if s1_streams:
                        item['streamLink'] = s1_streams[0]['url']
                        item['streams'] = s1_streams
                        item_modified = True
                        catalog_modified = True
                        self.stats['streams_healed'] += 1

                for s_idx, season in enumerate(item.get('seasons') or []):
                    s_num = season.get('seasonNumber', s_idx + 1)
                    s_streams = season.get('streams') or []
                    if has_ref and (
                        newly_backfilled_tmdb
                        or not s_streams
                        or any(is_stream_url_broken(st.get('url', '')) for st in s_streams)
                    ):
                        new_s = build_tv_streams(imdb_id, tmdb_id, season=s_num, episode=1, mirrors_cfg=mirrors_cfg)
                        if new_s:
                            season['streams'] = new_s
                            item_modified = True
                            catalog_modified = True
                            self.stats['streams_healed'] += 1

                    for ep in (season.get('episodes') or []):
                        e_num = ep.get('episodeNumber', 1)
                        ep_streams = ep.get('streams') or []
                        if has_ref and (
                            newly_backfilled_tmdb
                            or not ep_streams
                            or any(is_stream_url_broken(st.get('url', '')) for st in ep_streams)
                        ):
                            new_ep = build_tv_streams(imdb_id, tmdb_id, season=s_num, episode=e_num, mirrors_cfg=mirrors_cfg)
                            if new_ep:
                                ep['streams'] = new_ep
                                ep['streamLink'] = new_ep[0]['url']
                                item_modified = True
                                catalog_modified = True
                                self.stats['streams_healed'] += 1

            # Download links trap purge + filename cleanup
            def _clean_dl_list(dl_list: List[Dict[str, Any]], season_num=None, ep_num=None) -> Tuple[List[Dict[str, Any]], int, bool]:
                kept: List[Dict[str, Any]] = []
                purged = 0
                fn_changed = False
                self.stats['downloads_checked'] += len(dl_list)
                for d in dl_list:
                    u = (d.get('direct_url') or d.get('url') or '').strip()
                    dead_hit = (not u) or any(dead in u.lower() for dead in DEAD_DOMAINS_BLACKLIST) or ('download.html' in u.lower())
                    if dead_hit or (is_trap_or_dead and is_trap_or_dead(u)):
                        purged += 1
                        continue
                    if sanitize_filename and d.get('filename'):
                        clean_fn = sanitize_filename(
                            d['filename'],
                            fallback_title=title,
                            year=item.get('year'),
                            quality=d.get('quality'),
                            season=season_num,
                            episode=ep_num,
                        )
                        if clean_fn != d['filename']:
                            d['filename'] = clean_fn
                            fn_changed = True
                    kept.append(d)
                return kept, purged, fn_changed

            if item.get('downloads'):
                clean_dls, p_cnt, fn_chg = _clean_dl_list(item['downloads'])
                if p_cnt or fn_chg:
                    item['downloads'] = clean_dls
                    self.stats['downloads_purged'] += p_cnt
                    item_modified = True
                    catalog_modified = True

            if is_series:
                for s_idx, season in enumerate(item.get('seasons') or []):
                    s_num = season.get('seasonNumber', s_idx + 1)
                    if season.get('downloads'):
                        c_s, sp_cnt, s_fn = _clean_dl_list(season['downloads'], season_num=s_num)
                        if sp_cnt or s_fn:
                            season['downloads'] = c_s
                            self.stats['downloads_purged'] += sp_cnt
                            item_modified = True
                            catalog_modified = True
                    for ep in (season.get('episodes') or []):
                        e_num = ep.get('episodeNumber')
                        if ep.get('downloads'):
                            c_ep, ep_cnt, ep_fn = _clean_dl_list(ep['downloads'], season_num=s_num, ep_num=e_num)
                            if ep_cnt or ep_fn:
                                ep['downloads'] = c_ep
                                self.stats['downloads_purged'] += ep_cnt
                                item_modified = True
                                catalog_modified = True

            if item_modified:
                item['updatedAt'] = datetime.now(timezone.utc).isoformat()
                self.stats['titles_repaired'] += 1

        # 2. Rotating download harvest (outside 72h cooldown)
        if max_harvest_downloads > 0 and (fetch_movie_downloads_verified or fetch_series_downloads_verified):
            cutoff_ts = (datetime.now(timezone.utc) - timedelta(hours=COOLDOWN_HOURS)).timestamp()
            candidates: List[Tuple[float, Dict[str, Any]]] = []
            for item in movies:
                last_try = _parse_iso(item.get('lastHarvestAttemptAt', ''))
                if last_try > cutoff_ts:
                    continue
                if item.get('type') != 'series' and not item.get('downloads'):
                    candidates.append((last_try, item))
                elif item.get('type') == 'series':
                    seasons = item.get('seasons') or []
                    has_any = bool(item.get('downloads')) or any(
                        s.get('downloads') or any(ep.get('downloads') for ep in (s.get('episodes') or []))
                        for s in seasons
                    )
                    if not has_any:
                        candidates.append((last_try, item))
            candidates.sort(key=lambda x: x[0])

            for _, item in candidates[:max_harvest_downloads]:
                title = item.get('title', '')
                imdb_id = item.get('imdb_id', '') or ''
                now_iso = datetime.now(timezone.utc).isoformat()
                item['lastHarvestAttemptAt'] = now_iso
                catalog_modified = True
                try:
                    if item.get('type') != 'series' and fetch_movie_downloads_verified:
                        fresh = fetch_movie_downloads_verified(title, year=item.get('year'), imdb_id=imdb_id)
                        if fresh:
                            item['downloads'] = fresh
                            item['updatedAt'] = now_iso
                            self.stats['downloads_harvested'] += 1
                            self.stats['titles_repaired'] += 1
                            print(f"  [Downloads Harvested] Movie '{title}': +{len(fresh)} links")
                    elif item.get('type') == 'series' and fetch_series_downloads_verified:
                        seasons = item.get('seasons') or [{'seasonNumber': 1}]
                        s_nums = [s.get('seasonNumber', idx + 1) for idx, s in enumerate(seasons)]
                        s_map = fetch_series_downloads_verified(title, imdb_id=imdb_id, seasons_needed=s_nums)
                        if s_map and merge_series_downloads and merge_series_downloads(item, s_map, build_tv_streams):
                            item['updatedAt'] = now_iso
                            self.stats['downloads_harvested'] += 1
                            self.stats['titles_repaired'] += 1
                            print(f"  [Series Downloads Harvested] '{title}'")
                except Exception as e:
                    self.stats['errors'].append(f'Harvest error ({title}): {e}')

        # 3. Live spot check of direct R2 links, gateway unwrapping & infrastructure health probes
        infra = {}
        if verify_live:
            if spot_check_sample > 0 and self._spot_check_direct_r2_links(movies, sample_size=spot_check_sample) > 0:
                catalog_modified = True
            if spot_check_sample > 0 and self._spot_unwrap_and_clean_gateways(movies, sample_size=min(25, spot_check_sample)) > 0:
                catalog_modified = True
            canary_r2 = next(
                (
                    (d.get('direct_url') or d.get('url') or '').strip()
                    for m in movies
                    for d in (m.get('downloads') or [])
                    if '.r2.dev/' in (d.get('direct_url') or d.get('url') or '').lower()
                ),
                '',
            )
            infra = probe_infrastructure(mirrors_cfg, canary_media_url=canary_r2)
            print(
                f"🌐 Live Infra -> CF Worker: {infra['cloudflare_worker'].get('status')} "
                f"(canary={infra['cloudflare_worker'].get('canary_ok')}) | "
                f"Gateway: {infra['gateway_worker'].get('status')} | "
                f"Embeds OK: {sum(1 for v in infra['streaming_providers'].values() if v.get('ok'))}/{len(infra['streaming_providers'])}"
            )

        elapsed = round(time.time() - start_time, 2)
        total = max(1, self.stats['total_titles'])
        clean_titles = max(0, total - titles_with_issues - self.stats['downloads_spot_failed'])
        health_score = round((clean_titles / total) * 100, 1)

        if catalog_modified:
            data.setdefault('settings', {})
            data['settings']['totalMovies'] = sum(1 for m in movies if m.get('type') != 'series')
            data['settings']['totalSeries'] = sum(1 for m in movies if m.get('type') == 'series')
            data['settings']['totalTitles'] = len(movies)
            data['settings']['lastHealthAudit'] = datetime.now(timezone.utc).isoformat()
            data['settings']['catalogHealthScore'] = f'{health_score}%'
            data['settings']['lastUpdated'] = datetime.now(timezone.utc).isoformat()
            print(f'💾 Saving repaired catalog to {self.content_path}...')
            self.save_content(data)
            print('⚡ Rebuilding catalog index and item shards...')
            build_catalog_shards(data, DATA_DIR)
        else:
            print('✨ Catalog links 100% clean; skipped redundant content/shard rewrite.')

        report = {
            'timestamp': datetime.now(timezone.utc).isoformat(),
            'elapsed_seconds': elapsed,
            'catalog_modified': catalog_modified,
            'total_titles': self.stats['total_titles'],
            'duplicates_merged': self.stats['duplicates_merged'],
            'tmdb_backfilled_series': self.stats['tmdb_backfilled_series'],
            'tmdb_backfilled_movies': self.stats['tmdb_backfilled_movies'],
            'streams_checked': self.stats['streams_checked'],
            'streams_healed': self.stats['streams_healed'],
            'downloads_checked': self.stats['downloads_checked'],
            'downloads_purged': self.stats['downloads_purged'],
            'downloads_spot_checked': self.stats['downloads_spot_checked'],
            'downloads_spot_failed': self.stats['downloads_spot_failed'],
            'downloads_harvested': self.stats['downloads_harvested'],
            'titles_repaired': self.stats['titles_repaired'],
            'catalog_health_score': f'{health_score}%',
            'status': 'HEALTHY' if self.stats['streams_healed'] == 0 and self.stats['downloads_spot_failed'] == 0 else 'REPAIRED',
            'infrastructure': infra,
        }

        try:
            with open(HEALTH_REPORT_FILE, 'w', encoding='utf-8') as f:
                json.dump(report, f, indent=2, ensure_ascii=False)
            print(f'📄 Health report written to {HEALTH_REPORT_FILE}')
        except Exception as rep_err:
            print(f'⚠️ Error writing health report: {rep_err}')

        print('\n═══════════════════════════════════════════════════════════════════════════════')
        print(f'🏁 SENTINEL AUDIT SUMMARY ({elapsed}s)')
        print(f"  • Total Titles Audited:     {self.stats['total_titles']} (Merged Dups: {self.stats['duplicates_merged']})")
        print(f"  • Streams Checked/Healed:   {self.stats['streams_checked']} / {self.stats['streams_healed']}")
        print(f"  • Downloads Purged/Harvest: {self.stats['downloads_purged']} / {self.stats['downloads_harvested']}")
        print(f"  • R2 Spot Check (OK/Fail):  {self.stats['downloads_spot_checked']} / {self.stats['downloads_spot_failed']}")
        print(f'  • Catalog Health Score:     {health_score}%')
        print('═══════════════════════════════════════════════════════════════════════════════\n')

        return report


def run_daemon(interval_seconds: int = 3600, max_harvest: int = 15):
    sentinel = LinkSentinel()
    cycle = 1
    while True:
        try:
            print(f'\n[Cycle #{cycle}] Starting scheduled link health audit...')
            sentinel.run_health_cycle(max_harvest_downloads=max_harvest)
            cycle += 1
        except KeyboardInterrupt:
            print('\n🛑 Phantom Sentinel daemon stopped by user.')
            break
        except Exception as e:
            print(f'⚠️ Unhandled error in Sentinel daemon cycle: {e}')
        try:
            time.sleep(interval_seconds)
        except KeyboardInterrupt:
            break


def main():
    parser = argparse.ArgumentParser(description='Phantom Movies 24x7 Link Sentinel & Self-Healing Engine')
    parser.add_argument('--daemon', action='store_true', help='Run 24x7 in infinite daemon mode')
    parser.add_argument('--interval', type=int, default=3600, help='Interval between audit cycles in seconds')
    parser.add_argument('--harvest-limit', type=int, default=10, help='Maximum number of titles to harvest per cycle')
    parser.add_argument('--no-live-probe', action='store_true', help='Skip live HTTP infrastructure probes')
    parser.add_argument('--spot-sample', type=int, default=20, help='Random R2 direct links to spot-check')
    parser.add_argument('--fail-on-critical', action='store_true', help='Exit non-zero if CF /api/d1 worker fails health')
    args = parser.parse_args()

    if args.daemon:
        run_daemon(interval_seconds=args.interval, max_harvest=args.harvest_limit)
        return

    sentinel = LinkSentinel()
    report = sentinel.run_health_cycle(
        max_harvest_downloads=args.harvest_limit,
        verify_live=not args.no_live_probe,
        spot_check_sample=args.spot_sample,
    )
    if args.fail_on_critical:
        cf_ok = (report.get('infrastructure') or {}).get('cloudflare_worker', {}).get('ok', False)
        if not cf_ok:
            print('❌ Critical failure: Cloudflare Worker /api/d1 health check failed!')
            sys.exit(1)


if __name__ == '__main__':
    main()
