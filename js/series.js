
// ═══════════════════════════════════════════════════
// PHANTOM MOVIES - SERIES DETAIL PAGE
// ═══════════════════════════════════════════════════

// ─── PHANTOM ALWAYS-ACTIVE ANTI-HIJACK & POPUP SHIELD ───
let isUserNavigatingPhantom = false;
let lastSeriesSafeIntentAt = 0;

window.addEventListener('click', (e) => {
    const t = e.target;
    const isPlayerUi = t && t.closest(
        '.player-box, .player-curtain, .stream-server-btn, .failover-quick-btn, ' +
        '.player-pill-select, .episode-item, .season-tab, .binge-next-btn, ' +
        '.source-server-card, .stream-failover-bar, .btn-watchlist-toggle'
    );
    const isDlAction = t && t.closest('.btn-dl-direct, .btn-dl-multi, .download-card, .batch-dl-btn, #btnSeriesPlayerQuickDl, #seriesDownloadSubBtn, a[href][target="_blank"]');

    if (isDlAction) {
        lastSeriesSafeIntentAt = Date.now();
        window.PhantomAdShield?.markSafeIntent?.();
    } else if (isPlayerUi) {
        lastSeriesSafeIntentAt = 0;
        window.PhantomAdShield?.clearSafeIntent?.();
    }

    const navEl = t && t.closest('a[href], .nav-item, .search-box, .category-pill, .btn-primary, .back-link');
    if (navEl && !isPlayerUi) {
        const href = (navEl.getAttribute && navEl.getAttribute('href')) || '';
        if (!href.startsWith('#') && !href.toLowerCase().startsWith('javascript:')) {
            isUserNavigatingPhantom = true;
            window.__phantomAllowUserNav = true;
            if (document.activeElement && document.activeElement.tagName === 'IFRAME') {
                try { document.activeElement.blur(); } catch (_) { }
            }
            setTimeout(() => { isUserNavigatingPhantom = false; window.__phantomAllowUserNav = false; }, 3500);
        }
    }
}, true);

window.addEventListener('beforeunload', (e) => {
    if (isUserNavigatingPhantom) return;
    if (typeof isSeriesPlaying !== 'undefined' && isSeriesPlaying &&
        document.activeElement && (document.activeElement.tagName === 'IFRAME' || document.activeElement.closest('.player-box'))) {
        e.preventDefault();
        return (e.returnValue = '');
    }
});

function createMockWindow(url = '') {
    if (window.PhantomAdShield?.createMockWindow) {
        return window.PhantomAdShield.createMockWindow(url);
    }
    return {
        closed: false,
        focus: function() {},
        blur: function() {},
        close: function() {},
        location: { href: url || '' },
        document: {}
    };
}

function isAllowedSeriesPopupUrl(url) {
    if (!url || typeof url !== 'string') return false;
    const clean = url.trim().toLowerCase();
    if (!clean || clean === 'about:blank' || clean.startsWith('javascript:')) return false;
    if (
        clean.includes('greenmotors') ||
        clean.includes('4khdhub') ||
        clean.includes('azonahub') ||
        clean.includes('magiclinks.my') ||
        clean.includes('inventoryidea') ||
        clean.includes('bonuscaf') ||
        clean.includes('linkrit.com') ||
        clean.includes('explorclk.com') ||
        clean.includes('kmphotos.cv') ||
        clean.includes('winexch.com') ||
        clean.includes('gussiessmutchy') ||
        clean.includes('tagivi') ||
        clean.includes('profitablecpmrate') ||
        clean.includes('monetag') ||
        clean.includes('adsterra')
    ) {
        return false;
    }
    if (document.activeElement && (document.activeElement.tagName === 'IFRAME' || document.activeElement.closest('.player-box'))) {
        return false;
    }
    if (Date.now() - lastSeriesSafeIntentAt >= 2500) return false;
    return (
        clean.startsWith('magnet:') ||
        clean.startsWith('blob:') ||
        (window.location.hostname && clean.includes(window.location.hostname.toLowerCase())) ||
        /\/api\/d[1l]\b|workers\.dev|\.vercel\.app|\.r2\.dev|r2\.cloudflarestorage\.com|storage\.googleapis\.com|googleusercontent\.com|alcyone\.so|hubcdn|hubdrive|hubcloud|vcloud|fastdl|magiclinks\.lol|kmcloud|gofile|drive\.google|pixeldrain|buzzheavier|vikingfile|thepiratebay|mega\.nz|mediafire|gdflix|streamtape|filepress|gdtot|katdrive|drivehub|strem\.io|opensubtitles/i.test(clean)
    );
}

// Defuse rogue window.open calls with uBlock Origin-style mock defuser
const _originalWindowOpen = window.__phantomNativeOpen || window.open;
window.__phantomNativeOpen = _originalWindowOpen;
window.open = function(url, target, features) {
    if (window.PhantomAdShield?.open) {
        return window.PhantomAdShield.open(url, target, features);
    }
    if (isAllowedSeriesPopupUrl(url)) {
        return _originalWindowOpen.call(window, url, target, features);
    }
    console.warn('[Phantom Ad-Shield] Defused unauthorized popup attempt:', url);
    return createMockWindow(url);
};

// Focus recovery against click-hijacking popunders
window.addEventListener('blur', () => {
    if (document.activeElement && document.activeElement.tagName === 'IFRAME') {
        setTimeout(() => {
            window.focus();
        }, 40);
    }
});

let currentSeries = null;
let currentSeasonIndex = 0;
let currentEpisodeIndex = 0;
let currentStreams = [];
let liveMirrorsConfig = null;

function getSeriesIdFromURL() {
    return new URLSearchParams(window.location.search).get('id');
}

function escapeHTML(value) {
    return String(value ?? '').replace(/[&<>'"]/g, (char) => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;'
    }[char]));
}

