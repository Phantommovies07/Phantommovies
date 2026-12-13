#!/usr/bin/env python3
"""
Phantom Movies — Shared Catalog Core (Single Source of Truth)

Eliminates drift between auto_sync.py, link_sentinel.py, prune_unnecessary_servers.py,
enrich_real_links.py, and deduplicate_content.py by centralizing:
  1. Verified dead-domain & stream blacklists.
  2. Active streaming provider builders (driven by data/mirrors.json).
  3. Zero-key IMDb -> numeric TMDB ID resolution (Wikidata SPARQL + Stremio Cinemeta).
  4. Deterministic duplicate merging for movies and series.
"""

from collections import defaultdict
import concurrent.futures
import json
import os
import re
import ssl
import urllib.parse
import urllib.request
from typing import Any, Dict, List, Optional, Tuple

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
SITE_DIR = os.path.abspath(os.path.join(SCRIPT_DIR, '..'))
DATA_DIR = os.path.join(SITE_DIR, 'data')
MIRRORS_FILE = os.path.join(DATA_DIR, 'mirrors.json')

SSL_CTX = ssl.create_default_context()
SSL_CTX.check_hostname = False
SSL_CTX.verify_mode = ssl.CERT_NONE

CORE_HEADERS = {
    'User-Agent': 'PhantomMoviesCore/1.0 (https://phantommovies.online)',
    'Accept': 'application/json,text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
}

# Synchronized with scrapers/direct_resolver.py & js/filename-sanitizer.js
DEAD_DOMAINS_BLACKLIST = (
    'player.autoembed.cc',
    'vidsrc.pm',
    'vidsrc.cc',
    'multiembed.mov',
    'embed.su',
    'player.smashystream.com',
    '1xcinema.net',
    'allmovieland',
    'netmirror',
    'slast430did',
    'gorri421kos',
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
)

STREAM_INVALID_PATTERNS = DEAD_DOMAINS_BLACKLIST + (
    'vidlink.pro/tv/tt',
    'vidsrc.me/',
)

DEFAULT_STREAM_DOMAINS = {
    'playdrive': 'https://playdrive.vip',
    'vidlink': 'https://vidlink.pro',
    'cinesrc': 'https://cinesrc.st',
    'vidsrc_tv': 'https://vidsrc.sh',
    'autoembed': 'https://autoembed.me',
    '2embed': 'https://www.2embed.cc',
}


def load_mirrors_config(mirrors_path: str = MIRRORS_FILE) -> Dict[str, Any]:
    """Loads data/mirrors.json safely, returning {} on error."""
    try:
        if os.path.exists(mirrors_path):
            with open(mirrors_path, 'r', encoding='utf-8') as f:
                return json.load(f)
    except Exception:
        pass
    return {}


def get_stream_domains(mirrors_cfg: Optional[Dict[str, Any]] = None) -> Dict[str, str]:
    """Returns active base domains for streaming providers, backed by mirrors.json."""
    domains = dict(DEFAULT_STREAM_DOMAINS)
    cfg = mirrors_cfg if mirrors_cfg is not None else load_mirrors_config()
    providers = (cfg.get('streaming') or {}).get('providers') or []
    for prov in providers:
        pid = str(prov.get('id') or '').strip()
        dom_list = prov.get('domains') or []
        if pid in domains and dom_list:
            cand = str(dom_list[0]).strip().rstrip('/')
            if cand and not any(dead in cand.lower() for dead in DEAD_DOMAINS_BLACKLIST):
                domains[pid] = cand
    return domains


def is_stream_url_broken(url: str) -> bool:
    """True if a stream URL is empty, malformed, or uses a known dead/retired host/pattern."""
    if not url or not isinstance(url, str):
        return True
    u = url.strip().lower()
    if not u.startswith(('http://', 'https://')):
        return True
    return any(bad in u for bad in STREAM_INVALID_PATTERNS)


