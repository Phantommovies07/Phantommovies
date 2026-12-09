#!/usr/bin/env python3
"""
PHANTOM MOVIES - DYNAMIC DOMAIN & LIVE MIRROR RESOLUTION ENGINE

Probes and discovers active domains for:
  - Scrapers: HDHub4u, RogMovies, VegaMovies, KMMovies
  - Streaming providers: CineSrc, VidLink, VidSrc.sh, AutoEmbed, 2Embed
  - Edge/Relay workers: /api/d1 and optional gatewayWorker

Only writes data/mirrors.json when active domains or mirror lists actually change,
preventing timestamp-only git churn.
"""

import base64
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
import json
import os
import re
import socket
import ssl
import sys
import time
from typing import Any, Dict, List, Optional, Tuple
import urllib.parse
import urllib.request

if hasattr(sys.stdout, 'reconfigure'):
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')
if hasattr(sys.stderr, 'reconfigure'):
    sys.stderr.reconfigure(encoding='utf-8', errors='replace')

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if BASE_DIR not in sys.path:
    sys.path.insert(0, BASE_DIR)
MIRRORS_FILE = os.path.join(BASE_DIR, 'data', 'mirrors.json')

from scripts.catalog_core import DEAD_DOMAINS_BLACKLIST

SSL_CTX = ssl.create_default_context()
SSL_CTX.check_hostname = False
SSL_CTX.verify_mode = ssl.CERT_NONE

BROWSER_HEADERS = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
    'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
    'Accept-Language': 'en-US,en;q=0.9',
}

TARGET_REGISTRY = {
    'hdhub4u': {
        'name': 'HDHub4u',
        'kind': 'scraper',
        'api': 'https://h4.suncdn.org/host/',
        'gateways': ['https://hdhub4u.bi', 'https://hdhub4u.ag', 'https://hdhub4u.ms'],
        'seeds': [
            'https://new10.hdhub4u.cl',
            'https://new9.hdhub4u.cl',
            'https://hdhub4u.fast',
            'https://hdhub4u.eco',
            'https://hdhub4u.bi',
        ],
        'fingerprint': r'hdhub4u',
    },
    'rogmovies': {
        'name': 'RogMovies',
        'kind': 'scraper',
        'gateways': ['https://rogmovies.one'],
        'seeds': [
            'https://rogmovies.autos',
            'https://rogmovies.in',
            'https://rogmovies.im',
            'https://rogmovies.one',
        ],
        'fingerprint': r'rogmovies',
    },
    'vegamovies': {
        'name': 'VegaMovies',
        'kind': 'scraper',
        'gateways': ['https://vegamovies.is'],
        'seeds': [
            'https://vegamovies.lease',
            'https://vegamovies.free',
            'https://vegamovies.ph',
            'https://vegamovies.fun',
            'https://vegamovies.is',
        ],
        'fingerprint': r'vegamovies|vega',
    },
    'kmmovies': {
        'name': 'KMMovies',
        'kind': 'scraper',
        'gateways': [],
        'seeds': [
            'https://zm1.kmmovies.bond',
            'https://kmmovies.baby',
            'https://kmmovies.pink',
            'https://kmmovies.skin',
            'https://kmmovies.hair',
            'https://kmmovies.dad',
        ],
        'fingerprint': r'kmmovies|movies',
    },
    'cinesrc': {
        'name': 'CineSrc (VIP Ultra HD)',
        'kind': 'streaming',
        'gateways': [],
        'seeds': ['https://cinesrc.st'],
        'probe_path': '/embed/movie/27205',
        'fingerprint': r'cinesrc|video|html',
    },
    'vidlink': {
        'name': 'VidLink Pro (High Speed HD)',
        'kind': 'streaming',
        'gateways': [],
        'seeds': ['https://vidlink.pro', 'https://vidlink.online'],
        'probe_path': '/movie/tt1375666',
        'fingerprint': r'vidlink|html',
    },
    'vidsrc_tv': {
        'name': 'VidSrc.sh (VidSrc HD Mirror)',
        'kind': 'streaming',
        'gateways': [],
        'seeds': ['https://vidsrc.sh'],
        'probe_path': '/embed/tv?tmdb=101352&season=1&episode=1',
        'fingerprint': r'vidsrc|player|html',
    },
    'autoembed': {
        'name': 'AutoEmbed (Backup Server)',
        'kind': 'streaming',
        'gateways': [],
        'seeds': ['https://autoembed.co'],
        'probe_path': '/movie/imdb/tt1375666',
        'fingerprint': r'autoembed|html',
    },
    '2embed': {
        'name': '2Embed (Global Mirror)',
        'kind': 'streaming',
        'gateways': [],
        'seeds': ['https://www.2embed.cc'],
        'probe_path': '/embed/tt1375666',
        'fingerprint': r'2embed|html',
    },
}


