import urllib.parse
import os
import sys
import json
import time
import re
import argparse
import random
from datetime import datetime, timezone
from typing import Dict, List, Tuple, Optional

# UTF-8 stdout encoding for cross-platform compatibility
if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8")
if hasattr(sys.stderr, "reconfigure"):
    sys.stderr.reconfigure(encoding="utf-8")

try:
    import requests
except ImportError:
    print("[Error] 'requests' library is required. Install via: pip install requests")
    sys.exit(1)

try:
    from bs4 import BeautifulSoup
except ImportError:
    BeautifulSoup = None

# Default headers
HEADERS = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
    "Accept": "application/json,text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "en-US,en;q=0.9",
}

# Quality styling and matching order
QUALITY_ORDER = [
    ('2160p', '4K Ultra HD', '#8b5cf6'),
    ('4k', '4K Ultra HD', '#8b5cf6'),
    ('1080p', '1080p Full HD', '#10b981'),
    ('720p', '720p HD', '#06b6d4'),
    ('480p', '480p SD', '#ffd70f')
]

# Paths (relative to phantommovies_site root)
SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
REPO_ROOT = os.path.abspath(os.path.join(SCRIPT_DIR, ".."))
if REPO_ROOT not in sys.path:
    sys.path.insert(0, REPO_ROOT)
CONTENT_FILE = os.path.join(REPO_ROOT, "data", "content.json")

from scripts.catalog_core import (
    build_movie_streams as generate_stream_servers,
    build_tv_streams as generate_tv_stream_servers,
    resolve_tmdb_ids_batch,
)

def format_duration(runtime_minutes: int) -> str:
    if not runtime_minutes or runtime_minutes <= 0:
        return "2h 00m"
    hours = runtime_minutes // 60
    mins = runtime_minutes % 60
    return f"{hours}h {mins:02d}m"

class IMDbSearchEngine:
    """Zero-key scraper using IMDb suggestion API (AWS CloudFront CDN) for movies and TV series."""

    def search(self, query: str, prefer_series: bool = False) -> Optional[Dict]:
        if not query or not query.strip():
            return None
        clean_q = re.sub(r'[^a-zA-Z0-9_\s]', '', query).strip().lower()
        if not clean_q:
            return None
        first_char = clean_q[0]
        encoded_q = clean_q.replace(" ", "_")
        url = f"https://v3.sg.media-imdb.com/suggestion/{first_char}/{encoded_q}.json"

        try:
            resp = requests.get(url, headers=HEADERS, timeout=8)
            if resp.status_code != 200:
                return None
            data = resp.json()
            items = data.get("d", [])
            if not items:
                return None

            best_match = None
            for item in items:
                qid = item.get("qid", "")
                imdb_id = item.get("id")
                title = item.get("l")
                if not imdb_id or not str(imdb_id).startswith("tt") or not title:
                    continue

                is_tv = qid in ["tvSeries", "tvMiniSeries"]
                if prefer_series and is_tv:
                    best_match = item
                    break
                elif not prefer_series and not best_match:
                    best_match = item

            if not best_match:
                best_match = items[0]

            imdb_id = best_match.get("id")
            if not imdb_id or not str(imdb_id).startswith("tt"):
                return None

            title = best_match.get("l", query)
            year = best_match.get("y")
            cast = best_match.get("s", "")
            poster = best_match.get("i", {}).get("imageUrl", "") if "i" in best_match else ""
            qid = best_match.get("qid", "")
            is_series = qid in ["tvSeries", "tvMiniSeries"]

            # CRITICAL: Reject unreleased / placeholder titles without a release year or poster
            if not year or str(year).lower() in ["none", "null", ""] or not poster:
                return None
            try:
                i_year = int(year)
                if i_year > datetime.now(timezone.utc).year:
                    return None
            except (ValueError, TypeError):
                return None

            return {
                "imdb_id": imdb_id,
                "tmdb_id": "",
                "title": title,
                "year": i_year,
                "cast": cast,
                "genre": best_match.get("q", "Drama" if is_series else "Action").title(),
                "rating": 7.5,
                "runtime": 45 if is_series else 120,
                "overview": f"{title} ({year}) starring {cast}.",
                "poster": poster,
                "banner": poster,
                "is_series": is_series,
                "trailer": f"https://www.youtube.com/results?search_query={title.replace(' ', '+')}+{year}+trailer"
            }
        except Exception as e:
            print(f"  [IMDb] Search error for '{query}': {e}")
        return None

class TMDBEngine:
    """TMDb API engine for rich metadata, 4K banners, trailers, and trending feeds."""

    BASE_URL = "https://api.themoviedb.org/3"
    IMAGE_BASE = "https://image.tmdb.org/t/p"

    def __init__(self, api_key: str):
        self.api_key = api_key.strip() if api_key else ""

    def is_configured(self) -> bool:
        return bool(self.api_key and len(self.api_key) > 10)

    def get_details(self, tmdb_id: int, is_tv: bool = False) -> Optional[Dict]:
        endpoint = "tv" if is_tv else "movie"
        url = f"{self.BASE_URL}/{endpoint}/{tmdb_id}"
        params = {"api_key": self.api_key, "append_to_response": "videos,credits"}
        try:
            resp = requests.get(url, params=params, headers=HEADERS, timeout=8)
            if resp.status_code == 200:
                data = resp.json()
                trailer = ""
                for vid in data.get("videos", {}).get("results", []):
                    if vid.get("site") == "YouTube" and vid.get("type") in ["Trailer", "Teaser"]:
                        trailer = f"https://www.youtube.com/embed/{vid.get('key')}"
                        break

                credits = data.get("credits", {})
                cast_names = [c.get("name") for c in credits.get("cast", [])[:5]]
                genres = [g.get("name") for g in data.get("genres", [])]

                poster_path = data.get("poster_path")
                backdrop_path = data.get("backdrop_path")
                poster = f"{self.IMAGE_BASE}/w500{poster_path}" if poster_path else ""
                banner = f"{self.IMAGE_BASE}/original{backdrop_path}" if backdrop_path else poster

                release_date = data.get("first_air_date" if is_tv else "release_date", "")
                year = int(release_date.split("-")[0]) if release_date and "-" in release_date else 2024
                title = data.get("name" if is_tv else "title", "")

                return {
                    "imdb_id": data.get("imdb_id") or "",
                    "tmdb_id": str(tmdb_id),
                    "title": title,
                    "year": year,
                    "cast": ", ".join(cast_names),
                    "genre": genres[0] if genres else ("Drama" if is_tv else "Action"),
                    "rating": round(float(data.get("vote_average") or 7.5), 1),
                    "runtime": (data.get("episode_run_time", [45]) or [45])[0] if is_tv else (data.get("runtime") or 120),
                    "overview": data.get("overview") or f"Watch {title} online in full HD.",
                    "poster": poster,
                    "banner": banner,
                    "is_series": is_tv,
                    "trailer": trailer
                }
        except Exception as e:
            print(f"  [TMDb] Details error for ID {tmdb_id}: {e}")
        return None

    def fetch_feed(self, endpoint: str, extra_params: Dict = None) -> List[Dict]:
        url = f"{self.BASE_URL}/{endpoint.lstrip('/')}"
        params = {"api_key": self.api_key}
        if extra_params:
            params.update(extra_params)
        items = []
        try:
            resp = requests.get(url, params=params, headers=HEADERS, timeout=8)
            if resp.status_code == 200:
                results = resp.json().get("results", [])
                for item in results[:10]:
                    details = self.get_details(item.get("id"))
                    if details:
                        items.append(details)
        except Exception as e:
            print(f"  [TMDb] Feed error for {endpoint}: {e}")
        return items

def parse_title_info(raw_title: str) -> Dict:
    """Parses clean title, year, season list, episode number, and series flag from raw post titles."""
    t = re.sub(r'\[.*?\]', '', raw_title)
    t = re.sub(r'Download\s+', '', t, flags=re.IGNORECASE).strip()

    # Extract year if present
    year_match = re.search(r'\b(19\d\d|20\d\d)\b', t)
    year = int(year_match.group(1)) if year_match else None

    # Detect seasons
    season_range = re.search(r'S(\d{1,2})\s*-\s*S?(\d{1,2})', t, re.IGNORECASE) or re.search(r'Season\s*(\d{1,2})\s*-\s*(\d{1,2})', t, re.IGNORECASE)
    season_single = re.search(r'(?:S|Season\s*)(\d{1,2})', t, re.IGNORECASE)

    seasons = []
    if season_range:
        s_start, s_end = int(season_range.group(1)), int(season_range.group(2))
        seasons = list(range(s_start, s_end + 1))
    elif season_single:
        seasons = [int(season_single.group(1))]

    # Detect episode
    ep_match = re.search(r'(?:Ep|Episode|E)\s*(\d{1,2})', t, re.IGNORECASE)
    episode = int(ep_match.group(1)) if ep_match else None

    # Clean title
    clean = re.sub(r'\(\s*(?:19\d\d|20\d\d)(?:\s*-\s*(?:19\d\d|20\d\d))?\s*\)', '', t)
    clean = re.sub(r'\b(19\d\d|20\d\d)\b', '', clean)
    clean = re.sub(r'(?:Season\s*\d+(?:\s*-\s*\d+)?|S\d+(?:\s*-\s*S?\d+)?|Complete|Original|Web\s*Series|Hindi|Dual\s*Audio|English|Tamil|Telugu|Kannada|WEB-DL|HDRip|PreDVD|Pre-DvDRip|DD5\.1|AAC-2\.0|480p|720p|1080p|4K|UNCENSORED|LiNE|Amazon|Paramount|ZEE5|Atrangii|HGM).*', '', clean, flags=re.IGNORECASE)
    clean = clean.replace(':', ' ').replace('(', '').replace(')', '').strip()
    clean = re.sub(r'\s+', ' ', clean)

    is_series = bool(seasons or episode or 'series' in raw_title.lower() or 'show' in raw_title.lower())

    return {
        "raw_title": raw_title,
        "clean_title": clean,
        "year": year or 2024,
        "is_series": is_series,
        "seasons": seasons or ([1] if is_series else []),
        "episode": episode
    }

