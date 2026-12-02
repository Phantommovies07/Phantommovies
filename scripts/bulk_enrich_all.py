#!/usr/bin/env python3
"""
Parallel bulk enrichment of unenriched movies & TV series using direct_resolver.
"""
import json
import os
import sys
from concurrent.futures import ThreadPoolExecutor, as_completed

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
    data_dir = os.path.join(os.path.dirname(__file__), '..', 'data')
    content_path = os.path.join(data_dir, 'content.json')
    with open(content_path, 'r', encoding='utf-8') as f:
        data = json.load(f)

    movies = data.get('movies', [])
    to_enrich = []
    for idx, m in enumerate(movies):
        if m.get('type') == 'series':
            seasons = m.get('seasons') or []
            has_ep = any(ep.get('downloads') for s in seasons for ep in (s.get('episodes') or []))
            if not has_ep:
                to_enrich.append((idx, m))
        else:
            dls = [d for d in (m.get('downloads') or []) if not is_trap_or_dead(d.get('direct_url') or d.get('url') or '')]
            if not dls:
                to_enrich.append((idx, m))

    print(f"🎯 Catalog titles needing enrichment: {len(to_enrich)} / {len(movies)}")
    enriched_count = 0

    def process_item(pair):
        idx, item = pair
        title = item.get('title', '')
        year = item.get('year')
        imdb_id = item.get('imdb_id', '') or ''
        if not title:
            return idx, None
        if item.get('type') == 'series':
            seasons = item.get('seasons') or [{'seasonNumber': 1}]
            s_nums = [s.get('seasonNumber', i + 1) for i, s in enumerate(seasons)]
            return idx, ('series', fetch_series_downloads_verified(title, imdb_id=imdb_id, seasons_needed=s_nums))
        return idx, ('movie', fetch_movie_downloads_verified(title, year=year, imdb_id=imdb_id))

    with ThreadPoolExecutor(max_workers=8) as ex:
        futures = {ex.submit(process_item, p): p for p in to_enrich}
        done_cnt = 0
        for fut in as_completed(futures):
            done_cnt += 1
            idx, payload = fut.result()
            item = movies[idx]
            if payload:
                kind, res = payload
                if kind == 'movie' and res:
                    item['downloads'] = res
                    enriched_count += 1
                elif kind == 'series' and res:
                    if merge_series_downloads(item, res, generate_tv_stream_servers):
                        enriched_count += 1
            if done_cnt % 25 == 0 or done_cnt == len(to_enrich):
                print(f"[{done_cnt}/{len(to_enrich)}] Enriched so far: {enriched_count}")

    with open(content_path, 'w', encoding='utf-8') as f:
        json.dump(data, f, indent=2, ensure_ascii=False)
    build_catalog_shards(data, data_dir)
    print(f"🎉 Bulk enrichment finished! Updated {enriched_count} titles.")


if __name__ == '__main__':
    main()