def build_movie_streams(
    imdb_id: str,
    tmdb_id: str = '',
    playdrive_url: str = '',
    mirrors_cfg: Optional[Dict[str, Any]] = None,
) -> Tuple[str, List[Dict[str, str]]]:
    """Builds clean, verified streaming servers for a movie."""
    imdb = str(imdb_id or '').strip()
    tmdb = str(tmdb_id or '').strip()
    if not (imdb or tmdb):
        return '', []

    doms = get_stream_domains(mirrors_cfg)
    active_id = tmdb if tmdb else imdb
    active_imdb = imdb if imdb else tmdb

    streams: List[Dict[str, str]] = []
    if playdrive_url and 'playdrive.vip/e/' in playdrive_url and not is_stream_url_broken(playdrive_url):
        streams.append({
            'name': 'Server 1 (Multi-Audio VIP Hindi)',
            'url': playdrive_url.strip(),
        })

    if active_imdb:
        streams.append({
            'name': f'Server {len(streams) + 1} (VIP Ultra HD)',
            'url': f"{doms['vidlink']}/movie/{active_imdb}?primaryColor=0284c7&autoplay=false",
        })

    if active_id:
        streams.append({
            'name': f'Server {len(streams) + 1} (High Speed HD)',
            'url': f"{doms['cinesrc']}/embed/movie/{active_id}",
        })

    if imdb:
        streams.append({
            'name': f'Server {len(streams) + 1} (Backup Server)',
            'url': f"{doms['autoembed']}/movie/imdb/{imdb}",
        })
        streams.append({
            'name': f'Server {len(streams) + 1} (Global Mirror)',
            'url': f"{doms['2embed']}/embed/{imdb}",
        })
    elif tmdb.isdigit():
        streams.append({
            'name': f'Server {len(streams) + 1} (Backup Server)',
            'url': f"{doms['autoembed']}/movie/tmdb/{tmdb}",
        })

    primary_url = streams[0]['url'] if streams else ''
    return primary_url, streams


def build_tv_streams(
    imdb_id: str,
    tmdb_id: str = '',
    season: int = 1,
    episode: int = 1,
    mirrors_cfg: Optional[Dict[str, Any]] = None,
) -> List[Dict[str, str]]:
    """Builds clean, verified streaming servers for a TV series episode."""
    imdb = str(imdb_id or '').strip()
    tmdb = str(tmdb_id or '').strip()
    if not (imdb or tmdb):
        return []

    doms = get_stream_domains(mirrors_cfg)
    s = season or 1
    e = episode or 1
    active_id = tmdb if tmdb else imdb

    streams: List[Dict[str, str]] = []
    if active_id:
        streams.append({
            'name': 'Server 1 (VIP Ultra HD)',
            'url': f"{doms['cinesrc']}/embed/tv/{active_id}?s={s}&e={e}",
        })

    # VidLink TV strictly requires numeric TMDB ID; IMDb tt-IDs return 500
    if tmdb.isdigit():
        streams.append({
            'name': 'Server 2 (High Speed HD)',
            'url': f"{doms['vidlink']}/tv/{tmdb}/{s}/{e}?primaryColor=0284c7&autoplay=false",
        })

    # Direct VidSrc.sh (replaces retired vidsrc.pm)
    if active_id:
        param_key = 'tmdb' if tmdb.isdigit() else 'imdb'
        streams.append({
            'name': f'Server {len(streams) + 1} (VidSrc HD Mirror)',
            'url': f"{doms['vidsrc_tv']}/embed/tv?{param_key}={active_id}&season={s}&episode={e}",
        })

    if imdb:
        streams.append({
            'name': f'Server {len(streams) + 1} (Backup Server)',
            'url': f"{doms['autoembed']}/tv/imdb/{imdb}-{s}-{e}",
        })
        streams.append({
            'name': f'Server {len(streams) + 1} (Global Mirror)',
            'url': f"{doms['2embed']}/embedtv/{imdb}&s={s}&e={e}",
        })

    return streams


def _fetch_cinemeta_tmdb_id(imdb_id: str, meta_kind: str, timeout: float = 6.0) -> str:
    """Fetches numeric TMDB ID from Stremio Cinemeta for a single IMDb ID."""
    try:
        cu = f'https://v3-cinemeta.strem.io/meta/{meta_kind}/{imdb_id}.json'
        req = urllib.request.Request(cu, headers=CORE_HEADERS)
        with urllib.request.urlopen(req, timeout=timeout, context=SSL_CTX) as resp:
            cdata = json.loads(resp.read().decode('utf-8'))
            tm = str((cdata.get('meta') or {}).get('moviedb_id') or '').strip()
            if tm.isdigit():
                return tm
    except Exception:
        pass
    return ''