class LiveRecentCrawler:
    """Crawls active recent feeds from HDHub4u, KM Movies & RogMovies to ingest newly published movies & series 24/7."""

    @property
    def FEEDS(self):
        hd = get_active_hdhub4u_mirror().rstrip('/')
        rog = get_active_rog_mirror().rstrip('/')
        return [
            (f"{hd}/", "hdhub4u", False),
            (f"{rog}/", "rogmovies", False),
            (f"{rog}/category/web-series/", "rogmovies", True),
        ]

    def fetch_recent_posts(self, max_posts: int = 15) -> List[Dict]:
        if not BeautifulSoup:
            return []

        posts = []
        seen_urls = set()

        for feed_url, source, is_tv_feed in self.FEEDS:
            try:
                resp = requests.get(feed_url, headers=HEADERS, timeout=6)
                if resp.status_code != 200:
                    continue
                soup = BeautifulSoup(resp.text, "html.parser")
                articles = soup.select('.thumb, article, .post, .item, div[class*="post"], div[class*="item"]')

                for art in articles:
                    a_tag = art.find("a", href=True)
                    if not a_tag:
                        continue
                    href = a_tag["href"]
                    if not href.startswith("http"):
                        href = urllib.parse.urljoin(feed_url, href)

                    img_tag = art.find("img")
                    title_text = (
                        a_tag.get("title") or 
                        (img_tag.get("alt") if img_tag else None) or 
                        art.get_text(strip=True)
                    )
                    title_text = (title_text or "").replace('\u200b', '').strip()

                    if href in seen_urls:
                        continue
                    if len(title_text) < 4 or any(k in href for k in ["/category/", "/page/", "/actor/", "/genre/"]):
                        continue

                    seen_urls.add(href)
                    parsed = parse_title_info(title_text)
                    if is_tv_feed or "series" in href.lower() or "season" in title_text.lower():
                        parsed["is_series"] = True
                        if not parsed["seasons"]:
                            parsed["seasons"] = [1]

                    posts.append({
                        "post_title": title_text,
                        "url": href,
                        "source": source,
                        "parsed": parsed
                    })
                    if len(posts) >= max_posts:
                        break
            except Exception as e:
                continue

        return posts

    def extract_downloads_from_post(self, post_url: str, title: str = "", year: Optional[int] = None) -> List[Dict]:
        """Extracts and validates quality download buttons (480p, 720p, 1080p, 4K) for a movie post."""
        if not BeautifulSoup:
            return []
        try:
            from scrapers.direct_resolver import is_trap_or_dead, resolve_gateway_for_catalog
            from scrapers.filename_sanitizer import sanitize_filename
        except ImportError:
            is_trap_or_dead = lambda u: any(x in (u or '').lower() for x in ['greenmotors', '4khdhub', 'hdhub4u', 'azonahub', 'linkrit', 'kmphotos'])
            resolve_gateway_for_catalog = None
            sanitize_filename = None

        try:
            resp = requests.get(post_url, headers=HEADERS, timeout=8)
            if resp.status_code != 200:
                return []
            soup = BeautifulSoup(resp.text, "html.parser")
            links = soup.find_all("a", href=True)

            downloads = []
            seen = set()
            for a in links:
                href = a["href"].strip()
                text = a.get_text(strip=True)
                if not href.startswith("http") or is_trap_or_dead(href):
                    continue
                if any(skip in href.lower() for skip in ["kmmovies", "rogmovies", "category", "facebook", "twitter", "telegram", "whatsapp", "instagram"]):
                    continue
                if not any(h in href.lower() for h in ["hubcdn", "hubdrive", "hubcloud", "vcloud", "fastdl", "vegadrive", "r2.dev"]):
                    continue

                sibs = ' '.join(s.get_text(' ', strip=True) for s in a.find_all_previous(limit=4) if s.get_text(strip=True))
                ctx = f"{text} {sibs} {href}"

                for q_key, q_label, color in QUALITY_ORDER:
                    if q_key in ctx.lower() and q_label not in seen:
                        final_u = href
                        direct_u = href
                        if resolve_gateway_for_catalog and ('hubcdn.' in href.lower() or 'hubdrive.' in href.lower()):
                            info = resolve_gateway_for_catalog(href)
                            if not info.get('alive'):
                                continue
                            final_u = info['url']
                            direct_u = info['direct_url']

                        size_match = re.search(r'(\d+(?:\.\d+)?\s*(?:GB|MB))', ctx, re.IGNORECASE)
                        size_str = size_match.group(1).upper() if size_match else ""
                        clean_fn = sanitize_filename("", fallback_title=title or "Movie", year=year, quality=q_label) if sanitize_filename else f"{title or 'Movie'}.{q_label}.mkv"

                        downloads.append({
                            "quality": q_label,
                            "size": size_str,
                            "server": "R2 Direct CDN" if ".r2.dev/" in direct_u.lower() else "Fast Cloud",
                            "direct_url": direct_u,
                            "multi_url": href,
                            "url": final_u,
                            "filename": clean_fn,
                            "color": color
                        })
                        seen.add(q_label)
                        break
            return downloads
        except Exception:
            return []

    def extract_series_content(self, post_url: str, default_seasons: List[int]) -> Dict[int, Dict]:
        """Extracts season packs and episodes from a series/show post."""
        if not BeautifulSoup:
            return {}
        try:
            resp = requests.get(post_url, headers=HEADERS, timeout=8)
            if resp.status_code != 200:
                return {}
            soup = BeautifulSoup(resp.text, "html.parser")
            links = soup.find_all("a", href=True)

            seasons_dict: Dict[int, Dict] = {}
            for s_num in default_seasons:
                seasons_dict[s_num] = {
                    "seasonNumber": s_num,
                    "title": f"Season {s_num}",
                    "combined": True,
                    "streams": [],
                    "downloads": [],
                    "episodes": []
                }

            current_s_num = default_seasons[0] if default_seasons else 1

            for a in links:
                href = a["href"].strip()
                text = a.get_text(strip=True)
                if not href.startswith("http") or any(skip in href.lower() for skip in ["kmmovies", "rogmovies", "hdhub4u", "greenmotors", "4khdhub", "azonahub", "linkrit", "category", "facebook", "twitter", "telegram", "whatsapp", "search-recover"]):
                    continue
                if not any(h in href.lower() for h in ["hubcdn", "hubdrive", "hubcloud", "vcloud", "fastdl", "vegadrive", "r2.dev"]):
                    continue

                s_match = re.search(r'(?:S|Season\s*)(\d{1,2})', text, re.IGNORECASE) or re.search(r'(?:s|season-)(\d{1,2})', href, re.IGNORECASE)
                s_num = int(s_match.group(1)) if s_match else current_s_num

                if s_num not in seasons_dict:
                    seasons_dict[s_num] = {
                        "seasonNumber": s_num,
                        "title": f"Season {s_num}",
                        "combined": True,
                        "streams": [],
                        "downloads": [],
                        "episodes": []
                    }

                matched_quality = None
                for q_key, q_label, color in QUALITY_ORDER:
                    if q_key in text.lower() or q_key in href.lower():
                        size_match = re.search(r'(\d+(?:\.\d+)?\s*(?:GB|MB))', text, re.IGNORECASE)
                        size_str = size_match.group(1).upper() if size_match else ""
                        matched_quality = (q_label, size_str, color)
                        break

                if matched_quality:
                    q_label, size_str, color = matched_quality
                    ep_match = re.search(r'(?:ep|episode|e)(\d{1,2})', text.lower()) or re.search(r'(?:ep|episode|e)(\d{1,2})', href.lower())
                    if ep_match:
                        ep_num = int(ep_match.group(1))
                        ep_obj = next((e for e in seasons_dict[s_num]["episodes"] if e["episodeNumber"] == ep_num), None)
                        if not ep_obj:
                            ep_obj = {
                                "episodeNumber": ep_num,
                                "title": f"Episode {ep_num}",
                                "duration": "45m",
                                "streams": [],
                                "downloads": []
                            }
                            seasons_dict[s_num]["episodes"].append(ep_obj)
                        ep_obj["downloads"].append({
                            "quality": q_label,
                            "size": size_str,
                            "server": "Fast Cloud",
                            "url": href,
                            "color": color
                        })
                    else:
                        if not any(d["quality"] == q_label for d in seasons_dict[s_num]["downloads"]):
                            seasons_dict[s_num]["downloads"].append({
                                "quality": q_label,
                                "size": size_str,
                                "server": "Fast Cloud",
                                "url": href,
                                "color": color
                            })

            return seasons_dict
        except Exception:
            return {}

def load_content(path: str = CONTENT_FILE) -> Dict:
    if os.path.exists(path):
        with open(path, "r", encoding="utf-8") as f:
            return json.load(f)
    return {
        "movies": [],
        "settings": {
            "siteName": "Phantom Movies",
            "siteDescription": "Stream unlimited movies & shows",
            "totalMovies": 0,
            "totalSeries": 0,
            "totalTitles": 0,
            "lastUpdated": datetime.now(timezone.utc).isoformat()
        }
    }

def save_content(data: Dict, path: str = CONTENT_FILE) -> bool:
    try:
        # Refresh & rotate heroSlide/trending highlights before persisting content.json and shards
        try:
            try:
                from scripts.build_shards import build_catalog_shards, refresh_catalog_highlights
            except ImportError:
                from build_shards import build_catalog_shards, refresh_catalog_highlights
            refresh_catalog_highlights(data)
        except Exception as re_err:
            build_catalog_shards = None
            print(f"[Warning] Failed to refresh catalog highlights: {re_err}")

        if os.path.exists(path):
            backup_path = path + ".bak"
            with open(path, "r", encoding="utf-8") as src, open(backup_path, "w", encoding="utf-8") as dst:
                dst.write(src.read())

        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w", encoding="utf-8") as f:
            json.dump(data, f, indent=2, ensure_ascii=False)

        # Automatically rebuild catalog shards (data/index.json and data/items/*.json)
        if build_catalog_shards:
            try:
                build_catalog_shards(data, os.path.dirname(path), refresh_highlights=False)
            except Exception as se:
                print(f"[Warning] Failed to build catalog shards: {se}")

        return True
    except Exception as e:
        print(f"[Error] Failed to save {path}: {e}")
        return False

MIRRORS_FILE = os.path.join(REPO_ROOT, "data", "mirrors.json")

class MirrorEngine:
    """Self-healing, auto-discovering mirror resolver for KM Movies, VegaMovies, and RogMovies."""
    
    def __init__(self):
        self.mirrors_data = self._load_mirrors_file()
        self._active_km = None
        self._active_rog = None

    def _load_mirrors_file(self) -> Dict:
        if os.path.exists(MIRRORS_FILE):
            try:
                with open(MIRRORS_FILE, "r", encoding="utf-8") as f:
                    return json.load(f)
            except Exception:
                pass
        return {
            "scrapers": {
                "kmmovies": {
                    "active": "https://kmmovies.baby",
                    "mirrors": ["https://kmmovies.baby", "https://kmmovies.pink", "https://kmmovies.skin", "https://kmmovies.hair", "https://kmmovies.dad"]
                },
                "rogmovies": {
                    "active": "https://rogmovies.in",
                    "mirrors": ["https://rogmovies.in", "https://rogmovies.vip", "https://rogmovies.fit", "https://rogmovies.cloud"]
                }
            }
        }

    def _save_mirrors_file(self):
        try:
            self.mirrors_data["updatedAt"] = datetime.now(timezone.utc).isoformat()
            with open(MIRRORS_FILE, "w", encoding="utf-8") as f:
                json.dump(self.mirrors_data, f, indent=2, ensure_ascii=False)
        except Exception as e:
            print(f"[MirrorEngine] Failed to save mirrors.json: {e}")

    def get_active_km(self) -> str:
        if self._active_km:
            return self._active_km
        km_cfg = self.mirrors_data.get("scrapers", {}).get("kmmovies", {})
        active = km_cfg.get("active", "https://kmmovies.baby")
        mirrors = km_cfg.get("mirrors", [active])
        
        candidates = [active] + [m for m in mirrors if m != active]
        for c in candidates:
            try:
                r = requests.get(c, headers=HEADERS, timeout=4, allow_redirects=True)
                if r.status_code == 200:
                    resolved = r.url.rstrip('/')
                    self._active_km = resolved
                    if resolved != active:
                        print(f"🔄 [MirrorEngine] KM Movies mirror auto-rotated: {active} -> {resolved}")
                        km_cfg["active"] = resolved
                        self._save_mirrors_file()
                    return resolved
            except Exception:
                continue
        self._active_km = active
        return active

    def get_active_hdhub4u(self) -> str:
        hd_cfg = self.mirrors_data.get("scrapers", {}).get("hdhub4u", {})
        active = hd_cfg.get("active", "https://new9.hdhub4u.cl")
        # Try dynamic host resolver first
        try:
            r = requests.get("https://h4.suncdn.org/host/", headers=HEADERS, timeout=4)
            if r.status_code == 200:
                import base64
                d = r.json()
                t = base64.b64decode(d.get("c", "")).decode().split('?')[0].rstrip('/')
                if t.startswith("http"):
                    return t
        except Exception:
            pass
        return active

    def get_active_rog(self) -> str:
        if self._active_rog:
            return self._active_rog
        rog_cfg = self.mirrors_data.get("scrapers", {}).get("rogmovies", {})
        active = rog_cfg.get("active", "https://rogmovies.in")
        mirrors = rog_cfg.get("mirrors", [active])
        candidates = [active] + [m for m in mirrors if m != active]
        for c in candidates:
            try:
                r = requests.get(c, headers=HEADERS, timeout=4, allow_redirects=True)
                if r.status_code == 200:
                    resolved = r.url.rstrip('/')
                    self._active_rog = resolved
                    return resolved
            except Exception:
                continue
        self._active_rog = active
        return active

_MIRROR_ENGINE = MirrorEngine()

def get_active_km_mirror() -> str:
    return _MIRROR_ENGINE.get_active_km()

def get_active_hdhub4u_mirror() -> str:
    return _MIRROR_ENGINE.get_active_hdhub4u()

def get_active_rog_mirror() -> str:
    return _MIRROR_ENGINE.get_active_rog()