function isDirectVideo(url) {
    if (!url || typeof url !== 'string') return false;
    return /\.(mp4|webm|ogg|mkv)(\?|#|$)|alcyone\.so|\.r2\.dev|r2\.cloudflarestorage\.com|storage\.googleapis\.com\/|video-downloads\.googleusercontent\.com|pixeldrain\.(?:com|dev)\/api\/file\/|\/api\/d[1l]\b/i.test(url);
}

let backupStrictSandbox = false;

function isBackupMirrorEmbed(url) {
    try {
        const host = new URL(url, window.location.href).hostname.replace(/^www\./, '').toLowerCase();
        return /(?:^|\.)(autoembed|2embed)\.[a-z0-9-]+$/i.test(host);
    } catch (_) {
        return false;
    }
}

function isSandboxForbiddenEmbed(url) {
    try {
        const host = new URL(url, window.location.href).hostname.replace(/^www\./, '').toLowerCase();
        if (host === 'vidlink.pro' || host.endsWith('.vidlink.pro')
            || host === 'vidlink.online' || host.endsWith('.vidlink.online')
            || host === 'vidsrc.sh' || host.endsWith('.vidsrc.sh')
            || host === 'vidsrc.me' || host.endsWith('.vidsrc.me')) {
            return true;
        }
        if (isBackupMirrorEmbed(url)) {
            return !backupStrictSandbox;
        }
        return false;
    } catch (_) {
        return /vidlink\.|vidsrc\.|2embed\.|autoembed\./i.test(url || '');
    }
}

function toggleSeriesBackupStrictSandbox() {
    backupStrictSandbox = !backupStrictSandbox;
    const activeStream = (currentStreams && currentStreams[currentSeriesStreamIndex]) || (currentStreams && currentStreams[0]);
    const episode = getCurrentEpisode();
    const season = getSeasons()[currentSeasonIndex];
    if (activeStream && isBackupMirrorEmbed(activeStream.url) && isSeriesPlaying) {
        mountSeriesStream(activeStream, episode, season);
        showToast(
            backupStrictSandbox
                ? 'Strict Ad-Block Sandbox ON (blocks iframe popups; turn OFF if player blocks playback)'
                : 'Standard Ad-Shield ON (compatible with all backup mirrors)',
            'info'
        );
    } else {
        renderSeriesFailoverBar();
    }
}

function playerMarkup(url, poster = '', title = '') {
    if (isDirectVideo(url)) {
        return `<video class="stream-frame" controls playsinline poster="${escapeHTML(poster)}">
            <source src="${escapeHTML(url)}">
            Your browser does not support the video tag.
        </video>`;
    }

    if (url) {
        // Apply strict sandbox on compatible embeds (CineSrc, etc.), while omitting sandbox for providers
        // that block sandboxed frames (VidLink, VidSrc, AutoEmbed, 2Embed).
        const sandboxAttr = isSandboxForbiddenEmbed(url)
            ? ''
            : ' sandbox="allow-scripts allow-same-origin allow-forms allow-presentation"';
        const backupShieldAttr = isBackupMirrorEmbed(url)
            ? ' data-backup-ad-shield="1"'
            : '';
        return `<iframe class="stream-frame" src="${escapeHTML(url)}" title="${escapeHTML(title)}" allowfullscreen allow="autoplay; fullscreen; picture-in-picture; encrypted-media; accelerometer; gyroscope" referrerpolicy="no-referrer-when-downgrade"${sandboxAttr}${backupShieldAttr}></iframe>`;
    }

    return `<div class="stream-placeholder"><div>▶</div><p>Episode streaming link is not available.</p></div>`;
}

function ensureSeasonHasEpisodes(season) {
    if (!season) return [];
    if (!Array.isArray(season.episodes)) season.episodes = [];
    if (!season.episodes.length) {
        season._isAutoEpisodes = true;
        const count = season._fallbackCount || 12;
        for (let i = 1; i <= count; i++) {
            season.episodes.push({
                episodeNumber: i,
                title: `Episode ${i}`,
                duration: '',
                streams: [],
                downloads: []
            });
        }
    }
    return season.episodes;
}

function getSeasons() {
    const list = Array.isArray(currentSeries?.seasons) ? currentSeries.seasons : [];
    if (!list.length && currentSeries) {
        currentSeries.seasons = [{ seasonNumber: 1, title: 'Season 1', combined: false, streams: currentSeries.streams || [], downloads: currentSeries.downloads || [], episodes: [] }];
    }
    return currentSeries?.seasons || [];
}

function getCurrentEpisode() {
    const season = getSeasons()[currentSeasonIndex];
    const eps = ensureSeasonHasEpisodes(season);
    return eps[currentEpisodeIndex] || null;
}

function loadMoreFallbackEpisodes() {
    const season = getSeasons()[currentSeasonIndex];
    if (!season) return;
    const currLen = (season.episodes || []).length;
    const nextMax = Math.min(currLen + 12, 60);
    for (let i = currLen + 1; i <= nextMax; i++) {
        season.episodes.push({
            episodeNumber: i,
            title: `Episode ${i}`,
            duration: '',
            streams: [],
            downloads: []
        });
    }
    season._fallbackCount = nextMax;
    renderEpisodes();
    renderSeriesFailoverBar();
}

async function hydrateSeriesFromTVMaze(series) {
    if (!series || series._tvmazeHydrated) return;
    series._tvmazeHydrated = true;
    const seasons = Array.isArray(series.seasons) ? series.seasons : [];
    const needsGuide = !seasons.length || seasons.some(s => !s.episodes || !s.episodes.length || s._isAutoEpisodes);
    if (!needsGuide) return;

    try {
        let showId = null;
        if (series.imdb_id && /^tt\d+$/i.test(series.imdb_id)) {
            const r = await fetch(`https://api.tvmaze.com/lookup/shows?imdb=${encodeURIComponent(series.imdb_id.trim())}`);
            if (r.ok) {
                const j = await r.json().catch(() => null);
                if (j?.id) showId = j.id;
            }
        }
        if (!showId && series.title) {
            const cleanT = series.title.replace(/\s*\(\d{4}\)\s*$/g, '').trim();
            const r = await fetch(`https://api.tvmaze.com/singlesearch/shows?q=${encodeURIComponent(cleanT)}`);
            if (r.ok) {
                const j = await r.json().catch(() => null);
                if (j?.id) showId = j.id;
            }
        }
        if (!showId) return;

        const epResp = await fetch(`https://api.tvmaze.com/shows/${showId}/episodes`);
        if (!epResp.ok) return;
        const epList = await epResp.json().catch(() => null);
        if (!Array.isArray(epList) || !epList.length) return;

        if (!currentSeries || String(currentSeries.id) !== String(series.id)) return;

        const bySeason = new Map();
        (series.seasons || []).forEach((s, idx) => {
            bySeason.set(Number(s.seasonNumber ?? (idx + 1)), s);
        });

        const grouped = new Map();
        epList.forEach((ep) => {
            const sNum = Number(ep.season || 0);
            const eNum = Number(ep.number || 0);
            if (sNum < 1 || eNum < 1) return;
            if (!grouped.has(sNum)) grouped.set(sNum, []);
            grouped.get(sNum).push({
                episodeNumber: eNum,
                title: (ep.name || `Episode ${eNum}`).trim(),
                duration: ep.runtime ? `${ep.runtime}m` : '45m',
                streams: [],
                downloads: []
            });
        });

        grouped.forEach((tvEps, sNum) => {
            let sObj = bySeason.get(sNum);
            if (!sObj) {
                sObj = { seasonNumber: sNum, title: `Season ${sNum}`, combined: false, streams: [], downloads: [], episodes: [] };
                series.seasons.push(sObj);
                bySeason.set(sNum, sObj);
            }
            if (!sObj.episodes || !sObj.episodes.length || sObj._isAutoEpisodes) {
                const prevDls = new Map();
                (sObj.episodes || []).forEach(e => {
                    if (e.downloads?.length) prevDls.set(Number(e.episodeNumber), e.downloads);
                });
                sObj.episodes = tvEps.map(ep => ({
                    ...ep,
                    downloads: prevDls.get(ep.episodeNumber) || []
                }));
                sObj._isAutoEpisodes = false;
            }
        });

        series.seasons.sort((a, b) => Number(a.seasonNumber || 1) - Number(b.seasonNumber || 1));
        renderSeasonTabs();
        renderEpisodes();
        renderSeriesFailoverBar();
        renderSeriesBingeBar();
    } catch (_) { }
}

const SERVER_LABELS = [
    "Server 1 (Direct HD)",
    "Server 1 (KM Cloud)",
    "Server 1 (Multi-Audio)",
    "Server 2 (CineSrc)",
    "Server 3 (VidLink)",
    "Server 4 (VidSrc)",
    "Server 5 (Backup)",
    "Server 6 (Global Mirror)"
];

let DEFAULT_TV_PROVIDERS = [
    { id: "cinesrc", name: "Server 2 (CineSrc)", template: "https://cinesrc.st/embed/tv/{id}?s={s}&e={e}", requiresTmdb: false },
    { id: "vidlink", name: "Server 3 (VidLink)", template: "https://vidlink.pro/tv/{tmdb}/{s}/{e}?primaryColor=0284c7&autoplay=false", requiresNumericTmdb: true },
    { id: "vidsrc_tv", name: "Server 4 (VidSrc)", template: "https://vidsrc.sh/embed/tv?tmdb={id}&season={s}&episode={e}", requiresTmdb: false },
    { id: "autoembed", name: "Server 5 (Backup)", template: "https://autoembed.me/tv/imdb/{imdb}-{s}-{e}", requiresImdb: true },
    { id: "2embed", name: "Server 6 (Global Mirror)", template: "https://www.2embed.cc/embedtv/{imdb}&s={s}&e={e}", requiresImdb: true }
];

async function loadLiveMirrors() {
    if (window.PHANTOM_MIRRORS_CACHE) {
        liveMirrorsConfig = window.PHANTOM_MIRRORS_CACHE;
        await applyLiveMirrors(liveMirrorsConfig);
        return;
    }
    try {
        const cached = sessionStorage.getItem('phantom_mirrors_cache_v7');
        const cacheTime = sessionStorage.getItem('phantom_mirrors_time_v7');
        if (cached && cacheTime && (Date.now() - Number(cacheTime) < 5 * 60 * 1000)) {
            liveMirrorsConfig = JSON.parse(cached);
            window.PHANTOM_MIRRORS_CACHE = liveMirrorsConfig;
            await applyLiveMirrors(liveMirrorsConfig);
            return;
        }
    } catch (_) { }

    try {
        const resp = await fetch('data/mirrors.json?v=' + Date.now());
        if (resp.ok) {
            const data = await resp.json();
            liveMirrorsConfig = data;
            window.PHANTOM_MIRRORS_CACHE = data;
            sessionStorage.setItem('phantom_mirrors_cache_v7', JSON.stringify(data));
            sessionStorage.setItem('phantom_mirrors_time_v7', String(Date.now()));
            await applyLiveMirrors(data);
        }
    } catch (err) {
        console.warn('[Mirrors] Using default series providers:', err);
        await window.PhantomSanitizer?.probeWorker?.(null);
        window.PhantomTorrent?.configureTorrentBackend?.(null);
    }
}

const dynamicStreamHosts = new Set();

async function applyLiveMirrors(data) {
    if (!data) return;
    await window.PhantomSanitizer?.probeWorker?.(data);
    window.PhantomTorrent?.configureTorrentBackend?.(data);
    const provs = data.streaming?.providers || [];
    provs.forEach(p => {
        (p.domains || []).forEach(dom => {
            try {
                const h = new URL(dom).hostname.toLowerCase();
                if (h && !/vidsrc\.pm|kmphotos\.cv|allmovieland|1xcinema|player\.autoembed\.cc/i.test(h)) {
                    dynamicStreamHosts.add(h);
                }
            } catch (_) { }
        });
        const found = DEFAULT_TV_PROVIDERS.find(dp => dp.id === p.id);
        if (found && p.tvTemplate && p.domains && p.domains.length) {
            const activeDomain = p.domains[0].replace(/\/+$/, '');
            if (/vidsrc\.pm|kmphotos\.cv|allmovieland|1xcinema/i.test(activeDomain)) return;
            const tmpl = p.tvTemplate;
            found.template = activeDomain + (tmpl.startsWith('/') ? tmpl : '/' + tmpl);
        }
    });
}

function isAllowedStreamUrl(url) {
    if (!url) return false;
    if (/vidsrc\.pm|vidlink\.pro\/tv\/tt|kmphotos\.cv|allmovieland|1xcinema|player\.autoembed\.cc/i.test(url)) return false;
    try {
        const h = new URL(url, window.location.href).hostname.toLowerCase();
        if (dynamicStreamHosts.has(h)) return true;
    } catch (_) { }
    return /playdrive\.vip|kmcloud\.lol|alcyone\.so|\.r2\.dev|r2\.cloudflarestorage\.com|storage\.googleapis\.com|googleusercontent\.com|pixeldrain\.(?:com|dev)\/api\/file\/|cinesrc\.st|vidsrc\.sh|autoembed\.me|autoembed\.co|autoembed\.cc|vidlink\.pro|vidlink\.online|2embed\.cc|\/api\/d[1l]\b|vercel\.app|\.(mp4|webm|m3u8|mkv)(\?|#|$)/i.test(url);
}

function cleanServerLabel(name, index, url) {
    const combined = ((name || '') + ' ' + (url || '')).toLowerCase();
    if (combined.includes('kmphotos') || combined.includes('kmcloud') || combined.includes('alcyone') || combined.includes('r2.dev')) {
        return "Server 1 (KM Cloud)";
    }
    if (combined.includes('playdrive') || combined.includes('multi-audio')) {
        return "Server 1 (Multi-Audio)";
    }
    if (combined.includes('cinesrc') || (/server\s*1/i.test(name) && !combined.includes('vidlink') && !combined.includes('vidsrc') && !combined.includes('autoembed') && !combined.includes('2embed') && !combined.includes('playdrive') && !combined.includes('km'))) {
        return "Server 2 (CineSrc)";
    }
    if (combined.includes('vidlink') || (/server\s*2/i.test(name) && !combined.includes('cinesrc') && !combined.includes('vidsrc') && !combined.includes('autoembed') && !combined.includes('2embed'))) {
        return "Server 3 (VidLink)";
    }
    if (combined.includes('vidsrc')) {
        return "Server 4 (VidSrc)";
    }
    if (combined.includes('autoembed') || (/server\s*3/i.test(name) && !combined.includes('cinesrc') && !combined.includes('vidsrc') && !combined.includes('vidlink') && !combined.includes('2embed'))) {
        return "Server 5 (Backup)";
    }
    if (combined.includes('2embed') || /server\s*[46]/i.test(name)) {
        return "Server 6 (Global Mirror)";
    }
    return name || SERVER_LABELS[index] || `Server ${index + 1}`;
}

function seasonStreams(season) {
    return (Array.isArray(season?.streams) ? season.streams : [])
        .filter(s => s && s.url && isAllowedStreamUrl(s.url))
        .map((s, i) => ({ name: cleanServerLabel(s.name, i, s.url), url: s.url }));
}

function normalizeStreams(episode) {
    const season = getSeasons()[currentSeasonIndex];
    let raw = [];
    if (season?.combined) raw = seasonStreams(season);
    else if (currentSeries?.combined) raw = seasonStreams(currentSeries);
    else if (Array.isArray(episode?.streams) && episode.streams.length) {
        raw = episode.streams.filter(s => s && s.url && isAllowedStreamUrl(s.url)).map((s, i) => ({ name: cleanServerLabel(s.name, i, s.url), url: s.url }));
    } else if (episode?.__isSeasonFallback && Array.isArray(season?.streams) && season.streams.length) {
        raw = seasonStreams(season);
    }

    const imdb = currentSeries?.imdb_id || '';
    const tmdb = currentSeries?.tmdb_id || '';
    const sNum = season?.seasonNumber ?? (currentSeasonIndex + 1);
    const eNum = episode?.episodeNumber ?? (currentEpisodeIndex + 1);

    const streamMap = new Map();

    // 0. MovieBox-style Unified Episode Stream (promote verified R2/FastDL/VCloud/Worker links to Server 1)
    const epDownloads = Array.isArray(episode?.downloads) && episode.downloads.length
        ? episode.downloads
        : ((season?.combined || episode?.__isSeasonFallback) && Array.isArray(season?.downloads) && season.downloads.length
            ? season.downloads
            : (episode?.__isSeasonFallback && Array.isArray(currentSeries?.downloads) ? currentSeries.downloads : []));
    const directBundle = window.PhantomPlayer?.extractDirectPlayableStreams?.(
        epDownloads,
        { title: currentSeries?.title || 'Series', s: sNum, ep: eNum }
    );
    if (directBundle?.hasDirect && directBundle.defaultOption) {
        streamMap.set('Server 1 (Direct HD)', {
            name: 'Server 1 (Direct HD)',
            url: directBundle.defaultOption.streamUrl,
            isDirectNative: true,
            qualities: directBundle.options,
            activeQualityIndex: directBundle.defaultIndex
        });
    }

    // 1. Add valid raw custom streams (only rewrite/bypass hardcoded s=1&e=1 when selecting another episode)
    raw.forEach((s, i) => {
        let u = s.url.trim();
        const isSeasonPlaceholderUrl = /([?&]s=1&e=1\b|\/tv\/\d+\/1\/1\b|-\s*1-1\b|season=1&episode=1\b)/i.test(u);
        const cameFromFallback = !Array.isArray(episode?.streams) || !episode.streams.length;
        if (cameFromFallback && isSeasonPlaceholderUrl && (sNum !== 1 || eNum !== 1)) {
            return; // Let DEFAULT_TV_PROVIDERS build exact (sNum, eNum) below
        }
        const label = cleanServerLabel(s.name, i, u);
        streamMap.set(label, { name: label, url: u });
    });

    // 2. Add verified dynamic streams using live templates
    const hasNumericTmdb = /^\d+$/.test(String(tmdb || '').trim());
    DEFAULT_TV_PROVIDERS.forEach(p => {
        if (p.requiresNumericTmdb && !hasNumericTmdb) return;
        if (p.requiresTmdb && !tmdb) return;
        if (p.requiresImdb && !imdb) return;
        const id = hasNumericTmdb ? tmdb : (tmdb || imdb);
        let tmpl = p.template;
        if (p.id === 'vidsrc_tv' && !hasNumericTmdb && imdb) {
            tmpl = tmpl.replace(/([?&])tmdb=\{id\}/i, '$1imdb={imdb}');
        }
        const u = tmpl
            .replace('{id}', encodeURIComponent(id))
            .replace('{imdb}', encodeURIComponent(imdb || tmdb))
            .replace('{tmdb}', encodeURIComponent(tmdb || imdb))
            .replace('{s}', encodeURIComponent(sNum))
            .replace('{e}', encodeURIComponent(eNum));
        if (!streamMap.has(p.name)) {
            streamMap.set(p.name, { name: p.name, url: u });
        }
    });

    // 3. Return canonical ordered streams (preserving any extra custom servers too)
    const result = [];
    const seenLabels = new Set();
    SERVER_LABELS.forEach(label => {
        if (streamMap.has(label)) {
            result.push(streamMap.get(label));
            seenLabels.add(label);
        }
    });
    streamMap.forEach((val, key) => {
        if (!seenLabels.has(key)) {
            result.push(val);
        }
    });

    const tBackend = window.PhantomTorrent?.getTorrentBackend?.();
    if (tBackend && (imdb || (currentSeries?.torrent && currentSeries.torrent.magnet))) {
        const tLabel = tBackend.label || 'Server 7 (Torrent HD)';
        if (!result.some((s) => s.name === tLabel)) {
            result.push({ name: tLabel, url: '', isTorrentStream: true, season: sNum, episode: eNum });
        }
    }

    return result.length ? result : Array.from(streamMap.values());
}


function generateFallbackSeriesDownloads(series, seasonNum = 1) {
    return [
        { quality: `Season ${seasonNum} (480p SD)`, size: '1.8 GB', server: 'Fast Cloud Mirror', url: '', color: '#ffd70f' },
        { quality: `Season ${seasonNum} (720p HD)`, size: '3.9 GB', server: 'High Speed Cloud', url: '', color: '#06b6d4' },
        { quality: `Season ${seasonNum} (1080p FHD)`, size: '8.5 GB', server: 'VIP Fast Server', url: '', color: '#10b981' }
    ];
}

function cleanTitleForQuery(rawTitle) {
    return window.PhantomSanitizer?.cleanTitleForQuery
        ? window.PhantomSanitizer.cleanTitleForQuery(rawTitle)
        : String(rawTitle || '').replace(/[:\-–—\(\)\[\]]/g, ' ').replace(/\s+/g, ' ').trim();
}

function sanitizeDownloadServerName(serverName) {
    return window.PhantomSanitizer?.sanitizeDownloadServerName
        ? window.PhantomSanitizer.sanitizeDownloadServerName(serverName)
        : (serverName || 'Fast Cloud');
}

function isStreamingUrl(url) {
    return window.PhantomSanitizer?.isStreamingUrl
        ? window.PhantomSanitizer.isStreamingUrl(url)
        : /embed|vidsrc|autoembed|multiembed|smashystream|player\.|2embed/i.test(url || '');
}

function isValidDownloadUrl(url) {
    return window.PhantomSanitizer?.isValidDownloadUrl
        ? window.PhantomSanitizer.isValidDownloadUrl(url)
        : Boolean(url && !String(url).includes('download.html'));
}

function normalizeDownloads(episode) {
    const season = getSeasons()[currentSeasonIndex];
    if (episode && Array.isArray(episode.downloads) && episode.downloads.length) {
        const valid = episode.downloads
            .filter(d => d && (d.direct_url || d.url) && isValidDownloadUrl(d.direct_url || d.url));
        if (valid.length) return valid;
    }
    if (season && Array.isArray(season.downloads) && season.downloads.length) {
        const valid = season.downloads
            .filter(d => d && (d.direct_url || d.url) && isValidDownloadUrl(d.direct_url || d.url));
        if (valid.length) return valid;
    }
    if (currentSeries && Array.isArray(currentSeries.downloads) && currentSeries.downloads.length) {
        const valid = currentSeries.downloads
            .filter(d => d && (d.direct_url || d.url) && isValidDownloadUrl(d.direct_url || d.url));
        if (valid.length) return valid;
    }
    return [];
}


// ─── MEDIA SPECIFICATIONS, CAST CHIPS & SEASON BATCH PACKS ───
function extractCastList(item) {
    if (Array.isArray(item.cast) && item.cast.length) return item.cast;
    const desc = item.description || '';
    const match = desc.match(/starring\s+([^.\n]+)/i);
    if (match && match[1]) {
        return match[1].split(',').map(s => s.trim()).filter(Boolean);
    }
    return [];
}

function renderCastChips(series) {
    const cast = extractCastList(series);
    if (!cast.length) return '';
    return `
        <div class="cast-section">
            <div class="cast-header">
                <span class="cast-title">Starring</span>
            </div>
            <div class="cast-chips-wrap">
                ${cast.map(actor => `
                    <a class="cast-chip" href="movies.html?search=${encodeURIComponent(actor)}">
                        <span class="cast-name">${escapeHTML(actor)}</span>
                    </a>
                `).join('')}
            </div>
        </div>
    `;
}

function renderMediaSpecs(series) {
    const seasons = getSeasons();
    const allDownloads = [];
    const pushDls = (list) => {
        if (!Array.isArray(list)) return;
        list.forEach(d => {
            if (d && (d.direct_url || d.url) && isValidDownloadUrl(d.direct_url || d.url)) {
                allDownloads.push(d);
            }
        });
    };
    pushDls(series?.downloads);
    seasons.forEach(s => {
        pushDls(s?.downloads);
        (s?.episodes || []).forEach(ep => pushDls(ep?.downloads));
    });

    const qualities = [...new Set(allDownloads.map(d => (d.quality || d.label || '').trim()).filter(Boolean))];
    const codecs = [...new Set(allDownloads.map(d => (d.codec || '').trim()).filter(Boolean))];
    const hasTorrent = Boolean(series?.torrent?.magnet);

    if (!qualities.length && !codecs.length && !hasTorrent) {
        return '';
    }

    const specItems = [];
    if (qualities.length) {
        specItems.push(`
            <div class="spec-item">
                <div class="spec-text">
                    <span class="spec-label">Available Qualities</span>
                    <span class="spec-val">${escapeHTML(qualities.slice(0, 6).join(' • '))}</span>
                </div>
            </div>
        `);
    }
    if (codecs.length) {
        specItems.push(`
            <div class="spec-item">
                <div class="spec-text">
                    <span class="spec-label">Format</span>
                    <span class="spec-val">${escapeHTML(codecs.slice(0, 3).join(' • '))}</span>
                </div>
            </div>
        `);
    }
    if (seasons.length) {
        const epTotal = seasons.reduce((sum, s) => sum + ((s.episodes || []).length), 0);
        specItems.push(`
            <div class="spec-item">
                <div class="spec-text">
                    <span class="spec-label">Seasons</span>
                    <span class="spec-val">${seasons.length} Season${seasons.length > 1 ? 's' : ''}${epTotal ? ` • ${epTotal} Episode${epTotal === 1 ? '' : 's'}` : ''}</span>
                </div>
            </div>
        `);
    }
    if (hasTorrent) {
        specItems.push(`
            <div class="spec-item">
                <div class="spec-text">
                    <span class="spec-label">Torrent</span>
                    <span class="spec-val">${escapeHTML(series.torrent.size || 'Magnet available')}</span>
                </div>
            </div>
        `);
    }

    return `
        <div class="tech-specs-card">
            <div class="specs-header">
                <span class="specs-title">Media Details</span>
            </div>
            <div class="specs-grid">
                ${specItems.join('')}
            </div>
        </div>
    `;
}


function getQualityClass(quality = '') {
    const q = quality.toLowerCase();
    if (q.includes('4k') || q.includes('2160') || q.includes('uhd')) return 'q-4k';
    if (q.includes('1080')) return 'q-1080p';
    if (q.includes('720')) return 'q-720p';
    return 'q-480p';
}

function getQualityAccent(quality = '') {
    const q = quality.toLowerCase();
    if (q.includes('4k') || q.includes('2160') || q.includes('uhd')) return { accent: '#c084fc', glow: 'rgba(168, 85, 247, 0.25)', label: '4K Ultra HD' };
    if (q.includes('1080')) return { accent: '#34d399', glow: 'rgba(16, 185, 129, 0.25)', label: '1080p Full HD' };
    if (q.includes('720')) return { accent: '#38bdf8', glow: 'rgba(14, 165, 233, 0.25)', label: '720p HD' };
    return { accent: '#fbbf24', glow: 'rgba(245, 158, 11, 0.25)', label: '480p SD' };
}

function renderSeasonBatchPack(series, seasonIndex) {
    const season = getSeasons()[seasonIndex];
    const sNum = season?.seasonNumber ?? (seasonIndex + 1);
    const sTitle = season?.title || `Season ${sNum}`;
    const validSeasonDls = (season?.downloads || []).filter(d => d && (d.direct_url || d.url) && isValidDownloadUrl(d.direct_url || d.url));
    const hasMagnet = Boolean(series?.torrent?.magnet);

    if (!validSeasonDls.length && !hasMagnet) {
        return '';
    }

    const cards = validSeasonDls.map((dl, idx) => {
        const quality = dl.quality || `${sTitle} Pack ${idx + 1}`;
        const size = dl.size || 'Season Zip';
        const server = sanitizeDownloadServerName(dl.server || 'Season Pack Cloud');
        const accent = getQualityAccent(quality).accent;
        const rawUrl = dl.direct_url || dl.url;
        const cleanFn = window.PhantomSanitizer ? window.PhantomSanitizer.cleanFilename(dl.filename || '', {
            title: series.title,
            year: series.year,
            s: sNum,
            quality: quality
        }) : `${series.title || 'Series'}.S${String(sNum).padStart(2, '0')}.${quality}.zip`;

        const action = window.PhantomSanitizer?.buildDirectDownloadAction
            ? window.PhantomSanitizer.buildDirectDownloadAction(rawUrl, cleanFn)
            : { href: rawUrl, target: '_blank', isDirect: false };
        const dlAttr = action.isDirect ? `download="${escapeHTML(cleanFn)}"` : '';

        return `
            <a class="download-card batch-dl-btn" href="${escapeHTML(action.href)}" target="${action.target}" rel="noopener noreferrer" ${dlAttr} data-filename="${escapeHTML(cleanFn)}" style="--download-color:${accent}">
                <div>
                    <strong>${escapeHTML(sTitle)} • ${escapeHTML(quality)}</strong>
                    <span>${escapeHTML(server)} • ${escapeHTML(size)}</span>
                </div>
                <em>Direct Download</em>
            </a>
        `;
    });

    if (hasMagnet) {
        cards.push(`
            <a class="download-card batch-dl-btn" href="${escapeHTML(series.torrent.magnet)}" target="_self" style="--download-color:#a855f7">
                <div>
                    <strong>${escapeHTML(sTitle)} Magnet</strong>
                    <span>${escapeHTML(series.torrent.size || 'Season Torrent')}</span>
                </div>
                <em>Open Magnet</em>
            </a>
        `);
    }

    return `
        <div class="season-batch-card">
            <div class="batch-header">
                <div>
                    <span class="batch-badge">Season Pack</span>
                    <h3 class="batch-title">Download ${escapeHTML(sTitle)}</h3>
                </div>
            </div>
            <div class="batch-grid">
                ${cards.join('')}
            </div>
        </div>
    `;
}

function updateSeasonBatchPack() {
    const container = document.getElementById('seasonBatchContainer');
    if (container && currentSeries) {
        container.innerHTML = renderSeasonBatchPack(currentSeries, currentSeasonIndex);
    }
}


function renderSeries(series) {
    currentSeries = series;
    currentSeasonIndex = 0;
    currentEpisodeIndex = 0;
    currentSeriesStreamIndex = 0;
    if (typeof testedSeriesFailedUrls !== 'undefined') testedSeriesFailedUrls.clear();
    if (typeof seriesFailoverWatchdogTimer !== 'undefined' && seriesFailoverWatchdogTimer) {
        clearTimeout(seriesFailoverWatchdogTimer);
        seriesFailoverWatchdogTimer = null;
    }

    const detail = document.getElementById('seriesDetail');
    const banner = series.banner || series.poster || '';
    const seasons = getSeasons();
    const episodeCount = seasons.reduce((sum, s) => sum + ((s.episodes || []).length), 0);
    const seasonCountText = seasons.length ? `${seasons.length} Season${seasons.length > 1 ? 's' : ''}` : '';
    const meta = ['Series', series.genre, series.year, seasonCountText, episodeCount ? `${episodeCount} Episode${episodeCount === 1 ? '' : 's'}` : '', series.rating ? `★ ${series.rating}` : ''].filter(Boolean).join(' • ');

    document.title = `${series.title} - Phantom Movies`;
    updateSEOMeta(series.title, series.description || '', series.poster || series.banner || '');
    // Set canonical URL
    const canonicalLink = document.querySelector('link[rel="canonical"]');
    if (canonicalLink) {
      canonicalLink.href = `https://phantommovies.online/series.html?id=${encodeURIComponent(series.id)}`;
    } else {
      const link = document.createElement('link');
      link.rel = 'canonical';
      link.href = `https://phantommovies.online/series.html?id=${encodeURIComponent(series.id)}`;
      document.head.appendChild(link);
    }

    detail.innerHTML = `
        <section class="watch-section">
            <div class="detail-hero-bg" style="background-image:url('${escapeHTML(banner)}')"></div>
            <div class="watch-wrap">
                <div class="player-box" id="seriesPlayerBox"></div>
                <div id="seriesBingeContainer"></div>
                <div id="seriesFailoverContainer"></div>
                <div id="seriesStreamButtons"></div>
            </div>
        </section>

        <section class="movie-detail-content series-content-grid">
            <div class="detail-poster-card">
                ${series.poster ? `<img src="${escapeHTML(series.poster)}" alt="${escapeHTML(series.title)} poster">` : '<div class="poster-fallback">Series</div>'}
            </div>

            <div class="detail-info-card">
                ${series.badge ? `<div class="feat-tag">${escapeHTML(series.badge)}</div>` : '<div class="feat-tag">Series</div>'}
                <h1>${escapeHTML(series.title)}</h1>
                <p class="detail-meta">
                    <span>${escapeHTML(meta)}</span>
                </p>
                <div style="display: flex; gap: 10px; flex-wrap: wrap; margin: 14px 0 16px;">
                    <button class="btn-watchlist-toggle" id="btnWatchlistToggle" onclick="toggleWatchlist()">
                        <span id="watchlistIcon">+</span> <span id="watchlistText">Watchlist</span>
                    </button>
                    ${series.trailerLink ? `<button class="btn-watchlist-toggle" onclick="openTrailerModal('${escapeHTML(series.trailerLink)}', '${escapeHTML(series.title)}')">
                        <span>Watch Trailer</span>
                    </button>` : ''}
                </div>
                <p class="detail-desc">${escapeHTML(series.description || 'No description available.')}</p>
                ${renderCastChips(series)}
                ${(series.combined || (series.seasons || []).some(s => s.combined)) ? '<p class="detail-meta" style="margin-top:6px;">Full season combined in a single video file.</p>' : ''}

                <div class="series-browser">
                    <div class="series-tabs" id="seasonTabs"></div>
                    <div class="episode-list" id="episodeList"></div>
                </div>

                <div id="seasonBatchContainer">
                    ${renderSeasonBatchPack(series, 0)}
                </div>

                ${renderMediaSpecs(series)}

                <div class="download-section">
                    <div class="sec-title">EPISODE <span>DOWNLOADS</span></div>
                    <div class="download-grid" id="episodeDownloads"></div>
                </div>
            </div>
        </section>
    `;

    renderSeasonTabs();
    renderEpisodes();
    playEpisode(0, false);
    hydrateSeriesFromTVMaze(series);
    updateWatchlistButtonState();
    loadAndRenderAds('series');

    if (typeof gtag !== 'undefined') {
        gtag('event', 'series_detail_view', {
            movie_title: series.title,
            movie_id: series.id,
            genre: series.genre || ''
        });
    }
}

let currentSeriesStreamIndex = 0;
let seriesFailoverWatchdogTimer = null;
let testedSeriesFailedUrls = new Set();
let currentSeriesPlayerController = null;
let currentEpisodeSubtitles = [];
let activeSeriesSubLang = 'eng';

function getSeriesStreamStatusText(stream) {
    if (!stream) return 'Server 1';
    return `Playing on ${escapeHTML(stream.name)}`;
}

function showToast(message, type = 'info') {
    const toast = document.getElementById('toast');
    if (!toast) return;
    toast.textContent = message;
    toast.className = 'toast ' + type + ' show';
    setTimeout(() => {
        toast.classList.remove('show');
    }, 3500);
}

function triggerSeriesPlayerInstantDownload() {
    if (!currentSeries) return;
    const season = (getSeasons && getSeasons()[currentSeasonIndex]) || {};
    const episode = getCurrentEpisode() || {};
    const sNum = season?.seasonNumber ?? (currentSeasonIndex + 1);
    const epNum = episode?.episodeNumber ?? (currentEpisodeIndex + 1);

    const activeStream = (currentStreams && currentStreams[currentSeriesStreamIndex]) || (currentStreams && currentStreams[0]) || {};
    if (activeStream?.isDirectNative && activeStream.qualities?.length) {
        const opt = activeStream.qualities[activeStream.activeQualityIndex || 0] || activeStream.qualities[0];
        if (opt?.downloadHref) {
            showToast(`Downloading ${opt.shortLabel}: ${opt.downloadName}`);
            const a = document.createElement('a');
            a.href = opt.downloadHref;
            a.download = opt.downloadName;
            if (!opt.isWorker) a.target = '_blank';
            a.rel = 'noopener noreferrer';
            document.body.appendChild(a);
            a.click();
            setTimeout(() => a.remove(), 1000);
            return;
        }
    }

    const streamUrl = activeStream.url || episode?.streamLink || currentSeries.streamLink || '';

    // Standard sanitized clean filename for episode (e.g. Series.S01E01.1080p.mkv)
    const cleanFn = window.PhantomSanitizer ? window.PhantomSanitizer.cleanFilename('', {
        title: currentSeries.title,
        s: sNum,
        ep: epNum,
        quality: '1080p',
        codec: 'WEB-DL'
    }) : `${(currentSeries.title || 'Series')}.S${String(sNum).padStart(2, '0')}E${String(epNum).padStart(2, '0')}.1080p.mkv`;

    // 1. If playing direct video (native MP4/MKV or R2/Alcyone CDN)
    if (isDirectVideo(streamUrl)) {
        showToast(`Downloading ${cleanFn}`);
        if (window.PhantomSanitizer) {
            window.PhantomSanitizer.triggerDirectDownload(streamUrl, cleanFn);
        } else {
            const a = document.createElement('a');
            a.href = streamUrl;
            a.download = cleanFn;
            a.target = '_blank';
            a.rel = 'noopener noreferrer';
            document.body.appendChild(a);
            a.click();
            setTimeout(() => a.remove(), 1000);
        }
        return;
    }

    // 2. Check if episode or season has verified direct downloads
    const dls = normalizeDownloads(episode);
    let bestDl = dls.find(d => d.direct_url && !d.direct_url.includes('download.html') && isValidDownloadUrl(d.direct_url));
    if (!bestDl) {
        bestDl = dls.find(d => d.url && !d.url.includes('download.html') && isValidDownloadUrl(d.url));
    }

    if (bestDl) {
        const targetUrl = bestDl.direct_url || bestDl.url;
        if (targetUrl) {
            const action = window.PhantomSanitizer?.buildDirectDownloadAction?.(targetUrl, cleanFn);
            if (action?.isDirect || window.PhantomSanitizer?.isDirectMediaUrl(targetUrl)) {
                showToast(`Downloading ${cleanFn}`);
                window.PhantomSanitizer.triggerDirectDownload(targetUrl, cleanFn);
                return;
            } else {
                showToast('Opening download mirror...');
                window.open(targetUrl, '_blank', 'noopener,noreferrer');
                return;
            }
        }
    }

    // 3. Fallback: Launch magnet client directly if available
    if (currentSeries.torrent && currentSeries.torrent.magnet) {
        showToast('Opening torrent client...');
        window.location.href = currentSeries.torrent.magnet;
        return;
    }

    // 4. Smooth scroll to streaming player (never bounce to download.html)
    showToast('No direct download file available for this episode.');
    window.scrollTo({ top: 0, behavior: 'smooth' });
}

function bindSeriesPlayerToolbar() {
    const bar = document.getElementById('seriesFailoverBar');
    const activeStream = (currentStreams && currentStreams[currentSeriesStreamIndex]) || (currentStreams && currentStreams[0]);
    const season = getSeasons()[currentSeasonIndex];
    const ep = getCurrentEpisode();
    const sNum = season?.seasonNumber ?? (currentSeasonIndex + 1);
    const epNum = ep?.episodeNumber ?? (currentEpisodeIndex + 1);
    const subTitle = `${currentSeries?.title || 'Series'}.S${String(sNum).padStart(2, '0')}E${String(epNum).padStart(2, '0')}`;
    if (!bar || !window.PhantomPlayer) return;
    window.PhantomPlayer.bindToolbarControls({
        containerEl: bar,
        prefix: 'series',
        qualities: activeStream?.qualities || [],
        subtitles: currentEpisodeSubtitles,
        title: subTitle,
        controllerGetter: () => currentSeriesPlayerController,
        onQualitySelected: (idx, opt) => {
            if (activeStream) activeStream.activeQualityIndex = idx;
            showToast(`Quality: ${opt.shortLabel}`);
        },
        onSubtitleSelected: (lang) => {
            activeSeriesSubLang = lang;
        },
        onSubtitleDownloaded: (msg) => showToast(msg)
    });
}

function renderSeriesFailoverBar() {
    const container = document.getElementById('seriesFailoverContainer');
    if (!container) return;
    const activeStream = (currentStreams && currentStreams[currentSeriesStreamIndex]) || (currentStreams && currentStreams[0]);
    const extrasHtml = window.PhantomPlayer?.renderToolbarExtrasHtml?.({
        qualities: activeStream?.qualities || [],
        activeQualityIndex: activeStream?.activeQualityIndex || 0,
        subtitles: currentEpisodeSubtitles,
        activeSubLang: activeSeriesSubLang,
        prefix: 'series'
    }) || '';
    const seasons = getSeasons();
    const activeSeason = seasons[currentSeasonIndex] || {};
    const episodes = ensureSeasonHasEpisodes(activeSeason);
    const hasPrevEp = currentEpisodeIndex > 0;
    const hasNextEp = currentEpisodeIndex + 1 < episodes.length;

    const seasonOptionsHtml = seasons.map((s, idx) => {
        const sn = s.seasonNumber ?? (idx + 1);
        return `<option value="${idx}" ${idx === currentSeasonIndex ? 'selected' : ''}>S${sn}: ${escapeHTML(s.title || `Season ${sn}`)}</option>`;
    }).join('');

    const epOptionsHtml = episodes.map((ep, idx) => {
        const en = ep.episodeNumber ?? (idx + 1);
        const epName = ep.title && !/^Episode\s+\d+$/i.test(ep.title) ? ` · ${ep.title}` : '';
        return `<option value="${idx}" ${idx === currentEpisodeIndex ? 'selected' : ''}>E${en}${escapeHTML(epName)}</option>`;
    }).join('');

    const isBackupMirror = Boolean(activeStream && isBackupMirrorEmbed(activeStream.url));
    const backupShieldBtn = isBackupMirror
        ? `<button type="button" class="failover-quick-btn" id="btnSeriesBackupShield" onclick="toggleSeriesBackupStrictSandbox()" title="Toggle strict iframe sandbox popup-blocker for Backup / Global Mirror servers">${backupStrictSandbox ? 'Ad-Block: Strict' : 'Ad-Block: Standard'}</button>`
        : '';

    container.innerHTML = `
        <div class="stream-failover-bar" id="seriesFailoverBar">
            <div class="failover-status">
                <span class="failover-dot online" id="seriesFailoverDot"></span>
                <span id="seriesFailoverText">${getSeriesStreamStatusText(activeStream)}</span>
            </div>
            <div class="series-inline-nav" aria-label="Season and Episode Selector">
                <select class="series-inline-select" id="inlineSeasonSelect" aria-label="Select Season" onchange="selectSeason(Number(this.value))">
                    ${seasonOptionsHtml}
                </select>
                <select class="series-inline-select" id="inlineEpisodeSelect" aria-label="Select Episode" onchange="playEpisode(Number(this.value), isSeriesPlaying)">
                    ${epOptionsHtml}
                </select>
                <button type="button" class="series-inline-ep-btn" onclick="playEpisode(${currentEpisodeIndex - 1}, true)" ${hasPrevEp ? '' : 'disabled'} title="Previous Episode">Prev</button>
                <button type="button" class="series-inline-ep-btn" onclick="playEpisode(${currentEpisodeIndex + 1}, true)" ${hasNextEp ? '' : 'disabled'} title="Next Episode">Next</button>
            </div>
            <div class="failover-actions">
                ${extrasHtml}
                ${backupShieldBtn}
                <button type="button" class="btn-player-quick-dl" id="btnSeriesPlayerQuickDl" onclick="triggerSeriesPlayerInstantDownload()" title="Download episode">
                    <span>Download</span>
                </button>
                ${(currentStreams && currentStreams.length > 1) ? `<button type="button" class="failover-quick-btn" onclick="autoFailoverSeriesNext('manual')">Switch Server</button>` : ''}
            </div>
        </div>
    `;
    bindSeriesPlayerToolbar();
}

function updateSeriesFailoverStatus(message, isSwitching = false) {
    const textEl = document.getElementById('seriesFailoverText');
    const dotEl = document.getElementById('seriesFailoverDot');
    if (textEl) textEl.textContent = message;
    if (dotEl) {
        dotEl.className = isSwitching ? 'failover-dot switching' : 'failover-dot online';
    }
}

function startSeriesFailoverWatchdog(streamUrl, streamName) {
    if (seriesFailoverWatchdogTimer) clearTimeout(seriesFailoverWatchdogTimer);
    // User can manually switch using the "Switch Server ↻" button.
    // Removed the blind 4.5-second interrupt timer so series episodes play smoothly and uninterrupted.
}

function autoFailoverSeriesNext(reason = 'auto') {
    if (!currentStreams || currentStreams.length <= 1) return;
    if (seriesFailoverWatchdogTimer) clearTimeout(seriesFailoverWatchdogTimer);

    const curStream = currentStreams[currentSeriesStreamIndex];
    if (reason !== 'manual' && curStream?.url) {
        testedSeriesFailedUrls.add(curStream.url);
    }

    let nextIdx = (currentSeriesStreamIndex + 1) % currentStreams.length;
    if (reason !== 'manual') {
        let foundUntested = -1;
        for (let step = 1; step <= currentStreams.length; step++) {
            const candIdx = (currentSeriesStreamIndex + step) % currentStreams.length;
            const candUrl = currentStreams[candIdx]?.url;
            if (!candUrl || !testedSeriesFailedUrls.has(candUrl)) {
                foundUntested = candIdx;
                break;
            }
        }
        if (foundUntested === -1) {
            updateSeriesFailoverStatus('Automatic servers failed for this episode. Try another server or download below.', false);
            return;
        }
        nextIdx = foundUntested;
    }

    currentSeriesStreamIndex = nextIdx;
    const nextStream = currentStreams[currentSeriesStreamIndex];

    updateSeriesFailoverStatus(`Switching to ${nextStream.name}...`, true);

    switchSeriesStream(currentSeriesStreamIndex, true);

    setTimeout(() => {
        updateSeriesFailoverStatus(getSeriesStreamStatusText(nextStream), false);
    }, 1200);
}

function renderSeasonTabs() {
    const tabs = document.getElementById('seasonTabs');
    const seasons = getSeasons();

    if (!tabs) return;
    tabs.innerHTML = seasons.map((season, index) => `
        <button class="season-tab ${index === currentSeasonIndex ? 'active' : ''}" onclick="selectSeason(${index})">
            ${escapeHTML(season.title || `Season ${season.seasonNumber ?? (index + 1)}`)}
        </button>
    `).join('');
}

function selectSeason(index) {
    currentSeasonIndex = index;
    currentEpisodeIndex = 0;
    currentSeriesStreamIndex = 0;
    testedSeriesFailedUrls.clear();
    if (seriesFailoverWatchdogTimer) {
        clearTimeout(seriesFailoverWatchdogTimer);
        seriesFailoverWatchdogTimer = null;
    }
    renderSeasonTabs();
    renderEpisodes();
    updateSeasonBatchPack();
    playEpisode(0, false);
}


let isSeriesPlaying = false;

function getWatchProgress(id) {
    try {
        const store = JSON.parse(localStorage.getItem('phantom_watch_progress') || '{}');
        return store[String(id)] || null;
    } catch (_) { return null; }
}

function setWatchProgress(id, progress, meta = {}) {
    try {
        const store = JSON.parse(localStorage.getItem('phantom_watch_progress') || '{}');
        const existing = store[String(id)] || {};
        store[String(id)] = {
            ...existing,
            progress: Math.min(100, Math.max(5, Math.round(progress))),
            updatedAt: Date.now(),
            ...meta
        };
        localStorage.setItem('phantom_watch_progress', JSON.stringify(store));
    } catch (_) {}
}

function renderSeriesCurtain(episode, activeStream) {
    const backdrop = currentSeries?.banner || currentSeries?.poster || '';
    const serverLabel = activeStream ? activeStream.name : 'Server 1';
    const epTitle = episode ? (episode.title || `Episode ${currentEpisodeIndex + 1}`) : (currentSeries?.title || 'Series');
    const seasonObj = getSeasons()[currentSeasonIndex];
    const sNum = seasonObj?.seasonNumber ?? (currentSeasonIndex + 1);
    const epNum = episode?.episodeNumber ?? (currentEpisodeIndex + 1);
    const epNumStr = episode ? `Season ${sNum} • Episode ${epNum}` : `Season ${sNum}`;
    const pKey = `series:${currentSeries?.id}:s${sNum}:e${epNum}`;
    const saved = window.PhantomPlayer?.getSavedTime?.(pKey);
    const resumeTag = (saved && saved.timeSec > 5)
        ? `Resume at ${window.PhantomPlayer.formatClockTime(saved.timeSec)}`
        : `Click to Play`;
    return `
        <div class="player-curtain" id="seriesPlayerCurtain" onclick="startSeriesPlayback()">
            <div class="curtain-backdrop" style="background-image: url('${escapeHTML(backdrop)}');"></div>
            <div class="curtain-overlay"></div>
            <div class="curtain-content">
                <div class="curtain-play-btn"><span class="play-ico">▶</span></div>
                <div class="curtain-title">${escapeHTML(epTitle)}</div>
                <div class="curtain-meta">
                    <span>${escapeHTML(currentSeries?.title || 'Series')}</span>
                    <span>•</span>
                    <span>${escapeHTML(epNumStr)}</span>
                    ${currentSeries?.rating ? `<span>•</span><span>★ ${escapeHTML(currentSeries.rating)}</span>` : ''}
                </div>
                <div class="curtain-badge">${resumeTag} • ${escapeHTML(serverLabel)}</div>
            </div>
        </div>
    `;
}

function mountSeriesStream(streamObj, episode, season) {
    const player = document.getElementById('seriesPlayerBox');
    currentSeriesPlayerController = null;
    if (!player || !streamObj || !currentSeries) return;

    const sNum = season?.seasonNumber ?? (currentSeasonIndex + 1);
    const epNum = episode?.episodeNumber ?? (currentEpisodeIndex + 1);
    const title = (episode?.title) ||
        (season?.combined ? (season.title || 'Season') + ' — Combined' : currentSeries?.title);

    if (streamObj.isTorrentStream && window.PhantomTorrent) {
        player.innerHTML = `<div class="stream-placeholder"><div>▶</div><p>Finding best Torrent HD stream for S${String(sNum).padStart(2, '0')}E${String(epNum).padStart(2, '0')}...</p></div>`;
        renderSeriesFailoverBar();
        (async () => {
            const resolved = await window.PhantomTorrent.resolveTorrentPlayableOptions({
                imdbId: currentSeries.imdb_id || '',
                season: sNum,
                episode: epNum,
                title: currentSeries.title || 'Series',
                year: currentSeries.year || '',
                torrent: currentSeries.torrent || null
            });
            if (!isSeriesPlaying || !currentSeries || currentStreams[currentSeriesStreamIndex] !== streamObj) return;
            if (!resolved?.hasStreams || !resolved.defaultOption) {
                showToast('No active torrent peers found — switching server...', 'info');
                if (currentStreams.length > 1) autoFailoverSeriesNext('auto');
                else player.innerHTML = `<div class="stream-placeholder"><div>▶</div><p>No active torrent streams available for this episode.</p></div>`;
                return;
            }
            streamObj.qualities = resolved.options;
            streamObj.activeQualityIndex = resolved.defaultIndex;
            streamObj.url = resolved.defaultOption.streamUrl || '';
            const seasons = getSeasons();
            const episodes = season?.episodes || [];
            const hasNextSameSeason = currentEpisodeIndex + 1 < episodes.length;
            const nextSeasonIdx = hasNextSameSeason ? currentSeasonIndex : (currentSeasonIndex + 1 < seasons.length ? currentSeasonIndex + 1 : -1);
            const nextEpIdx = hasNextSameSeason ? currentEpisodeIndex + 1 : 0;

            currentSeriesPlayerController = await window.PhantomTorrent.mountTorrentPlayer({
                container: player,
                option: resolved.options[streamObj.activeQualityIndex || 0] || resolved.defaultOption,
                poster: currentSeries?.banner || currentSeries?.poster || '',
                title: `${currentSeries.title} S${String(sNum).padStart(2, '0')}E${String(epNum).padStart(2, '0')}`,
                progressKey: `series:${currentSeries.id}:s${sNum}:e${epNum}`,
                progressMeta: { type: 'series', id: currentSeries.id, season: sNum, episode: epNum },
                onCodecFallback: () => {
                    if (currentStreams && currentStreams.length > 1) {
                        showToast('Switching to backup server...', 'info');
                        autoFailoverSeriesNext('auto');
                    } else {
                        showToast('Torrent stream unavailable.', 'info');
                    }
                },
                onEnded: () => {
                    if (nextSeasonIdx >= 0 && seasons[nextSeasonIdx]?.episodes?.[nextEpIdx]) {
                        showToast('Playing next episode...');
                        setTimeout(() => {
                            if (isSeriesPlaying) playNextEpisode(nextSeasonIdx, nextEpIdx);
                        }, 2000);
                    }
                }
            });
            if (currentSeriesPlayerController && currentEpisodeSubtitles.length && activeSeriesSubLang) {
                const tr = currentEpisodeSubtitles.find((s) => s.lang === activeSeriesSubLang) || currentEpisodeSubtitles[0];
                if (tr) currentSeriesPlayerController.attachSubtitleTrack(tr, true);
            }
            renderSeriesFailoverBar();
        })();
        return;
    }

    if ((streamObj.isDirectNative || isDirectVideo(streamObj.url)) && window.PhantomPlayer) {
        const opt = streamObj.qualities?.[streamObj.activeQualityIndex || 0];
        const srcUrl = opt?.streamUrl || streamObj.url;
        const seasons = getSeasons();
        const episodes = season?.episodes || [];
        const hasNextSameSeason = currentEpisodeIndex + 1 < episodes.length;
        const nextSeasonIdx = hasNextSameSeason ? currentSeasonIndex : (currentSeasonIndex + 1 < seasons.length ? currentSeasonIndex + 1 : -1);
        const nextEpIdx = hasNextSameSeason ? currentEpisodeIndex + 1 : 0;

        currentSeriesPlayerController = window.PhantomPlayer.mountNativePlayer({
            container: player,
            sourceUrl: srcUrl,
            poster: currentSeries?.banner || currentSeries?.poster || '',
            title: `${currentSeries.title} S${String(sNum).padStart(2, '0')}E${String(epNum).padStart(2, '0')}`,
            progressKey: `series:${currentSeries.id}:s${sNum}:e${epNum}`,
            progressMeta: { type: 'series', id: currentSeries.id, season: sNum, episode: epNum },
            autoplay: true,
            onCodecFallback: () => {
                if (currentStreams && currentStreams.length > 1) {
                    showToast('Switching to backup server...', 'info');
                    autoFailoverSeriesNext('auto');
                } else {
                    showToast('Direct episode stream unavailable.', 'info');
                }
            },
            onEnded: () => {
                if (nextSeasonIdx >= 0 && seasons[nextSeasonIdx]?.episodes?.[nextEpIdx]) {
                    showToast('Playing next episode...');
                    setTimeout(() => {
                        if (isSeriesPlaying) playNextEpisode(nextSeasonIdx, nextEpIdx);
                    }, 2000);
                }
            }
        });
        if (currentSeriesPlayerController && currentEpisodeSubtitles.length && activeSeriesSubLang) {
            const tr = currentEpisodeSubtitles.find((s) => s.lang === activeSeriesSubLang) || currentEpisodeSubtitles[0];
            if (tr) currentSeriesPlayerController.attachSubtitleTrack(tr, true);
        }
    } else {
        player.innerHTML = playerMarkup(streamObj.url || '', currentSeries?.banner || currentSeries?.poster || '', title);
    }
    renderSeriesFailoverBar();
}

function startSeriesPlayback() {
    isSeriesPlaying = true;
    playEpisode(currentEpisodeIndex, true);
}

function renderSeriesBingeBar() {
    const container = document.getElementById('seriesBingeContainer');
    if (!container) return;
    const seasons = getSeasons();
    const currentSeason = seasons[currentSeasonIndex];
    const episodes = currentSeason?.episodes || [];

    let nextSeasonIdx = currentSeasonIndex;
    let nextEpIdx = currentEpisodeIndex + 1;
    let nextEp = null;

    if (nextEpIdx < episodes.length) {
        nextEp = episodes[nextEpIdx];
    } else if (currentSeasonIndex + 1 < seasons.length) {
        nextSeasonIdx = currentSeasonIndex + 1;
        nextEpIdx = 0;
        const nextSeason = seasons[nextSeasonIdx];
        nextEp = nextSeason?.episodes?.[0] || null;
    }

    if (!nextEp) {
        container.innerHTML = '';
        return;
    }

    const epNum = nextEp.episodeNumber ?? (nextEpIdx + 1);
    const sNum = seasons[nextSeasonIdx]?.seasonNumber ?? (nextSeasonIdx + 1);
    const epTitle = nextEp.title || `Episode ${epNum}`;
    const sCode = String(sNum).padStart(2, '0');
    const epCode = String(epNum).padStart(2, '0');

    container.innerHTML = `
        <div class="binge-bar" id="bingeBar">
            <div class="binge-info">
                <span class="binge-badge">Up Next • S${sCode} E${epCode}</span>
                <span class="binge-title">${escapeHTML(epTitle)}</span>
            </div>
            <button type="button" class="btn-primary binge-next-btn" onclick="playNextEpisode(${nextSeasonIdx}, ${nextEpIdx})">
                <span>Next Episode ▶</span>
            </button>
        </div>
    `;
}

function playNextEpisode(seasonIdx, epIdx) {
    if (seasonIdx !== currentSeasonIndex) {
        currentSeasonIndex = seasonIdx;
        currentSeriesStreamIndex = 0;
        testedSeriesFailedUrls.clear();
        if (seriesFailoverWatchdogTimer) {
            clearTimeout(seriesFailoverWatchdogTimer);
            seriesFailoverWatchdogTimer = null;
        }
        renderSeasonTabs();
        renderEpisodes();
        updateSeasonBatchPack();
    }
    playEpisode(epIdx, true);
    const player = document.getElementById('seriesPlayerBox');
    if (player) {
        player.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
}

function getYouTubeEmbed(url) {
    if (!url) return '';
    try {
        const u = new URL(url);
        const host = u.hostname.replace(/^www\./, '').toLowerCase();
        let id = '';
        if (host === 'youtu.be') {
            id = u.pathname.slice(1).split('/')[0] || '';
        } else if (host === 'youtube.com' || host === 'm.youtube.com' || host === 'music.youtube.com') {
            id = u.searchParams.get('v')
                || (u.pathname.startsWith('/embed/') ? (u.pathname.split('/')[2] || '') : '');
        }
        if (id && !/^[A-Za-z0-9_-]{5,20}$/.test(id)) id = '';
        return id ? `https://www.youtube.com/embed/${encodeURIComponent(id)}` : '';
    } catch (_) {
        return '';
    }
}

window.openTrailerModal = function(trailerUrl, title = 'Trailer') {
    let embedUrl = getYouTubeEmbed(trailerUrl);
    if (!embedUrl) {
        embedUrl = `https://www.youtube.com/embed?listType=search&list=${encodeURIComponent(title + ' official trailer')}`;
    }
    const modal = document.getElementById('trailerModal');
    const wrap = document.getElementById('trailerVideoWrap');
    const caption = document.getElementById('trailerCaption');
    if (!modal || !wrap) return;

    if (caption) caption.textContent = `${title} — Official Trailer`;
    const sep = embedUrl.includes('?') ? '&' : '?';
    wrap.innerHTML = `<iframe src="${embedUrl}${sep}autoplay=1" allow="autoplay; fullscreen; encrypted-media" allowfullscreen title="${escapeHTML(title)} trailer"></iframe>`;
    modal.classList.add('active');
    modal.setAttribute('aria-hidden', 'false');
    document.body.style.overflow = 'hidden';
};

window.closeTrailerModal = function() {
    const modal = document.getElementById('trailerModal');
    const wrap = document.getElementById('trailerVideoWrap');
    if (wrap) wrap.innerHTML = '';
    if (modal) {
        modal.classList.remove('active');
        modal.setAttribute('aria-hidden', 'true');
    }
    document.body.style.overflow = '';
};

document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
        window.closeTrailerModal();
    }
});


