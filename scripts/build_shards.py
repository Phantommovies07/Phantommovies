import os
import json
import sys
import time
import hashlib
from datetime import datetime, timezone
from urllib.parse import quote

if hasattr(sys.stdout, 'reconfigure'):
    sys.stdout.reconfigure(encoding='utf-8')


def _parse_iso_ts(val) -> float:
    """Safely parses an ISO8601 timestamp string into UTC epoch seconds."""
    if not val or not isinstance(val, str):
        return 0.0
    try:
        s = val.strip()
        if s.endswith('Z'):
            s = s[:-1] + '+00:00'
        dt = datetime.fromisoformat(s)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.timestamp()
    except Exception:
        return 0.0


def _has_streams(m: dict) -> bool:
    if m.get('streamLink') or (m.get('streams') and len(m.get('streams')) > 0):
        return True
    for s in (m.get('seasons') or []):
        if s.get('streams'):
            return True
        for ep in (s.get('episodes') or []):
            if ep.get('streams'):
                return True
    return False


def _has_downloads(m: dict) -> bool:
    if m.get('downloads') and len(m.get('downloads')) > 0:
        return True
    for s in (m.get('seasons') or []):
        if s.get('downloads'):
            return True
        for ep in (s.get('episodes') or []):
            if ep.get('downloads'):
                return True
    return False


def _has_4k(m: dict) -> bool:
    badge = str(m.get('badge') or '').lower()
    title = str(m.get('title') or '').lower()
    if '4k' in badge or '4k' in title or '2160p' in title:
        return True
    for d in (m.get('downloads') or []):
        q = str(d.get('quality') or '').lower()
        if '4k' in q or '2160p' in q:
            return True
    return False


def _slot_tiebreaker(item_id: str, slot: int) -> int:
    """Deterministic rotation jitter for a given time slot so highlights rotate across syncs."""
    digest = hashlib.md5(f"{slot}:{item_id}".encode('utf-8')).hexdigest()
    return int(digest[:6], 16) % 60000


def _freshness_bonus(ts: float, now_ts: float) -> int:
    if ts <= 0:
        return 0
    age_days = max(0.0, (now_ts - ts) / 86400.0)
    if age_days <= 3:
        return 320000
    if age_days <= 7:
        return 240000
    if age_days <= 14:
        return 160000
    if age_days <= 30:
        return 90000
    if age_days <= 60:
        return 35000
    return 0