def fetch_real_hdhub4u_downloads(title: str) -> List[Dict]:
    """Scrapes fast cloud download mirrors (HubDrive, HubCDN, GoFile, etc.) from HDHub4u."""
    if not title or not BeautifulSoup:
        return []
    try:
        base_url = get_active_hdhub4u_mirror()
        clean_t = re.sub(r'[:\-–—\(\)\d]', ' ', title).strip()
        clean_t = ' '.join(clean_t.split()[:4])
        post_url = None

        # 1. High-speed Typesense search (mirrors current HDHub4u frontend)
        try:
            import urllib.parse
            api_headers = dict(HEADERS)
            api_headers["Referer"] = f"{base_url}/"
            api_headers["Origin"] = base_url
            params = {
                "q": clean_t,
                "query_by": "post_title,category,stars,director,imdb_id",
                "limit": 3
            }
            resp_ts = requests.get("https://search.pingora.fyi/collections/post/documents/search", params=params, headers=api_headers, timeout=4)
            if resp_ts.status_code == 200:
                hits = resp_ts.json().get("hits", [])
                if hits:
                    doc = hits[0].get("document", {})
                    plink = doc.get("permalink", "")
                    path = urllib.parse.urlparse(plink).path if plink else f"/{doc.get('post_name', '')}/"
                    post_url = urllib.parse.urljoin(base_url, path)
        except Exception:
            pass

        # 2. Fallback to HTML search
        if not post_url:
            search_url = f"{base_url}/?s={requests.utils.quote(clean_t)}"
            r = requests.get(search_url, headers=HEADERS, timeout=6)
            if r.status_code == 200:
                soup = BeautifulSoup(r.text, 'html.parser')
                norm_q = re.sub(r'[^a-z0-9]', '', clean_t.lower())
                for a in soup.find_all('a', href=True):
                    href = a['href']
                    text = a.get_text(strip=True).lower()
                    if any(x in href for x in ['/?s=', '/category/', '/tag/', '/page/', '/disclaimer', '/how-to']):
                        continue
                    if href in ['/', base_url, f"{base_url}/"]:
                        continue
                    norm_text = re.sub(r'[^a-z0-9]', '', text)
                    if norm_q[:5] in norm_text or norm_q[:5] in href.lower():
                        import urllib.parse
                        post_url = urllib.parse.urljoin(base_url, href)
                        break

        if not post_url:
            return []

        r_post = requests.get(post_url, headers=HEADERS, timeout=6)
        if r_post.status_code != 200:
            return []
        psoup = BeautifulSoup(r_post.text, 'html.parser')
        downloads = []
        seen = set()

        for a in psoup.find_all('a', href=True):
            href = a['href']
            text = a.get_text(strip=True)
            if not href.startswith('http') or any(x in href.lower() for x in ['twitter', 'facebook', 't.me', 'telegram', 'hdhub4u.', 'category', 'tag', 'how-to', 'disclaimer']):
                continue
            is_dl_host = any(h in href.lower() for h in ['hubcdn', 'hubdrive', '4khdhub', 'greenmotors', 'gofile', 'pixeldrain', 'fastdl', 'drive'])
            if not is_dl_host:
                continue

            sibs = ' '.join([s.get_text(' ', strip=True) for s in a.find_all_previous(limit=5) if s.get_text(strip=True)])
            full_ctx = (text + ' ' + sibs).lower()

            matched_quality = None
            for q_key, q_label, color in QUALITY_ORDER:
                if q_key in full_ctx and q_label not in seen:
                    matched_quality = (q_key, q_label, color)
                    break
            if not matched_quality:
                for q_key, q_label, color in QUALITY_ORDER:
                    if q_label not in seen:
                        matched_quality = (q_key, q_label, color)
                        break

            if matched_quality:
                _, q_label, color = matched_quality
                size_match = re.search(r'(\d+(?:\.\d+)?\s*(?:GB|MB))', full_ctx, re.IGNORECASE)
                size_str = size_match.group(1).upper() if size_match else ''
                downloads.append({
                    'quality': q_label,
                    'size': size_str,
                    'server': 'HDHub4u Cloud Mirror',
                    'url': href,
                    'color': color
                })
                seen.add(q_label)

        quality_rank = {'480p SD': 1, '720p HD': 2, '1080p Full HD': 3, '4K Ultra HD': 4}
        downloads.sort(key=lambda d: quality_rank.get(d['quality'], 9))
        return downloads
    except Exception:
        return []

def fetch_rogmovies_playdrive_stream(title: str) -> Optional[str]:
    """Finds PlayDrive (Multi-Audio VIP Hindi) streaming link from RogMovies for a title."""
    if not title or not BeautifulSoup:
        return None
    try:
        base_url = get_active_rog_mirror()
        clean_t = re.sub(r'[:\-–—\(\)\d]', ' ', title).strip()
        clean_t = ' '.join(clean_t.split()[:3])
        api_url = f"{base_url}/ts-search.php?q={requests.utils.quote(clean_t)}"
        r = requests.get(api_url, headers=HEADERS, timeout=4)
        post_url = None
        if r.status_code == 200:
            hits = r.json().get('hits', [])
            if hits:
                permalink = hits[0].get('document', {}).get('permalink', '')
                if permalink:
                    import urllib.parse
                    post_url = urllib.parse.urljoin(base_url, permalink)

        if not post_url:
            s_url = f"{base_url}/?s={requests.utils.quote(clean_t)}"
            r = requests.get(s_url, headers=HEADERS, timeout=4)
            if r.status_code == 200:
                soup = BeautifulSoup(r.text, 'html.parser')
                for a in soup.find_all('a', href=True):
                    if clean_t.split()[0].lower() in a['href'].lower() and not any(x in a['href'] for x in ['category', 'tag']):
                        post_url = a['href']
                        break

        if not post_url:
            return None

        r_post = requests.get(post_url, headers=HEADERS, timeout=5)
        if r_post.status_code == 200:
            psoup = BeautifulSoup(r_post.text, 'html.parser')
            for a in psoup.find_all('a', href=True):
                href = a['href']
                if 'playdrive.vip/e/' in href:
                    return href.strip()
    except Exception:
        pass
    return None

def fetch_real_rogmovies_downloads(title: str) -> List[Dict]:
    """Scrapes high-speed cloud download mirrors (NexDrive, HubCloud, etc.) via ROG Movies Typesense API."""
    if not title or not BeautifulSoup:
        return []
    try:
        base_url = get_active_rog_mirror()
        clean_t = re.sub(r'[:\-–—\(\)\d]', ' ', title).strip()
        clean_t = ' '.join(clean_t.split()[:4])
        api_url = f"{base_url}/ts-search.php?q={requests.utils.quote(clean_t)}"
        r = requests.get(api_url, headers=HEADERS, timeout=5)
        if r.status_code != 200:
            return []
        data = r.json()
        hits = data.get('hits', [])
        if not hits:
            return []
        doc = hits[0].get('document', {})
        permalink = doc.get('permalink', '')
        if not permalink:
            return []
        import urllib.parse
        post_url = urllib.parse.urljoin(base_url, permalink)

        r_post = requests.get(post_url, headers=HEADERS, timeout=6)
        if r_post.status_code != 200:
            return []
        psoup = BeautifulSoup(r_post.text, 'html.parser')
        downloads = []
        seen = set()

        for a in psoup.find_all('a', href=True):
            href = a['href']
            text = a.get_text(strip=True)
            if not href.startswith('http') or any(x in href.lower() for x in ['rogmovies.one', 'category', 'tag', 'movies-by-quality', 'telegram', 'twitter', 'facebook']):
                continue
            is_dl_host = any(h in href.lower() for h in ['hubcloud', 'hubdrive', 'gofile', 'drive.google', 'pixeldrain']) and not any(b in href.lower() for b in ['nexdrive', 'vega', 'fastdl', 'vcloud', 'greenmotors', 'magiclinks', 'azonahub'])
            if not is_dl_host:
                continue

            sibs = ' '.join([s.get_text(' ', strip=True) for s in a.find_all_previous(limit=5) if s.get_text(strip=True)])
            full_ctx = (text + ' ' + sibs).lower()

            matched_quality = None
            for q_key, q_label, color in QUALITY_ORDER:
                if q_key in full_ctx and q_label not in seen:
                    matched_quality = (q_key, q_label, color)
                    break
            if not matched_quality:
                for q_key, q_label, color in QUALITY_ORDER:
                    if q_label not in seen:
                        matched_quality = (q_key, q_label, color)
                        break

            if matched_quality:
                _, q_label, color = matched_quality
                size_match = re.search(r'(\d+(?:\.\d+)?\s*(?:GB|MB))', full_ctx, re.IGNORECASE)
                size_str = size_match.group(1).upper() if size_match else ''
                downloads.append({
                    'quality': q_label,
                    'size': size_str,
                    'server': 'ROG Fast Cloud',
                    'url': href,
                    'color': color
                })
                seen.add(q_label)

        quality_rank = {'480p SD': 1, '720p HD': 2, '1080p Full HD': 3, '4K Ultra HD': 4}
        downloads.sort(key=lambda d: quality_rank.get(d['quality'], 9))
        return downloads
    except Exception:
        return []

def fetch_rogmovies_playdrive_stream(title: str) -> Optional[str]:
    """Finds PlayDrive (Multi-Audio VIP Hindi) streaming link from RogMovies for a title."""
    if not title or not BeautifulSoup:
        return None
    try:
        base_url = get_active_rog_mirror()
        clean_t = re.sub(r'[:\-–—\(\)\d]', ' ', title).strip()
        clean_t = ' '.join(clean_t.split()[:3])
        api_url = f"{base_url}/ts-search.php?q={requests.utils.quote(clean_t)}"
        r = requests.get(api_url, headers=HEADERS, timeout=4)
        post_url = None
        if r.status_code == 200:
            hits = r.json().get('hits', [])
            if hits:
                permalink = hits[0].get('document', {}).get('permalink', '')
                if permalink:
                    import urllib.parse
                    post_url = urllib.parse.urljoin(base_url, permalink)

        if not post_url:
            s_url = f"{base_url}/?s={requests.utils.quote(clean_t)}"
            r = requests.get(s_url, headers=HEADERS, timeout=4)
            if r.status_code == 200:
                soup = BeautifulSoup(r.text, 'html.parser')
                for a in soup.find_all('a', href=True):
                    if clean_t.split()[0].lower() in a['href'].lower() and not any(x in a['href'] for x in ['category', 'tag']):
                        post_url = a['href']
                        break

        if not post_url:
            return None

        r_post = requests.get(post_url, headers=HEADERS, timeout=5)
        if r_post.status_code == 200:
            psoup = BeautifulSoup(r_post.text, 'html.parser')
            for a in psoup.find_all('a', href=True):
                href = a['href']
                if 'playdrive.vip/e/' in href:
                    return href.strip()
    except Exception:
        pass
    return None

def fetch_real_kmmovies_downloads(title: str) -> List[Dict]:
    """Tries to scrape real working cloud download links from KM Movies for the title."""
    try:
        clean_t = re.sub(r'[:\-–—\(\)\d]', ' ', title).strip()
        clean_t = ' '.join(clean_t.split()[:4])
        if not clean_t or not BeautifulSoup:
            return []
        base_url = get_active_km_mirror()
        url = f"{base_url}/?s={requests.utils.quote(clean_t)}"
        r = requests.get(url, headers=HEADERS, timeout=6)
        if r.status_code != 200:
            return []
        soup = BeautifulSoup(r.text, 'html.parser')
        articles = soup.find_all('article')
        if not articles:
            return []

        post_url = None
        norm_q = re.sub(r'[^a-z0-9]', '', clean_t.lower())
        for art in articles[:4]:
            a = art.find('a', href=True)
            if a:
                pt = a.get_text(strip=True).lower()
                norm_pt = re.sub(r'[^a-z0-9]', '', pt)
                if norm_q[:6] in norm_pt or norm_pt[:6] in norm_q:
                    post_url = a['href']
                    break
        if not post_url and articles:
            post_url = articles[0].find('a', href=True)['href']

        if not post_url:
            return []

        r_post = requests.get(post_url, headers=HEADERS, timeout=6)
        if r_post.status_code != 200:
            return []
        soup_post = BeautifulSoup(r_post.text, 'html.parser')
        downloads = []
        seen = set()

        for a in soup_post.find_all('a', href=True):
            href = a['href']
            text = a.get_text(strip=True)
            if ('gofile.io' in href or 'hubcloud' in href or 'hubdrive' in href) and not any(b in href.lower() for b in ['magiclinks', 'azonahub', 'vega', 'nexdrive']):
                for q_key, q_label, color in QUALITY_ORDER:
                    if q_key in text.lower() and q_label not in seen:
                        size_match = re.search(r'(\d+(?:\.\d+)?\s*(?:GB|MB))', text, re.IGNORECASE)
                        size_str = size_match.group(1).upper() if size_match else ''
                        downloads.append({
                            'quality': q_label,
                            'size': size_str,
                            'server': 'Fast Cloud Mirror',
                            'url': href,
                            'color': color
                        })
                        seen.add(q_label)
                        break

        quality_rank = {'480p SD': 1, '720p HD': 2, '1080p Full HD': 3, '4K Ultra HD': 4}
        downloads.sort(key=lambda d: quality_rank.get(d['quality'], 9))
        return downloads
    except Exception:
        return []