class DomainTracker:
    def __init__(self, timeout: float = 6.0):
        self.timeout = timeout

    def check_url(
        self,
        url: str,
        fingerprint: Optional[str] = None,
        probe_path: str = '',
        _depth: int = 0,
    ) -> Tuple[bool, str, int, str]:
        if not url or _depth > 3:
            return False, '', 0, 'Empty URL or redirect loop'

        base_url = url.strip().rstrip('/')
        parsed = urllib.parse.urlparse(base_url)
        hostname = parsed.netloc.split(':')[0]
        if not hostname:
            return False, base_url, 0, 'Invalid URL'

        try:
            socket.getaddrinfo(hostname, None, socket.AF_INET, socket.SOCK_STREAM)
        except Exception as e:
            return False, base_url, 0, f'DNS Error ({e})'

        target_url = base_url + probe_path if probe_path else base_url
        t0 = time.time()
        try:
            req = urllib.request.Request(target_url, headers=BROWSER_HEADERS)
            with urllib.request.urlopen(req, context=SSL_CTX, timeout=self.timeout) as resp:
                elapsed_ms = int((time.time() - t0) * 1000)
                final_parsed = urllib.parse.urlparse(resp.geturl())
                final_base = f'{final_parsed.scheme}://{final_parsed.netloc}'.rstrip('/')
                if any(dead in final_base.lower() for dead in DEAD_DOMAINS_BLACKLIST):
                    return False, final_base, elapsed_ms, 'Blacklisted target'

                html = resp.read(8192).decode('utf-8', errors='ignore')
                if not probe_path:
                    meta_match = re.search(r'content=[\'"]\d+;\s*url=([^\'"]+)[\'"]', html, re.I)
                    if meta_match:
                        redirect_target = meta_match.group(1).strip()
                        if redirect_target.startswith('http') and redirect_target.rstrip('/') != base_url:
                            return self.check_url(redirect_target, fingerprint, probe_path, _depth + 1)

                    js_match = re.search(r'window\.location(?:\.href)?\s*=\s*[\'"]([^\'"]+)[\'"]', html, re.I)
                    if js_match:
                        js_target = js_match.group(1).strip()
                        if js_target.startswith('http') and js_target.rstrip('/') != base_url:
                            return self.check_url(js_target, fingerprint, probe_path, _depth + 1)

                if resp.status >= 400:
                    return False, final_base, elapsed_ms, f'HTTP {resp.status}'
                if fingerprint and not probe_path:
                    if not re.search(fingerprint, html, re.I) and not re.search(fingerprint, final_base, re.I):
                        if resp.status not in (200, 204):
                            return False, final_base, elapsed_ms, 'Fingerprint mismatch'
                return True, final_base, elapsed_ms, f'HTTP {resp.status}'

        except urllib.error.HTTPError as e:
            elapsed_ms = int((time.time() - t0) * 1000)
            if e.code in (403, 405, 301, 302):
                return True, base_url, elapsed_ms, f'HTTP {e.code} (Alive)'
            return False, base_url, elapsed_ms, f'HTTP {e.code}'
        except Exception as e:
            elapsed_ms = int((time.time() - t0) * 1000)
            return False, base_url, elapsed_ms, str(e)

    def resolve_api_endpoint(self, api_url: str) -> Optional[str]:
        try:
            req = urllib.request.Request(api_url, headers=BROWSER_HEADERS)
            with urllib.request.urlopen(req, context=SSL_CTX, timeout=self.timeout) as resp:
                data = json.loads(resp.read().decode('utf-8'))
                if 'c' in data:
                    decoded = base64.b64decode(data['c']).decode('utf-8').strip()
                    parsed = urllib.parse.urlparse(decoded)
                    if parsed.scheme and parsed.netloc:
                        return f'{parsed.scheme}://{parsed.netloc}'
        except Exception as e:
            print(f'  [API Error] {api_url}: {e}')
        return None

    def discover_provider(self, key: str, config: Dict[str, Any]) -> Dict[str, Any]:
        name = config.get('name', key)
        fingerprint = config.get('fingerprint')
        probe_path = config.get('probe_path', '')
        candidates: List[str] = []

        if 'api' in config:
            api_res = self.resolve_api_endpoint(config['api'])
            if api_res:
                candidates.append(api_res)

        for gw in config.get('gateways', []):
            if gw not in candidates:
                candidates.append(gw)
        for s in config.get('seeds', []):
            if s not in candidates:
                candidates.append(s)

        results = []
        best_active = None
        min_latency = float('inf')

        for url in candidates:
            valid, final_url, latency, reason = self.check_url(url, fingerprint, probe_path=probe_path)
            results.append({
                'source': url,
                'resolved': final_url,
                'online': valid,
                'latency_ms': latency,
                'status': reason,
            })
            if valid and latency < min_latency:
                min_latency = latency
                best_active = final_url

        working_mirrors: List[str] = []
        for r in results:
            if r['online'] and r['resolved']:
                clean = r['resolved'].rstrip('/')
                if clean not in working_mirrors and not any(dead in clean.lower() for dead in DEAD_DOMAINS_BLACKLIST):
                    working_mirrors.append(clean)

        return {
            'key': key,
            'name': name,
            'kind': config.get('kind', 'scraper'),
            'online': bool(best_active),
            'active': best_active.rstrip('/') if best_active else '',
            'latency_ms': min_latency if best_active else 0,
            'mirrors': working_mirrors,
            'probes': results,
        }

    def run_all(self, update_file: bool = True) -> Dict[str, Any]:
        print(f"[{datetime.now().strftime('%H:%M:%S')}] Starting Live Domain Resolution across {len(TARGET_REGISTRY)} providers...")
        provider_results: Dict[str, Any] = {}
        with ThreadPoolExecutor(max_workers=6) as executor:
            future_to_key = {
                executor.submit(self.discover_provider, key, cfg): key
                for key, cfg in TARGET_REGISTRY.items()
            }
            for future in as_completed(future_to_key):
                key = future_to_key[future]
                try:
                    res = future.result()
                    provider_results[key] = res
                    badge = 'ONLINE' if res['online'] else 'OFFLINE'
                    print(f"  [+] [{badge}] {res['name']}: {res['active'] or 'unreachable'} ({res['latency_ms']}ms) | Working mirrors: {len(res['mirrors'])}")
                except Exception as e:
                    print(f'  [-] [ERROR] {key}: {e}')

        if update_file:
            self.update_mirrors_json(provider_results)

        return provider_results

    def update_mirrors_json(self, results: Dict[str, Any]) -> bool:
        """Updates data/mirrors.json ONLY when active domains/mirrors actually changed."""
        if not os.path.exists(MIRRORS_FILE):
            print(f'  [Warning] Mirrors file not found at: {MIRRORS_FILE}')
            return False

        try:
            with open(MIRRORS_FILE, 'r', encoding='utf-8') as f:
                data = json.load(f)

            changed = False
            scrapers = data.setdefault('scrapers', {})
            for key, r in results.items():
                if r.get('kind') != 'scraper' or not r.get('online'):
                    continue
                entry = scrapers.setdefault(key, {})
                new_active = r['active']
                new_mirrors = r['mirrors'] or entry.get('mirrors', [])
                if entry.get('active') != new_active:
                    entry['active'] = new_active
                    changed = True
                if entry.get('mirrors') != new_mirrors and new_mirrors:
                    entry['mirrors'] = new_mirrors
                    changed = True
                entry['latency_ms'] = r['latency_ms']
                entry['status'] = 'online'

            providers = ((data.get('streaming') or {}).get('providers') or [])
            for prov in providers:
                pid = prov.get('id')
                cleaned_doms = [d for d in (prov.get('domains') or []) if not any(dead in d.lower() for dead in DEAD_DOMAINS_BLACKLIST)]
                if cleaned_doms != (prov.get('domains') or []):
                    prov['domains'] = cleaned_doms
                    changed = True
                if pid in results and results[pid].get('online'):
                    active_dom = results[pid]['active']
                    existing_domains = list(prov.get('domains') or [])
                    if active_dom and (not existing_domains or existing_domains[0] != active_dom):
                        if active_dom in existing_domains:
                            existing_domains.remove(active_dom)
                        existing_domains.insert(0, active_dom)
                        prov['domains'] = existing_domains
                        changed = True

            if not changed:
                print('\n[OK] mirrors.json already has optimal live domains (0 changes).')
                return False

            data['updatedAt'] = datetime.now(timezone.utc).isoformat()
            with open(MIRRORS_FILE, 'w', encoding='utf-8') as f:
                json.dump(data, f, indent=2, ensure_ascii=False)
            print(f'\n[SUCCESS] Synced updated live domains to {MIRRORS_FILE}')
            return True
        except Exception as e:
            print(f'[ERROR] Failed to write mirrors.json: {e}')
            return False


if __name__ == '__main__':
    tracker = DomainTracker(timeout=7.0)
    tracker.run_all(update_file=True)