function renderEpisodes() {
    const list = document.getElementById('episodeList');
    const season = getSeasons()[currentSeasonIndex];
    const episodes = ensureSeasonHasEpisodes(season);

    if (!list) return;

    const sNum = season?.seasonNumber ?? (currentSeasonIndex + 1);
    const itemsHtml = episodes.map((ep, index) => {
        const epNum = ep.episodeNumber ?? (index + 1);
        const watched = isEpisodeWatched(currentSeries.id, sNum, epNum);
        const watchedTag = watched ? '<span class="ep-watched-badge">✓ Watched</span>' : '';
        return `
            <button class="episode-item ${index === currentEpisodeIndex ? 'active' : ''}" onclick="playEpisode(${index}, true)">
                <strong>E${escapeHTML(epNum)}. ${escapeHTML(ep.title || `Episode ${index + 1}`)} ${watchedTag}</strong>
                <span>${escapeHTML(ep.duration || (season?._isAutoEpisodes ? 'Select episode' : ''))}</span>
            </button>
        `;
    }).join('');

    const loadMoreBtn = (season?._isAutoEpisodes && episodes.length < 60)
        ? `<button type="button" class="episode-item" onclick="loadMoreFallbackEpisodes()">
                <strong>+ More Episodes</strong>
                <span>Show E${episodes.length + 1}–${Math.min(episodes.length + 12, 60)}</span>
           </button>`
        : '';

    list.innerHTML = itemsHtml + loadMoreBtn;
}