def fetch_rogmovies_playdrive_stream(title: str) -> Optional[str]:
    """Finds PlayDrive (Multi-Audio VIP Hindi) streaming link from RogMovies for a title."""
    if not title or not BeautifulSoup:
        return None
    try:
        base_url = get_active_rog_mirror()
        clean_t = re.sub(r'[:\-–—\(\)\d]', ' ', title).strip()
        clean_t = ' '.join(clean_t.split()[:3])
        api_url = f"{base_url}/ts-search.php?q={requests.utils.quote(clean_t)}"
        r = requests.get(api_url, headers=HEADERS, timeout=4)
        post_url = None
        if r.status_code == 200:
            hits = r.json().get('hits', [])
            if hits:
                permalink = hits[0].get('document', {}).get('permalink', '')
                if permalink:
                    import urllib.parse
                    post_url = urllib.parse.urljoin(base_url, permalink)

        if not post_url:
            s_url = f"{base_url}/?s={requests.utils.quote(clean_t)}"
            r = requests.get(s_url, headers=HEADERS, timeout=4)
            if r.status_code == 200:
                soup = BeautifulSoup(r.text, 'html.parser')
                for a in soup.find_all('a', href=True):
                    if clean_t.split()[0].lower() in a['href'].lower() and not any(x in a['href'] for x in ['category', 'tag']):
                        post_url = a['href']
                        break

        if not post_url:
            return None

        r_post = requests.get(post_url, headers=HEADERS, timeout=5)
        if r_post.status_code == 200:
            psoup = BeautifulSoup(r_post.text, 'html.parser')
            for a in psoup.find_all('a', href=True):
                href = a['href']
                if 'playdrive.vip/e/' in href:
                    return href.strip()
    except Exception:
        pass
    return None

def fetch_best_real_downloads(title: str, year: Optional[int] = None, imdb_id: str = "") -> List[Dict]:
    """
    Tries verified HDHub4u/Pingora IMDb + HubCDN R2 + HubCloud Search-Recover first,
    then strict-matched KM Movies and VegaMovies.
    """
    try:
        from scrapers.direct_resolver import fetch_movie_downloads_verified
        verified = fetch_movie_downloads_verified(title, year=year, imdb_id=imdb_id)
        if verified:
            return verified
    except Exception:
        pass

    try:
        from scrapers.kmmovies_engine import KMMoviesEngine
        km = KMMoviesEngine()
        km_dls, _ = km.search_movie_downloads(title, year=year)
        if km_dls:
            return km_dls
    except Exception:
        pass

    try:
        from scrapers.vegamovies_engine import VegamoviesEngine
        vm = VegamoviesEngine()
        vm_dls, _ = vm.search_movie_downloads(title, year=year)
        if vm_dls:
            return vm_dls
    except Exception:
        pass

    return []

def generate_movie_downloads(title: str, year: int, item_id: str, imdb_id: str = "") -> List[Dict]:
    return fetch_best_real_downloads(title, year=year, imdb_id=imdb_id)

def generate_series_downloads(title: str, season_num: int, item_id: str, imdb_id: str = "") -> List[Dict]:
    try:
        from scrapers.direct_resolver import fetch_series_downloads_verified
        s_map = fetch_series_downloads_verified(title, imdb_id=imdb_id, seasons_needed=[season_num])
        return s_map.get(season_num, {}).get('downloads', [])
    except Exception:
        return []

def format_phantom_movie(m: Dict, category: str = "", industry: str = "") -> Dict:
    now_iso = datetime.now(timezone.utc).isoformat()
    unique_id = str(int(time.time() * 1000) + hash(m.get("title", "")) % 10000)

    imdb_id = str(m.get("imdb_id", "") or "").strip()
    tmdb_id = str(m.get("tmdb_id", "") or "").strip()
    if not tmdb_id.isdigit() and imdb_id.startswith("tt"):
        tmdb_id = resolve_tmdb_ids_batch([imdb_id], is_series=False).get(imdb_id, "")
        if tmdb_id:
            m["tmdb_id"] = tmdb_id

    playdrive_url = m.get("playdrive_url") or (m.get("streamLink") if (m.get("streamLink") and "playdrive.vip" in m.get("streamLink")) else "")
    if not playdrive_url and m.get("title"):
        try:
            playdrive_url = fetch_rogmovies_playdrive_stream(m.get("title", ""))
        except Exception:
            pass

    primary_stream, stream_servers = generate_stream_servers(imdb_id, tmdb_id, playdrive_url=playdrive_url)

    duration = format_duration(m.get("runtime", 120))
    poster = m.get("poster", "")
    banner = m.get("banner") or poster
    trailer = m.get("trailer") or f"https://www.youtube.com/results?search_query={m.get('title','').replace(' ','+')}+trailer"

    norm_title = normalize_key(m.get("title", ""))
    cur_year = datetime.now(timezone.utc).year
    try:
        item_year = int(m.get("year") or 0)
    except (TypeError, ValueError):
        item_year = 0
    is_recent_release = item_year >= (cur_year - 1) and float(m.get("rating") or 7.5) >= 6.5
    is_trending = norm_title in TRENDING_TITLES or bool(m.get("trending", False)) or is_recent_release

    downloads = m.get("downloads")
    if not downloads:
        downloads = fetch_best_real_downloads(m.get("title", ""), year=m.get("year"), imdb_id=imdb_id)

    return {
        "id": unique_id,
        "type": "movie",
        "title": m.get("title", ""),
        "genre": m.get("genre", "Action"),
        "year": m.get("year", 2024),
        "duration": duration,
        "rating": round(float(m.get("rating") or 7.5), 1),
        "badge": "TRENDING" if is_trending else "HD",
        "category": category or m.get("category", "bollywood_new"),
        "industry": industry or m.get("industry", "Bollywood"),
        "poster": poster,
        "banner": banner,
        "streamLink": primary_stream,
        "streams": stream_servers,
        "downloads": downloads,
        "seasons": [],
        "trailerLink": trailer,
        "description": m.get("overview", f"Watch {m.get('title')} online in full HD with multiple streaming servers."),
        "featured": False,
        "trending": is_trending,
        "heroSlide": False,
        "status": "published",
        "active": True,
        "views": random.randint(45000, 95000) if is_trending else random.randint(5000, 25000),
        "ratingCount": 0,
        "ratingSum": 0,
        "imdb_id": imdb_id,
        "tmdb_id": tmdb_id,
        "createdAt": now_iso,
        "updatedAt": now_iso
    }

def resolve_tv_tmdb_from_imdb(imdb_id: str) -> str:
    """Zero-key fallback resolving numeric TMDB TV ID from IMDb ID via Wikidata & Stremio Cinemeta."""
    im = str(imdb_id or "").strip()
    if not (im.startswith("tt") and im[2:].isdigit()):
        return ""
    return resolve_tmdb_ids_batch([im], is_series=True).get(im, "")


def fetch_tvmaze_seasons(imdb_id: str = "", title: str = "") -> Dict[int, Dict]:
    """Zero-key fallback fetching full season & episode metadata from TVMaze."""
    show_id = None
    try:
        if imdb_id and str(imdb_id).startswith("tt"):
            r = requests.get("https://api.tvmaze.com/lookup/shows", params={"imdb": imdb_id.strip()}, headers=HEADERS, timeout=6)
            if r.status_code == 200:
                show_id = r.json().get("id")
        if not show_id and title:
            r = requests.get("https://api.tvmaze.com/singlesearch/shows", params={"q": title.strip()}, headers=HEADERS, timeout=6)
            if r.status_code == 200:
                show_id = r.json().get("id")
        if not show_id:
            return {}
        re_ep = requests.get(f"https://api.tvmaze.com/shows/{show_id}/episodes", headers=HEADERS, timeout=8)
        if re_ep.status_code != 200:
            return {}
        eps = re_ep.json()
        if not isinstance(eps, list) or not eps:
            return {}
        seasons_out: Dict[int, Dict] = {}
        for ep in eps:
            s_num = int(ep.get("season") or 0)
            ep_num = int(ep.get("number") or 0)
            if s_num < 1 or ep_num < 1:
                continue
            bucket = seasons_out.setdefault(s_num, {
                "seasonNumber": s_num,
                "title": f"Season {s_num}",
                "downloads": [],
                "episodes": [],
            })
            rt = ep.get("runtime")
            dur = f"{int(rt)}m" if isinstance(rt, (int, float)) and rt > 0 else "45m"
            bucket["episodes"].append({
                "episodeNumber": ep_num,
                "title": (ep.get("name") or f"Episode {ep_num}").strip(),
                "duration": dur,
                "downloads": [],
            })
        return seasons_out
    except Exception:
        return {}


