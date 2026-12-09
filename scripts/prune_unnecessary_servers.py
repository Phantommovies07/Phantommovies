#!/usr/bin/env python3
"""Standardizes all catalog streaming servers and rebuilds catalog shards."""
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
from scripts.catalog_core import build_movie_streams, build_tv_streams, load_mirrors_config


def prune_and_standardize():
    if not os.path.exists(CONTENT_FILE):
        print(f"Error: {CONTENT_FILE} not found.")
        return

    with open(CONTENT_FILE, 'r', encoding='utf-8') as f:
        data = json.load(f)

    mirrors_cfg = load_mirrors_config()
    movies = data.get('movies', [])
    print(f"Loaded {len(movies)} catalog items from {CONTENT_FILE}.")

    pruned_movie_streams = 0
    pruned_series_streams = 0

    for item in movies:
        is_series = item.get('type') == 'series'
        imdb = (item.get('imdb_id') or '').strip()
        tmdb = str(item.get('tmdb_id', '')).strip() if item.get('tmdb_id') else ''

        if is_series:
            item['streams'] = build_tv_streams(imdb, tmdb, 1, 1, mirrors_cfg=mirrors_cfg)
        else:
            existing_pd = next(
                (s.get('url', '') for s in (item.get('streams') or []) if 'playdrive.vip/e/' in (s.get('url') or '')),
                '',
            )
            _, item['streams'] = build_movie_streams(imdb, tmdb, playdrive_url=existing_pd, mirrors_cfg=mirrors_cfg)

        if item['streams']:
            item['streamLink'] = item['streams'][0]['url']
        pruned_movie_streams += 1

        if is_series and item.get('seasons'):
            for s_idx, season in enumerate(item['seasons']):
                s_num = season.get('season_number', season.get('seasonNumber', s_idx + 1))
                season['streams'] = build_tv_streams(imdb, tmdb, s_num, 1, mirrors_cfg=mirrors_cfg)
                if season['streams']:
                    season['streamLink'] = season['streams'][0]['url']

                for ep_idx, ep in enumerate(season.get('episodes', [])):
                    e_num = ep.get('episode_number', ep.get('episodeNumber', ep_idx + 1))
                    ep['streams'] = build_tv_streams(imdb, tmdb, s_num, e_num, mirrors_cfg=mirrors_cfg)
                    if ep['streams']:
                        ep['streamLink'] = ep['streams'][0]['url']
                    pruned_series_streams += 1

    with open(CONTENT_FILE, 'w', encoding='utf-8') as f:
        json.dump(data, f, indent=2, ensure_ascii=False)

    build_catalog_shards(data, DATA_DIR)
    print(f"Standardized {pruned_movie_streams} items and {pruned_series_streams} episode streams.")


if __name__ == '__main__':
    prune_and_standardize()
