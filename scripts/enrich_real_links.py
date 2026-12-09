#!/usr/bin/env python3
"""
Enriches unenriched movies & series in data/content.json using direct_resolver.
Rotates intelligently by oldest `lastHarvestAttemptAt` (skipping items tried
within the cooldown window) so unresolvable titles never stall the whole catalog.
"""
import json
import os
import sys
import time
from datetime import datetime, timedelta, timezone

if hasattr(sys.stdout, 'reconfigure'):
    sys.stdout.reconfigure(encoding='utf-8')

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), '..')))

from scrapers.direct_resolver import (
    fetch_movie_downloads_verified,
    fetch_series_downloads_verified,
    is_trap_or_dead,
    merge_series_downloads,
)
from scripts.catalog_core import build_tv_streams
from scripts.build_shards import build_catalog_shards

COOLDOWN_HOURS = 72


def _parse_iso(ts: str) -> float:
    if not ts:
        return 0.0
    try:
        return datetime.fromisoformat(str(ts).replace('Z', '+00:00')).timestamp()
    except Exception:
        return 0.0


def main():
    print("🚀 Starting real download & series episode enrichment...")
    data_dir = os.path.join(os.path.dirname(__file__), '..', 'data')
    content_path = os.path.join(data_dir, 'content.json')
    with open(content_path, 'r', encoding='utf-8') as f:
        data = json.load(f)

    movies = data.get('movies', [])
    batch_size = int(sys.argv[1]) if len(sys.argv) > 1 else 25
    cutoff_ts = (datetime.now(timezone.utc) - timedelta(hours=COOLDOWN_HOURS)).timestamp()

    primary_targets = []
    secondary_series_targets = []
    for m in movies:
        last_try = _parse_iso(m.get('lastHarvestAttemptAt', ''))
        if last_try > cutoff_ts:
            continue

        if m.get('type') == 'series':
            seasons = m.get('seasons') or []
            has_ep_dls = any(ep.get('downloads') for s in seasons for ep in (s.get('episodes') or []))
            has_any_dls = bool(m.get('downloads')) or any(s.get('downloads') for s in seasons)
            if not has_any_dls:
                primary_targets.append((last_try, m))
            elif not has_ep_dls:
                secondary_series_targets.append((last_try, m))
        else:
            dls = [d for d in (m.get('downloads') or []) if not is_trap_or_dead(d.get('direct_url') or d.get('url') or '')]
            if not dls:
                primary_targets.append((last_try, m))

    primary_targets.sort(key=lambda x: x[0])
    secondary_series_targets.sort(key=lambda x: x[0])
    combined = [m for _, m in primary_targets] + [m for _, m in secondary_series_targets]

    print(
        f"📊 Total catalog: {len(movies)} titles | Ready for enrichment (outside {COOLDOWN_HOURS}h cooldown): "
        f"{len(primary_targets)} zero-link + {len(secondary_series_targets)} season-pack-only series"
    )
    to_process = combined[:batch_size]
    enriched_count = 0
    touched = False

    for i, m in enumerate(to_process):
        title = m.get('title', '')
        year = m.get('year')
        imdb_id = m.get('imdb_id', '') or ''
        if not title:
            continue
        now_iso = datetime.now(timezone.utc).isoformat()
        m['lastHarvestAttemptAt'] = now_iso
        touched = True
        try:
            if m.get('type') == 'series':
                seasons = m.get('seasons') or [{'seasonNumber': 1}]
                s_nums = [s.get('seasonNumber', idx + 1) for idx, s in enumerate(seasons)]
                s_map = fetch_series_downloads_verified(title, imdb_id=imdb_id, seasons_needed=s_nums)
                if merge_series_downloads(m, s_map, build_tv_streams):
                    m['updatedAt'] = now_iso
                    enriched_count += 1
                    ep_tot = sum(len(s.get('episodes', [])) for s in (m.get('seasons') or []))
                    print(f"[{i+1}/{len(to_process)}] ✓ Series '{title}': enriched across {len(m.get('seasons', []))} season(s), {ep_tot} episode(s)")
                else:
                    print(f"[{i+1}/{len(to_process)}] - No new episode links for series '{title}'")
            else:
                real_dls = fetch_movie_downloads_verified(title, year=year, imdb_id=imdb_id)
                if real_dls:
                    m['downloads'] = real_dls
                    m['updatedAt'] = now_iso
                    enriched_count += 1
                    print(f"[{i+1}/{len(to_process)}] ✓ Movie '{title}' ({year}): {len(real_dls)} verified links")
                else:
                    print(f"[{i+1}/{len(to_process)}] - No verified links found for '{title}' ({year})")
            time.sleep(0.2)
        except Exception as e:
            print(f"[{i+1}/{len(to_process)}] ⚠️ Error enriching '{title}': {e}")

    if touched and enriched_count > 0:
        with open(content_path, 'w', encoding='utf-8') as f:
            json.dump(data, f, indent=2, ensure_ascii=False)
        build_catalog_shards(data, data_dir)
    elif touched:
        # Persist cooldown timestamps cleanly in content.json without churning shards when 0 links changed
        with open(content_path, 'w', encoding='utf-8') as f:
            json.dump(data, f, indent=2, ensure_ascii=False)

    print(f"🎉 Enrichment completed! Updated {enriched_count} titles.")


if __name__ == '__main__':
    main()
