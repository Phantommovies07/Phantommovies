#!/usr/bin/env python3
"""
Enriches unenriched movies & series in data/content.json using direct_resolver.
"""
import json
import os
import sys
import time
from datetime import datetime, timezone

if hasattr(sys.stdout, 'reconfigure'):
    sys.stdout.reconfigure(encoding='utf-8')

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), '..')))

from scrapers.direct_resolver import (
    fetch_movie_downloads_verified,
    fetch_series_downloads_verified,
    is_trap_or_dead,
    merge_series_downloads,
)
from scripts.auto_sync import generate_tv_stream_servers
from scripts.build_shards import build_catalog_shards


def main():
    print("🚀 Starting real download & series episode enrichment...")
    data_dir = os.path.join(os.path.dirname(__file__), '..', 'data')
    content_path = os.path.join(data_dir, 'content.json')
    with open(content_path, 'r', encoding='utf-8') as f:
        data = json.load(f)

    movies = data.get('movies', [])
    batch_size = int(sys.argv[1]) if len(sys.argv) > 1 else 25

    targets = []
    for m in movies:
        if m.get('type') == 'series':
            seasons = m.get('seasons') or []
            has_ep_dls = any(ep.get('downloads') for s in seasons for ep in (s.get('episodes') or []))
            if not has_ep_dls:
                targets.append(m)
        else:
            dls = [d for d in (m.get('downloads') or []) if not is_trap_or_dead(d.get('direct_url') or d.get('url') or '')]
            if not dls:
                targets.append(m)

    print(f"📊 Total catalog: {len(movies)} titles. Titles needing download enrichment: {len(targets)}")
    to_process = targets[:batch_size]
    enriched_count = 0

    for i, m in enumerate(to_process):
        title = m.get('title', '')
        year = m.get('year')
        imdb_id = m.get('imdb_id', '') or ''
        if not title:
            continue
        try:
            if m.get('type') == 'series':
                seasons = m.get('seasons') or [{'seasonNumber': 1}]
                s_nums = [s.get('seasonNumber', idx + 1) for idx, s in enumerate(seasons)]
                s_map = fetch_series_downloads_verified(title, imdb_id=imdb_id, seasons_needed=s_nums)
                if merge_series_downloads(m, s_map, generate_tv_stream_servers):
                    m['updatedAt'] = datetime.now(timezone.utc).isoformat()
                    enriched_count += 1
                    ep_tot = sum(len(s.get('episodes', [])) for s in (m.get('seasons') or []))
                    print(f"[{i+1}/{len(to_process)}] ✓ Series '{title}': enriched across {len(m.get('seasons', []))} season(s), {ep_tot} episode(s)")
            else:
                real_dls = fetch_movie_downloads_verified(title, year=year, imdb_id=imdb_id)
                if real_dls:
                    m['downloads'] = real_dls
                    m['updatedAt'] = datetime.now(timezone.utc).isoformat()
                    enriched_count += 1
                    print(f"[{i+1}/{len(to_process)}] ✓ Movie '{title}' ({year}): {len(real_dls)} verified links")
                else:
                    print(f"[{i+1}/{len(to_process)}] - No verified links found for '{title}' ({year})")
            time.sleep(0.2)
        except Exception as e:
            print(f"[{i+1}/{len(to_process)}] ⚠️ Error enriching '{title}': {e}")

    with open(content_path, 'w', encoding='utf-8') as f:
        json.dump(data, f, indent=2, ensure_ascii=False)

    build_catalog_shards(data, data_dir)
    print(f"🎉 Enrichment completed! Updated {enriched_count} titles.")


if __name__ == '__main__':
    main()
