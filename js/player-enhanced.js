/**
 * Phantom Movies - MovieBox-Inspired Unified Player, Quality Switcher,
 * Timestamp Resume, & OpenSubtitles Track Engine.
 * Shared cleanly across both movie.js and series.js.
 */
(function (window) {
    'use strict';

    const PROGRESS_KEY = 'phantom_player_timestamps_v1';
    const SUB_CACHE = new Map();
    const VTT_BLOB_CACHE = new Map();

    const LANG_NAMES = {
        eng: 'English',
        hin: 'Hindi',
        ben: 'Bengali',
        tam: 'Tamil',
        tel: 'Telugu',
        mal: 'Malayalam',
        mar: 'Marathi',
        pan: 'Punjabi',
        urd: 'Urdu',
        ara: 'Arabic',
        spa: 'Spanish',
        por: 'Portuguese',
        pob: 'Portuguese (BR)',
        fre: 'French',
        fra: 'French',
        ger: 'German',
        deu: 'German',
        ita: 'Italian',
        jpn: 'Japanese',
        kor: 'Korean',
        rus: 'Russian',
        ind: 'Indonesian',
        may: 'Malay',
        tha: 'Thai',
        tur: 'Turkish',
        vie: 'Vietnamese'
    };

    function formatClockTime(totalSec) {
        const s = Math.max(0, Math.floor(Number(totalSec) || 0));
        const hrs = Math.floor(s / 3600);
        const mins = Math.floor((s % 3600) / 60);
        const secs = s % 60;
        const pad = (n) => String(n).padStart(2, '0');
        return hrs > 0 ? `${hrs}:${pad(mins)}:${pad(secs)}` : `${pad(mins)}:${pad(secs)}`;
    }

    function _readTimeStore() {
        try {
            return JSON.parse(localStorage.getItem(PROGRESS_KEY) || '{}') || {};
        } catch (_) {
            return {};
        }
    }

    function getSavedTime(progressKey) {
        if (!progressKey) return null;
        const store = _readTimeStore();
        return store[String(progressKey)] || null;
    }

    function saveTime(progressKey, timeSec, durationSec, meta = {}) {
        if (!progressKey) return;
        const t = Math.floor(Number(timeSec) || 0);
        const d = Math.floor(Number(durationSec) || 0);
        if (t < 3) return;
        try {
            const store = _readTimeStore();
            store[String(progressKey)] = {
                timeSec: t,
                durationSec: d,
                progress: d > 0 ? Math.min(100, Math.round((t / d) * 100)) : 0,
                updatedAt: Date.now(),
                ...meta
            };
            // Keep store bounded to latest 120 watched entries
            const entries = Object.entries(store);
            if (entries.length > 120) {
                entries.sort((a, b) => (b[1]?.updatedAt || 0) - (a[1]?.updatedAt || 0));
                const trimmed = Object.fromEntries(entries.slice(0, 120));
                localStorage.setItem(PROGRESS_KEY, JSON.stringify(trimmed));
            } else {
                localStorage.setItem(PROGRESS_KEY, JSON.stringify(store));
            }
        } catch (_) { }
    }

    function _shortQualityLabel(rawQuality = '') {
        const q = String(rawQuality).toLowerCase();
        if (q.includes('2160') || q.includes('4k')) return '4K UHD';
        if (q.includes('1080')) return '1080p';
        if (q.includes('720')) return '720p';
        if (q.includes('480')) return '480p';
        if (q.includes('360')) return '360p';
        return rawQuality || 'HD';
    }

    function _qualityStreamPriority(shortLabel) {
        // Prioritize 720p -> 1080p -> 480p -> 4K for snappy initial buffering
        const s = String(shortLabel).toLowerCase();
        if (s.includes('720')) return 4;
        if (s.includes('1080')) return 3;
        if (s.includes('480')) return 2;
        if (s.includes('4k') || s.includes('2160')) return 1;
        return 0;
    }

    function extractDirectPlayableStreams(downloads, meta = {}) {
        const ps = window.PhantomSanitizer;
        if (!ps || !Array.isArray(downloads) || !downloads.length) {
            return { hasDirect: false, options: [], defaultOption: null, defaultIndex: 0 };
        }

        const options = [];
        const seen = new Set();

        for (let i = 0; i < downloads.length; i++) {
            const item = downloads[i];
            if (!item || typeof item !== 'object') continue;
            const rawUrl = (item.direct_url || item.url || '').trim();
            if (!rawUrl || !ps.isValidDownloadUrl(rawUrl)) continue;

            const quality = item.quality || item.label || 'HD';
            const archiveHint = `${quality} ${item.filename || ''} ${item.server || ''} ${rawUrl}`.toLowerCase();
            if (/\.(zip|rar|7z|tar)(\?|#|$)/i.test(rawUrl) || /\.(zip|rar|7z)\b|\b(season\s*pack|pack|batch)\b/i.test(archiveHint)) {
                continue;
            }
            const shortLabel = _shortQualityLabel(quality);
            if (seen.has(shortLabel)) continue;

            const cleanFn = ps.cleanFilename(item.filename || '', {
                title: meta.title || 'Movie',
                year: meta.year,
                s: meta.s,
                ep: meta.ep,
                quality: shortLabel,
                codec: item.codec || 'WEB-DL'
            });

            const playAction = ps.buildDirectDownloadAction(rawUrl, cleanFn, { disposition: 'inline' });
            const dlAction = ps.buildDirectDownloadAction(rawUrl, cleanFn);
            if (!playAction.isDirect || !playAction.href) continue;

            seen.add(shortLabel);
            options.push({
                quality,
                shortLabel,
                size: item.size || 'Cloud Fast',
                codec: item.codec || 'HD Stream',
                rawUrl,
                streamUrl: playAction.href,
                downloadHref: dlAction.href || playAction.href,
                downloadName: cleanFn,
                isWorker: playAction.isWorker,
                priority: _qualityStreamPriority(shortLabel)
            });
        }

        if (!options.length) {
            return { hasDirect: false, options: [], defaultOption: null, defaultIndex: 0 };
        }

        // Order UI options highest->lowest resolution, while picking 720p default index
        const resOrder = { '4K UHD': 4, '1080p': 3, '720p': 2, '480p': 1, '360p': 0 };
        options.sort((a, b) => (resOrder[b.shortLabel] ?? 0) - (resOrder[a.shortLabel] ?? 0));

        let defaultIndex = 0;
        let bestPrio = -1;
        options.forEach((opt, idx) => {
            if (opt.priority > bestPrio) {
                bestPrio = opt.priority;
                defaultIndex = idx;
            }
        });

        return {
            hasDirect: true,
            options,
            defaultIndex,
            defaultOption: options[defaultIndex]
        };
    }

    function srtToVtt(srtText) {
        const raw = String(srtText || '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
        if (/^WEBVTT\b/i.test(raw.trimStart())) return raw;
        const converted = raw.replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2');
        return `WEBVTT\n\n${converted.trim()}\n`;
    }

    async function fetchSubtitles(imdbId, season = null, episode = null) {
        if (!imdbId || !String(imdbId).startsWith('tt')) return [];
        const cleanImdb = String(imdbId).trim();
        const isSeries = season !== null && season !== undefined && episode !== null && episode !== undefined;
        const cacheKey = isSeries ? `s:${cleanImdb}:${season}:${episode}` : `m:${cleanImdb}`;
        if (SUB_CACHE.has(cacheKey)) return SUB_CACHE.get(cacheKey);

        const endpoint = isSeries
            ? `https://opensubtitles-v3.strem.io/subtitles/series/${encodeURIComponent(cleanImdb)}:${encodeURIComponent(season)}:${encodeURIComponent(episode)}.json`
            : `https://opensubtitles-v3.strem.io/subtitles/movie/${encodeURIComponent(cleanImdb)}.json`;

        try {
            const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
            const tid = ctrl ? setTimeout(() => ctrl.abort(), 5000) : null;
            const resp = await fetch(endpoint, ctrl ? { signal: ctrl.signal } : {});
            if (tid) clearTimeout(tid);
            if (!resp.ok) {
                SUB_CACHE.set(cacheKey, []);
                return [];
            }
            const data = await resp.json();
            const rawSubs = Array.isArray(data?.subtitles) ? data.subtitles : [];
            const byLang = new Map();

            for (const s of rawSubs) {
                if (!s || !s.url || !s.lang) continue;
                const lang = String(s.lang).toLowerCase();
                if (!byLang.has(lang)) {
                    byLang.set(lang, {
                        id: s.id || lang,
                        lang,
                        label: LANG_NAMES[lang] || lang.toUpperCase(),
                        url: s.url,
                        fileName: s.subtitleFileName || `${cleanImdb}.${lang}.srt`
                    });
                }
            }

            const prioOrder = ['eng', 'hin', 'ben', 'tam', 'tel', 'urd', 'ara', 'spa', 'por', 'pob', 'fre', 'fra'];
            const sorted = Array.from(byLang.values()).sort((a, b) => {
                const ia = prioOrder.indexOf(a.lang);
                const ib = prioOrder.indexOf(b.lang);
                if (ia !== -1 && ib !== -1) return ia - ib;
                if (ia !== -1) return -1;
                if (ib !== -1) return 1;
                return a.label.localeCompare(b.label);
            }).slice(0, 8);

            SUB_CACHE.set(cacheKey, sorted);
            return sorted;
        } catch (_) {
            SUB_CACHE.set(cacheKey, []);
            return [];
        }
    }

    async function loadVttTrackUrl(subUrl, titleLabel = 'Subtitles') {
        if (!subUrl) return '';
        if (VTT_BLOB_CACHE.has(subUrl)) return VTT_BLOB_CACHE.get(subUrl);

        try {
            const resp = await fetch(subUrl, { signal: AbortSignal.timeout ? AbortSignal.timeout(5000) : undefined });
            if (resp.ok) {
                const text = await resp.text();
                if (text && text.length > 10) {
                    const vtt = srtToVtt(text);
                    const blobUrl = URL.createObjectURL(new Blob([vtt], { type: 'text/vtt;charset=utf-8' }));
                    VTT_BLOB_CACHE.set(subUrl, blobUrl);
                    return blobUrl;
                }
            }
        } catch (_) { }

        const workerVtt = window.PhantomSanitizer?.buildSubtitleUrl?.(subUrl, titleLabel, 'vtt');
        return workerVtt || '';
    }

    async function downloadSubtitleSrt(subUrl, cleanTitle = 'Subtitles', onStatus = null) {
        if (!subUrl) return;
        const safeName = (cleanTitle || 'Subtitles').replace(/\.[^.]+$/, '') + '.srt';
        try {
            const resp = await fetch(subUrl);
            if (resp.ok) {
                const text = await resp.text();
                const blobUrl = URL.createObjectURL(new Blob([text], { type: 'application/x-subrip;charset=utf-8' }));
                const a = document.createElement('a');
                a.href = blobUrl;
                a.download = safeName;
                document.body.appendChild(a);
                a.click();
                setTimeout(() => { a.remove(); URL.revokeObjectURL(blobUrl); }, 1500);
                if (onStatus) onStatus('Subtitles downloaded successfully');
                return;
            }
        } catch (_) { }

        const workerSrt = window.PhantomSanitizer?.buildSubtitleUrl?.(subUrl, cleanTitle, 'srt') || subUrl;
        window.open(workerSrt, '_blank', 'noopener,noreferrer');
        if (onStatus) onStatus('Subtitles downloaded successfully');
    }

    function showPlayerOverlayPill(containerEl, message, durationMs = 4200) {
        if (!containerEl || !message) return;
        let stack = containerEl.querySelector('.player-hud-stack');
        if (!stack) {
            stack = document.createElement('div');
            stack.className = 'player-hud-stack';
            containerEl.appendChild(stack);
        }
        const pill = document.createElement('div');
        pill.className = 'player-hud-pill';
        pill.textContent = message;
        stack.appendChild(pill);
        setTimeout(() => {
            pill.classList.add('fade-out');
            setTimeout(() => pill.remove(), 350);
        }, durationMs);
    }

    function escapeHtml(val) {
        return String(val ?? '').replace(/[&<>'"]/g, (c) => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;'
        }[c]));
    }

    function mountNativePlayer({
        container,
        sourceUrl,
        poster = '',
        title = 'Video',
        progressKey = '',
        progressMeta = {},
        autoplay = true,
        onProgressTick = null,
        onCodecFallback = null,
        onEnded = null
    }) {
        if (!container || !sourceUrl) return null;

        container.innerHTML = `
            <div class="native-player-shell">
                <video id="phantomNativeVideo" class="stream-frame" controls playsinline preload="metadata" crossorigin="anonymous" poster="${escapeHtml(poster)}">
                    <source src="${escapeHtml(sourceUrl)}">
                    Your browser does not support native video playback.
                </video>
                <div class="player-hud-stack"></div>
            </div>
        `;

        const video = container.querySelector('#phantomNativeVideo');
        if (!video) return null;

        let fallbackFired = false;
        let lastSavedAt = 0;
        let resumedDone = false;
        let metadataLoaded = false;
        let activePlayMs = 0;
        let lastTickAt = 0;
        let audioChecked = false;
        const silentUrls = window.__phantomSilentAudioUrls || (window.__phantomSilentAudioUrls = new Set());

        const showSilentAudioBanner = () => {
            const stack = container.querySelector('.player-hud-stack');
            if (!stack || stack.querySelector('.player-audio-warning')) return;
            const warn = document.createElement('div');
            warn.className = 'player-audio-warning';
            warn.innerHTML = `
                <span>No browser audio (Dolby AC-3/DTS MKV). Use Server 2 for sound or Download for VLC/MX Player.</span>
                ${onCodecFallback ? '<button type="button" class="player-audio-switch-btn">Switch Server</button>' : ''}
            `;
            const swBtn = warn.querySelector('.player-audio-switch-btn');
            if (swBtn && onCodecFallback) {
                swBtn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    if (!fallbackFired) {
                        fallbackFired = true;
                        onCodecFallback('audio');
                    }
                });
            }
            stack.appendChild(warn);
        };

        const checkAudioTrackSupport = () => {
            if (audioChecked || fallbackFired || !video.isConnected) return;
            if (video.paused || video.ended || video.readyState < 3 || video.currentTime < 1.5) return;
            if (video.muted || video.volume === 0) return;

            const hasMozNoAudio = ('mozHasAudio' in video) && video.mozHasAudio === false;
            const hasWebkitNoAudio = ('webkitAudioDecodedByteCount' in video)
                && typeof video.webkitAudioDecodedByteCount === 'number'
                && video.webkitAudioDecodedByteCount === 0;
            const hasEmptyTracks = Boolean(video.audioTracks && video.audioTracks.length === 0);

            if (hasMozNoAudio || hasWebkitNoAudio || hasEmptyTracks) {
                audioChecked = true;
                const alreadyAutoSwitched = silentUrls.has(sourceUrl);
                silentUrls.add(sourceUrl);
                if (!alreadyAutoSwitched && onCodecFallback) {
                    fallbackFired = true;
                    showPlayerOverlayPill(container, 'Dolby/AC-3 MKV audio unsupported in browser — switching to Server 2...', 3000);
                    setTimeout(() => {
                        if (video.isConnected) onCodecFallback('audio');
                    }, 900);
                } else {
                    showSilentAudioBanner();
                }
            } else if (
                (typeof video.webkitAudioDecodedByteCount === 'number' && video.webkitAudioDecodedByteCount > 0) ||
                (('mozHasAudio' in video) && video.mozHasAudio === true) ||
                (video.audioTracks && video.audioTracks.length > 0)
            ) {
                audioChecked = true;
            }
        };

        const saved = getSavedTime(progressKey);
        let stallTimer = setTimeout(() => {
            if (!fallbackFired && !metadataLoaded && video.isConnected && video.readyState === 0) {
                fallbackFired = true;
                if (onCodecFallback) onCodecFallback();
            }
        }, 25000);
        const clearStallTimer = () => {
            metadataLoaded = true;
            if (stallTimer) {
                clearTimeout(stallTimer);
                stallTimer = null;
            }
        };

        video.addEventListener('loadedmetadata', () => {
            clearStallTimer();
            if (!resumedDone && saved && saved.timeSec > 5) {
                const dur = Number(video.duration || 0);
                if (!dur || saved.timeSec < dur - 15) {
                    try {
                        video.currentTime = saved.timeSec;
                        resumedDone = true;
                        showPlayerOverlayPill(container, `Resumed at ${formatClockTime(saved.timeSec)}`);
                    } catch (_) { }
                }
            }
        });
        video.addEventListener('canplay', clearStallTimer);
        video.addEventListener('playing', clearStallTimer);

        const triggerSave = (force = false) => {
            const now = Date.now();
            if (!force && now - lastSavedAt < 4000) return;
            lastSavedAt = now;
            if (video.currentTime > 3) {
                saveTime(progressKey, video.currentTime, video.duration, { title, ...progressMeta });
                if (onProgressTick) onProgressTick(video.currentTime, video.duration);
            }
        };

        video.addEventListener('timeupdate', () => {
            triggerSave(false);
            const now = Date.now();
            if (!video.paused && !video.ended && video.readyState >= 3) {
                if (lastTickAt && (now - lastTickAt) < 1500) {
                    activePlayMs += (now - lastTickAt);
                }
                lastTickAt = now;
                if (activePlayMs >= 2200) {
                    checkAudioTrackSupport();
                }
            } else {
                lastTickAt = 0;
            }
        });
        video.addEventListener('pause', () => {
            lastTickAt = 0;
            triggerSave(true);
        });
        video.addEventListener('seeked', () => triggerSave(true));

        const handleMediaError = () => {
            clearStallTimer();
            if (fallbackFired) return;
            fallbackFired = true;
            if (onCodecFallback) onCodecFallback();
        };

        video.addEventListener('error', handleMediaError);
        const srcEl = video.querySelector('source');
        if (srcEl) srcEl.addEventListener('error', handleMediaError);

        video.addEventListener('ended', () => {
            triggerSave(true);
            if (onEnded) onEnded();
        });

        if (autoplay) {
            video.play().catch(() => { });
        }

        return {
            video,
            async attachSubtitleTrack(trackObj, makeDefault = true) {
                if (!trackObj || !trackObj.url) return false;
                const vttUrl = await loadVttTrackUrl(trackObj.url, title);
                if (!vttUrl || !video.isConnected) return false;
                Array.from(video.querySelectorAll('track')).forEach((t) => t.remove());
                const tr = document.createElement('track');
                tr.kind = 'subtitles';
                tr.label = trackObj.label || trackObj.lang || 'English';
                tr.srclang = (trackObj.lang || 'en').slice(0, 2);
                tr.src = vttUrl;
                if (makeDefault) tr.default = true;
                video.appendChild(tr);
                if (video.textTracks && video.textTracks[0]) {
                    video.textTracks[0].mode = makeDefault ? 'showing' : 'hidden';
                }
                showPlayerOverlayPill(container, `Subtitles: ${trackObj.label}`);
                return true;
            },
            disableSubtitles() {
                if (video.textTracks) {
                    for (let i = 0; i < video.textTracks.length; i++) {
                        video.textTracks[i].mode = 'disabled';
                    }
                }
            },
            switchQualityUrl(newUrl, newLabel) {
                if (!newUrl || !video) return;
                const t = Number(video.currentTime || 0);
                const wasPaused = video.paused;
                const src = video.querySelector('source');
                if (src) src.src = newUrl;
                video.src = newUrl;
                video.load();
                video.addEventListener('loadedmetadata', () => {
                    if (t > 2) {
                        try { video.currentTime = t; } catch (_) { }
                    }
                    if (!wasPaused) video.play().catch(() => { });
                    showPlayerOverlayPill(container, `Quality: ${newLabel || 'HD'}`);
                }, { once: true });
            }
        };
    }

    function renderToolbarExtrasHtml({ qualities = [], activeQualityIndex = 0, subtitles = [], activeSubLang = '', prefix = 'movie' }) {
        const parts = [];
        if (Array.isArray(qualities) && qualities.length > 1) {
            parts.push(`
                <select class="player-pill-select" id="${prefix}QualitySelect" aria-label="Select video quality" title="Switch playback & download quality">
                    ${qualities.map((q, idx) => `<option value="${idx}" ${idx === activeQualityIndex ? 'selected' : ''}>${escapeHtml(q.shortLabel)}</option>`).join('')}
                </select>
            `);
        }
        if (Array.isArray(subtitles) && subtitles.length) {
            parts.push(`
                <select class="player-pill-select" id="${prefix}SubtitleSelect" aria-label="Select subtitles" title="Toggle subtitles">
                    <option value="">Subtitles: Off</option>
                    ${subtitles.map((s) => `<option value="${escapeHtml(s.lang)}" ${s.lang === activeSubLang ? 'selected' : ''}>${escapeHtml(s.label)}</option>`).join('')}
                </select>
                <button type="button" class="player-pill-btn" id="${prefix}DownloadSubBtn" title="Download subtitle (.srt)">.SRT</button>
            `);
        }
        return parts.join('');
    }

    function bindToolbarControls({
        containerEl,
        prefix = 'movie',
        qualities = [],
        subtitles = [],
        title = 'Subtitles',
        controllerGetter = () => null,
        onQualitySelected = null,
        onSubtitleSelected = null,
        onSubtitleDownloaded = null
    }) {
        if (!containerEl) return;
        const qSel = containerEl.querySelector(`#${prefix}QualitySelect`);
        if (qSel) {
            qSel.onchange = () => {
                const idx = parseInt(qSel.value, 10);
                const opt = qualities[idx];
                if (!opt) return;
                if (onQualitySelected) onQualitySelected(idx, opt);
                const ctrl = controllerGetter();
                if (ctrl && opt.streamUrl) {
                    ctrl.switchQualityUrl(opt.streamUrl, opt.shortLabel);
                }
            };
        }

        const subSel = containerEl.querySelector(`#${prefix}SubtitleSelect`);
        if (subSel) {
            subSel.onchange = async () => {
                const lang = subSel.value;
                if (onSubtitleSelected) onSubtitleSelected(lang);
                const ctrl = controllerGetter();
                if (!ctrl) return;
                if (!lang) {
                    ctrl.disableSubtitles();
                    return;
                }
                const tr = subtitles.find((s) => s.lang === lang);
                if (tr) {
                    await ctrl.attachSubtitleTrack(tr, true);
                }
            };
        }

        const subDl = containerEl.querySelector(`#${prefix}DownloadSubBtn`);
        if (subDl) {
            subDl.onclick = () => {
                const selectedLang = subSel?.value || subtitles[0]?.lang || '';
                const tr = subtitles.find((s) => s.lang === selectedLang) || subtitles[0];
                if (!tr) return;
                downloadSubtitleSrt(tr.url, `${title}.${tr.lang}`, onSubtitleDownloaded);
            };
        }
    }

    // ─── TORRENT BACKEND ENGINE (Admin-Configured TorrServer / Self-Hosted Webtor) ───
    const TORRENT_CACHE = new Map();
    const DEFAULT_TRACKERS = [
        'udp://tracker.opentrackr.org:1337/announce',
        'udp://open.demonii.com:1337/announce',
        'udp://open.stealth.si:80/announce',
        'udp://tracker.torrent.eu.org:451/announce',
        'udp://explodie.org:6969/announce'
    ];
    let _torrentBackend = { enabled: false, type: 'torrserver', url: '', label: 'Server 7 (Torrent HD)' };
    let _webtorScriptPromise = null;

    function configureTorrentBackend(mirrorsConfig) {
        const cfg = mirrorsConfig?.torrentServer;
        if (!cfg || !cfg.enabled || !cfg.url || typeof cfg.url !== 'string') {
            _torrentBackend = {
                enabled: false,
                type: (cfg?.type === 'webtor') ? 'webtor' : 'torrserver',
                url: '',
                label: (cfg?.label || 'Server 7 (Torrent HD)').trim() || 'Server 7 (Torrent HD)'
            };
            return _torrentBackend;
        }
        let cleanUrl = '';
        try {
            const u = new URL(cfg.url.trim());
            if (u.protocol === 'https:' || u.protocol === 'http:') {
                cleanUrl = u.toString().replace(/\/+$/, '');
            }
        } catch (_) {}
        _torrentBackend = {
            enabled: Boolean(cleanUrl),
            type: cfg.type === 'webtor' ? 'webtor' : 'torrserver',
            url: cleanUrl,
            label: (cfg.label || 'Server 7 (Torrent HD)').trim() || 'Server 7 (Torrent HD)'
        };
        return _torrentBackend;
    }

    function getTorrentBackend() {
        return (_torrentBackend && _torrentBackend.enabled && _torrentBackend.url) ? _torrentBackend : null;
    }

    function isTorrentBackendReady() {
        return Boolean(getTorrentBackend());
    }

    function extractInfoHash(raw) {
        if (!raw || typeof raw !== 'string') return '';
        const clean = raw.trim();
        if (/^[a-f0-9]{40}$/i.test(clean)) return clean.toLowerCase();
        if (/^[a-z2-7]{32}$/i.test(clean)) return clean.toUpperCase();
        const m = clean.match(/xt=urn:btih:([a-f0-9]{40}|[a-z2-7]{32})/i);
        return m ? m[1].toLowerCase() : '';
    }

    function buildMagnetUri(infoHash, title = 'PhantomMovies', sources = []) {
        const hash = extractInfoHash(infoHash);
        if (!hash) return '';
        const trackers = [];
        const seenTr = new Set();
        const pushTr = (tr) => {
            const clean = String(tr || '').trim();
            if (!clean || seenTr.has(clean)) return;
            seenTr.add(clean);
            trackers.push(clean);
        };
        if (Array.isArray(sources)) {
            sources.forEach((s) => {
                if (typeof s === 'string' && s.startsWith('tracker:')) {
                    pushTr(s.slice(8));
                }
            });
        }
        DEFAULT_TRACKERS.forEach(pushTr);
        const trParams = trackers.slice(0, 8).map((t) => `tr=${encodeURIComponent(t)}`).join('&');
        return `magnet:?xt=urn:btih:${hash}&dn=${encodeURIComponent(title || 'PhantomMovies')}${trParams ? '&' + trParams : ''}`;
    }

    function buildTorrServerStreamUrl(backendUrl, { magnet, infoHash, fileIdx = 0, filename = 'video.mp4' }) {
        const base = String(backendUrl || '').trim().replace(/\/+$/, '');
        const link = magnet || buildMagnetUri(infoHash, filename);
        if (!base || !link) return '';
        const safeName = encodeURIComponent(String(filename || 'video.mp4').replace(/[^\w.\-]+/g, '.'));
        const idx = Number.isInteger(Number(fileIdx)) && Number(fileIdx) >= 0 ? Number(fileIdx) : 0;
        return `${base}/stream/${safeName}?link=${encodeURIComponent(link)}&index=${idx}&play`;
    }

    function parseTorrentioStream(rawStream, fallbackTitle = 'Movie') {
        if (!rawStream || typeof rawStream !== 'object') return null;
        const hash = extractInfoHash(rawStream.infoHash || '');
        if (!hash) return null;
        const titleStr = String(rawStream.title || '');
        const nameStr = String(rawStream.name || '');
        const fnHint = String(rawStream.behaviorHints?.filename || '');
        if (/\.(zip|rar|7z|iso|exe)(\s|$)/i.test(fnHint || titleStr)) return null;

        const seedMatch = titleStr.match(/👤\s*(\d+)/);
        const seeders = seedMatch ? parseInt(seedMatch[1], 10) : 0;
        const sizeMatch = titleStr.match(/💾\s*([0-9.]+\s*(?:GB|MB|KB))/i);
        const size = sizeMatch ? sizeMatch[1].toUpperCase() : '';
        const shortLabel = _shortQualityLabel(`${nameStr} ${titleStr} ${fnHint}`);
        const isCam = /\b(cam|hdcam|hdts|telesync|telecine|workprint)\b/i.test(`${nameStr} ${titleStr}`);
        const fileIdx = Number.isInteger(rawStream.fileIdx) ? rawStream.fileIdx : 0;
        const dn = fnHint || fallbackTitle;
        const magnet = buildMagnetUri(hash, dn, rawStream.sources || []);

        return {
            infoHash: hash,
            fileIdx,
            quality: shortLabel,
            shortLabel,
            size: size || 'P2P Stream',
            codec: seeders > 0 ? `${seeders} peers` : 'Torrent HD',
            seeders,
            isCam,
            magnet,
            filename: dn
        };
    }

    async function fetchTorrentioStreams({ imdbId, season = null, episode = null }) {
        if (!imdbId || !String(imdbId).startsWith('tt') || typeof fetch !== 'function') return [];
        const cleanImdb = String(imdbId).trim();
        const isSeries = season !== null && season !== undefined && episode !== null && episode !== undefined;
        const cacheKey = isSeries ? `ts:${cleanImdb}:${season}:${episode}` : `tm:${cleanImdb}`;
        if (TORRENT_CACHE.has(cacheKey)) return TORRENT_CACHE.get(cacheKey);

        const endpoint = isSeries
            ? `https://torrentio.strem.fun/stream/series/${encodeURIComponent(cleanImdb)}:${encodeURIComponent(season)}:${encodeURIComponent(episode)}.json`
            : `https://torrentio.strem.fun/stream/movie/${encodeURIComponent(cleanImdb)}.json`;

        try {
            const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
            const tid = ctrl ? setTimeout(() => ctrl.abort(), 5000) : null;
            const resp = await fetch(endpoint, ctrl ? { signal: ctrl.signal } : {});
            if (tid) clearTimeout(tid);
            if (!resp.ok) {
                TORRENT_CACHE.set(cacheKey, []);
                return [];
            }
            const json = await resp.json().catch(() => null);
            const rawList = Array.isArray(json?.streams) ? json.streams : [];
            TORRENT_CACHE.set(cacheKey, rawList);
            return rawList;
        } catch (_) {
            TORRENT_CACHE.set(cacheKey, []);
            return [];
        }
    }

    async function resolveTorrentPlayableOptions({ imdbId = '', season = null, episode = null, title = 'Movie', year = '', torrent = null } = {}) {
        const backend = getTorrentBackend();
        const rawStreams = imdbId ? await fetchTorrentioStreams({ imdbId, season, episode }) : [];
        const parsed = [];

        rawStreams.forEach((raw) => {
            const p = parseTorrentioStream(raw, title);
            if (p) parsed.push(p);
        });

        const hasNonCam = parsed.some((p) => !p.isCam);
        const filtered = hasNonCam ? parsed.filter((p) => !p.isCam) : parsed;

        if (torrent && torrent.magnet) {
            const fallbackHash = extractInfoHash(torrent.infoHash || torrent.magnet);
            if (fallbackHash && !filtered.some((p) => p.infoHash === fallbackHash)) {
                filtered.push({
                    infoHash: fallbackHash,
                    fileIdx: 0,
                    quality: _shortQualityLabel(torrent.name || '1080p'),
                    shortLabel: _shortQualityLabel(torrent.name || '1080p'),
                    size: torrent.size || 'P2P Stream',
                    codec: torrent.seeders ? `${torrent.seeders} peers` : 'Torrent HD',
                    seeders: Number(torrent.seeders || 0),
                    isCam: false,
                    magnet: torrent.magnet,
                    filename: torrent.name || title
                });
            }
        }

        if (!filtered.length) {
            return { hasStreams: false, options: [], defaultOption: null, defaultIndex: 0 };
        }

        // Keep highest-seeder torrent per quality tier
        filtered.sort((a, b) => (b.seeders || 0) - (a.seeders || 0));
        const byQuality = new Map();
        const ps = window.PhantomSanitizer;

        filtered.forEach((cand) => {
            if (byQuality.has(cand.shortLabel)) return;
            const cleanFn = ps?.cleanFilename
                ? ps.cleanFilename(cand.filename || '', { title, year, s: season, ep: episode, quality: cand.shortLabel })
                : `${title}.${cand.shortLabel}.mp4`;
            const streamUrl = backend
                ? (backend.type === 'torrserver'
                    ? buildTorrServerStreamUrl(backend.url, { magnet: cand.magnet, infoHash: cand.infoHash, fileIdx: cand.fileIdx, filename: cleanFn })
                    : cand.magnet)
                : '';
            byQuality.set(cand.shortLabel, {
                ...cand,
                downloadName: cleanFn,
                streamUrl,
                priority: _qualityStreamPriority(cand.shortLabel)
            });
        });

        const options = Array.from(byQuality.values());
        const resOrder = { '4K UHD': 4, '1080p': 3, '720p': 2, '480p': 1, '360p': 0 };
        options.sort((a, b) => (resOrder[b.shortLabel] ?? 0) - (resOrder[a.shortLabel] ?? 0));

        let defaultIndex = 0;
        let bestPrio = -1;
        options.forEach((opt, idx) => {
            if (opt.priority > bestPrio) {
                bestPrio = opt.priority;
                defaultIndex = idx;
            }
        });

        return {
            hasStreams: true,
            options,
            defaultIndex,
            defaultOption: options[defaultIndex]
        };
    }

    function _loadWebtorSdkOnce() {
        if (window.webtor) return Promise.resolve();
        if (_webtorScriptPromise) return _webtorScriptPromise;
        _webtorScriptPromise = new Promise((resolve, reject) => {
            if (typeof document === 'undefined') return reject(new Error('No document'));
            const s = document.createElement('script');
            s.src = 'https://cdn.jsdelivr.net/npm/@webtor/embed-sdk-js/dist/index.min.js';
            s.async = true;
            s.charset = 'utf-8';
            s.onload = () => resolve();
            s.onerror = () => reject(new Error('Failed to load Webtor SDK'));
            document.head.appendChild(s);
        });
        return _webtorScriptPromise;
    }

    async function mountTorrentPlayer({
        container,
        option,
        poster = '',
        title = 'Movie',
        progressKey = '',
        progressMeta = {},
        onCodecFallback = null,
        onEnded = null,
        onProgressTick = null
    }) {
        const backend = getTorrentBackend();
        if (!container || !backend || !option) {
            if (onCodecFallback) onCodecFallback('unavailable');
            return null;
        }

        if (backend.type === 'torrserver') {
            if (!option.streamUrl) {
                if (onCodecFallback) onCodecFallback('unavailable');
                return null;
            }
            return mountNativePlayer({
                container,
                sourceUrl: option.streamUrl,
                poster,
                title,
                progressKey,
                progressMeta,
                autoplay: true,
                onCodecFallback,
                onEnded,
                onProgressTick
            });
        }

        // Self-hosted Webtor SDK embed
        const cfg = JSON.stringify({ baseUrl: backend.url });
        container.innerHTML = `<video class="stream-frame" controls playsinline poster="${escapeHtml(poster)}" src="${escapeHtml(option.magnet)}" data-title="${escapeHtml(title)}" data-config='${escapeHtml(cfg)}'></video>`;
        try {
            await _loadWebtorSdkOnce();
        } catch (_) {
            if (onCodecFallback) onCodecFallback('sdk_error');
        }
        return null;
    }

    window.PhantomTorrent = {
        configureTorrentBackend,
        getTorrentBackend,
        isBackendReady: isTorrentBackendReady,
        extractInfoHash,
        buildMagnetUri,
        buildTorrServerStreamUrl,
        parseTorrentioStream,
        fetchTorrentioStreams,
        resolveTorrentPlayableOptions,
        mountTorrentPlayer
    };

    window.PhantomPlayer = {
        formatClockTime,
        getSavedTime,
        saveTime,
        extractDirectPlayableStreams,
        srtToVtt,
        fetchSubtitles,
        loadVttTrackUrl,
        downloadSubtitleSrt,
        showPlayerOverlayPill,
        mountNativePlayer,
        renderToolbarExtrasHtml,
        bindToolbarControls
    };

})(typeof window !== 'undefined' ? window : this);