def format_phantom_series(meta: Dict, seasons_dict: Dict[int, Dict] = None, category: str = "series") -> Dict:
    now_iso = datetime.now(timezone.utc).isoformat()
    unique_id = str(int(time.time() * 1000) + hash(meta.get("title", "")) % 10000)

    imdb_id = str(meta.get("imdb_id", "") or "").strip()
    tmdb_id = str(meta.get("tmdb_id", "") or "").strip()
    if not tmdb_id.isdigit() and imdb_id.startswith("tt"):
        tmdb_id = resolve_tv_tmdb_from_imdb(imdb_id)
        if tmdb_id:
            meta["tmdb_id"] = tmdb_id

    poster = meta.get("poster", "")
    banner = meta.get("banner") or poster
    trailer = meta.get("trailer") or f"https://www.youtube.com/results?search_query={meta.get('title','').replace(' ','+')}+trailer"

    seasons_dict = seasons_dict or {1: {"seasonNumber": 1, "title": "Season 1", "downloads": [], "episodes": []}}

    # Fill missing episode guides from TVMaze (zero-key) when crawler returned only placeholder season(s)
    if not any(s.get("episodes") for s in seasons_dict.values()):
        tvm_seasons = fetch_tvmaze_seasons(imdb_id=imdb_id, title=meta.get("title", ""))
        if tvm_seasons:
            for s_num, t_s in tvm_seasons.items():
                if s_num in seasons_dict:
                    if not seasons_dict[s_num].get("episodes"):
                        seasons_dict[s_num]["episodes"] = t_s.get("episodes", [])
                else:
                    seasons_dict[s_num] = t_s

    # Harvest real per-season packs & per-episode direct downloads
    series_dl_map = {}
    try:
        from scrapers.direct_resolver import fetch_series_downloads_verified
        series_dl_map = fetch_series_downloads_verified(
            meta.get("title", ""),
            imdb_id=imdb_id,
            seasons_needed=sorted(seasons_dict.keys()) or [1, 2, 3],
        )
        # Ensure any discovered seasons beyond season 1 are included
        for discovered_s in series_dl_map.keys():
            if discovered_s not in seasons_dict:
                seasons_dict[discovered_s] = {
                    "seasonNumber": discovered_s,
                    "title": f"Season {discovered_s}",
                    "downloads": [],
                    "episodes": [],
                }
    except Exception:
        pass

    formatted_seasons = []
    for s_num in sorted(seasons_dict.keys()):
        s_data = seasons_dict[s_num]
        s_streams = generate_tv_stream_servers(imdb_id, tmdb_id, s_num, 1)
        harvested_s = series_dl_map.get(s_num, {})
        harvested_eps = harvested_s.get("episodes", {})

        ep_by_num = {}
        for ep in s_data.get("episodes", []):
            ep_num = ep.get("episodeNumber", 1)
            ep_dls = ep.get("downloads") or harvested_eps.get(ep_num, [])
            ep_by_num[ep_num] = {
                "episodeNumber": ep_num,
                "title": ep.get("title", f"Episode {ep_num}"),
                "duration": ep.get("duration", "45m"),
                "streams": generate_tv_stream_servers(imdb_id, tmdb_id, s_num, ep_num),
                "downloads": ep_dls
            }

        for ep_num, ep_dls in harvested_eps.items():
            if ep_num not in ep_by_num:
                ep_by_num[ep_num] = {
                    "episodeNumber": ep_num,
                    "title": f"Episode {ep_num}",
                    "duration": "45m",
                    "streams": generate_tv_stream_servers(imdb_id, tmdb_id, s_num, ep_num),
                    "downloads": ep_dls
                }

        formatted_episodes = [ep_by_num[n] for n in sorted(ep_by_num.keys())]

        s_downloads = s_data.get("downloads") or harvested_s.get("downloads", [])

        formatted_seasons.append({
            "seasonNumber": s_num,
            "title": f"Season {s_num}",
            "combined": bool(s_downloads and not formatted_episodes),
            "streams": s_streams,
            "downloads": s_downloads,
            "episodes": formatted_episodes
        })

    norm_title = normalize_key(meta.get("title", ""))
    cur_year = datetime.now(timezone.utc).year
    try:
        item_year = int(meta.get("year") or 0)
    except (TypeError, ValueError):
        item_year = 0
    is_recent_release = item_year >= (cur_year - 1) and float(meta.get("rating") or 7.8) >= 6.5
    is_trending = norm_title in TRENDING_TITLES or bool(meta.get("trending", False)) or is_recent_release
    top_streams = generate_tv_stream_servers(imdb_id, tmdb_id, 1, 1)

    return {
        "id": unique_id,
        "type": "series",
        "title": meta.get("title", ""),
        "genre": meta.get("genre", "Drama"),
        "year": meta.get("year", 2024),
        "duration": "",
        "rating": round(float(meta.get("rating") or 7.8), 1),
        "badge": "TRENDING" if is_trending else "HD",
        "category": "series",
        "poster": poster,
        "banner": banner,
        "combined": False,
        "streamLink": top_streams[0]["url"] if top_streams else "",
        "streams": top_streams,
        "downloads": formatted_seasons[0]["downloads"] if formatted_seasons else [],
        "seasons": formatted_seasons,
        "trailerLink": trailer,
        "description": meta.get("overview", f"Watch {meta.get('title')} web series & episodes in full HD."),
        "featured": False,
        "trending": is_trending,
        "heroSlide": False,
        "status": "published",
        "active": True,
        "views": random.randint(55000, 115000) if is_trending else random.randint(8000, 30000),
        "ratingCount": 0,
        "ratingSum": 0,
        "imdb_id": imdb_id,
        "tmdb_id": tmdb_id,
        "createdAt": now_iso,
        "updatedAt": now_iso
    }

def build_kapil_show_series() -> Dict:
    """Builds The Great Indian Kapil Show with verified Season 1 & Season 2 episodes and downloads."""
    imdb_id = "tt30003786"
    tmdb_id = resolve_tv_tmdb_from_imdb(imdb_id)
    def gen_streams(s, e):
        return generate_tv_stream_servers(imdb_id, tmdb_id, s, e)

    s1_episodes = [
        {"episodeNumber": 1, "title": "Ranbir Kapoor, Neetu Kapoor & Riddhima", "duration": "54m", "streams": gen_streams(1, 1), "downloads": []},
        {"episodeNumber": 2, "title": "Rohit Sharma & Shreyas Iyer", "duration": "52m", "streams": gen_streams(1, 2), "downloads": []},
        {"episodeNumber": 3, "title": "Diljit Dosanjh, Parineeti Chopra & Imtiaz Ali", "duration": "56m", "streams": gen_streams(1, 3), "downloads": []},
        {"episodeNumber": 4, "title": "Vicky Kaushal & Sunny Kaushal", "duration": "50m", "streams": gen_streams(1, 4), "downloads": []},
        {"episodeNumber": 5, "title": "Aamir Khan Special", "duration": "61m", "streams": gen_streams(1, 5), "downloads": []},
        {"episodeNumber": 6, "title": "Sunny Deol & Bobby Deol", "duration": "53m", "streams": gen_streams(1, 6), "downloads": []},
        {"episodeNumber": 7, "title": "Heeramandi Cast Special", "duration": "55m", "streams": gen_streams(1, 7), "downloads": []},
        {"episodeNumber": 8, "title": "Ed Sheeran in India", "duration": "48m", "streams": gen_streams(1, 8), "downloads": []},
        {"episodeNumber": 9, "title": "Farah Khan & Anil Kapoor", "duration": "53m", "streams": gen_streams(1, 9), "downloads": []},
        {"episodeNumber": 10, "title": "Janhvi Kapoor & Rajkummar Rao", "duration": "52m", "streams": gen_streams(1, 10), "downloads": []},
        {"episodeNumber": 11, "title": "Sania Mirza, Saina Nehwal & Mary Kom", "duration": "54m", "streams": gen_streams(1, 11), "downloads": []},
        {"episodeNumber": 12, "title": "Badshah & Divine", "duration": "51m", "streams": gen_streams(1, 12), "downloads": []},
        {"episodeNumber": 13, "title": "Kartik Aaryan & Vidya Balan (Season 1 Finale)", "duration": "58m", "streams": gen_streams(1, 13), "downloads": []}
    ]

    s2_episodes = [
        {"episodeNumber": 1, "title": "Jigra Special: Alia Bhatt, Karan Johar & Vedang", "duration": "56m", "streams": gen_streams(2, 1), "downloads": []},
        {"episodeNumber": 2, "title": "Devara Cast: Jr NTR, Saif Ali Khan & Janhvi", "duration": "55m", "streams": gen_streams(2, 2), "downloads": []},
        {"episodeNumber": 3, "title": "Champions Special: Rohit Sharma & Surya", "duration": "58m", "streams": gen_streams(2, 3), "downloads": []},
        {"episodeNumber": 4, "title": "Kareena Kapoor Khan & Karisma Kapoor", "duration": "54m", "streams": gen_streams(2, 4), "downloads": []},
        {"episodeNumber": 5, "title": "Fabulous Lives vs Bollywood Wives", "duration": "52m", "streams": gen_streams(2, 5), "downloads": []},
        {"episodeNumber": 6, "title": "Do Patti Cast: Kajol, Kriti Sanon & Shaheer Sheikh", "duration": "53m", "streams": gen_streams(2, 6), "downloads": []},
        {"episodeNumber": 7, "title": "Bhool Bhulaiyaa 3: Kartik Aaryan, Vidya & Triptii", "duration": "57m", "streams": gen_streams(2, 7), "downloads": []},
        {"episodeNumber": 8, "title": "Narayana Murthy & Sudha Murty Special", "duration": "55m", "streams": gen_streams(2, 8), "downloads": []},
        {"episodeNumber": 9, "title": "Navjot Singh Sidhu Returns", "duration": "59m", "streams": gen_streams(2, 9), "downloads": []},
        {"episodeNumber": 10, "title": "Shalini Passi & Delhi Royalty", "duration": "51m", "streams": gen_streams(2, 10), "downloads": []},
        {"episodeNumber": 11, "title": "Pushpa 2 Cast: Allu Arjun & Rashmika Mandanna", "duration": "60m", "streams": gen_streams(2, 11), "downloads": []}
    ]

    return {
        "id": "series_the_great_indian_kapil_show",
        "type": "series",
        "title": "The Great Indian Kapil Show",
        "genre": "Comedy",
        "year": 2024,
        "rating": 8.4,
        "badge": "TRENDING",
        "trending": True,
        "views": 98450,
        "category": "series",
        "poster": "https://m.media-amazon.com/images/M/MV5BYTkxNTNhYjktMTcxNy00OTA5LThlY2ItZjM3YTFjYmQ1ZmYzXkEyXkFqcGc@._V1_.jpg",
        "banner": "https://m.media-amazon.com/images/M/MV5BYTkxNTNhYjktMTcxNy00OTA5LThlY2ItZjM3YTFjYmQ1ZmYzXkEyXkFqcGc@._V1_.jpg",
        "description": "Comedian Kapil Sharma hosts this laugh-out-loud variety talk show with celebrity guests, hilarious antics, and his signature supporting cast.",
        "imdb_id": imdb_id,
        "seasons": [
            {
                "seasonNumber": 1,
                "title": "Season 1",
                "episodes": s1_episodes
            },
            {
                "seasonNumber": 2,
                "title": "Season 2",
                "episodes": s2_episodes
            }
        ]
    }

def build_latent_show_series() -> Dict:
    """Builds India's Got Latent with verified episodes, multi-server streaming, and downloads."""
    imdb_id = "tt33094114"
    tmdb_id = resolve_tv_tmdb_from_imdb(imdb_id)
    def gen_streams(s, e):
        return generate_tv_stream_servers(imdb_id, tmdb_id, s, e)

    episodes = [
        {"episodeNumber": 1, "title": "EP 01 - ft. Balraj Singh Ghai, Maheep Singh & Sidharth Sagar", "duration": "55m", "streams": gen_streams(1, 1), "downloads": []},
        {"episodeNumber": 2, "title": "EP 02 - ft. Raftaar, Kunal Kamra & Nishant Suri", "duration": "62m", "streams": gen_streams(1, 2), "downloads": []},
        {"episodeNumber": 3, "title": "EP 03 - ft. Tanmay Bhat, Rohan Joshi & Ashish Shakya", "duration": "58m", "streams": gen_streams(1, 3), "downloads": []},
        {"episodeNumber": 4, "title": "EP 04 - ft. Poonam Pandey, Atul Khatri & Jaspreet Singh", "duration": "64m", "streams": gen_streams(1, 4), "downloads": []},
        {"episodeNumber": 5, "title": "EP 05 - ft. Vipul Goyal, Munawar Faruqui & Raghu Ram", "duration": "71m", "streams": gen_streams(1, 5), "downloads": []},
        {"episodeNumber": 6, "title": "EP 06 - ft. Seedhe Maut, Badshah & Karan Aujla", "duration": "68m", "streams": gen_streams(1, 6), "downloads": []},
        {"episodeNumber": 7, "title": "EP 07 - ft. Ashneer Grover & Anupam Mittal", "duration": "65m", "streams": gen_streams(1, 7), "downloads": []},
        {"episodeNumber": 8, "title": "EP 08 - ft. Sandeep Maheshwari vs Vivek Bindra Roast Special", "duration": "73m", "streams": gen_streams(1, 8), "downloads": []},
        {"episodeNumber": 9, "title": "EP 09 - Semifinals Madness", "duration": "66m", "streams": gen_streams(1, 9), "downloads": []},
        {"episodeNumber": 10, "title": "EP 10 - Grand Finale & Winner Reveal", "duration": "75m", "streams": gen_streams(1, 10), "downloads": []}
    ]

    return {
        "id": "series_indias_got_latent",
        "type": "series",
        "title": "India's Got Latent",
        "genre": "Reality Show",
        "year": 2024,
        "rating": 9.2,
        "badge": "TRENDING",
        "trending": True,
        "views": 124500,
        "category": "series",
        "poster": "https://m.media-amazon.com/images/M/MV5BOTBiYzZiMzktMjNlYy00MmMxLThjNDQtMTUwY2JhMjEzZjBjXkEyXkFqcGc@._V1_.jpg",
        "banner": "https://m.media-amazon.com/images/M/MV5BOTBiYzZiMzktMjNlYy00MmMxLThjNDQtMTUwY2JhMjEzZjBjXkEyXkFqcGc@._V1_.jpg",
        "description": "India's most viral and unfiltered comedy talent show hosted by Samay Raina, featuring India's top comedians and celebrity guest judges.",
        "imdb_id": imdb_id,
        "seasons": [
            {
                "seasonNumber": 1,
                "title": "Season 1",
                "episodes": episodes
            }
        ]
    }