def resolve_tmdb_ids_batch(imdb_ids: List[str], is_series: bool = True, timeout: float = 10.0) -> Dict[str, str]:
    """
    Zero-key batch resolver mapping IMDb IDs (`tt...`) to numeric TMDB IDs using
    Wikidata SPARQL (P4983 for TV series, P4947 for movies) with concurrent
    Stremio Cinemeta fallback. Note: for TV series (`is_series=True`), intentionally
    does NOT fall back to movie TMDB IDs (P4947) because TV embed providers
    (e.g. vidlink.pro/tv/{tmdb}) return HTTP 500 or wrong-show collisions on movie IDs.
    """
    clean_ids: List[str] = []
    seen = set()
    for raw in imdb_ids:
        val = str(raw or '').strip()
        if val.startswith('tt') and val[2:].isdigit() and val not in seen:
            seen.add(val)
            clean_ids.append(val)
    if not clean_ids:
        return {}

    resolved: Dict[str, str] = {}
    wd_prop = 'P4983' if is_series else 'P4947'
    meta_kind = 'series' if is_series else 'movie'

    for i in range(0, len(clean_ids), 40):
        chunk = clean_ids[i:i + 40]
        values_clause = ' '.join(f'"{x}"' for x in chunk)
        sparql = (
            f'SELECT ?imdb ?tmdb WHERE {{ '
            f'VALUES ?imdb {{ {values_clause} }} '
            f'?item wdt:P345 ?imdb . ?item wdt:{wd_prop} ?tmdb . }}'
        )
        url = 'https://query.wikidata.org/sparql?format=json&query=' + urllib.parse.quote(sparql)
        for attempt in range(2):
            try:
                req = urllib.request.Request(url, headers=CORE_HEADERS)
                with urllib.request.urlopen(req, timeout=timeout, context=SSL_CTX) as resp:
                    payload = json.loads(resp.read().decode('utf-8'))
                    for row in payload.get('results', {}).get('bindings', []):
                        im = row.get('imdb', {}).get('value', '').strip()
                        tm = row.get('tmdb', {}).get('value', '').strip()
                        if im and tm.isdigit() and im not in resolved:
                            resolved[im] = tm
                break
            except Exception:
                if attempt == 1:
                    pass

    remaining = [im for im in clean_ids if im not in resolved]
    if remaining:
        cm_timeout = min(6.0, timeout)
        with concurrent.futures.ThreadPoolExecutor(max_workers=min(8, len(remaining))) as pool:
            future_map = {pool.submit(_fetch_cinemeta_tmdb_id, im, meta_kind, cm_timeout): im for im in remaining}
            for fut in concurrent.futures.as_completed(future_map):
                im = future_map[fut]
                try:
                    tm = fut.result()
                    if tm.isdigit():
                        resolved[im] = tm
                except Exception:
                    pass

    return resolved


def audit_series_tmdb_ids(items: List[Dict[str, Any]], timeout: float = 10.0) -> Dict[str, Tuple[str, str]]:
    """
    Cross-checks existing TV series items against Wikidata P4983 + Cinemeta series
    and returns {imdb_id: (current_tmdb_id, verified_tmdb_id)} for mismatched entries.
    """
    series_items = [
        m for m in (items or [])
        if isinstance(m, dict)
        and m.get('type') == 'series'
        and str(m.get('imdb_id') or '').strip().startswith('tt')
    ]
    if not series_items:
        return {}
    imdb_list = [str(m.get('imdb_id') or '').strip() for m in series_items]
    verified = resolve_tmdb_ids_batch(imdb_list, is_series=True, timeout=timeout)
    corrections: Dict[str, Tuple[str, str]] = {}
    for m in series_items:
        im = str(m.get('imdb_id') or '').strip()
        cur = str(m.get('tmdb_id') or '').strip()
        new_tm = verified.get(im, '')
        if new_tm.isdigit() and cur != new_tm:
            corrections[im] = (cur, new_tm)
    return corrections


