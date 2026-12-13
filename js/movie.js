
// ─── REAL-TIME VIEWS ENGINE (SUBTLE & UN-HIGHLIGHTED) ───
function formatViewNumber(num) {
    const n = parseInt(num) || 0;
    if (n >= 1000000) return (n / 1000000).toFixed(1) + 'M';
    if (n >= 1000) return (n / 1000).toFixed(1) + 'K';
    return n.toLocaleString();
}

function getMovieViewsData(movieId, baseViews) {
    const rawBase = parseInt(baseViews) || 4500;
    const storeKey = 'phantom_view_counts';
    let localStore = {};
    try {
        localStore = JSON.parse(localStorage.getItem(storeKey) || '{}');
    } catch (_) { }

    const hash = String(movieId).split('').reduce((acc, c) => acc + c.charCodeAt(0), 0);
    const refTime = 1730000000000;
    const hoursElapsed = Math.max(0, (Date.now() - refTime) / (1000 * 60 * 60));
    const hourlyRate = 1 + (hash % 4);
    const dynamicTotal = rawBase + Math.floor(hoursElapsed * hourlyRate) + (localStore[String(movieId)] || 0);
    const baseWatchers = Math.max(25, Math.min(480, Math.floor(dynamicTotal / 95) + (hash % 45)));

    return {
        totalViews: dynamicTotal,
        formattedViews: formatViewNumber(dynamicTotal),
        activeWatchers: baseWatchers
    };
}

let liveWatcherTimer = null;
function initLiveWatcherTicker(movieId, baseViews) {
    if (liveWatcherTimer) clearInterval(liveWatcherTimer);
    let { totalViews, activeWatchers } = getMovieViewsData(movieId, baseViews);

    const sessionKey = 'phantom_viewed_' + movieId;
    if (!sessionStorage.getItem(sessionKey)) {
        sessionStorage.setItem(sessionKey, '1');
        try {
            const storeKey = 'phantom_view_counts';
            const localStore = JSON.parse(localStorage.getItem(storeKey) || '{}');
            localStore[String(movieId)] = (localStore[String(movieId)] || 0) + 1;
            localStorage.setItem(storeKey, JSON.stringify(localStore));
            totalViews += 1;
        } catch (_) { }
    }

    const updateUI = (watchers, views) => {
        const watchEl = document.getElementById('liveWatchersCount');
        const viewEl = document.getElementById('liveViewsCount');
        if (watchEl) watchEl.textContent = watchers.toLocaleString();
        if (viewEl) viewEl.textContent = formatViewNumber(views);
    };

    updateUI(activeWatchers, totalViews);

    liveWatcherTimer = setInterval(() => {
        const change = (Math.random() > 0.48 ? 1 : -1) * Math.floor(Math.random() * 3);
        activeWatchers = Math.max(15, activeWatchers + change);
        const watchEl = document.getElementById('liveWatchersCount');
        if (watchEl) watchEl.textContent = activeWatchers.toLocaleString();
    }, 14000);
}

// ═══════════════════════════════════════════════════
// PHANTOM MOVIES - MOVIE DETAIL PAGE
// ═══════════════════════════════════════════════════

// ─── PHANTOM ALWAYS-ACTIVE ANTI-HIJACK & POPUP SHIELD ───
let isUserNavigatingPhantom = false;
let lastMovieSafeIntentAt = 0;

window.addEventListener('click', (e) => {
    const t = e.target;
    const isPlayerUi = t && t.closest(
        '.player-box, .player-curtain, .stream-server-btn, .failover-quick-btn, ' +
        '.player-pill-select, .source-server-card, .stream-failover-bar, .btn-watchlist-toggle'
    );
    const isDlAction = t && t.closest('.btn-dl-direct, .btn-dl-multi, .download-card, #btnPlayerQuickDl, #movieDownloadSubBtn, a[href][target="_blank"]');

    if (isDlAction) {
        lastMovieSafeIntentAt = Date.now();
        window.PhantomAdShield?.markSafeIntent?.();
    } else if (isPlayerUi) {
        lastMovieSafeIntentAt = 0;
        window.PhantomAdShield?.clearSafeIntent?.();
    }

    const navEl = t && t.closest('a[href], .nav-item, .search-box, .category-pill, .btn-primary, .back-link');
    if (navEl && !isPlayerUi) {
        const href = (navEl.getAttribute && navEl.getAttribute('href')) || '';
        if (!href.startsWith('#') && !href.toLowerCase().startsWith('javascript:')) {
            isUserNavigatingPhantom = true;
            if (document.activeElement && document.activeElement.tagName === 'IFRAME') {
                try { document.activeElement.blur(); } catch (_) { }
            }
            setTimeout(() => { isUserNavigatingPhantom = false; }, 3500);
        }
    }
}, true);