function playEpisode(index, autoStart = false) {
    const prevSelectedName = (currentSeriesStreamIndex > 0 && currentStreams[currentSeriesStreamIndex])
        ? currentStreams[currentSeriesStreamIndex].name
        : '';
    currentEpisodeIndex = index;
    testedSeriesFailedUrls.clear();
    if (seriesFailoverWatchdogTimer) {
        clearTimeout(seriesFailoverWatchdogTimer);
        seriesFailoverWatchdogTimer = null;
    }

    const episode = getCurrentEpisode();
    const season = getSeasons()[currentSeasonIndex];

    if (!episode) {
        currentStreams = normalizeStreams({ episodeNumber: 1, __isSeasonFallback: true });
    } else {
        currentStreams = normalizeStreams(episode);
    }

    // Preserve user selected server by name within the same season when available, otherwise reset to Server 1
    if (currentSeriesStreamIndex > 0 && prevSelectedName) {
        const matchedIdx = currentStreams.findIndex(s => s && s.name === prevSelectedName);
        currentSeriesStreamIndex = matchedIdx >= 0 ? matchedIdx : 0;
    } else {
        currentSeriesStreamIndex = 0;
    }
    if (currentSeriesStreamIndex >= currentStreams.length || currentSeriesStreamIndex < 0) {
        currentSeriesStreamIndex = 0;
    }
    const activeStream = currentStreams[currentSeriesStreamIndex] || currentStreams[0] || null;
    const player = document.getElementById('seriesPlayerBox');
    currentSeriesPlayerController = null;
    currentEpisodeSubtitles = [];

    if (autoStart) {
        isSeriesPlaying = true;
        if (player && activeStream) {
            mountSeriesStream(activeStream, episode, season);
            startSeriesFailoverWatchdog(activeStream.url, activeStream.name);
            updateSeriesFailoverStatus(getSeriesStreamStatusText(activeStream), false);
        }
    } else {
        isSeriesPlaying = false;
        if (player) {
            player.innerHTML = renderSeriesCurtain(episode, activeStream);
        }
    }

    document.querySelectorAll('.episode-item').forEach((btn, i) => btn.classList.toggle('active', i === index));
    renderSeriesBingeBar();
    renderSeriesFailoverBar();
    renderStreamButtons();
    renderEpisodeDownloads();

    const sNum = season?.seasonNumber ?? (currentSeasonIndex + 1);
    const epNum = episode ? (episode.episodeNumber ?? (index + 1)) : 1;

    if (currentSeries?.imdb_id && window.PhantomPlayer) {
        const expectedSeason = currentSeasonIndex;
        const expectedEp = index;
        window.PhantomPlayer.fetchSubtitles(currentSeries.imdb_id, sNum, epNum).then((subs) => {
            if (!currentSeries || currentSeasonIndex !== expectedSeason || currentEpisodeIndex !== expectedEp || !subs?.length) return;
            currentEpisodeSubtitles = subs;
            if (activeSeriesSubLang && !subs.some((s) => s.lang === activeSeriesSubLang)) {
                activeSeriesSubLang = subs[0].lang;
            }
            renderSeriesFailoverBar();
            if (currentSeriesPlayerController && activeSeriesSubLang) {
                const tr = subs.find((s) => s.lang === activeSeriesSubLang);
                if (tr) currentSeriesPlayerController.attachSubtitleTrack(tr, true);
            }
        });
    }

    if (autoStart) {
        markEpisodeWatched(currentSeries.id, sNum, epNum);
        trackSeriesProgress(currentSeries, sNum, epNum);
        const epTotal = Math.max(1, (season?.episodes || []).length);
        const calcProg = Math.round(((index + 1) / epTotal) * 100);
        setWatchProgress(currentSeries.id, calcProg, {
            title: currentSeries.title,
            type: 'series',
            season: sNum,
            episode: epNum
        });
    }

    if (typeof gtag !== 'undefined') {
        gtag('event', 'episode_play', {
            series_title: currentSeries.title,
            series_id: currentSeries.id,
            episode_title: episode?.title || '',
            episode_number: epNum
        });
    }
}