def _select_balanced(movies_pool: list, series_pool: list, limit: int, min_series: int) -> list:
    """Selects a balanced, interleaved mix of movies and series from sorted pools."""
    selected = []
    used_ids = set()

    target_series = min(len(series_pool), max(min_series, limit // 3))
    target_movies = min(len(movies_pool), limit - target_series)
    if target_movies + target_series < limit:
        if len(movies_pool) > target_movies:
            target_movies = min(len(movies_pool), limit - target_series)
        elif len(series_pool) > target_series:
            target_series = min(len(series_pool), limit - target_movies)

    picked_movies = movies_pool[:target_movies]
    picked_series = series_pool[:target_series]

    # Interleave movies and series cleanly (e.g. M, M, S, M, S...)
    m_idx = 0
    s_idx = 0
    while len(selected) < limit and (m_idx < len(picked_movies) or s_idx < len(picked_series)):
        for _ in range(2):
            if m_idx < len(picked_movies) and len(selected) < limit:
                item = picked_movies[m_idx]
                m_idx += 1
                mid = str(item.get('id'))
                if mid not in used_ids:
                    used_ids.add(mid)
                    selected.append(item)
        if s_idx < len(picked_series) and len(selected) < limit:
            item = picked_series[s_idx]
            s_idx += 1
            mid = str(item.get('id'))
            if mid not in used_ids:
                used_ids.add(mid)
                selected.append(item)

    if len(selected) < limit:
        combined = sorted(movies_pool + series_pool, key=lambda x: x.get('_score', 0), reverse=True)
        for item in combined:
            if len(selected) >= limit:
                break
            mid = str(item.get('id'))
            if mid not in used_ids:
                used_ids.add(mid)
                selected.append(item)

    return selected


def refresh_catalog_highlights(
    content_data: dict,
    hero_limit: int = 7,
    trending_limit: int = 24,
    now_ts: float = None,
) -> bool:
    """
    Automatically rotates and refreshes `heroSlide` and `trending` flags across
    recent, freshly synced, and high-rated movies and series.
    Deterministic within each 4-hour UTC slot so repeated calls are idempotent.
    """
    movies = content_data.get('movies') or []
    if not movies:
        return False

    now_ts = float(now_ts if now_ts is not None else time.time())
    current_year = datetime.fromtimestamp(now_ts, tz=timezone.utc).year
    slot_4h = int(now_ts // (4 * 3600))
    slot_12h = int(now_ts // (12 * 3600))

    hero_movies = []
    hero_series = []
    trend_movies = []
    trend_series = []

    for m in movies:
        if not m or not m.get('id'):
            continue
        if m.get('active') is False or m.get('status') == 'draft':
            continue
        poster = str(m.get('poster') or '').strip()
        banner = str(m.get('banner') or '').strip()
        if not (poster.startswith('http') or banner.startswith('http')):
            continue
        has_media = _has_streams(m) or _has_downloads(m)
        if not has_media:
            continue

        try:
            year = int(m.get('year') or 0)
        except (TypeError, ValueError):
            year = 0
        if year <= 0 or year > current_year:
            continue

        raw_rating = m.get('rating')
        try:
            rating = float(raw_rating) if raw_rating not in (None, '') else 0.0
        except (TypeError, ValueError):
            rating = 0.0
        effective_rating = rating if rating > 0 else 5.5

        try:
            views = min(max(0, int(m.get('views') or 0)), 150000)
        except (TypeError, ValueError):
            views = 0

        ts = max(_parse_iso_ts(m.get('updatedAt')), _parse_iso_ts(m.get('createdAt')))
        fresh_bonus = _freshness_bonus(ts, now_ts)
        has_dl_bonus = 55000 if _has_downloads(m) else 0
        distinct_banner_bonus = 160000 if (banner.startswith('http') and banner != poster) else 0

        if year == current_year:
            year_score = 420000
        elif year == current_year - 1:
            year_score = 320000
        elif year == current_year - 2:
            year_score = 180000
        elif year >= current_year - 3:
            year_score = 60000
        else:
            year_score = 0

        is_series = (m.get('type') == 'series')

        # Hero candidates: recent (last 2-3 years) & solid rating (prefer explicitly rated >= 6.0)
        if year >= current_year - 2 and effective_rating >= 6.0:
            h_score = (
                year_score
                + fresh_bonus
                + distinct_banner_bonus
                + has_dl_bonus
                + int(effective_rating * 14000)
                + int(views * 0.5)
                + _slot_tiebreaker(str(m.get('id')), slot_4h)
            )
            entry = {'id': m.get('id'), '_score': h_score, 'item': m}
            if is_series:
                hero_series.append(entry)
            else:
                hero_movies.append(entry)

        # Trending candidates: prioritize fresh + recent + active high-rated items
        if effective_rating >= 6.0:
            t_score = (
                year_score
                + fresh_bonus
                + has_dl_bonus
                + int(effective_rating * 12000)
                + int(views * 0.75)
                + _slot_tiebreaker(str(m.get('id')), slot_12h)
            )
            entry = {'id': m.get('id'), '_score': t_score, 'item': m}
            if is_series:
                trend_series.append(entry)
            else:
                trend_movies.append(entry)

    hero_movies.sort(key=lambda x: x['_score'], reverse=True)
    hero_series.sort(key=lambda x: x['_score'], reverse=True)
    # Rotate from top pool of fresh candidates so hero slides stay varied across syncs
    top_hero_movies = hero_movies[:24]
    top_hero_series = hero_series[:16]
    if len(top_hero_movies) > 5:
        off_m = (slot_4h * 2) % len(top_hero_movies)
        top_hero_movies = top_hero_movies[off_m:] + top_hero_movies[:off_m]
    if len(top_hero_series) > 3:
        off_s = slot_4h % len(top_hero_series)
        top_hero_series = top_hero_series[off_s:] + top_hero_series[:off_s]

    chosen_hero = _select_balanced(top_hero_movies, top_hero_series, hero_limit, min_series=2)
    hero_ids = {str(x['id']) for x in chosen_hero}

    trend_movies.sort(key=lambda x: x['_score'], reverse=True)
    trend_series.sort(key=lambda x: x['_score'], reverse=True)
    chosen_trending = _select_balanced(trend_movies[:30], trend_series[:20], trending_limit, min_series=8)
    trending_ids = {str(x['id']) for x in chosen_trending}

    changed = False
    for m in movies:
        if not m or not m.get('id'):
            continue
        mid = str(m.get('id'))
        new_hero = mid in hero_ids
        new_trend = mid in trending_ids

        if bool(m.get('heroSlide')) != new_hero:
            m['heroSlide'] = new_hero
            changed = True

        if bool(m.get('trending')) != new_trend:
            m['trending'] = new_trend
            changed = True

        cur_badge = str(m.get('badge') or '').strip()
        if new_trend:
            if cur_badge in ('', 'HD'):
                m['badge'] = 'TRENDING'
                changed = True
        else:
            if cur_badge.upper() == 'TRENDING':
                m['badge'] = '4K' if _has_4k(m) else 'HD'
                changed = True

    return changed


def build_catalog_shards(
    content_data: dict,
    base_data_dir: str,
    refresh_highlights: bool = True,
    sync_content_json: bool = False,
):
    """
    Splits monolithic content.json into:
    1. data/index.json (lightweight catalog containing only card metadata, 80% smaller)
    2. data/items/{id}.json (isolated item shards for instant 15ms detail page loads)
    """
    if refresh_highlights:
        highlights_changed = refresh_catalog_highlights(content_data)
        if highlights_changed and sync_content_json:
            content_path = os.path.join(base_data_dir, 'content.json')
            tmp_content = content_path + '.tmp'
            with open(tmp_content, 'w', encoding='utf-8') as f:
                json.dump(content_data, f, indent=2, ensure_ascii=False)
            os.replace(tmp_content, content_path)

    movies = content_data.get('movies', [])
    settings = content_data.get('settings', {})

    # 1. Build index.json
    index_movies = []
    for m in movies:
        if not m or not m.get('id'):
            continue
        poster_val = m.get('poster', '')
        banner_val = m.get('banner', '')
        keep_banner = bool(banner_val and (m.get('heroSlide') or banner_val != poster_val))
        idx_item = {
            'id': str(m.get('id')),
            'type': m.get('type', 'movie'),
            'title': m.get('title', ''),
            'year': m.get('year'),
            'genre': m.get('genre', ''),
            'rating': m.get('rating'),
            'badge': m.get('badge', ''),
            'category': m.get('category', ''),
            'industry': m.get('industry', ''),
            'poster': poster_val,
            'banner': banner_val if keep_banner else '',
            'duration': m.get('duration', ''),
            'views': m.get('views', 0),
            'featured': bool(m.get('featured')),
            'trending': bool(m.get('trending')),
            'heroSlide': bool(m.get('heroSlide')),
            'status': m.get('status', 'published'),
            'active': m.get('active', True),
            'imdb_id': m.get('imdb_id', ''),
            'tmdb_id': m.get('tmdb_id', ''),
            'createdAt': m.get('createdAt', ''),
            'updatedAt': m.get('updatedAt', ''),
            'hasStreams': _has_streams(m),
            'hasDownloads': _has_downloads(m),
            'has4K': _has_4k(m),
            'hasTorrent': bool(m.get('torrent') and m['torrent'].get('magnet'))
        }
        index_movies.append(idx_item)

    index_payload = {
        'settings': settings,
        'movies': index_movies
    }

    index_file = os.path.join(base_data_dir, 'index.json')
    with open(index_file, 'w', encoding='utf-8') as f:
        json.dump(index_payload, f, separators=(',', ':'), ensure_ascii=False)

    # 2. Build data/items/{id}.json
    items_dir = os.path.join(base_data_dir, 'items')
    os.makedirs(items_dir, exist_ok=True)

    written_count = 0
    valid_filenames = set()
    for m in movies:
        mid = str(m.get('id', '')).strip()
        if not mid:
            continue
        fname = f"{mid}.json"
        valid_filenames.add(fname)
        item_path = os.path.join(items_dir, fname)
        with open(item_path, 'w', encoding='utf-8') as f:
            json.dump(m, f, separators=(',', ':'), ensure_ascii=False)
        written_count += 1

    # Prune orphaned shards removed by deduplication or deletion
    pruned_orphans = 0
    for existing_name in os.listdir(items_dir):
        if existing_name.endswith('.json') and existing_name not in valid_filenames:
            try:
                os.remove(os.path.join(items_dir, existing_name))
                pruned_orphans += 1
            except OSError:
                pass

    orig_path = os.path.join(base_data_dir, 'content.json')
    orig_size = os.path.getsize(orig_path) if os.path.exists(orig_path) else 0
    new_index_size = os.path.getsize(index_file)

    print(f"✅ Generated data/index.json: {new_index_size:,} bytes (was {orig_size:,} bytes, {(1 - new_index_size/orig_size)*100:.1f}% reduction)")
    print(f"✅ Generated {written_count} item shards in {items_dir} (pruned {pruned_orphans} orphan shard(s))")
    return new_index_size, written_count

    print(f"✅ Generated data/index.json: {new_index_size:,} bytes (was {orig_size:,} bytes, {(1 - new_index_size/orig_size)*100:.1f}% reduction)")
    print(f"✅ Generated {written_count} item shards in {items_dir} (pruned {pruned_orphans} orphan shard(s))")
    return new_index_size, written_count


def _escape_xml(s: str) -> str:
    """Escape string for XML."""
    if not s:
        return ''
    return s.replace('&', '&amp;').replace('<', '&lt;').replace('>', '&gt;').replace('"', '&quot;').replace("'", '&apos;')


def _format_lastmod(ts_val) -> str:
    """Format timestamp as YYYY-MM-DD for sitemap lastmod."""
    if not ts_val:
        return datetime.now(timezone.utc).strftime('%Y-%m-%d')
    try:
        ts = _parse_iso_ts(ts_val)
        if ts > 0:
            dt = datetime.fromtimestamp(ts, tz=timezone.utc)
            return dt.strftime('%Y-%m-%d')
    except Exception:
        pass
    return datetime.now(timezone.utc).strftime('%Y-%m-%d')


def generate_sitemap(content_data: dict, base_url: str = 'https://phantommovies.online') -> str:
    """Generate sitemap.xml content from catalog data."""
    movies = content_data.get('movies', [])
    settings = content_data.get('settings', {})
    site_url = (settings.get('siteBaseUrl') or base_url).rstrip('/')
    
    # Static main pages
    today = datetime.now(timezone.utc).strftime('%Y-%m-%d')
    static_pages = [
        {'url': site_url, 'changefreq': 'hourly', 'priority': '1.0', 'lastmod': today},
        {'url': f'{site_url}/movies.html', 'changefreq': 'hourly', 'priority': '0.9', 'lastmod': today},
        {'url': f'{site_url}/series-catalog.html', 'changefreq': 'hourly', 'priority': '0.9', 'lastmod': today},
        {'url': f'{site_url}/trending.html', 'changefreq': 'hourly', 'priority': '0.9', 'lastmod': today},
        {'url': f'{site_url}/about.html', 'changefreq': 'monthly', 'priority': '0.5', 'lastmod': today},
        {'url': f'{site_url}/contact.html', 'changefreq': 'monthly', 'priority': '0.5', 'lastmod': today},
        {'url': f'{site_url}/privacy.html', 'changefreq': 'yearly', 'priority': '0.3', 'lastmod': today},
        {'url': f'{site_url}/terms.html', 'changefreq': 'yearly', 'priority': '0.3', 'lastmod': today},
        {'url': f'{site_url}/copyright-policy.html', 'changefreq': 'yearly', 'priority': '0.3', 'lastmod': today},
    ]
    
    urls = []
    
    # Add static pages
    for page in static_pages:
        urls.append(page)
    
    # Add catalog detail pages
    for m in movies:
        if not m or not m.get('id'):
            continue
        if m.get('active') is False or m.get('status') == 'draft':
            continue
        
        mid = str(m.get('id'))
        m_type = m.get('type', 'movie')
        url = f'{site_url}/{"series.html" if m.get("type") == "series" else "movie.html"}?id={quote(mid)}'
        
        # Use updatedAt > createdAt > now for lastmod
        lastmod_ts = max(
            _parse_iso_ts(m.get('updatedAt', '')),
            _parse_iso_ts(m.get('createdAt', ''))
        )
        lastmod = _format_lastmod(lastmod_ts)
        
        # Priority: hero/trending > featured > recent > older
        priority = '0.5'
        if m.get('heroSlide') or m.get('trending'):
            priority = '0.8'
        elif m.get('featured'):
            priority = '0.7'
        elif m.get('badge', '').lower() in ('trending', 'hot', 'new'):
            priority = '0.75'
        
        # Changefreq: trending/hero = daily, recent = weekly, older = monthly
        changefreq = 'monthly'
        if m.get('heroSlide') or m.get('trending'):
            changefreq = 'daily'
        elif m.get('featured') or m.get('badge', '').lower() in ('trending', 'hot', 'new'):
            changefreq = 'daily'
        elif m.get('type') == 'series':
            changefreq = 'weekly'
        
        urls.append({
            'url': url,
            'changefreq': changefreq,
            'priority': priority,
            'lastmod': lastmod
        })
    
    # Build XML
    xml_lines = ['<?xml version="1.0" encoding="UTF-8"?>']
    xml_lines.append('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">')
    
    for u in urls:
        xml_lines.append('  <url>')
        xml_lines.append(f'    <loc>{_escape_xml(u["url"])}</loc>')
        xml_lines.append(f'    <lastmod>{u["lastmod"]}</lastmod>')
        xml_lines.append(f'    <changefreq>{u["changefreq"]}</changefreq>')
        xml_lines.append(f'    <priority>{u["priority"]}</priority>')
        xml_lines.append('  </url>')
    
    xml_lines.append('</urlset>')
    return '\n'.join(xml_lines)


def write_sitemap(content_data: dict, site_dir: str, base_url: str = 'https://phantommovies.online') -> str:
    """Generate and write sitemap.xml to site root."""
    sitemap_content = generate_sitemap(content_data)
    sitemap_path = os.path.join(site_dir, 'sitemap.xml')
    with open(sitemap_path, 'w', encoding='utf-8') as f:
        f.write(sitemap_content)
    print(f"✅ Generated sitemap.xml: {os.path.getsize(sitemap_path):,} bytes")
    return sitemap_path


if __name__ == '__main__':
    script_dir = os.path.dirname(os.path.abspath(__file__))
    site_dir = os.path.abspath(os.path.join(script_dir, '..'))
    data_dir = os.path.join(site_dir, 'data')
    content_file = os.path.join(data_dir, 'content.json')

    if not os.path.exists(content_file):
        print(f"❌ File not found: {content_file}")
        sys.exit(1)

    with open(content_file, 'r', encoding='utf-8') as f:
        data = json.load(f)

    build_catalog_shards(data, data_dir, refresh_highlights=True, sync_content_json=True)
    write_sitemap(data, site_dir)

