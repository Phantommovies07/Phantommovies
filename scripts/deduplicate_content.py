#!/usr/bin/env python3
"""Deduplicates data/content.json using catalog_core and rebuilds shards."""
import json
import os
import sys

if hasattr(sys.stdout, 'reconfigure'):
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
SITE_DIR = os.path.abspath(os.path.join(SCRIPT_DIR, '..'))
if SITE_DIR not in sys.path:
    sys.path.insert(0, SITE_DIR)

DATA_DIR = os.path.join(SITE_DIR, 'data')
CONTENT_FILE = os.path.join(DATA_DIR, 'content.json')

from scripts.build_shards import build_catalog_shards
from scripts.catalog_core import deduplicate_catalog_items


def main():
    with open(CONTENT_FILE, 'r', encoding='utf-8') as f:
        data = json.load(f)

    initial_count = len(data.get('movies', []))
    deduped, merged_count = deduplicate_catalog_items(data.get('movies', []))
    data['movies'] = deduped
    if 'settings' not in data:
        data['settings'] = {}
    data['settings']['totalMovies'] = sum(1 for m in deduped if m.get('type') != 'series')
    data['settings']['totalSeries'] = sum(1 for m in deduped if m.get('type') == 'series')
    data['settings']['totalTitles'] = len(deduped)

    with open(CONTENT_FILE, 'w', encoding='utf-8') as f:
        json.dump(data, f, ensure_ascii=False, indent=2)

    build_catalog_shards(data, DATA_DIR)
    print(f"Deduplication complete: removed {merged_count} duplicate(s) ({initial_count} -> {len(deduped)}).")


if __name__ == '__main__':
    main()