function renderStreamButtons() {
    const wrap = document.getElementById('seriesStreamButtons');
    if (!wrap) return;

    if (!currentStreams || currentStreams.length <= 1) {
        wrap.innerHTML = '';
        return;
    }

    wrap.innerHTML = `
        <div class="source-server-card">
            <div class="source-server-header">
                <span class="source-server-title">Source Servers</span>
                <span class="source-server-count">${currentStreams.length} available</span>
            </div>
            <div class="stream-server-row">
                ${currentStreams.map((stream, index) => {
        const isP2P = /p2p|hdvb|mesh/i.test(stream.name);
        const isNoAds = /direct hd/i.test(stream.name);
        const activeClass = index === currentSeriesStreamIndex ? 'active' : '';
        const extraClasses = [
            isP2P ? 'p2p' : '',
            isNoAds ? 'no-ads' : ''
        ].filter(Boolean).join(' ');

        return `<button type="button" class="stream-server-btn ${activeClass} ${extraClasses}" onclick="switchSeriesStream(${index})" title="${escapeHTML(stream.name)}">
                        <span>${escapeHTML(stream.name)}</span>
                    </button>`;
    }).join('')}
            </div>
        </div>
    `;
}

function switchSeriesStream(index, isFailover = false) {
    if (!currentStreams || !currentStreams[index]) return;
    currentSeriesStreamIndex = index;
    const stream = currentStreams[index];
    const episode = getCurrentEpisode();
    const season = getSeasons()[currentSeasonIndex];

    // Immediately start playing the selected server
    isSeriesPlaying = true;
    mountSeriesStream(stream, episode, season);
    startSeriesFailoverWatchdog(stream.url, stream.name);

    document.querySelectorAll('#seriesStreamButtons .stream-server-btn').forEach((btn, i) => btn.classList.toggle('active', i === index));
    updateSeriesFailoverStatus(getSeriesStreamStatusText(stream), false);
}