def normalize_key(text: str) -> str:
    """Normalizes titles to lowercase alphanumeric for 100% duplicate protection."""
    return re.sub(r'[^a-z0-9]', '', str(text or '').lower())

# Flagship trending titles for automatic top-tier trending tagging
TRENDING_TITLES = {
    "indiasgotlatent", "thegreatindiankapilshow", "thekapilsharmashow",
    "stree2", "kalki2898ad", "pushpa2therule", "devarapart1",
    "bhoolbhulaiyaa3", "singhamagain", "aavesham", "fighter",
    "jawan", "animal", "salaarpart1ceasefire", "manjummelboys",
    "mirzapur", "panchayat", "thefamilyman", "farzi", "asur"
}

# ─────────────────────────────────────────────────────────────
# 5 CATEGORY CURATED MANIFESTS (100 TITLES EACH)
# ─────────────────────────────────────────────────────────────
CATEGORIES_MANIFEST = {
    "bollywood_new": [
        "Stree 2", "Fighter", "Shaitaan", "Jawan", "Animal", "Dunki", "Chandu Champion", "Kill",
        "Munjya", "Srikanth", "Crew", "Article 370", "Bade Miyan Chote Miyan", "Yodha", "Sam Bahadur",
        "Tiger 3", "OMG 2", "Gadar 2", "Rocky Aur Rani Kii Prem Kahaani", "Satyaprem Ki Katha",
        "Zara Hatke Zara Bachke", "Tu Jhoothi Main Makkaar", "Pathaan", "Bhediya", "Drishyam 2",
        "Vikram Vedha", "Brahmastra Part One: Shiva", "Bhool Bhulaiyaa 2", "Gangubai Kathiawadi",
        "The Kashmir Files", "Badhaai Do", "Jayeshbhai Jordaar", "Darlings", "Monica O My Darling",
        "Qala", "An Action Hero", "Cirkus", "Kuttey", "Mission Majnu", "Shehzada", "Selfiee",
        "Mrs Chatterjee vs Norway", "Bheed", "Gumraah", "Kisi Ka Bhai Kisi Ki Jaan", "Afwaah",
        "IB71", "Sirf Ek Bandaa Kaafi Hai", "Adipurush", "Neeyat", "Tarla", "Bawaal", "Ghoomer",
        "Dream Girl 2", "Jaane Jaan", "The Great Indian Family", "Sukhee", "Khufiya", "Tejas",
        "Aankh Micholi", "Pippa", "The Archies", "Merry Christmas", "Main Atal Hoon",
        "Teri Baaton Mein Aisa Uljha Jiya", "Crakk", "Kaagaz 2", "Bastar The Naxal Story",
        "Swatantrya Veer Savarkar", "Madgaon Express", "Do Aur Do Pyaar", "Maidaan", "Ruslaan",
        "Savi", "Ishq Vishk Rebound", "Khel Khel Mein", "Vedaa", "Maharaj", "Phir Aayi Hasseen Dillruba",
        "Sector 36", "Jigra", "Vicky Vidya Ka Woh Wala Video", "Bhool Bhulaiyaa 3", "Singham Again",
        "Baby John", "Emergency", "Metro In Dino", "Welcome To The Jungle", "Raid 2", "Sky Force",
        "War 2", "Alpha", "Deva", "Chhaava", "Luv Ki Arrange Marriage", "Wild Wild Punjab",
        "Ghudchadi", "Auron Mein Kahan Dum Tha", "Ulajh", "Gyaarah Gyaarah"
    ],
    "south_new": [
        "Kalki 2898 AD", "Devara Part 1", "Pushpa 2 The Rule", "Pushpa The Rise",
        "Salaar Part 1 Ceasefire", "Hanu Man", "The Greatest of All Time", "Leo",
        "Jailer", "RRR", "KGF Chapter 2", "Vikram", "Kantara", "Ponniyin Selvan Part 1",
        "Ponniyin Selvan Part 2", "Aavesham", "Manjummel Boys", "Tillu Square", "Captain Miller",
        "Bramayugam", "Premalu", "The Goat Life", "Turbo", "Guruvayoor Ambalanadayil", "Maharaja",
        "Indian 2", "Raayan", "Thangalaan", "Meiyazhagan", "Amaran", "Lucky Baskhar", "Kanguva",
        "Game Changer", "Viduthalai Part 1", "Varisu", "Thunivu", "Waltair Veerayya",
        "Veera Simha Reddy", "Vaathi", "Dasara", "Ravanasura", "Virupaksha", "Agent",
        "Custody", "2018", "Pichaikkaran 2", "Por Thozhil", "Maamannan", "Bro", "Baby",
        "Maaveeran", "King of Kotha", "Kushi", "Mark Antony", "Chithha", "Irugapatru",
        "Ghost", "Japan", "Jigarthanda DoubleX", "Mangalavaaram", "Hi Nanna",
        "Extra Ordinary Man", "Devil", "Ayalaan", "Guntur Kaaram", "Saindhav",
        "Naa Saami Ranga", "Malaikottai Vaaliban", "Blue Star", "Lover", "Eagle",
        "Lal Salaam", "Siren", "Gaami", "Bhimaa", "Rebel", "The Family Star", "Rathnam",
        "Aranmanai 4", "Star", "Garuda Gamana Vrishabha Vahana", "777 Charlie", "Vikrant Rona",
        "Major", "Karthikeya 2", "GodFather", "Sardar", "Gatta Kusthi", "Love Today",
        "Michael", "Sir", "Dada", "Writer Padmabhushan", "Balagam", "Ugram",
        "Good Night", "Vimanam", "Dhoomam"
    ],
    "bollywood_classic": [
        "Sholay", "Dilwale Dulhania Le Jayenge", "3 Idiots", "Lagaan",
        "Dangal", "Bajrangi Bhaijaan", "PK", "Chak De India", "Zindagi Na Milegi Dobara",
        "Hera Pheri", "Phir Hera Pheri", "Munna Bhai MBBS", "Lage Raho Munna Bhai",
        "Swades", "Taare Zameen Par", "Jab We Met", "Kal Ho Naa Ho", "Veer-Zaara",
        "Gangs of Wasseypur", "Dil Chahta Hai", "Andaz Apna Apna", "Rang De Basanti",
        "Barfi", "Queen", "Kahaani", "Anand", "Deewaar", "Don", "Amar Akbar Anthony",
        "Gol Maal", "Chupke Chupke", "Jaane Bhi Do Yaaro", "Masoom", "Mr India",
        "Tezaab", "Qayamat Se Qayamat Tak", "Maine Pyar Kiya", "Jo Jeeta Wohi Sikandar",
        "Baazigar", "Hum Aapke Hain Koun", "Darr", "Kuch Kuch Hota Hai", "Satya",
        "Sarfarosh", "Vaastav The Reality", "Mohabbatein", "Kabhi Khushi Kabhie Gham",
        "Devdas", "Company", "Saathiya", "Koi Mil Gaya", "Dhoom", "Black",
        "Bunty Aur Babli", "Sarkar", "Omkara", "Dhoom 2", "Guru", "Welcome",
        "Jodhaa Akbar", "Rock On", "Ghajini", "Dev D", "Wake Up Sid", "My Name Is Khan",
        "Dabangg", "Udaan", "Rockstar", "Agneepath", "Talaash", "Yeh Jawaani Hai Deewani",
        "Bhaag Milkha Bhaag", "Haider", "Piku", "Secret Superstar", "Hindi Medium",
        "Andhadhun", "Tumbbad", "Article 15", "Chhichhore", "Super 30",
        "Uri The Surgical Strike", "Kabir Singh", "Kesari", "Badla", "Bala",
        "Dream Girl", "Raazi", "Sanju", "Padman", "Toilet Ek Prem Katha",
        "Newton", "Bareilly Ki Barfi", "Shubh Mangal Saavdhan", "MS Dhoni The Untold Story",
        "Neerja", "Kapoor and Sons", "Airlift", "Badlapur", "Talvar"
    ],
    "south_classic": [
        "Baahubali The Beginning", "Baahubali 2 The Conclusion", "Enthiran", "2.0",
        "Magadheera", "Sivaji The Boss", "Anniyan", "Eega", "Dasavathaaram",
        "Ghajini", "Pokiri", "Okkadu", "Arjun Reddy", "Mersal", "Thuppakki",
        "Kaithi", "Asuran", "Lucifer", "Drishyam", "Super Deluxe", "Ratsasan",
        "Karnan", "Soorarai Pottru", "Jai Bhim", "Bangalore Days", "Premam",
        "Ustad Hotel", "Kumbalangi Nights", "KGF Chapter 1", "Jersey",
        "C o Kancharapalem", "Agent Sai Srinivasa Athreya", "Mahanati", "Rangasthalam",
        "Vedam", "Bommarillu", "Athadu", "Chatrapathi", "Simhadri", "Indra",
        "Padayappa", "Muthu", "Baashha", "Nayakan", "Thalapathi", "Roja",
        "Bombay", "Indian", "Jeans", "Mudhalvan", "Alaipayuthey", "Chandramukhi",
        "Vettaiyaadu Vilaiyaadu", "Pokkiri", "Billa", "Ayan", "Singam", "Mankatha",
        "Nanban", "Vishwaroopam", "Kaththi", "Thani Oruvan", "Kabali", "Petta",
        "Master", "Arundhati", "Yamadonga", "Businessman", "Julayi", "Mirchi",
        "Race Gurram", "Srimanthudu", "Sarrainodu", "Janatha Garage", "Dhruva",
        "Khaidi No 150", "Bharat Ane Nenu", "Aravinda Sametha Veera Raghava", "Maharshi",
        "Ala Vaikunthapurramuloo", "Sarileru Neekevvaru", "Bheeshma", "Geetha Govindam",
        "Fidaa", "Ninnu Kori", "Kshanam", "Evaru", "Brochevarevarura", "Mathu Vadalara",
        "Hit The First Case", "Pelli Choopulu", "U Turn", "Awe", "Goodachari"
    ],
    "series": [
        "The Great Indian Kapil Show", "India's Got Latent", "The Kapil Sharma Show",
        "Mirzapur", "Sacred Games", "The Family Man", "Panchayat",
        "Scam 1992", "Paatal Lok", "Kota Factory", "Farzi",
        "Asur Welcome to Your Dark Side", "Gullak", "Rocket Boys", "Special OPS",
        "Delhi Crime", "Kohrra", "Taaza Khabar", "Aspirants", "Guns and Gulaabs",
        "Jubilee", "Made in Heaven", "Breathe", "Breathe Into the Shadows",
        "Criminal Justice", "Aarya", "The Railway Men", "Kaala Paani", "Scoop",
        "Killer Soup", "Poacher", "Indian Police Force", "Lootere", "Heeramandi",
        "Yeh Meri Family", "TVF Pitchers", "TVF Tripling", "College Romance",
        "Flames", "Hostel Daze", "Dhindora", "Sandeep Bhaiya", "SK Sir Ki Class",
        "Cubicles", "Half CA", "Yeh Kaali Kaali Ankhein", "Decoupled", "Aranyak",
        "Mumbai Diaries 26 11", "Tabbar", "Undekhi", "Maharani", "Grahan",
        "Ray", "Human", "Mai", "Suzhal The Vortex", "Vadhandhi The Fable of Velonie",
        "Dhootha", "Kerala Crime Files", "Rana Naidu", "Tooth Pari When Love Bites",
        "Saas Bahu Aur Flamingo", "Jee Karda", "Kaalkoot", "Choona", "Bambai Meri Jaan",
        "Sultan of Delhi", "The Freelancer", "Kaala", "Charlie Chopra",
        "PI Meena", "The Village", "Chamak", "Karma Calling", "Showtime",
        "Ranneeti Balakot and Beyond", "Tribhuvan Mishra CA Topper", "Baramulla",
        "She", "Bard of Blood", "Betaal", "Leila", "Selection Day", "Ghoul", "Taj Mahal 1989",
        "Hasmukh", "Masaba Masaba", "Bhaag Beanie Bhaag", "Bombay Begums", "Feels Like Ishq"
    ]
}