window.addEventListener('beforeunload', (e) => {
    if (isUserNavigatingPhantom) return;
    if (typeof isPlaybackStarted !== 'undefined' && isPlaybackStarted &&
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
        focus: function () { },
        blur: function () { },
        close: function () { },
        location: { href: url || '' },
        document: {}
    };
}

function isAllowedMoviePopupUrl(url) {
    if (!url || typeof url !== 'string') return false;
    const clean = url.trim().toLowerCase();
    if (!clean || clean === 'about:blank' || clean.startsWith('javascript:')) return false;
    if (
        clean.includes('greenmotors') ||
        clean.includes('4khdhub') ||
        clean.includes('azonahub') ||
        clean.includes('inventoryidea') ||
        clean.includes('bonuscaf') ||
        clean.includes('linkrit.com') ||
        clean.includes('explorclk.com') ||
        clean.includes('kmphotos.cv') ||
        clean.includes('magiclinks.my') ||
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
    if (Date.now() - lastMovieSafeIntentAt >= 2500) return false;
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
window.open = function (url, target, features) {
    if (window.PhantomAdShield?.open) {
        return window.PhantomAdShield.open(url, target, features);
    }
    if (isAllowedMoviePopupUrl(url)) {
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

function getMovieIdFromURL() {
    const params = new URLSearchParams(window.location.search);
    return params.get('id');
}

function escapeHTML(value) {
    return String(value ?? '').replace(/[&<>'"]/g, (char) => ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        "'": '&#39;',
        '"': '&quot;'
    }[char]));
}

function isDirectVideo(url) {
    return /\.(mp4|webm|ogg|mkv)(\?|#|$)|alcyone\.so|r2\.dev|\/api\/d[1l]\b/i.test(url || '');
}

function getYouTubeEmbed(url) {
    if (!url) return '';
    try {
        const u = new URL(url);
        // Exact hostname match (not substring) to defeat CodeQL
        // "incomplete-url-substring-sanitization" — a hostile host like
        // "evil.com/youtube.com" must NOT be accepted.
        const host = u.hostname.replace(/^www\./, '').toLowerCase();
        let id = '';
        if (host === 'youtu.be') {
            id = u.pathname.slice(1).split('/')[0] || '';
        } else if (host === 'youtube.com' || host === 'm.youtube.com' || host === 'music.youtube.com') {
            id = u.searchParams.get('v')
                || (u.pathname.startsWith('/embed/') ? (u.pathname.split('/')[2] || '') : '');
        }
        // Only allow a well-formed YouTube video id before embedding.
        if (id && !/^[A-Za-z0-9_-]{5,20}$/.test(id)) id = '';
        return id ? `https://www.youtube.com/embed/${encodeURIComponent(id)}` : '';
    } catch (_) {
        return '';
    }
}

let currentMovie = null;
let currentStreams = [];
let liveMirrorsConfig = null;
let currentPlayerController = null;
let currentSubtitles = [];
let activeMovieSubLang = 'eng';

function isSandboxForbiddenEmbed(url) {
    return /vidlink\.|vidsrc\.|2embed\./i.test(url || '');
}

function playerMarkup(movie, streamUrl) {
    const streamLink = streamUrl || movie.streamLink || '';
    const trailerEmbed = getYouTubeEmbed(movie.trailerLink || '');

    if (isDirectVideo(streamLink)) {
        return `<video class="stream-frame" controls playsinline poster="${escapeHTML(movie.banner || movie.poster || '')}">
            <source src="${escapeHTML(streamLink)}">
            Your browser does not support the video tag.
        </video>`;
    }

    if (streamLink) {
        // Apply strict sandbox (no allow-popups, no allow-top-navigation) on compatible embeds (CineSrc, AutoEmbed, etc.),
        // while omitting sandbox only for providers that explicitly block sandboxed frames (VidLink, VidSrc, 2Embed).
        const sandboxAttr = isSandboxForbiddenEmbed(streamLink)
            ? ''
            : ' sandbox="allow-scripts allow-same-origin allow-forms allow-presentation"';
        return `<iframe class="stream-frame" src="${escapeHTML(streamLink)}" title="${escapeHTML(movie.title)}" allowfullscreen allow="autoplay; fullscreen; picture-in-picture; encrypted-media; accelerometer; gyroscope" referrerpolicy="no-referrer-when-downgrade"${sandboxAttr}></iframe>`;
    }

    if (trailerEmbed) {
        return `<iframe class="stream-frame" src="${escapeHTML(trailerEmbed)}" title="${escapeHTML(movie.title)} trailer" allowfullscreen loading="lazy"></iframe>`;
    }

    return `<div class="stream-placeholder">
        <div>▶</div>
        <p>Streaming link is not available yet.</p>
    </div>`;
}

// Streamlined, verified stream server providers (high availability & fast CDN playback)
const SERVER_LABELS = [
    "Server 1 (Phantom Direct HD — Zero Ads)",
    "Server 1 (KM Cloud Native Fast VIP)",
    "Server 1 (Multi-Audio VIP Hindi)",
    "Server 2 (VIP Ultra HD)",
    "Server 3 (High Speed HD)",
    "Server 4 (Backup Server)",
    "Server 5 (Global Mirror)"
];

let DEFAULT_STREAM_PROVIDERS = [
    { id: "cinesrc", name: "Server 2 (VIP Ultra HD)", template: "https://cinesrc.st/embed/movie/{id}", requiresTmdb: false },
    { id: "vidlink", name: "Server 3 (High Speed HD)", template: "https://vidlink.pro/movie/{imdb}?primaryColor=0284c7&autoplay=false", requiresImdb: false },
    { id: "autoembed", name: "Server 4 (Backup Server)", template: "https://autoembed.co/movie/imdb/{imdb}", requiresImdb: true },
    { id: "2embed", name: "Server 5 (Global Mirror)", template: "https://www.2embed.cc/embed/{imdb}", requiresImdb: true }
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
        console.warn('[Mirrors] Using default stream providers:', err);
        await window.PhantomSanitizer?.probeWorker?.(null);
    }
}

const dynamicStreamHosts = new Set();

async function applyLiveMirrors(data) {
    if (!data) return;
    await window.PhantomSanitizer?.probeWorker?.(data);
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
        const found = DEFAULT_STREAM_PROVIDERS.find(dp => dp.id === p.id);
        if (found && p.movieTemplate && p.domains && p.domains.length) {
            const activeDomain = p.domains[0].replace(/\/+$/, '');
            if (/vidsrc\.pm|kmphotos\.cv|allmovieland|1xcinema/i.test(activeDomain)) return;
            const tmpl = p.movieTemplate;
            found.template = activeDomain + (tmpl.startsWith('/') ? tmpl : '/' + tmpl);
        }
    });
}

function isAllowedStreamUrl(url) {
    if (!url) return false;
    if (/vidsrc\.pm|kmphotos\.cv|allmovieland|1xcinema|player\.autoembed\.cc/i.test(url)) return false;
    try {
        const h = new URL(url, window.location.href).hostname.toLowerCase();
        if (dynamicStreamHosts.has(h)) return true;
    } catch (_) { }
    // Check against standard verified domains and any live dynamic domains loaded from mirrors.json
    return /playdrive\.vip|kmcloud\.lol|alcyone\.so|r2\.dev|cinesrc\.st|vidsrc\.sh|autoembed\.me|autoembed\.co|autoembed\.cc|vidlink\.pro|vidlink\.online|2embed\.cc|\/api\/d[1l]\b|vercel\.app|\.(mp4|webm|m3u8|mkv)(\?|#|$)/i.test(url);
}

function cleanServerLabel(name, index, url) {
    const combined = ((name || '') + ' ' + (url || '')).toLowerCase();
    if (combined.includes('kmphotos') || combined.includes('kmcloud') || combined.includes('alcyone') || combined.includes('r2.dev')) {
        return "Server 1 (KM Cloud Native Fast VIP)";
    }
    if (combined.includes('playdrive') || combined.includes('multi-audio')) {
        return "Server 1 (Multi-Audio VIP Hindi)";
    }
    if (combined.includes('cinesrc') || (/server\s*1/i.test(name) && !combined.includes('vidlink') && !combined.includes('autoembed') && !combined.includes('2embed') && !combined.includes('playdrive') && !combined.includes('km'))) {
        return "Server 2 (VIP Ultra HD)";
    }
    if (combined.includes('vidlink') || (/server\s*2/i.test(name) && !combined.includes('cinesrc') && !combined.includes('autoembed') && !combined.includes('2embed'))) {
        return "Server 3 (High Speed HD)";
    }
    if (combined.includes('autoembed') || (/server\s*3/i.test(name) && !combined.includes('2embed'))) {
        return "Server 4 (Backup Server)";
    }
    if (combined.includes('2embed') || /server\s*[45]/i.test(name)) {
        return "Server 5 (Global Mirror)";
    }
    return name || SERVER_LABELS[index] || `Server ${index + 1}`;
}

function normalizeStreams(movie) {
    const rawStreams = Array.isArray(movie.streams) && movie.streams.length
        ? movie.streams.filter(item => item && item.url && isAllowedStreamUrl(item.url))
        : (movie.streamLink && isAllowedStreamUrl(movie.streamLink) ? [{ name: 'Server 1 (VIP Ultra HD)', url: movie.streamLink }] : []);

    const imdb = movie.imdb_id || '';
    const tmdb = movie.tmdb_id || '';

    const streamMap = new Map();

    // 0. MovieBox-style Unified Direct Stream (promote verified R2/FastDL/VCloud/Worker streams to Server 1)
    const directBundle = window.PhantomPlayer?.extractDirectPlayableStreams?.(
        normalizeDownloads(movie),
        { title: movie.title, year: movie.year }
    );
    if (directBundle?.hasDirect && directBundle.defaultOption) {
        streamMap.set('Server 1 (Phantom Direct HD — Zero Ads)', {
            name: 'Server 1 (Phantom Direct HD — Zero Ads)',
            url: directBundle.defaultOption.streamUrl,
            isDirectNative: true,
            qualities: directBundle.options,
            activeQualityIndex: directBundle.defaultIndex
        });
    }

    // 1. First add any pre-existing custom streams that match our approved domains
    rawStreams.forEach((item) => {
        let u = item.url.trim();
        const label = cleanServerLabel(item.name || item.label, undefined, u);
        streamMap.set(label, { name: label, url: u });
    });

    // 2. Generate standard providers for any missing verified slots
    DEFAULT_STREAM_PROVIDERS.forEach((p) => {
        if (p.requiresTmdb && !tmdb) return;
        if (p.requiresImdb && !imdb) return;
        const id = tmdb || imdb;
        const u = p.template
            .replace('{id}', encodeURIComponent(id))
            .replace('{imdb}', encodeURIComponent(imdb || tmdb))
            .replace('{tmdb}', encodeURIComponent(tmdb || imdb));
        if (!streamMap.has(p.name)) {
            streamMap.set(p.name, { name: p.name, url: u });
        }
    });

    // 3. Return cleanly ordered list according to canonical SERVER_LABELS
    const result = [];
    SERVER_LABELS.forEach((label) => {
        if (streamMap.has(label)) {
            result.push(streamMap.get(label));
        }
    });

    return result.length ? result : Array.from(streamMap.values());
}


let currentStreamIndex = 0;
let failoverWatchdogTimer = null;
let testedFailedUrls = new Set();

function getStreamStatusText(stream) {
    if (!stream) return 'Server 1 (Auto-Failover On)';
    if (/server\s*1/i.test(stream.name)) {
        return `🛡️ Active: ${escapeHTML(stream.name)} — Ultra Clean Stream (Zero Pre-roll Ads)`;
    }
    if (/server\s*2/i.test(stream.name)) {
        return `🚀 Active: ${escapeHTML(stream.name)} — High-Speed Multi-Audio CDN Active`;
    }
    if (/server\s*3/i.test(stream.name)) {
        return `🌐 Active: ${escapeHTML(stream.name)} — Global VIP Stream Active`;
    }
    return `🚀 Active: ${escapeHTML(stream.name)} — High-Speed Stream`;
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

function triggerPlayerInstantDownload() {
    if (!currentMovie) return;
    const activeStream = (currentStreams && currentStreams[currentStreamIndex]) || (currentStreams && currentStreams[0]) || {};
    if (activeStream?.isDirectNative && activeStream.qualities?.length) {
        const opt = activeStream.qualities[activeStream.activeQualityIndex || 0] || activeStream.qualities[0];
        if (opt?.downloadHref) {
            showToast(`⚡ Starting ${opt.shortLabel} direct download: ${opt.downloadName}`);
            const a = document.createElement('a');
            a.href = opt.downloadHref;
            a.download = opt.downloadName;
            a.rel = 'noopener noreferrer';
            document.body.appendChild(a);
            a.click();
            setTimeout(() => a.remove(), 1000);
            return;
        }
    }

    const streamUrl = activeStream.url || currentMovie.streamLink || '';

    // Standard sanitized clean filename stripping competitor branding
    const cleanFn = window.PhantomSanitizer ? window.PhantomSanitizer.cleanFilename('', {
        title: currentMovie.title,
        year: currentMovie.year,
        quality: '1080p',
        codec: 'WEB-DL'
    }) : `${(currentMovie.title || 'Movie')}.1080p.mkv`;

    // 1. If playing direct video (native MP4/MKV or R2/Alcyone CDN)
    if (isDirectVideo(streamUrl)) {
        showToast(`⚡ Starting direct stream download: ${cleanFn}`);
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

    // 2. Check if movie has verified downloads with a direct URL
    const dls = normalizeDownloads(currentMovie);
    let bestDl = dls.find(d => d.direct_url && !d.direct_url.includes('download.html') && isValidDownloadUrl(d.direct_url));
    if (!bestDl) {
        bestDl = dls.find(d => d.url && !d.url.includes('download.html') && isValidDownloadUrl(d.url));
    }

    if (bestDl) {
        const targetUrl = bestDl.direct_url || bestDl.url;
        if (targetUrl) {
            const action = window.PhantomSanitizer?.buildDirectDownloadAction?.(targetUrl, cleanFn);
            if (action?.isDirect || window.PhantomSanitizer?.isDirectMediaUrl(targetUrl)) {
                showToast(`⚡ Starting 1-click VIP download: ${cleanFn}`);
                window.PhantomSanitizer.triggerDirectDownload(targetUrl, cleanFn);
                return;
            } else {
                showToast(`⚡ Opening verified VIP cloud download server...`);
                window.open(targetUrl, '_blank', 'noopener,noreferrer');
                return;
            }
        }
    }

    // 3. Fallback: Launch magnet client directly if available
    if (currentMovie.torrent && currentMovie.torrent.magnet) {
        showToast(`🧲 Opening high-speed torrent client...`);
        window.location.href = currentMovie.torrent.magnet;
        return;
    }

    // 4. Smooth scroll to streaming player (never bounce to download.html)
    showToast(`🎬 Streaming in HD above. Cloud file currently synchronizing.`);
    window.scrollTo({ top: 0, behavior: 'smooth' });
}

function renderFailoverBar() {
    const activeStream = (currentStreams && currentStreams[currentStreamIndex]) || (currentStreams && currentStreams[0]);
    const extrasHtml = window.PhantomPlayer?.renderToolbarExtrasHtml?.({
        qualities: activeStream?.qualities || [],
        activeQualityIndex: activeStream?.activeQualityIndex || 0,
        subtitles: currentSubtitles,
        activeSubLang: activeMovieSubLang,
        prefix: 'movie'
    }) || '';
    return `
        <div class="stream-failover-bar" id="streamFailoverBar">
            <div class="failover-status">
                <span class="failover-dot online" id="failoverDot"></span>
                <span id="failoverText">${getStreamStatusText(activeStream)}</span>
            </div>
            <div class="failover-actions">
                ${extrasHtml}
                <button type="button" class="btn-player-quick-dl" id="btnPlayerQuickDl" onclick="triggerPlayerInstantDownload()" title="1-Click Direct Download Video (Clean filename, zero ads)">
                    <span>⚡</span> <span>Download Video</span>
                </button>
                ${(currentStreams && currentStreams.length > 1) ? `<button type="button" class="failover-quick-btn" onclick="autoFailoverNext('manual')">Switch Server ↻</button>` : ''}
            </div>
        </div>
    `;
}

function refreshMovieFailoverBar() {
    const existing = document.getElementById('streamFailoverBar');
    if (existing) {
        const tmp = document.createElement('div');
        tmp.innerHTML = renderFailoverBar();
        if (tmp.firstElementChild) {
            existing.replaceWith(tmp.firstElementChild);
        }
    }
    bindMoviePlayerToolbar();
}

function bindMoviePlayerToolbar() {
    const bar = document.getElementById('streamFailoverBar');
    const activeStream = (currentStreams && currentStreams[currentStreamIndex]) || (currentStreams && currentStreams[0]);
    if (!bar || !window.PhantomPlayer) return;
    window.PhantomPlayer.bindToolbarControls({
        containerEl: bar,
        prefix: 'movie',
        qualities: activeStream?.qualities || [],
        subtitles: currentSubtitles,
        title: currentMovie?.title || 'Movie',
        controllerGetter: () => currentPlayerController,
        onQualitySelected: (idx, opt) => {
            if (activeStream) activeStream.activeQualityIndex = idx;
            showToast(`🎬 Switched quality to ${opt.shortLabel}`);
        },
        onSubtitleSelected: (lang) => {
            activeMovieSubLang = lang;
        },
        onSubtitleDownloaded: (msg) => showToast(`💬 ${msg}`)
    });
}

function updateFailoverStatus(message, isSwitching = false) {
    const textEl = document.getElementById('failoverText');
    const dotEl = document.getElementById('failoverDot');
    if (textEl) textEl.textContent = message;
    if (dotEl) {
        dotEl.className = isSwitching ? 'failover-dot switching' : 'failover-dot online';
    }
}

function startFailoverWatchdog(streamUrl, streamName) {
    if (failoverWatchdogTimer) clearTimeout(failoverWatchdogTimer);
    // User can manually switch using the "Switch Server ↻" button.
    // Removed the blind 4.5-second interrupt timer so streams play smoothly and uninterrupted.
}

function autoFailoverNext(reason = 'auto') {
    if (!currentStreams || currentStreams.length <= 1) return;
    if (failoverWatchdogTimer) clearTimeout(failoverWatchdogTimer);

    currentStreamIndex = (currentStreamIndex + 1) % currentStreams.length;
    const nextStream = currentStreams[currentStreamIndex];

    const isTimeout = reason === 'buffer_timeout';
    const reasonText = isTimeout ? 'Server 1 buffering. Auto-switched to' : (reason === 'manual' ? 'Switched to' : 'Auto-switched to');
    updateFailoverStatus(`⚠️ ${reasonText} ${nextStream.name} (Live)...`, true);

    switchStream(currentStreamIndex, true);

    setTimeout(() => {
        updateFailoverStatus(getStreamStatusText(nextStream), false);
    }, 1200);
}

function renderStreamButtons() {
    if (!currentStreams || currentStreams.length <= 1) return '';
    return `
        <div class="source-server-card">
            <div class="source-server-header">
                <span class="source-server-title">SELECT SOURCE SERVER</span>
                <span class="source-server-count">${currentStreams.length} VERIFIED SERVERS</span>
            </div>
            <div class="stream-server-row">
                ${currentStreams.map((stream, index) => {
        const isP2P = /p2p|hdvb|mesh/i.test(stream.name);
        const isNoAds = /no ads/i.test(stream.name);
        const activeClass = index === currentStreamIndex ? 'active' : '';
        const extraClasses = [
            isP2P ? 'p2p' : '',
            isNoAds ? 'no-ads' : ''
        ].filter(Boolean).join(' ');

        let icon = '▶';
        if (isP2P) icon = '⚡';
        else if (isNoAds) icon = '🛡️';
        else icon = '🚀';

        return `<button type="button" class="stream-server-btn ${activeClass} ${extraClasses}" onclick="switchStream(${index})" title="${isP2P ? 'Peer-to-Peer Accelerated (Buffer-free)' : escapeHTML(stream.name)}">
                        <span>${icon}</span>
                        <span>${escapeHTML(stream.name)}</span>
                    </button>`;
    }).join('')}
            </div>
        </div>
    `;
}



let isPlaybackStarted = false;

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
    } catch (_) { }
}

function renderMovieCurtain(movie, activeStream) {
    const backdrop = movie.banner || movie.poster || '';
    const serverLabel = activeStream ? activeStream.name : 'Server 1 (VIP Ultra HD)';
    const saved = window.PhantomPlayer?.getSavedTime?.('movie:' + movie.id);
    const resumeTag = (saved && saved.timeSec > 5)
        ? `▶ RESUME FROM ${window.PhantomPlayer.formatClockTime(saved.timeSec)}`
        : `▶ CLICK TO PLAY`;
    return `
        <div class="player-curtain" id="playerCurtain" onclick="startMoviePlayback()">
            <div class="curtain-backdrop" style="background-image: url('${escapeHTML(backdrop)}');"></div>
            <div class="curtain-overlay"></div>
            <div class="curtain-content">
                <div class="curtain-play-btn"><span class="play-ico">▶</span></div>
                <div class="curtain-title">${escapeHTML(movie.title)}</div>
                <div class="curtain-meta">
                    <span>${escapeHTML(movie.year || '2025')}</span>
                    <span>•</span>
                    <span>${escapeHTML(movie.duration || 'Full Movie')}</span>
                    <span>•</span>
                    <span>⭐ ${escapeHTML(movie.rating || '8.5')}</span>
                </div>
                <div class="curtain-badge">${resumeTag} • ${escapeHTML(serverLabel)}</div>
            </div>
        </div>
    `;
}

function mountMovieStream(streamObj) {
    const player = document.getElementById('playerBox');
    currentPlayerController = null;
    if (!player || !streamObj || !currentMovie) return;

    if ((streamObj.isDirectNative || isDirectVideo(streamObj.url)) && window.PhantomPlayer) {
        const opt = streamObj.qualities?.[streamObj.activeQualityIndex || 0];
        const srcUrl = opt?.streamUrl || streamObj.url;
        currentPlayerController = window.PhantomPlayer.mountNativePlayer({
            container: player,
            sourceUrl: srcUrl,
            poster: currentMovie.banner || currentMovie.poster || '',
            title: currentMovie.title,
            progressKey: 'movie:' + currentMovie.id,
            progressMeta: { type: 'movie', id: currentMovie.id },
            autoplay: true,
            onProgressTick: (timeSec, durSec) => {
                if (durSec > 0) setWatchProgress(currentMovie.id, (timeSec / durSec) * 100, { title: currentMovie.title, type: 'movie' });
            },
            onCodecFallback: () => {
                showToast('⚠️ Switching to backup HD stream server...', 'info');
                autoFailoverNext('auto');
            }
        });
        if (currentPlayerController && currentSubtitles.length && activeMovieSubLang) {
            const tr = currentSubtitles.find((s) => s.lang === activeMovieSubLang) || currentSubtitles[0];
            if (tr) currentPlayerController.attachSubtitleTrack(tr, true);
        }
    } else {
        player.innerHTML = playerMarkup(currentMovie, streamObj.url);
    }
    refreshMovieFailoverBar();
}

function startMoviePlayback() {
    if (!currentMovie) return;
    isPlaybackStarted = true;
    const activeStream = currentStreams[currentStreamIndex] || currentStreams[0];
    if (activeStream) {
        mountMovieStream(activeStream);
        startFailoverWatchdog(activeStream.url, activeStream.name);
        updateFailoverStatus(getStreamStatusText(activeStream), false);
    }
    setWatchProgress(currentMovie.id, 25, { title: currentMovie.title, type: 'movie' });
    trackMovieProgress(currentMovie);
}

// Progress increment interval while watching
setInterval(() => {
    if (isPlaybackStarted && currentMovie) {
        const cur = getWatchProgress(currentMovie.id);
        const nextProg = Math.min(95, (cur?.progress || 25) + 5);
        setWatchProgress(currentMovie.id, nextProg, { title: currentMovie.title, type: 'movie' });
    }
}, 20000);

window.openTrailerModal = function (trailerUrl, title = 'Trailer') {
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
    wrap.innerHTML = `<iframe src="${escapeHTML(embedUrl)}${sep}autoplay=1" allow="autoplay; fullscreen; encrypted-media" allowfullscreen title="${escapeHTML(title)} trailer"></iframe>`;
    modal.classList.add('active');
    modal.setAttribute('aria-hidden', 'false');
    document.body.style.overflow = 'hidden';
};

window.closeTrailerModal = function () {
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


function switchStream(index, isFailover = false) {
    if (!currentMovie || !currentStreams || !currentStreams[index]) return;

    currentStreamIndex = index;
    const stream = currentStreams[index];

    // Immediately start playing the selected stream
    isPlaybackStarted = true;
    mountMovieStream(stream);
    startFailoverWatchdog(stream.url, stream.name);
    setWatchProgress(currentMovie.id, 35, { title: currentMovie.title, type: 'movie' });

    document.querySelectorAll('.stream-server-btn').forEach((btn, i) => {
        btn.classList.toggle('active', i === index);
    });

    updateFailoverStatus(getStreamStatusText(stream), false);

    if (typeof gtag !== 'undefined') {
        gtag('event', 'stream_server_switch', {
            movie_title: currentMovie.title,
            movie_id: currentMovie.id,
            server: stream.name
        });
    }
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

function normalizeDownloads(movie) {
    if (!movie) return [];
    let pool = [];
    if (Array.isArray(movie.downloads) && movie.downloads.length) {
        pool = movie.downloads;
    } else if (Array.isArray(movie.seasons) && movie.seasons.length) {
        for (const s of movie.seasons) {
            if (Array.isArray(s.downloads) && s.downloads.length) {
                pool = s.downloads;
                break;
            }
        }
    }

    const seen = new Set();
    const valid = [];
    for (const item of pool) {
        if (!item) continue;
        const u = item.direct_url || item.url || '';
        if (!u || !isValidDownloadUrl(u)) continue;
        const qKey = (item.quality || '').toLowerCase().replace(/[^a-z0-9]/g, '');
        if (seen.has(qKey)) continue;
        seen.add(qKey);
        valid.push({ ...item, url: item.url || u });
    }
    return valid;
}

function renderDownloads(movie) {
    const downloads = normalizeDownloads(movie);

    if (!downloads.length && !movie.torrent) {
        const titleQ = cleanTitleForQuery(movie.title || '');
        return `
            <div class="download-empty" style="text-align:center; padding: 24px 16px; color: #94a3b8; font-size: 14px; background: rgba(255,255,255,0.03); border-radius: 12px; border: 1px dashed rgba(255,255,255,0.15); line-height: 1.6;">
                <div style="font-size: 26px; margin-bottom: 6px;">🎬</div>
                <strong style="color: #f8fafc; font-size: 15px;">Ultra HD Streaming is Live Above</strong><br>
                Direct cloud file mirrors are currently synchronizing for this title.<br>
                <div style="margin-top: 14px; display: flex; gap: 10px; justify-content: center; flex-wrap: wrap;">
                    <a href="#mainNav" onclick="window.scrollTo({top:0, behavior:'smooth'}); return false;" class="btn-dl-action btn-dl-direct q-1080p" style="max-width:240px; padding: 10px 18px; text-decoration: none;">
                        <span>▶</span><span>Watch Online in HD</span>
                    </a>
                    <a href="https://thepiratebay0.org/search/${encodeURIComponent(titleQ)}/1/99/0" target="_blank" rel="noopener noreferrer" class="btn-dl-action btn-dl-multi" style="max-width:240px; padding: 10px 18px; text-decoration: none;">
                        <span>🔍</span><span>Search Verified P2P</span>
                    </a>
                </div>
            </div>
        `;
    }

    let cards = downloads.map((item, index) => {
        const quality = item.quality || item.label || `Option ${index + 1}`;
        const qClass = getQualityClass(quality);
        const qMeta = getQualityAccent(quality);
        const size = item.size || 'Cloud Fast';
        const server = sanitizeDownloadServerName(item.server || 'Fast Cloud');
        const codec = item.codec || (qClass === 'q-4k' ? '10-Bit HEVC x265 • Atmos 5.1' : (qClass === 'q-1080p' ? 'Full HD x264 • Dual Audio Hindi' : 'Standard WebRip • Fast Stream'));

        const rawUrl = (item.url && !item.url.includes('download.html') && isValidDownloadUrl(item.url)) ? item.url : '';
        const directUrl = (item.direct_url && !item.direct_url.includes('download.html') && isValidDownloadUrl(item.direct_url)) ? item.direct_url : '';
        const multiUrl = (item.multi_url && !item.multi_url.includes('download.html') && isValidDownloadUrl(item.multi_url)) ? item.multi_url : rawUrl;

        // Generate pristine clean filename stripping competitor branding (KatDrama, VegaMovies, KMMOVIES, HDHub4u, etc.)
        const cleanFilename = window.PhantomSanitizer ? window.PhantomSanitizer.cleanFilename(item.filename || '', {
            title: movie.title,
            year: movie.year,
            quality: quality,
            codec: codec
        }) : `${movie.title || 'Movie'}.${quality}.mkv`;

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
            if (movie.torrent && movie.torrent.magnet) {
                directLinkHref = movie.torrent.magnet;
                directTarget = '_self';
            } else {
                directLinkHref = '#mainNav';
                directOnClick = `onclick="window.scrollTo({top:0, behavior:'smooth'}); showToast('🎬 High-speed player stream active above'); return false;"`;
            }
        }

        // Multi Download Link Resolution
        let finalMultiUrl = multiUrl || finalDirectUrl;
        if (!finalMultiUrl) {
            const titleQ = cleanTitleForQuery(movie.title || '');
            finalMultiUrl = `https://thepiratebay0.org/search/${encodeURIComponent(titleQ)}/1/99/0`;
        }

        return `
            <div class="dl-quality-card" style="--card-accent:${qMeta.accent}; --card-glow:${qMeta.glow};">
                <div class="dl-card-header">
                    <div class="dl-card-title-group">
                        <span class="dl-quality-badge ${qClass}">💎 ${escapeHTML(quality)}</span>
                        <span class="dl-size-tag">📦 ${escapeHTML(size)}</span>
                    </div>
                    <span class="dl-codec-info">${escapeHTML(codec)}</span>
                </div>
                <div class="dl-actions-row">
                    <a class="btn-dl-action btn-dl-direct ${qClass}" href="${escapeHTML(directLinkHref)}" target="${directTarget}" rel="noopener noreferrer" ${dlAttr} ${directOnClick} data-filename="${escapeHTML(cleanFilename)}" title="Direct Fast Download (${escapeHTML(cleanFilename)})">
                        <span>⚡</span>
                        <span>Direct Download</span>
                    </a>
                    <a class="btn-dl-action btn-dl-multi" href="${escapeHTML(finalMultiUrl)}" target="_blank" rel="noopener noreferrer" title="Multi Cloud Mirrors Hub (GDrive, HubCloud, Mega, Pixeldrain)">
                        <span>🌐</span>
                        <span>Multi Download</span>
                    </a>
                </div>
            </div>
        `;
    });

    if (movie.torrent && movie.torrent.magnet) {
        const t = movie.torrent;
        const seedersText = t.seeders ? `${t.seeders} Seeders Active` : 'High Speed P2P';
        const titleQ = cleanTitleForQuery(movie.title || '');
        cards.push(`
            <div class="dl-quality-card" style="--card-accent:#a855f7; --card-glow:rgba(168, 85, 247, 0.3);">
                <div class="dl-card-header">
                    <div class="dl-card-title-group">
                        <span class="dl-quality-badge q-4k">🧲 P2P TORRENT / MAGNET</span>
                        <span class="dl-size-tag">📦 ${escapeHTML(t.size || 'Full Pack')}</span>
                    </div>
                    <span class="dl-codec-info">${escapeHTML(seedersText)} • Instant Client Launch</span>
                </div>
                <div class="dl-actions-row">
                    <a class="btn-dl-action btn-dl-direct q-4k" href="${escapeHTML(t.magnet)}" target="_self" title="Open in Torrent Client">
                        <span>🧲</span>
                        <span>Open Magnet</span>
                    </a>
                    <a class="btn-dl-action btn-dl-multi" href="https://thepiratebay0.org/search/${encodeURIComponent(titleQ)}/1/99/0" target="_blank" rel="noopener noreferrer" title="Torrent Details & Trackers">
                        <span>📋</span>
                        <span>Search Trackers</span>
                    </a>
                </div>
            </div>
        `);
    }

    return cards.join('');
}


// ─── MEDIA SPECIFICATIONS & CAST CHIPS ───
function extractCastList(item) {
    if (Array.isArray(item.cast) && item.cast.length) return item.cast;
    const desc = item.description || '';
    const match = desc.match(/starring\s+([^.\n]+)/i);
    if (match && match[1]) {
        return match[1].split(',').map(s => s.trim()).filter(Boolean);
    }
    return [];
}

function renderCastChips(movie) {
    const cast = extractCastList(movie);
    if (!cast.length) return '';
    return `
        <div class="cast-section">
            <div class="cast-header">
                <span class="cast-title">🎭 STARRING CAST</span>
                <span class="cast-hint">Click actor to discover filmography</span>
            </div>
            <div class="cast-chips-wrap">
                ${cast.map(actor => `
                    <a class="cast-chip" href="movies.html?search=${encodeURIComponent(actor)}">
                        <span class="cast-icon">👤</span>
                        <span class="cast-name">${escapeHTML(actor)}</span>
                    </a>
                `).join('')}
            </div>
        </div>
    `;
}

function renderMediaSpecs(movie) {
    const isDual = (movie.title && /dual|hindi/i.test(movie.title)) || (movie.industry === 'Bollywood' || movie.industry === 'South') || true;
    const is4K = (movie.badge && /4k/i.test(movie.badge)) || (movie.title && /4k|2160p/i.test(movie.title)) || (Array.isArray(movie.downloads) && movie.downloads.some(d => /4k/i.test(d.quality || '')));

    const audioSpec = isDual ? "Hindi (Clean Master DDP 5.1) + English DD 5.1" : "Original Dual Audio (Dolby Digital Plus 5.1)";
    const videoSpec = is4K ? "4K UHD 2160p HEVC 10-Bit (HDR10+ / Dolby Vision)" : "1080p Full HD HEVC x265 (High Dynamic Bitrate)";
    const sourceSpec = is4K ? "Official 4K UHD Master Remux" : "Official Studio WEB-DL Master";
    const subSpec = "English [Muxed & External SRT] • Multi-Language";

    return `
        <div class="tech-specs-card">
            <div class="specs-header">
                <span class="specs-title">⚡ MEDIA SPECIFICATIONS & AUDIO CHANNELS</span>
                <span class="specs-badge">10-BIT HEVC</span>
            </div>
            <div class="specs-grid">
                <div class="spec-item">
                    <span class="spec-icon">🔊</span>
                    <div class="spec-text">
                        <span class="spec-label">Audio Tracks</span>
                        <span class="spec-val">${escapeHTML(audioSpec)}</span>
                    </div>
                </div>
                <div class="spec-item">
                    <span class="spec-icon">🎞️</span>
                    <div class="spec-text">
                        <span class="spec-label">Video Codec</span>
                        <span class="spec-val">${escapeHTML(videoSpec)}</span>
                    </div>
                </div>
                <div class="spec-item">
                    <span class="spec-icon">📀</span>
                    <div class="spec-text">
                        <span class="spec-label">Master Source</span>
                        <span class="spec-val">${escapeHTML(sourceSpec)}</span>
                    </div>
                </div>
                <div class="spec-item">
                    <span class="spec-icon">💬</span>
                    <div class="spec-text">
                        <span class="spec-label">Subtitles</span>
                        <span class="spec-val">${escapeHTML(subSpec)}</span>
                    </div>
                </div>
            </div>
        </div>
    `;
}



function renderMovie(movie) {
    currentMovie = movie;
    currentStreams = normalizeStreams(movie);
    currentPlayerController = null;
    currentSubtitles = [];
    activeMovieSubLang = 'eng';
    isPlaybackStarted = false;

    const vData = getMovieViewsData(movie.id, movie.views);
    const detail = document.getElementById('movieDetail');
    const banner = movie.banner || movie.poster || '';
    const meta = [movie.genre, movie.year, movie.duration, movie.rating ? `⭐ ${movie.rating}` : ''].filter(Boolean).join(' • ');

    document.title = `${movie.title} - Phantom Movies`;
    updateSEOMeta(movie.title, movie.description || '', movie.poster || movie.banner || '');

    detail.innerHTML = `
        <section class="watch-section">
            <div class="detail-hero-bg" style="background-image:url('${escapeHTML(banner)}')"></div>
            <div class="watch-wrap">
                <div class="player-box" id="playerBox">
                    ${renderMovieCurtain(movie, currentStreams[0])}
                </div>
                ${renderFailoverBar()}
                ${renderStreamButtons()}
            </div>

        </section>

        <section class="movie-detail-content">
            <div class="detail-poster-card">
                ${movie.poster ? `<img src="${escapeHTML(movie.poster)}" alt="${escapeHTML(movie.title)} poster">` : '<div class="poster-fallback">🎬</div>'}
            </div>

            <div class="detail-info-card">
                ${movie.badge ? `<div class="feat-tag">${escapeHTML(movie.badge)}</div>` : ''}
                <h1>${escapeHTML(movie.title)}</h1>
                <p class="detail-meta">
                    <span>${escapeHTML(meta)}</span>
                    <span class="meta-sep">•</span>
                    <span class="subtle-live-viewers" title="Active viewers right now">
                        <span class="subtle-live-dot"></span>
                        <span id="liveWatchersCount">${vData.activeWatchers}</span> watching now
                    </span>
                    <span class="meta-sep">•</span>
                    <span class="subtle-views-count">
                        <span id="liveViewsCount">${vData.formattedViews}</span> views
                    </span>
                </p>
                <div style="display: flex; gap: 10px; flex-wrap: wrap; margin: 14px 0 16px;">
                    <button class="btn-watchlist-toggle" id="btnWatchlistToggle" onclick="toggleWatchlist()">
                        <span id="watchlistIcon">🤍</span> <span id="watchlistText">Add to Watchlist</span>
                    </button>
                    ${movie.trailerLink ? `<button class="btn-watchlist-toggle" onclick="openTrailerModal('${escapeHTML(movie.trailerLink)}', '${escapeHTML(movie.title)}')">
                        <span>🎬</span> <span>Watch Trailer</span>
                    </button>` : ''}
                </div>
                <p class="detail-desc">${escapeHTML(movie.description || 'No description available.')}</p>
                ${renderCastChips(movie)}

                ${renderMediaSpecs(movie)}

                <div class="download-section">
                    <div class="sec-title">DOWNLOAD <span>OPTIONS</span></div>
                    <div class="download-grid">
                        ${renderDownloads(movie)}
                    </div>
                </div>
            </div>
        </section>
    `;

    document.querySelectorAll('.download-card').forEach(link => {
        link.addEventListener('click', (event) => {
            if (typeof gtag !== 'undefined') {
                gtag('event', 'download_option_click', {
                    movie_title: movie.title,
                    movie_id: movie.id,
                    quality: link.dataset.quality || ''
                });
            }
        });
    });

    // Watchdog deferred until user clicks Play on the curtain (no autoplay)
    bindMoviePlayerToolbar();
    if (movie.imdb_id && window.PhantomPlayer) {
        window.PhantomPlayer.fetchSubtitles(movie.imdb_id).then((subs) => {
            if (!currentMovie || currentMovie.id !== movie.id || !subs?.length) return;
            currentSubtitles = subs;
            if (!subs.some((s) => s.lang === activeMovieSubLang)) {
                activeMovieSubLang = subs[0].lang;
            }
            refreshMovieFailoverBar();
            if (currentPlayerController && activeMovieSubLang) {
                const tr = subs.find((s) => s.lang === activeMovieSubLang);
                if (tr) currentPlayerController.attachSubtitleTrack(tr, true);
            }
        });
    }

    trackMovieProgress(movie);
    updateWatchlistButtonState();

    if (typeof gtag !== 'undefined') {
        gtag('event', 'movie_detail_view', {
            movie_title: movie.title,
            movie_id: movie.id,
            genre: movie.genre || ''
        });
    }
}

// ─── USER PROGRESS & WATCHLIST ───
function trackMovieProgress(movie) {
    try {
        let list = JSON.parse(localStorage.getItem('phantom_continue_watching') || '[]');
        list = list.filter(x => String(x.id) !== String(movie.id));
        list.unshift({
            id: movie.id,
            title: movie.title,
            poster: movie.poster || movie.banner || '',
            banner: movie.banner || movie.poster || '',
            type: 'movie',
            timestamp: Date.now()
        });
        localStorage.setItem('phantom_continue_watching', JSON.stringify(list.slice(0, 15)));
    } catch (_) { }
}

function toggleWatchlist() {
    if (!currentMovie) return;
    try {
        let list = JSON.parse(localStorage.getItem('phantom_watchlist') || '[]');
        const idx = list.findIndex(x => String(x.id) === String(currentMovie.id));
        const btn = document.getElementById('btnWatchlistToggle');
        const icon = document.getElementById('watchlistIcon');
        const text = document.getElementById('watchlistText');
        if (idx >= 0) {
            list.splice(idx, 1);
            if (btn) btn.classList.remove('active');
            if (icon) icon.textContent = '🤍';
            if (text) text.textContent = 'Add to Watchlist';
            showToast('Removed from Watchlist');
        } else {
            list.unshift({
                id: currentMovie.id,
                title: currentMovie.title,
                poster: currentMovie.poster || currentMovie.banner || '',
                rating: currentMovie.rating || '8.5',
                type: 'movie'
            });
            if (btn) btn.classList.add('active');
            if (icon) icon.textContent = '❤️';
            if (text) text.textContent = 'In Watchlist';
            showToast('Saved to Watchlist! ❤️');
        }
        localStorage.setItem('phantom_watchlist', JSON.stringify(list.slice(0, 30)));
    } catch (_) { }
}

function updateWatchlistButtonState() {
    if (!currentMovie) return;
    try {
        const list = JSON.parse(localStorage.getItem('phantom_watchlist') || '[]');
        const exists = list.some(x => String(x.id) === String(currentMovie.id));
        const btn = document.getElementById('btnWatchlistToggle');
        const icon = document.getElementById('watchlistIcon');
        const text = document.getElementById('watchlistText');
        if (btn) btn.classList.toggle('active', exists);
        if (icon) icon.textContent = exists ? '❤️' : '🤍';
        if (text) text.textContent = exists ? 'In Watchlist' : 'Add to Watchlist';
    } catch (_) { }
}


function showError(message) {
    document.getElementById('movieDetail').innerHTML = `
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

async function loadMovieDetail() {
    const movieId = getMovieIdFromURL();
    if (!movieId) {
        showError('Movie ID missing.');
        return;
    }

    try {
        // Dynamic live mirrors hook: updates active domains in real time
        await loadLiveMirrors();

        let movie = null;
        let ads = null;

        // 1. Sharded Fetch: Try loading isolated item JSON (~1.5 KB, 860x faster!)
        try {
            const itemResp = await fetch(`data/items/${encodeURIComponent(movieId)}.json?v=${Date.now()}`);
            if (itemResp.ok) {
                movie = await itemResp.json();
            }
        } catch (_) { }

        // 2. Fallback to cached or full content.json
        if (!movie) {
            const data = await getContentData();
            const movies = (data.movies || []).filter(m => m.active !== false);
            movie = movies.find(m => String(m.id) === String(movieId));
            if (!movie) {
                const titleParam = new URLSearchParams(window.location.search).get('title');
                if (titleParam) {
                    const lowT = titleParam.toLowerCase().trim();
                    movie = movies.find(m => (m.title || '').toLowerCase().trim() === lowT);
                }
            }
            ads = data.settings && data.settings.ads;
        }

        if (!movie) {
            showError('Movie not found or inactive.');
            return;
        }

        if (movie.type === 'series') {
            window.location.replace(`series.html?id=${encodeURIComponent(movie.id)}`);
            return;
        }

        renderMovie(movie);

        if (!ads) {
            try {
                const data = await getContentData();
                ads = data.settings && data.settings.ads;
            } catch (_) { }
        }
        if (ads) applyAds(ads, 'movie');
    } catch (error) {
        console.error(error);
        showError('Unable to load movie details.');
    }
}

loadMovieDetail();


// ─── ADS RENDERING ───
function applyAds(ads, page) {
    currentAds = ads;
    if (!ads || ads.enabled !== true) return;

    if (page === 'movie') {
        insertAdBefore('.download-grid', 'ad-movie-downloads', ads.movieDownloads);
        insertAdAfter('.movie-detail-content', 'ad-movie-bottom', ads.movieBottom);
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
    if (!code || document.getElementById('floatingAdSlot')) return;
    const wrap = createAdSlot('floatingAdSlot', code, 'floating-ad-slot');
    if (!wrap) return;
    const close = document.createElement('button');
    close.className = 'ad-close-btn';
    close.textContent = '×';
    close.onclick = () => wrap.remove();
    wrap.appendChild(close);
    document.body.appendChild(wrap);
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