function renderEpisodeDownloads() {
    const grid = document.getElementById('episodeDownloads');
    const episode = getCurrentEpisode();
    const downloads = normalizeDownloads(episode);
    const epNum = episode?.episodeNumber ?? (currentEpisodeIndex + 1);
    const season = getSeasons()[currentSeasonIndex];
    const sNum = season?.seasonNumber ?? (currentSeasonIndex + 1);
    const titleQ = `${cleanTitleForQuery(currentSeries?.title || '')} S${String(sNum).padStart(2, '0')}`;

    if (!grid) return;

    if (!downloads.length && !currentSeries?.torrent) {
        grid.innerHTML = `
            <div class="download-empty" style="text-align:center; padding: 20px 16px; color: #94a3b8; font-size: 14px; background: rgba(255,255,255,0.03); border-radius: 12px; border: 1px dashed rgba(255,255,255,0.15); line-height: 1.6;">
                No direct episode files listed for Season ${sNum} Episode ${epNum}.
                <div style="margin-top: 14px; display: flex; gap: 10px; justify-content: center; flex-wrap: wrap;">
                    <a href="#seriesPlayerBox" onclick="window.scrollTo({top:0, behavior:'smooth'}); return false;" class="btn-dl-action btn-dl-direct q-1080p" style="max-width:220px; padding: 10px 18px; text-decoration: none;">
                        <span>Stream Above</span>
                    </a>
                </div>
            </div>
        `;
        return;
    }

    let cards = downloads.map((item, index) => {
        const quality = item.quality || item.label || `Option ${index + 1}`;
        const qClass = getQualityClass(quality);
        const qMeta = getQualityAccent(quality);
        const size = item.size || '';
        const server = sanitizeDownloadServerName(item.server || 'Cloud Mirror');
        const codec = item.codec || server;

        const rawUrl = (item.url && !item.url.includes('download.html') && isValidDownloadUrl(item.url)) ? item.url : '';
        const directUrl = (item.direct_url && !item.direct_url.includes('download.html') && isValidDownloadUrl(item.direct_url)) ? item.direct_url : '';
        const multiUrl = (item.multi_url && !item.multi_url.includes('download.html') && isValidDownloadUrl(item.multi_url)) ? item.multi_url : rawUrl;

        // Generate pristine clean episode filename stripping competitor branding
        const cleanFilename = window.PhantomSanitizer ? window.PhantomSanitizer.cleanFilename(item.filename || '', {
            title: currentSeries.title,
            year: currentSeries.year,
            s: sNum,
            ep: epNum,
            quality: quality,
            codec: item.codec || ''
        }) : `${currentSeries.title || 'Series'}.S${String(sNum).padStart(2, '0')}E${String(epNum).padStart(2, '0')}.${quality}.mkv`;

        // Direct Download Link Resolution (Cloudflare Worker live stream or verified direct R2/CDN)
        let finalDirectUrl = directUrl || rawUrl;
        const dlAction = (finalDirectUrl && window.PhantomSanitizer?.buildDirectDownloadAction)
            ? window.PhantomSanitizer.buildDirectDownloadAction(finalDirectUrl, cleanFilename)
            : { href: finalDirectUrl, target: '_blank', isWorker: false, isDirect: Boolean(finalDirectUrl && window.PhantomSanitizer?.isDirectMediaUrl(finalDirectUrl)) };

        let directLinkHref = dlAction.href || '';
        let directTarget = dlAction.target || '_blank';
        let directOnClick = '';
        const dlAttr = dlAction.isDirect ? `download="${escapeHTML(cleanFilename)}"` : '';

        if (!directLinkHref) {
            if (currentSeries.torrent && currentSeries.torrent.magnet) {
                directLinkHref = currentSeries.torrent.magnet;
                directTarget = '_self';
            } else {
                directLinkHref = '#seriesPlayerBox';
                directOnClick = `onclick="window.scrollTo({top:0, behavior:'smooth'}); return false;"`;
            }
        }

        // Multi Download Link Resolution
        let finalMultiUrl = multiUrl || finalDirectUrl;

        return `
            <div class="dl-quality-card" style="--card-accent:${qMeta.accent}; --card-glow:${qMeta.glow};">
                <div class="dl-card-header">
                    <div class="dl-card-title-group">
                        <span class="dl-quality-badge ${qClass}">${escapeHTML(quality)}</span>
                        ${size ? `<span class="dl-size-tag">${escapeHTML(size)}</span>` : ''}
                    </div>
                    <span class="dl-codec-info">${escapeHTML(codec)}</span>
                </div>
                <div class="dl-actions-row">
                    <a class="btn-dl-action btn-dl-direct ${qClass}" href="${escapeHTML(directLinkHref)}" target="${directTarget}" rel="noopener noreferrer" ${dlAttr} ${directOnClick} data-filename="${escapeHTML(cleanFilename)}" title="Download (${escapeHTML(cleanFilename)})">
                        <span>Direct Download</span>
                    </a>
                    ${finalMultiUrl ? `<a class="btn-dl-action btn-dl-multi" href="${escapeHTML(finalMultiUrl)}" target="_blank" rel="noopener noreferrer" title="Open mirror link"><span>Other Mirrors</span></a>` : ''}
                </div>
            </div>
        `;
    });

    if (currentSeries?.torrent && currentSeries.torrent.magnet) {
        const t = currentSeries.torrent;
        const seedersText = t.seeders ? `${t.seeders} seeders` : 'Magnet link';
        cards.push(`
            <div class="dl-quality-card" style="--card-accent:#a855f7; --card-glow:rgba(168, 85, 247, 0.3);">
                <div class="dl-card-header">
                    <div class="dl-card-title-group">
                        <span class="dl-quality-badge q-4k">Torrent / Magnet</span>
                        ${t.size ? `<span class="dl-size-tag">${escapeHTML(t.size)}</span>` : ''}
                    </div>
                    <span class="dl-codec-info">${escapeHTML(seedersText)}</span>
                </div>
                <div class="dl-actions-row">
                    <a class="btn-dl-action btn-dl-direct q-4k" href="${escapeHTML(t.magnet)}" target="_self" title="Open in torrent client">
                        <span>Open Magnet</span>
                    </a>
                </div>
            </div>
        `);
    }

    grid.innerHTML = cards.join('');
}