def normalize_title_key(title: str) -> str:
    return re.sub(r'[^a-z0-9]', '', str(title or '').lower())


def get_item_dedup_key(item: Dict[str, Any]) -> str:
    imdb = str(item.get('imdb_id') or '').strip().lower()
    tmdb = str(item.get('tmdb_id') or '').strip()
    m_type = item.get('type', 'movie') or 'movie'
    if imdb and imdb.startswith('tt'):
        return f'imdb_{imdb}_{m_type}'
    if tmdb and tmdb.isdigit():
        return f'tmdb_{tmdb}_{m_type}'
    norm_title = normalize_title_key(item.get('title', ''))
    year = str(item.get('year') or '')
    return f'title_{norm_title}_{year}_{m_type}'


def deduplicate_catalog_items(movies: List[Dict[str, Any]]) -> Tuple[List[Dict[str, Any]], int]:
    """
    Merges duplicate catalog entries cleanly, preserving the richest/earliest record
    and unifying downloads, streams, seasons, episodes, and numeric TMDB IDs.
    """
    grouped: Dict[str, List[Dict[str, Any]]] = defaultdict(list)
    for item in movies:
        if not isinstance(item, dict):
            continue
        grouped[get_item_dedup_key(item)].append(item)

    deduped: List[Dict[str, Any]] = []
    merged_count = 0

    for _, items in grouped.items():
        if len(items) == 1:
            deduped.append(items[0])
            continue

        merged_count += len(items) - 1
        items.sort(
            key=lambda x: (
                sum(len(s.get('episodes', [])) for s in (x.get('seasons') or [])),
                len(x.get('downloads') or []),
                len(x.get('streams') or []),
                len(x.get('seasons') or []),
                1 if str(x.get('tmdb_id') or '').isdigit() else 0,
            ),
            reverse=True,
        )

        primary = items[0]
        if not str(primary.get('tmdb_id') or '').isdigit():
            for other in items[1:]:
                ot = str(other.get('tmdb_id') or '').strip()
                if ot.isdigit():
                    primary['tmdb_id'] = ot
                    break

        all_dls = list(primary.get('downloads') or [])
        seen_dl_urls = {(d.get('direct_url') or d.get('url')) for d in all_dls if (d.get('direct_url') or d.get('url'))}
        for other in items[1:]:
            for d in (other.get('downloads') or []):
                u = d.get('direct_url') or d.get('url')
                if u and u not in seen_dl_urls:
                    all_dls.append(d)
                    seen_dl_urls.add(u)
        primary['downloads'] = all_dls

        all_streams = list(primary.get('streams') or [])
        seen_stream_urls = {s.get('url') for s in all_streams if s.get('url')}
        for other in items[1:]:
            for s in (other.get('streams') or []):
                u = s.get('url')
                if u and u not in seen_stream_urls:
                    all_streams.append(s)
                    seen_stream_urls.add(u)
        primary['streams'] = all_streams

        if primary.get('type') == 'series':
            all_seasons = list(primary.get('seasons') or [])
            for other in items[1:]:
                for s_other in (other.get('seasons') or []):
                    s_num = s_other.get('seasonNumber')
                    existing_s = next((s for s in all_seasons if s.get('seasonNumber') == s_num), None)
                    if not existing_s:
                        all_seasons.append(s_other)
                    else:
                        s_dls = existing_s.setdefault('downloads', [])
                        s_dl_urls = {(d.get('direct_url') or d.get('url')) for d in s_dls if (d.get('direct_url') or d.get('url'))}
                        for d in (s_other.get('downloads') or []):
                            u = d.get('direct_url') or d.get('url')
                            if u and u not in s_dl_urls:
                                s_dls.append(d)
                                s_dl_urls.add(u)
                        ep_list = existing_s.setdefault('episodes', [])
                        seen_eps = {e.get('episodeNumber') for e in ep_list}
                        for ep in (s_other.get('episodes') or []):
                            if ep.get('episodeNumber') not in seen_eps:
                                ep_list.append(ep)
                                seen_eps.add(ep.get('episodeNumber'))
            primary['seasons'] = sorted(all_seasons, key=lambda x: x.get('seasonNumber') or 0)

        deduped.append(primary)

    return deduped, merged_count
