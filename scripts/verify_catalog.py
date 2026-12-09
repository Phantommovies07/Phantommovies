#!/usr/bin/env python3
"""
Phantom Movies — Strict Catalog & Config Integrity Verifier (CI Gate)

Fails non-zero if any structural invariant breaks across:
  - data/content.json, data/index.json, data/items/*.json
  - data/mirrors.json
  - Duplicate IDs / IMDb IDs / orphan shards
  - Dead/blacklisted streams or trap download links
"""

import glob
import json
import os
import sys

if hasattr(sys.stdout, 'reconfigure'):
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
SITE_DIR = os.path.abspath(os.path.join(SCRIPT_DIR, '..'))
if SITE_DIR not in sys.path:
    sys.path.insert(0, SITE_DIR)

from scrapers.direct_resolver import is_trap_or_dead
from scripts.catalog_core import get_item_dedup_key, is_stream_url_broken


def verify_all() -> int:
    errors = []
    data_dir = os.path.join(SITE_DIR, 'data')
    content_path = os.path.join(data_dir, 'content.json')
    index_path = os.path.join(data_dir, 'index.json')
    mirrors_path = os.path.join(data_dir, 'mirrors.json')
    items_dir = os.path.join(data_dir, 'items')

    with open(content_path, 'r', encoding='utf-8') as f:
        content = json.load(f)
    with open(index_path, 'r', encoding='utf-8') as f:
        index_data = json.load(f)
    with open(mirrors_path, 'r', encoding='utf-8') as f:
        mirrors = json.load(f)

    movies = content.get('movies') or []
    idx_movies = index_data.get('movies') or []
    if not movies:
        errors.append('content.json has empty movies list')

    if len(movies) != len(idx_movies):
        errors.append(f'index.json count ({len(idx_movies)}) != content.json count ({len(movies)})')

    seen_ids = set()
    seen_dedup_keys = set()
    for m in movies:
        mid = str(m.get('id') or '').strip()
        title = m.get('title') or '<untitled>'
        if not mid:
            errors.append(f"Item missing id: {title}")
        elif mid in seen_ids:
            errors.append(f"Duplicate item id '{mid}' ({title})")
        seen_ids.add(mid)

        dk = get_item_dedup_key(m)
        if dk in seen_dedup_keys:
            errors.append(f"Duplicate item key '{dk}' ({title})")
        seen_dedup_keys.add(dk)

        has_ref_id = bool(str(m.get('imdb_id') or '').strip() or str(m.get('tmdb_id') or '').strip())
        top_streams = m.get('streams') or []
        if has_ref_id and not top_streams:
            errors.append(f"Item '{title}' ({mid}) has IDs but empty top-level streams")

        for st in top_streams:
            u = st.get('url', '')
            if is_stream_url_broken(u):
                errors.append(f"Broken stream URL on '{title}': {u}")

        for dl in (m.get('downloads') or []):
            u = dl.get('direct_url') or dl.get('url') or ''
            if is_trap_or_dead(u):
                errors.append(f"Trap/dead download URL on '{title}': {u}")

        for s in (m.get('seasons') or []):
            for ep in ([s] + (s.get('episodes') or [])):
                for st in (ep.get('streams') or []):
                    u = st.get('url', '')
                    if is_stream_url_broken(u):
                        errors.append(f"Broken season/ep stream URL on '{title}': {u}")
                for dl in (ep.get('downloads') or []):
                    u = dl.get('direct_url') or dl.get('url') or ''
                    if is_trap_or_dead(u):
                        errors.append(f"Trap/dead season/ep download URL on '{title}': {u}")

    shard_ids = {os.path.splitext(os.path.basename(p))[0] for p in glob.glob(os.path.join(items_dir, '*.json'))}
    missing_shards = seen_ids - shard_ids
    orphan_shards = shard_ids - seen_ids
    if missing_shards:
        errors.append(f"Missing {len(missing_shards)} shard(s): {sorted(missing_shards)[:5]}")
    if orphan_shards:
        errors.append(f"Found {len(orphan_shards)} orphan shard(s): {sorted(orphan_shards)[:5]}")

    dl_worker = mirrors.get('downloadWorker') or {}
    if dl_worker.get('autoDetectPath') != '/api/d1':
        errors.append(f"mirrors.json downloadWorker.autoDetectPath mismatch: {dl_worker.get('autoDetectPath')}")

    providers = (mirrors.get('streaming') or {}).get('providers') or []
    for p in providers:
        for d in (p.get('domains') or []):
            if any(bad in d.lower() for bad in ('vidsrc.pm', 'kmphotos.cv', 'allmovieland', '1xcinema', 'slast430did', 'gorri421kos')):
                errors.append(f"Dead domain still in mirrors.json provider '{p.get('id')}': {d}")

    if errors:
        print(f"❌ Catalog integrity verification FAILED ({len(errors)} error(s)):")
        for err in errors[:30]:
            print(f"  - {err}")
        return 1

    print(f"✅ Catalog integrity verified: {len(movies)} items, {len(shard_ids)} shards, 0 duplicates, 0 broken patterns.")
    return 0


if __name__ == '__main__':
    sys.exit(verify_all())