function showError(message) {
    document.getElementById('seriesDetail').innerHTML = `
        <section class="detail-error">
            <div class="empty-state">${escapeHTML(message)}</div>
            <a class="btn-primary" href="index.html">← Back to Home</a>
        </section>
    `;
}

// ─── HIGH-SPEED CONTENT CACHE ───
async function getContentData() {
    if (window.PHANTOM_CONTENT_CACHE) return window.PHANTOM_CONTENT_CACHE;
    try {
        const cached = sessionStorage.getItem('phantom_content_cache_v7');
        const cacheTime = sessionStorage.getItem('phantom_content_time_v7');
        if (cached && cacheTime && (Date.now() - Number(cacheTime) < 5 * 60 * 1000)) {
            const parsed = JSON.parse(cached);
            window.PHANTOM_CONTENT_CACHE = parsed;
            return parsed;
        }
    } catch (_) { }

    const response = await fetch('data/content.json?v=' + Date.now());
    if (!response.ok) throw new Error('Failed to load content.json');
    const data = await response.json();
    window.PHANTOM_CONTENT_CACHE = data;
    try {
        sessionStorage.setItem('phantom_content_cache_v7', JSON.stringify(data));
        sessionStorage.setItem('phantom_content_time_v7', String(Date.now()));
    } catch (_) { }
    return data;
}

