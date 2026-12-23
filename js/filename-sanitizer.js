/**
 * Phantom Movies - Automated Filename Sanitizer & Direct Download Resolver Client
 * Strips competitor brand watermarks, site domains, and promotional tags
 * from downloaded filenames and media URLs, and routes gateway links
 * cleanly through the Phantom Cloudflare Worker when available.
 */
(function(window) {
    'use strict';

    const BRAND_REGEX = /[-_.\s]*(\[[^\]]*(?:KatDrama|KatmovieHD|KatMovie|VegaMovies|VegaMoviez|KMMOVIES|HDHub4u|HDHub|MoviesMod|BollyFlix|Bolly4u|Rogmovies|Dotmovies|HubCloud|SkymoviesHD|SkyMovies|UHDMovies|Olamovies|MkvCinemas|SSRMovies|123MKV|SDMoviesPoint|DownloadHub|TamilRockers|TamilBlasters|MovieRulz|9xmovies|Filmyzilla|ExtraMovies|AllMoviesHub|Cinevood|Worldfree4u|Movies4u|Khatrimaza|Desiremovies)[^\]]*\]|\([^\)]*(?:KatDrama|KatmovieHD|KatMovie|VegaMovies|VegaMoviez|KMMOVIES|HDHub4u|HDHub|MoviesMod|BollyFlix|Bolly4u|Rogmovies|Dotmovies|HubCloud|SkymoviesHD|SkyMovies|UHDMovies|Olamovies|MkvCinemas|SSRMovies|123MKV|SDMoviesPoint|DownloadHub|TamilRockers|TamilBlasters|MovieRulz|9xmovies|Filmyzilla|ExtraMovies|AllMoviesHub|Cinevood|Worldfree4u|Movies4u|Khatrimaza|Desiremovies)[^\)]*\)|(?:KatDrama|KatmovieHD|KatMovie|VegaMovies(?:\.to|\.is|\.tv)?|VegaMoviez(?:\.tv|\.is)?|KMMOVIES(?:\.COM|\.VIP)?|HDHub4u(?:\.Tv|\.ms|\.one|\.Ag)?|HDHub|MoviesMod(?:\.org)?|BollyFlix(?:\.org)?|Bolly4u(?:\.org)?|Rogmovies(?:\.autos)?|Dotmovies(?:\.today)?|SkymoviesHD|SkyMovies|UHDMovies|Olamovies|MkvCinemas|SSRMovies|123MKV|SDMoviesPoint|DownloadHub|TamilRockers|TamilBlasters|MovieRulz|HubCloud|9xmovies|Filmyzilla|ExtraMovies|AllMoviesHub|Cinevood|Worldfree4u|Movies4u|Khatrimaza|Desiremovies))(?=[-_\.\s]|\.(?:mkv|mp4|avi|zip|rar)|$)/gi;

    const DOMAIN_REGEX = /(?:^|[-_.\s])(?:www\.[a-zA-Z0-9\-]+\.[a-z]{2,}|[a-zA-Z0-9\-]+\.(?:com|org|net|lol|club|autos|pics|beer|cam|xyz|wiki|blog|vip))(?=[-_\.\s]|\.(?:mkv|mp4|avi|zip|rar)|$)/gi;
    const TELEGRAM_REGEX = /@\w+/g;
    const EXT_REGEX = /\.(mkv|mp4|avi|webm|m4v|ts|zip|rar|7z)$/i;

    let activeWorkerUrl = '';
    let activeGatewayWorkerUrl = '';
    let workerProbePromise = null;

    function normalizeWorkerUrl(url) {
        if (!url || typeof url !== 'string') return '';
        return url.trim().replace(/\/+$/, '');
    }

    function configureWorker(mirrorsConfig) {
        const cfg = mirrorsConfig?.downloadWorker;
        if (cfg && cfg.enabled && cfg.url) {
            activeWorkerUrl = normalizeWorkerUrl(cfg.url);
        } else {
            try {
                const cached = sessionStorage.getItem('phantom_worker_active_url');
                if (cached) activeWorkerUrl = cached;
            } catch (_) {}
        }

        const gwCfg = mirrorsConfig?.gatewayWorker;
        if (gwCfg && gwCfg.enabled && gwCfg.url) {
            activeGatewayWorkerUrl = normalizeWorkerUrl(gwCfg.url);
        } else if (gwCfg && !gwCfg.enabled) {
            try {
                const cachedGw = sessionStorage.getItem('phantom_gateway_worker_url');
                const cachedTs = Number(sessionStorage.getItem('phantom_gateway_worker_ts') || 0);
                if (cachedGw && cachedTs && (Date.now() - cachedTs < 2 * 60 * 1000)) {
                    activeGatewayWorkerUrl = cachedGw;
                } else {
                    activeGatewayWorkerUrl = '';
                    sessionStorage.removeItem('phantom_gateway_worker_url');
                    sessionStorage.removeItem('phantom_gateway_worker_ts');
                }
            } catch (_) {
                activeGatewayWorkerUrl = '';
            }
        } else {
            try {
                const cachedGw = sessionStorage.getItem('phantom_gateway_worker_url');
                if (cachedGw) activeGatewayWorkerUrl = cachedGw;
            } catch (_) {}
        }
        return activeWorkerUrl || activeGatewayWorkerUrl;
    }

    async function _checkWorkerHealth(healthUrl, timeoutMs = 1800) {
        if (!healthUrl || typeof fetch !== 'function' || !window.location?.protocol?.startsWith('http')) return false;
        try {
            const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
            const tid = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
            const resp = await fetch(healthUrl, ctrl ? { signal: ctrl.signal } : {});
            if (tid) clearTimeout(tid);
            if (resp.ok) {
                const data = await resp.json().catch(() => null);
                return Boolean(data && data.ok === true && data.service === 'phantom-dl-worker');
            }
        } catch (_) {}
        return false;
    }

    async function probeWorker(mirrorsConfig) {
        configureWorker(mirrorsConfig);
        if (workerProbePromise) return workerProbePromise;

        const primary = normalizeWorkerUrl(mirrorsConfig?.downloadWorker?.autoDetectPath || '/api/d1');
        const configuredHealth = normalizeWorkerUrl(mirrorsConfig?.downloadWorker?.healthUrl);
        const probes = [];
        const addProbe = (cand, hUrl) => {
            const c = normalizeWorkerUrl(cand);
            if (!c || probes.some((p) => p.candidate === c)) return;
            probes.push({ candidate: c, healthUrl: normalizeWorkerUrl(hUrl) || `${c}?health=1` });
        };
        addProbe(primary, configuredHealth);
        addProbe('/api/d1', '/api/d1?health=1');
        addProbe('/api/dl', '/api/dl?health=1');

        const gwCfg = mirrorsConfig?.gatewayWorker;
        const gwCandidate = normalizeWorkerUrl(gwCfg?.url || '');
        const gwHealth = normalizeWorkerUrl(gwCfg?.healthUrl) || (gwCandidate ? `${gwCandidate}?health=1` : '');
        const shouldProbeGateway = Boolean(gwCandidate && gwHealth && (gwCfg?.enabled || gwCfg?.autoDetect));

        workerProbePromise = (async () => {
            if (!activeWorkerUrl) {
                for (const { candidate, healthUrl } of probes) {
                    if (await _checkWorkerHealth(healthUrl)) {
                        activeWorkerUrl = candidate;
                        try { sessionStorage.setItem('phantom_worker_active_url', activeWorkerUrl); } catch (_) {}
                        break;
                    }
                }
            }
            if (shouldProbeGateway) {
                const gwAlive = await _checkWorkerHealth(gwHealth, 3500);
                if (gwAlive) {
                    activeGatewayWorkerUrl = gwCandidate;
                    try {
                        sessionStorage.setItem('phantom_gateway_worker_url', activeGatewayWorkerUrl);
                        sessionStorage.setItem('phantom_gateway_worker_ts', String(Date.now()));
                    } catch (_) {}
                } else {
                    activeGatewayWorkerUrl = '';
                    try {
                        sessionStorage.removeItem('phantom_gateway_worker_url');
                        sessionStorage.removeItem('phantom_gateway_worker_ts');
                    } catch (_) {}
                }
            }
            return activeWorkerUrl || activeGatewayWorkerUrl;
        })();
        return workerProbePromise;
    }

    function getActiveWorkerUrl() {
        return activeWorkerUrl;
    }

    function getActiveGatewayWorkerUrl() {
        return activeGatewayWorkerUrl;
    }

    function buildStandardFilename(meta = {}) {
        const title = (meta.title || 'Movie').replace(/[^a-zA-Z0-9]+/g, '.').replace(/^\.+|\.+$/g, '');
        const parts = [title];

        if (meta.s !== undefined && meta.ep !== undefined && meta.s !== '' && meta.ep !== '') {
            const sNum = String(meta.s).padStart(2, '0');
            const epNum = String(meta.ep).padStart(2, '0');
            parts.push(`S${sNum}E${epNum}`);
        } else if (meta.s !== undefined && meta.s !== '') {
            const sNum = String(meta.s).padStart(2, '0');
            parts.push(`S${sNum}`);
        } else if (meta.year) {
            parts.push(String(meta.year));
        }

        if (meta.quality) {
            const q = String(meta.quality).toLowerCase();
            if (q.includes('2160') || q.includes('4k')) parts.push('2160p');
            else if (q.includes('1080')) parts.push('1080p');
            else if (q.includes('720')) parts.push('720p');
            else if (q.includes('480')) parts.push('480p');
        }

        if (meta.codec) {
            const c = String(meta.codec).replace(/[^a-zA-Z0-9]+/g, '.').replace(/^\.+|\.+$/g, '');
            if (c) parts.push(c);
        }

        const ext = (meta.ext || 'mkv').replace(/^\./, '');
        return `${parts.filter(Boolean).join('.')}.${ext}`;
    }

    function cleanFilename(rawName, meta = {}) {
        if (!rawName || typeof rawName !== 'string') {
            return buildStandardFilename(meta);
        }

        const extMatch = rawName.match(EXT_REGEX);
        const ext = extMatch ? extMatch[0] : '.mkv';
        let base = extMatch ? rawName.slice(0, -ext.length) : rawName;

        base = base.replace(BRAND_REGEX, '');
        base = base.replace(DOMAIN_REGEX, '');
        base = base.replace(TELEGRAM_REGEX, '');
        base = base.replace(/[-_.\s]+$/g, '');
        base = base.replace(/^[-_.\s]+/g, '');
        base = base.replace(/\s+/g, '.');
        base = base.replace(/[-_.]{2,}/g, '.');
        base = base.replace(/\-\.|\.\-/g, '.').trim();

        if (base.length < 3) {
            return buildStandardFilename(meta);
        }

        return `${base}${ext}`;
    }

    function cleanTitleForQuery(rawTitle) {
        if (!rawTitle) return '';
        return String(rawTitle)
            .replace(/[:\-–—\(\)\[\]]/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();
    }

    function sanitizeDownloadServerName(serverName) {
        if (!serverName) return 'Fast Cloud';
        return String(serverName)
            .replace(/HDHub4u(?:\s*Cloud\s*Mirror)?/gi, 'Fast Cloud Mirror')
            .replace(/KatDrama(?:\s*VIP)?/gi, 'VIP Direct Cloud')
            .replace(/VegaMovies(?:\s*Fast\s*Cloud)?/gi, 'V-Cloud Fast')
            .replace(/KMMOVIES(?:\s*Cloud\s*Fast)?/gi, 'High Speed Cloud')
            .replace(/Rogmovies/gi, 'Ultra Cloud')
            .replace(/BollyFlix/gi, 'Direct Cloud')
            .trim() || 'Fast Cloud';
    }

    function isStreamingUrl(url) {
        if (!url || typeof url !== 'string') return false;
        const lower = url.toLowerCase();
        // Download gateways with /embed?download= paths are NEVER streaming iframes
        if (/fastdl\.|hubcloud\.|hubdrive\.|hubcdn\.|vcloud\.|vegadrive\.|magiclinks\.|\.r2\.dev|r2\.cloudflarestorage|storage\.googleapis\.com/.test(lower)) {
            return false;
        }
        return lower.includes('vidsrc') ||
            lower.includes('autoembed') ||
            lower.includes('multiembed') ||
            lower.includes('smashystream') ||
            lower.includes('player.') ||
            lower.includes('2embed') ||
            lower.includes('vidlink.') ||
            lower.includes('cinesrc.') ||
            lower.includes('playdrive.vip/e/') ||
            lower.includes('/embed/') ||
            lower.includes('movie.html') ||
            lower.includes('series.html');
    }

    function isValidDownloadUrl(url) {
        if (!url || typeof url !== 'string') return false;
        const clean = url.trim().toLowerCase();
        if (!clean || clean === '#' || clean.startsWith('javascript:')) return false;
        if (!clean.startsWith('http://') && !clean.startsWith('https://')) return false;
        if (clean.includes('download.html') || clean.includes('/?s=') || clean.includes('/search/')) return false;
        if (
            clean.includes('4khdhub.one') ||
            clean.includes('hdhub4u.') ||
            clean.includes('greenmotors.') ||
            clean.includes('azonahub.') ||
            clean.includes('hubdrive.bar') ||
            clean.includes('hubdrive.pics') ||
            clean.includes('hubcloud.ist') ||
            clean.includes('linkrit.com') ||
            clean.includes('explorclk.com') ||
            clean.includes('kmphotos.cv') ||
            clean.includes('magiclinks.my') ||
            clean.includes('winexch.com') ||
            clean.includes('search-recover.php') ||
            /\/tg\/(?:go|bot)\b|(?:^|\/\/)(?:[a-z0-9-]+\.)*(?:t\.me|telegram\.me|telegram\.dog|tx\.me)(?:\/|$)/i.test(clean)
        ) {
            return false;
        }
        if (/kmmovies\.[a-z]+\/?$/i.test(clean) || /vegamovies\.[a-z]+\/?$/i.test(clean) || /category|genre|tag|disclaimer/i.test(clean)) return false;
        if (isStreamingUrl(clean)) return false;
        return true;
    }

    function cleanUrl(url, meta = {}) {
        if (!url || typeof url !== 'string') return url;

        try {
            const u = new URL(url, window.location.href);

            if (u.searchParams.has('filename')) {
                const rawFn = u.searchParams.get('filename');
                const sanitized = cleanFilename(rawFn, meta);
                u.searchParams.set('filename', sanitized);
                return u.toString();
            }

            const pathname = u.pathname;
            const segments = pathname.split('/');
            const lastSegment = segments[segments.length - 1] || '';
            if (EXT_REGEX.test(lastSegment)) {
                const sanitized = cleanFilename(lastSegment, meta);
                if (sanitized !== lastSegment && u.searchParams.has('X-Amz-Signature') === false) {
                    u.searchParams.set('filename', sanitized);
                    return u.toString();
                }
            }
        } catch (_) {}

        return url;
    }

    function isDirectMediaUrl(url) {
        if (!url || typeof url !== 'string') return false;
        const clean = url.trim().toLowerCase();
        if (!isValidDownloadUrl(clean)) return false;
        return /\.(mkv|mp4|avi|webm|m4v|ts|zip|rar|7z)(\?|#|$)/i.test(clean) ||
               clean.includes('cdn-files.alcyone.so') ||
               clean.includes('.r2.dev') ||
               clean.includes('r2.cloudflarestorage.com') ||
               clean.includes('storage.googleapis.com/') ||
               clean.includes('video-downloads.googleusercontent.com') ||
               clean.includes('/api/file/');
    }

    function isWorkerResolvableUrl(url) {
        if (!url || typeof url !== 'string') return false;
        const clean = url.trim().toLowerCase();
        if (!isValidDownloadUrl(clean)) return false;
        if (isDirectMediaUrl(clean)) return true;
        if (clean.includes('vcloud.') || clean.includes('fastdl.')) return true;
        if (/^https?:\/\/pixeldrain\.(?:dev|com)\/u\//i.test(clean) && !clean.includes('/u/negn6f')) return true;
        return false;
    }

    function isGatewayWorkerResolvableUrl(url) {
        if (!url || typeof url !== 'string') return false;
        const clean = url.trim().toLowerCase();
        if (!isValidDownloadUrl(clean)) return false;
        return clean.includes('hubcloud.') || clean.includes('hubcdn.') || clean.includes('hubdrive.');
    }

    function selectWorkerForUrl(rawUrl) {
        if (!rawUrl || !isValidDownloadUrl(rawUrl)) return '';
        if (isWorkerResolvableUrl(rawUrl)) {
            return activeWorkerUrl || activeGatewayWorkerUrl || '';
        }
        if (isGatewayWorkerResolvableUrl(rawUrl)) {
            return activeGatewayWorkerUrl || '';
        }
        return '';
    }

    function buildDirectDownloadAction(rawUrl, cleanFn, options = {}) {
        if (!rawUrl || !isValidDownloadUrl(rawUrl)) {
            return { href: '', target: '_blank', isWorker: false, isDirect: false };
        }
        const safeName = cleanFn || cleanFilename('', {});
        const workerBase = selectWorkerForUrl(rawUrl);
        if (workerBase) {
            const dispParam = options?.disposition === 'inline' ? '&disposition=inline' : '';
            const workerHref = `${workerBase}?url=${encodeURIComponent(rawUrl)}&name=${encodeURIComponent(safeName)}${dispParam}`;
            return { href: workerHref, target: '_self', isWorker: true, isDirect: true };
        }
        if (isDirectMediaUrl(rawUrl)) {
            return { href: cleanUrl(rawUrl, { filename: safeName }), target: '_blank', isWorker: false, isDirect: true };
        }
        return { href: rawUrl, target: '_blank', isWorker: false, isDirect: false };
    }

    function buildSubtitleUrl(subUrl, labelTitle = 'Subtitles', format = 'vtt') {
        if (!subUrl) return '';
        const workerBase = activeWorkerUrl || activeGatewayWorkerUrl || '';
        if (workerBase) {
            return `${workerBase}?sub=${encodeURIComponent(subUrl)}&format=${encodeURIComponent(format)}&name=${encodeURIComponent(labelTitle)}`;
        }
        return subUrl;
    }

    function triggerDirectDownload(url, filename) {
        if (!url) return;
        const cleanFn = filename || cleanFilename('', {});
        const action = buildDirectDownloadAction(url, cleanFn);
        if (!action.href) return;

        if (!action.isDirect) {
            window.open(action.href, '_blank', 'noopener,noreferrer');
            return;
        }

        const a = document.createElement('a');
        a.href = action.href;
        a.download = cleanFn;
        if (!action.isWorker) {
            a.target = '_blank';
        }
        a.rel = 'noopener noreferrer';
        document.body.appendChild(a);
        a.click();
        setTimeout(() => a.remove(), 1000);
    }

    window.PhantomSanitizer = {
        cleanFilename: cleanFilename,
        cleanTitleForQuery: cleanTitleForQuery,
        cleanUrl: cleanUrl,
        sanitizeDownloadServerName: sanitizeDownloadServerName,
        buildStandardFilename: buildStandardFilename,
        isStreamingUrl: isStreamingUrl,
        isValidDownloadUrl: isValidDownloadUrl,
        isDirectMediaUrl: isDirectMediaUrl,
        isWorkerResolvableUrl: isWorkerResolvableUrl,
        isGatewayWorkerResolvableUrl: isGatewayWorkerResolvableUrl,
        configureWorker: configureWorker,
        probeWorker: probeWorker,
        getActiveWorkerUrl: getActiveWorkerUrl,
        getActiveGatewayWorkerUrl: getActiveGatewayWorkerUrl,
        buildDirectDownloadAction: buildDirectDownloadAction,
        buildSubtitleUrl: buildSubtitleUrl,
        triggerDirectDownload: triggerDirectDownload
    };

})(typeof window !== 'undefined' ? window : this);