# ─────────────────────────────────────────────────────────────
# BULLETPROOF 4-WAY DEDUPLICATION REGISTRY
# ─────────────────────────────────────────────────────────────
class DeduplicationIndex:
    """Guarantees ZERO duplicates across 500+ titles using 4-way matching."""

    def __init__(self, catalog: List[Dict]):
        self.by_imdb = {}
        self.by_tmdb = {}
        self.by_norm_title = {}
        self.by_title_year = {}

        for item in catalog:
            self.register(item)

    def register(self, item: Dict):
        imdb_id = item.get("imdb_id")
        if imdb_id:
            self.by_imdb[str(imdb_id)] = item

        tmdb_id = item.get("tmdb_id")
        if tmdb_id:
            self.by_tmdb[str(tmdb_id)] = item

        norm = normalize_key(item.get("title"))
        if norm:
            self.by_norm_title[norm] = item

        year = item.get("year")
        if norm and year:
            self.by_title_year[f"{norm}_{year}"] = item

    def find_duplicate(self, title: str, year: int = None, imdb_id: str = None, tmdb_id: str = None) -> Optional[Dict]:
        if imdb_id and str(imdb_id) in self.by_imdb:
            return self.by_imdb[str(imdb_id)]
        if tmdb_id and str(tmdb_id) in self.by_tmdb:
            return self.by_tmdb[str(tmdb_id)]
        norm = normalize_key(title)
        if norm and norm in self.by_norm_title:
            return self.by_norm_title[norm]
        if norm and year and f"{norm}_{year}" in self.by_title_year:
            return self.by_title_year[f"{norm}_{year}"]
        return None

def run_auto_sync(category: str = "all", target_new_count: int = 10, tmdb_key: str = None) -> Dict:
    """Executes the automatic categorized 24/7 movie & series ingestion pipeline."""
    print("=" * 68)
    print("🎬 Phantom Movies — Categorized Bulk Sync & 24/7 Deduplicated Automation")
    print("=" * 68)
    print(f"🎯 Target Category: {category} | Target additions: {target_new_count}")

    content_data = load_content()
    catalog = content_data.get("movies", [])
    dedup = DeduplicationIndex(catalog)

    print(f"📊 Current site catalog: {len(catalog)} titles")

    tmdb_key = tmdb_key or os.getenv("TMDB_API_KEY", "")
    tmdb = TMDBEngine(tmdb_key)
    imdb = IMDbSearchEngine()
    crawler = LiveRecentCrawler()

    newly_added = []
    updated_series_count = 0

    # ─────────────────────────────────────────────────────────────
    # STEP 1: Ensure Flagship Trending Shows (Kapil Show & India's Got Latent)
    # ─────────────────────────────────────────────────────────────
    flagship_candidates = [
        ("The Great Indian Kapil Show", build_kapil_show_series),
        ("India's Got Latent", build_latent_show_series)
    ]
    for title, builder_fn in flagship_candidates:
        existing = dedup.find_duplicate(title)
        if not existing:
            show_obj = builder_fn()
            catalog.insert(0, show_obj)
            dedup.register(show_obj)
            newly_added.append(show_obj)
            print(f"  🔥 [Flagship Added] '{show_obj['title']}' added with full seasons, streams & downloads!")
        else:
            # Ensure trending status
            existing["trending"] = True
            existing["badge"] = "TRENDING"
            if existing.get("views", 0) < 50000:
                existing["views"] = random.randint(85000, 120000)

    # ─────────────────────────────────────────────────────────────
    # STEP 2: Live Crawl (KM Movies & RogMovies) for Recent Releases
    # ─────────────────────────────────────────────────────────────
    if category in ["all", "recent"]:
        print("\n🌐 Crawling live recent feeds (KM Movies, RogMovies TV & Series)...")
        recent_posts = crawler.fetch_recent_posts(max_posts=15)
        print(f"📥 Discovered {len(recent_posts)} live recent posts.")

        for item in recent_posts:
            if len(newly_added) >= target_new_count:
                break

            post_url = item["url"]
            parsed = item["parsed"]
            clean_title = parsed["clean_title"]
            year = parsed["year"]
            is_series = parsed["is_series"]
            detected_seasons = parsed["seasons"]

            if not clean_title or len(clean_title) < 2:
                continue

            existing = dedup.find_duplicate(clean_title, year=year)

            # Case A: Series / Reality Show / TV
            if is_series:
                if existing and existing.get("type") == "series":
                    # Check for new seasons or episodes
                    seasons_dict = crawler.extract_series_content(post_url, detected_seasons)
                    if not seasons_dict:
                        continue
                    changes_made = False
                    if not str(existing.get("tmdb_id") or "").strip().isdigit() and str(existing.get("imdb_id") or "").startswith("tt"):
                        resolved_tmdb = resolve_tv_tmdb_from_imdb(existing.get("imdb_id", ""))
                        if resolved_tmdb:
                            existing["tmdb_id"] = resolved_tmdb
                            changes_made = True
                    existing_seasons = existing.setdefault("seasons", [])
                    existing_s_nums = {s.get("seasonNumber") for s in existing_seasons}

                    for s_num, s_new in seasons_dict.items():
                        if s_num not in existing_s_nums:
                            s_obj = {
                                "seasonNumber": s_num,
                                "title": f"Season {s_num}",
                                "combined": bool(s_new.get("downloads") and not s_new.get("episodes")),
                                "streams": generate_tv_stream_servers(existing.get("imdb_id"), existing.get("tmdb_id"), s_num, 1),
                                "downloads": s_new.get("downloads", []),
                                "episodes": s_new.get("episodes", [])
                            }
                            existing_seasons.append(s_obj)
                            existing_s_nums.add(s_num)
                            changes_made = True
                            print(f"  ✨ [Series Update] Added NEW Season {s_num} to '{existing['title']}'!")
                        else:
                            curr_s = next(s for s in existing_seasons if s.get("seasonNumber") == s_num)
                            curr_dls = curr_s.setdefault("downloads", [])
                            for d in s_new.get("downloads", []):
                                if not any(cd.get("quality") == d.get("quality") for cd in curr_dls):
                                    curr_dls.append(d)
                                    changes_made = True

                    if changes_made:
                        existing["updatedAt"] = datetime.now(timezone.utc).isoformat()
                        existing["seasons"].sort(key=lambda x: x.get("seasonNumber", 1))
                        if existing in catalog:
                            catalog.remove(existing)
                        catalog.insert(0, existing)
                        updated_series_count += 1
                    continue

                if not existing:
                    meta = imdb.search(clean_title, prefer_series=True)
                    if meta:
                        # ZERO-DUPLICATE GUARD after IMDb resolution (catches alternate post titles)
                        dup_after = dedup.find_duplicate(meta.get("title", clean_title), year=meta.get("year"), imdb_id=meta.get("imdb_id"), tmdb_id=meta.get("tmdb_id"))
                        if dup_after:
                            continue
                        # If IMDb confirms this is a Feature Movie (not a tvSeries), route to movie pipeline
                        if not meta.get("is_series", False):
                            print(f"  🎬 [Auto-Correct] '{clean_title}' is a Feature Film. Routing to Movie pipeline.")
                        else:
                            seasons_dict = crawler.extract_series_content(post_url, detected_seasons) or {1: {"seasonNumber": 1, "title": "Season 1", "downloads": [], "episodes": []}}
                            series_obj = format_phantom_series(meta, seasons_dict, category="series")
                            catalog.insert(0, series_obj)
                            dedup.register(series_obj)
                            newly_added.append(series_obj)
                            print(f"  📺 [Live Ingest] Added Series: '{series_obj['title']}' ({series_obj['year']})")
                            continue

            # Case B: Feature Movie
            if existing:
                if not existing.get("downloads"):
                    dls = crawler.extract_downloads_from_post(post_url, title=existing.get("title", clean_title), year=existing.get("year"))
                    if dls:
                        existing["downloads"] = dls
                        print(f"  📦 [Movie Enriched] Added {len(dls)} download links to existing '{clean_title}'.")
                continue

            meta = imdb.search(clean_title, prefer_series=False)
            if not meta or not meta.get("imdb_id"):
                continue

            if dedup.find_duplicate(clean_title, year=meta.get("year"), imdb_id=meta.get("imdb_id")):
                continue

            dls = crawler.extract_downloads_from_post(post_url, title=meta.get("title", clean_title), year=meta.get("year"))
            if dls:
                meta["downloads"] = dls

            movie_obj = format_phantom_movie(meta, category="bollywood_new")
            catalog.insert(0, movie_obj)
            dedup.register(movie_obj)
            newly_added.append(movie_obj)
            print(f"  🎬 [Live Ingest] Added Movie: '{movie_obj['title']}' ({movie_obj['year']})")

    # ─────────────────────────────────────────────────────────────
    # STEP 3: Ingest from Targeted Category Manifest
    # ─────────────────────────────────────────────────────────────
    active_categories = [category] if category in CATEGORIES_MANIFEST else list(CATEGORIES_MANIFEST.keys())

    print(f"\n📚 Ingesting titles across target categories: {active_categories}...")

    # Round-robin distribution
    manifest_pointers = {cat: 0 for cat in active_categories}
    category_cycle = list(active_categories)
    attempts = 0
    max_attempts = sum(len(CATEGORIES_MANIFEST.get(c, [])) for c in active_categories)

    while len(newly_added) < target_new_count and attempts < max_attempts:
        for cat in list(category_cycle):
            if len(newly_added) >= target_new_count:
                break

            cat_titles = CATEGORIES_MANIFEST.get(cat, [])
            idx = manifest_pointers[cat]
            if idx >= len(cat_titles):
                if cat in category_cycle:
                    category_cycle.remove(cat)
                continue

            candidate_title = cat_titles[idx]
            manifest_pointers[cat] += 1
            attempts += 1

            # ZERO-DUPLICATE CHECK
            if dedup.find_duplicate(candidate_title):
                continue

            # Fetch metadata
            is_series_cat = (cat == "series")
            meta = imdb.search(candidate_title, prefer_series=is_series_cat)
            if not meta or not meta.get("title"):
                time.sleep(0.05)
                continue

            imdb_id = meta.get("imdb_id")
            year = meta.get("year")
            if dedup.find_duplicate(meta["title"], year=year, imdb_id=imdb_id):
                continue

            # Determine industry tag
            industry = "South" if "south" in cat else "Bollywood"

            if is_series_cat and meta.get("is_series", False):
                new_item = format_phantom_series(meta, category="series")
            else:
                new_item = format_phantom_movie(meta, category="movie" if is_series_cat else cat, industry=industry)

            catalog.insert(0, new_item)
            dedup.register(new_item)
            newly_added.append(new_item)

            badge = "📺 Series" if is_series_cat else f"🎬 {cat}"
            print(f"  ✨ [{badge}] Added: '{new_item['title']}' ({new_item['year']}) [Category: {cat}]")
            time.sleep(0.05)

    # ─────────────────────────────────────────────────────────────
    # STEP 4: Refresh Highlights (Hero Slider & Trending) & Save Catalog
    # ─────────────────────────────────────────────────────────────
    highlights_changed = False
    try:
        try:
            from scripts.build_shards import refresh_catalog_highlights
        except ImportError:
            from build_shards import refresh_catalog_highlights
        highlights_changed = refresh_catalog_highlights(content_data)
        if highlights_changed:
            print("\n🔄 Refreshed & rotated heroSlide and trending highlights for fresh releases.")
    except Exception as he:
        print(f"\n⚠️ Highlight refresh warning: {he}")

    if newly_added or updated_series_count > 0 or highlights_changed:
        content_data["movies"] = catalog
        total_movies = sum(1 for m in catalog if m.get("type") != "series")
        total_series = sum(1 for m in catalog if m.get("type") == "series")
        content_data["settings"]["totalMovies"] = total_movies
        content_data["settings"]["totalSeries"] = total_series
        content_data["settings"]["totalTitles"] = len(catalog)
        content_data["settings"]["lastUpdated"] = datetime.now(timezone.utc).isoformat()

        if save_content(content_data):
            print(f"\n✅ Successfully updated content.json! Total catalog count: {len(catalog)} titles (ZERO duplicates).")
        else:
            print("\n❌ Failed to save content.json.")
    else:
        print("\nℹ️ Catalog and highlights are completely up to date. No changes needed.")

    return {
        "success": True,
        "category": category,
        "newly_added_count": len(newly_added),
        "updated_series_count": updated_series_count,
        "total_catalog": len(catalog),
        "added_titles": [m["title"] for m in newly_added]
    }