async function loadSeriesDetail() {
    const seriesId = getSeriesIdFromURL();
    if (!seriesId) {
        showError('Series ID missing.');
        return;
    }

    try {
        // Dynamic live mirrors hook: updates active domains in real time
        await loadLiveMirrors();

        let series = null;
        let ads = null;

        // 1. Sharded Fetch: Try loading isolated item JSON (~2 KB, 800x faster!)
        try {
            const itemResp = await fetch(`data/items/${encodeURIComponent(seriesId)}.json?v=${Date.now()}`);
            if (itemResp.ok) {
                series = await itemResp.json();
            }
        } catch (_) {}

        // 2. Fallback to cached or full content.json
        if (!series) {
            const data = await getContentData();
            const items = (data.movies || []).filter(m => m.active !== false);
            series = items.find(m => String(m.id) === String(seriesId));
            if (!series) {
                const titleParam = new URLSearchParams(window.location.search).get('title');
                if (titleParam) {
                    const lowT = titleParam.toLowerCase().trim();
                    series = items.find(m => (m.title || '').toLowerCase().trim() === lowT);
                }
            }
            ads = data.settings && data.settings.ads;
        }

        if (!series) {
            showError('Series not found or inactive.');
            return;
        }

        // Seamless auto-redirection: If item is actually a movie (e.g. from an old link or misclassified bookmark), redirect immediately to movie.html
        if (series.type !== 'series') {
            window.location.replace(`movie.html?id=${encodeURIComponent(series.id)}`);
            return;
        }

        renderSeries(series);

        if (!ads) {
            try {
                const data = await getContentData();
                ads = data.settings && data.settings.ads;
            } catch (_) {}
        }
        if (ads) applyAds(ads, 'series');
    } catch (error) {
        console.error(error);
        showError('Unable to load series details.');
    }
}

loadSeriesDetail();


// ─── ADS RENDERING ───
function applyAds(ads, page) {
    currentAds = ads;
    if (!ads || ads.enabled !== true) return;

    if (page === 'series') {
        insertAdBefore('#episodeDownloads', 'ad-series-downloads', ads.seriesDownloads);
        insertAdAfter('.movie-detail-content', 'ad-series-bottom', ads.seriesBottom);
    }
}

async function loadAndRenderAds(page) {
    try {
        const data = await getContentData();
        const ads = data.settings && data.settings.ads;
        if (ads) applyAds(ads, page);
    } catch (error) {
        console.warn('Ads failed to load:', error);
    }
}

function createAdSlot(id, code, extraClass = '') {
    if (!code || !String(code).trim()) return null;
    let slot = document.getElementById(id);
    if (!slot) {
        slot = document.createElement('div');
        slot.id = id;
        slot.className = 'ad-slot ' + extraClass;
    }
    slot.innerHTML = code;
    executeAdScripts(slot);
    return slot;
}

function insertAdBefore(selector, id, code) {
    const target = document.querySelector(selector);
    const slot = createAdSlot(id, code);
    if (target && slot && !slot.parentElement) target.insertAdjacentElement('beforebegin', slot);
}

function insertAdAfter(selector, id, code) {
    const target = document.querySelector(selector);
    const slot = createAdSlot(id, code);
    if (target && slot && !slot.parentElement) target.insertAdjacentElement('afterend', slot);
}

function executeAdScripts(container) {
    container.querySelectorAll('script').forEach(oldScript => {
        const newScript = document.createElement('script');
        Array.from(oldScript.attributes).forEach(attr => newScript.setAttribute(attr.name, attr.value));
        newScript.textContent = oldScript.textContent;
        oldScript.replaceWith(newScript);
    });
}

function renderFloatingAd(code) {
    return;
}

function renderPopupAd(code) {
    return;
}


// ─── SEO META ───
function updateSEOMeta(title, description, image) {
    setMeta('description', description || `Watch ${title} on Phantom Movies`);
    setMeta('og:title', `${title} - Phantom Movies`, true);
    setMeta('og:description', description || `Watch ${title} on Phantom Movies`, true);
    if (image) setMeta('og:image', image, true);
    setMeta('twitter:card', 'summary_large_image');
}

function setMeta(name, content, property = false) {
    const attr = property ? 'property' : 'name';
    let tag = document.querySelector(`meta[${attr}="${name}"]`);
    if (!tag) {
        tag = document.createElement('meta');
        tag.setAttribute(attr, name);
        document.head.appendChild(tag);
    }
    tag.setAttribute('content', content);
}

// ─── CLICK / REDIRECT ADS ───
let currentAds = null;
function shouldShowClickAd(frequency) {
    return false;
}

function handleClickAd(type, targetUrl = '') {
    return false;
}

// ─── USER PROGRESS & WATCHLIST (SERIES) ───
function trackSeriesProgress(series, seasonNum, epNum) {
    if (!series) return;
    try {
        let list = JSON.parse(localStorage.getItem('phantom_continue_watching') || '[]');
        list = list.filter(x => String(x.id) !== String(series.id));
        list.unshift({
            id: series.id,
            title: series.title,
            poster: series.poster || series.banner || '',
            banner: series.banner || series.poster || '',
            type: 'series',
            season: seasonNum,
            episode: epNum,
            timestamp: Date.now()
        });
        localStorage.setItem('phantom_continue_watching', JSON.stringify(list.slice(0, 15)));
    } catch (_) { }
}

function markEpisodeWatched(seriesId, seasonNum, epNum) {
    if (!seriesId) return;
    try {
        localStorage.setItem(`phantom_watched_${seriesId}_s${seasonNum}_e${epNum}`, 'true');
    } catch (_) { }
}

function isEpisodeWatched(seriesId, seasonNum, epNum) {
    if (!seriesId) return false;
    try {
        return localStorage.getItem(`phantom_watched_${seriesId}_s${seasonNum}_e${epNum}`) === 'true';
    } catch (_) { return false; }
}

function toggleWatchlist() {
    if (!currentSeries) return;
    try {
        let list = JSON.parse(localStorage.getItem('phantom_watchlist') || '[]');
        const idx = list.findIndex(x => String(x.id) === String(currentSeries.id));
        const btn = document.getElementById('btnWatchlistToggle');
        const icon = document.getElementById('watchlistIcon');
        const text = document.getElementById('watchlistText');
        if (idx >= 0) {
            list.splice(idx, 1);
            if (btn) btn.classList.remove('active');
            if (icon) icon.textContent = '+';
            if (text) text.textContent = 'Watchlist';
            showToast('Removed from watchlist');
        } else {
            list.unshift({
                id: currentSeries.id,
                title: currentSeries.title,
                poster: currentSeries.poster || currentSeries.banner || '',
                rating: currentSeries.rating || '',
                type: 'series'
            });
            if (btn) btn.classList.add('active');
            if (icon) {
                if (window.PhantomIcons && window.PhantomIcons.set) window.PhantomIcons.set(icon, 'check', 16);
                else icon.textContent = '✓';
            }
            if (text) text.textContent = 'In Watchlist';
            showToast('Saved to watchlist');
        }
        localStorage.setItem('phantom_watchlist', JSON.stringify(list.slice(0, 30)));
    } catch (_) { }
}

function updateWatchlistButtonState() {
    if (!currentSeries) return;
    try {
        const list = JSON.parse(localStorage.getItem('phantom_watchlist') || '[]');
        const exists = list.some(x => String(x.id) === String(currentSeries.id));
        const btn = document.getElementById('btnWatchlistToggle');
        const icon = document.getElementById('watchlistIcon');
        const text = document.getElementById('watchlistText');
        if (btn) btn.classList.toggle('active', exists);
        if (icon) {
            if (window.PhantomIcons && window.PhantomIcons.set) window.PhantomIcons.set(icon, exists ? 'check' : 'plus', 16);
            else icon.textContent = exists ? '✓' : '+';
        }
        if (text) text.textContent = exists ? 'In Watchlist' : 'Watchlist';
    } catch (_) { }
}