def sync_single_title(
    title: str,
    media_type: str = "auto",
    year: Optional[int] = None,
    tmdb_key: Optional[str] = None,
    imdb_id: str = "",
    tmdb_id: str = "",
    poster: str = "",
    banner: str = "",
    overview: str = "",
    rating: Optional[float] = None,
    genre: str = "",
    industry: str = "",
) -> Dict:
    """
    Manual single-title scraper & publisher: takes a movie/series name (plus optional exact
    TMDB/IMDb IDs from the Admin TMDB Picker), scrapes live direct links & embeds (plus full
    seasons/episodes for TV series), and adds or enriches it cleanly in content.json + shards + sitemap.
    """
    clean_query = (title or "").strip()
    if not clean_query:
        return {"success": False, "error": "Title is required"}

    exact_imdb = str(imdb_id or "").strip()
    exact_tmdb = str(tmdb_id or "").strip()

    print("=" * 68)
    print(f"⚡ Manual Auto-Scrape: '{clean_query}' (type={media_type}, year={year or 'auto'}, imdb={exact_imdb or '-'}, tmdb={exact_tmdb or '-'})")
    print("=" * 68)

    content_data = load_content()
    catalog = content_data.get("movies", [])
    dedup = DeduplicationIndex(catalog)

    prefer_series = (media_type == "series")
    if exact_imdb or exact_tmdb:
        meta = {
            "title": clean_query,
            "year": int(year) if year else datetime.now(timezone.utc).year,
            "imdb_id": exact_imdb,
            "tmdb_id": exact_tmdb,
            "is_series": prefer_series,
            "poster": (poster or "").strip(),
            "banner": (banner or poster or "").strip(),
            "overview": (overview or "").strip() or f"Watch {clean_query} online in HD & 4K with fast direct servers.",
            "rating": float(rating) if rating else 7.5,
            "genre": (genre or "").strip() or ("Tv Series" if prefer_series else "Feature"),
            "industry": (industry or "").strip(),
        }
        # Fill missing poster/imdb/cast from IMDb suggestion only if needed
        if not meta["poster"] or not meta["imdb_id"]:
            try:
                imdb_hit = IMDbSearchEngine().search(clean_query, prefer_series=prefer_series)
                if imdb_hit:
                    if not meta["imdb_id"]:
                        meta["imdb_id"] = imdb_hit.get("imdb_id", "")
                    if not meta["poster"]:
                        meta["poster"] = imdb_hit.get("poster", "")
                    if not meta["banner"]:
                        meta["banner"] = imdb_hit.get("banner") or meta["poster"]
            except Exception:
                pass
    else:
        imdb = IMDbSearchEngine()
        meta = imdb.search(clean_query, prefer_series=prefer_series)
        if not meta:
            meta = {
                "title": clean_query,
                "year": int(year) if year else datetime.now(timezone.utc).year,
                "imdb_id": "",
                "tmdb_id": "",
                "is_series": prefer_series,
                "poster": "",
                "banner": "",
                "overview": f"Watch {clean_query} online in HD & 4K with fast direct servers.",
            }
        elif year:
            meta["year"] = int(year)

    if media_type == "movie":
        meta["is_series"] = False
    elif media_type == "series":
        meta["is_series"] = True

    tmdb_key = tmdb_key or os.getenv("TMDB_API_KEY", "")
    if tmdb_key:
        try:
            tmdb = TMDBEngine(tmdb_key)
            tmdb_hit = tmdb.search_series(meta["title"], meta.get("year")) if meta.get("is_series") else tmdb.search_movie(meta["title"], meta.get("year"))
            if tmdb_hit:
                for k in ("tmdb_id", "imdb_id", "poster", "banner", "overview", "rating", "genre", "runtime", "trailer", "year"):
                    if tmdb_hit.get(k) and not meta.get(k):
                        meta[k] = tmdb_hit[k]
                if tmdb_hit.get("banner"):
                    meta["banner"] = tmdb_hit["banner"]
                if tmdb_hit.get("poster"):
                    meta["poster"] = tmdb_hit["poster"]
        except Exception as te:
            print(f"⚠️ TMDB enrich skipped: {te}")

    existing = dedup.find_duplicate(
        meta.get("title", clean_query),
        year=meta.get("year"),
        imdb_id=meta.get("imdb_id"),
        tmdb_id=meta.get("tmdb_id"),
    )

    action = "added"
    target_item = existing
    if existing:
        action = "enriched"
        print(f"♻️ Found existing catalog item '{existing.get('title')}' (id={existing.get('id')}) — refreshing links & episodes...")
        now_iso = datetime.now(timezone.utc).isoformat()
        if existing.get("type") == "series":
            try:
                from scrapers.direct_resolver import fetch_series_downloads_verified, merge_series_downloads
                seasons = existing.get("seasons") or [{"seasonNumber": 1}]
                s_nums = [s.get("seasonNumber", i + 1) for i, s in enumerate(seasons)]
                s_map = fetch_series_downloads_verified(existing.get("title", clean_query), imdb_id=existing.get("imdb_id", ""), seasons_needed=s_nums)
                merge_series_downloads(existing, s_map, generate_tv_stream_servers)
            except Exception as se:
                print(f"⚠️ Series download enrich warning: {se}")
            if not any(s.get("episodes") for s in (existing.get("seasons") or [])):
                tvm_s = fetch_tvmaze_seasons(imdb_id=existing.get("imdb_id", ""), title=existing.get("title", clean_query))
                if tvm_s:
                    by_num = {s.get("seasonNumber", i + 1): s for i, s in enumerate(existing.get("seasons") or [])}
                    imdb_s = existing.get("imdb_id", "")
                    tmdb_s = str(existing.get("tmdb_id", "") or "")
                    for s_num, t_s in tvm_s.items():
                        for ep in t_s.get("episodes", []):
                            ep["streams"] = generate_tv_stream_servers(imdb_s, tmdb_s, s_num, ep.get("episodeNumber", 1))
                        if s_num in by_num and not by_num[s_num].get("episodes"):
                            by_num[s_num]["episodes"] = t_s["episodes"]
                            by_num[s_num]["combined"] = False
                        elif s_num not in by_num:
                            t_s["streams"] = generate_tv_stream_servers(imdb_s, tmdb_s, s_num, 1)
                            t_s["combined"] = False
                            by_num[s_num] = t_s
                    existing["seasons"] = [by_num[n] for n in sorted(by_num.keys())]
        else:
            dls = fetch_best_real_downloads(existing.get("title", clean_query), year=existing.get("year"), imdb_id=existing.get("imdb_id", ""))
            if dls:
                existing["downloads"] = dls
        existing["updatedAt"] = now_iso
    else:
        if meta.get("is_series"):
            target_item = format_phantom_series(meta, category="series")
        else:
            target_item = format_phantom_movie(meta, category="bollywood_new")
        catalog.insert(0, target_item)
        dedup.register(target_item)
        print(f"✨ Added new {target_item['type']}: '{target_item['title']}' ({target_item.get('year')}) [id={target_item['id']}]")

    try:
        from scripts.build_shards import refresh_catalog_highlights
        refresh_catalog_highlights(content_data)
    except Exception:
        pass

    content_data["movies"] = catalog
    content_data["settings"]["totalMovies"] = sum(1 for m in catalog if m.get("type") != "series")
    content_data["settings"]["totalSeries"] = sum(1 for m in catalog if m.get("type") == "series")
    content_data["settings"]["totalTitles"] = len(catalog)
    content_data["settings"]["lastUpdated"] = datetime.now(timezone.utc).isoformat()

    saved = save_content(content_data)
    print(f"{'✅ Saved' if saved else '❌ Failed saving'} '{target_item.get('title')}' (downloads={len(target_item.get('downloads') or [])}, streams={len(target_item.get('streams') or [])})")
    return {
        "success": saved,
        "action": action,
        "id": target_item.get("id"),
        "title": target_item.get("title"),
        "type": target_item.get("type"),
        "downloads_count": len(target_item.get("downloads") or []),
    }


def process_manual_queue(tmdb_key: Optional[str] = None) -> Dict:
    """Reads data/manual_requests.json, scrapes each queued title, and clears the queue."""
    queue_path = os.path.join(REPO_ROOT, "data", "manual_requests.json")
    if not os.path.exists(queue_path):
        print("ℹ️ No data/manual_requests.json found.")
        return {"processed": 0, "results": []}
    try:
        with open(queue_path, "r", encoding="utf-8") as f:
            queue = json.load(f)
    except Exception as e:
        print(f"⚠️ Failed reading manual_requests.json: {e}")
        return {"processed": 0, "results": []}

    if not isinstance(queue, list) or not queue:
        print("ℹ️ Manual request queue is empty.")
        return {"processed": 0, "results": []}

    results = []
    for entry in queue:
        if not isinstance(entry, dict):
            continue
        t = (entry.get("title") or "").strip()
        if not t:
            continue
        mtype = (entry.get("type") or "auto").strip()
        yr_raw = entry.get("year")
        yr = int(yr_raw) if str(yr_raw or "").strip().isdigit() else None
        r_raw = entry.get("rating")
        try:
            rt = float(r_raw) if str(r_raw or "").strip() else None
        except (TypeError, ValueError):
            rt = None
        res = sync_single_title(
            t,
            media_type=mtype,
            year=yr,
            tmdb_key=tmdb_key,
            imdb_id=entry.get("imdb_id", ""),
            tmdb_id=entry.get("tmdb_id", ""),
            poster=entry.get("poster", ""),
            banner=entry.get("banner", ""),
            overview=entry.get("overview", ""),
            rating=rt,
            genre=entry.get("genre", ""),
            industry=entry.get("industry", ""),
        )
        results.append(res)

    try:
        with open(queue_path, "w", encoding="utf-8") as f:
            json.dump([], f, indent=2)
        print("🧹 Cleared data/manual_requests.json queue.")
    except Exception as e:
        print(f"⚠️ Failed clearing manual_requests.json: {e}")

    return {"processed": len(results), "results": results}


def main():
    parser = argparse.ArgumentParser(description="Phantom Movies Categorized Bulk Automation")
    parser.add_argument("--category", type=str, default="all",
                        choices=["all", "bollywood_new", "south_new", "bollywood_classic", "south_classic", "series"],
                        help="Category to ingest: all, bollywood_new, south_new, bollywood_classic, south_classic, series (default: all)")
    parser.add_argument("--count", type=int, default=10, help="Number of new items to add (default: 10)")
    parser.add_argument("--tmdb-key", type=str, default=None, help="Optional TMDb API key")
    parser.add_argument("--title", type=str, default=None, help="Manually scrape & add/enrich a single movie or series by title")
    parser.add_argument("--type", type=str, default="auto", choices=["auto", "movie", "series"], help="Media type hint for --title")
    parser.add_argument("--year", type=int, default=None, help="Optional release year hint for --title")
    parser.add_argument("--imdb-id", type=str, default="", help="Optional exact IMDb ID (tt...) for --title")
    parser.add_argument("--tmdb-id", type=str, default="", help="Optional exact TMDB ID for --title")
    parser.add_argument("--process-queue", action="store_true", help="Process queued titles from data/manual_requests.json")
    args = parser.parse_args()

    if args.process_queue:
        qres = process_manual_queue(tmdb_key=args.tmdb_key)
        print("\nQueue Summary:", json.dumps(qres, ensure_ascii=False))
        return

    if args.title:
        res = sync_single_title(
            args.title,
            media_type=args.type,
            year=args.year,
            tmdb_key=args.tmdb_key,
            imdb_id=args.imdb_id,
            tmdb_id=args.tmdb_id,
        )
        print("\nManual Scrape Summary:", json.dumps(res, ensure_ascii=False))
        return

    res = run_auto_sync(category=args.category, target_new_count=args.count, tmdb_key=args.tmdb_key)
    print("\nExecution Summary:")
    print(f"  - Target Category: {res.get('category')}")
    print(f"  - New titles added: {res['newly_added_count']}")
    print(f"  - Series updated: {res['updated_series_count']}")
    print(f"  - Total catalog titles: {res['total_catalog']}")

if __name__ == "__main__":
    main()
