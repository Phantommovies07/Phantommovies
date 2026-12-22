// Global ad loader for head-level ad network codes (Monetag / Adsterra)
// Loads codes saved in data/content.json -> settings.ads and injects them into <head>.

(function () {
  function executeScripts(container) {
    container.querySelectorAll('script').forEach(oldScript => {
      const newScript = document.createElement('script');
      Array.from(oldScript.attributes).forEach(attr => newScript.setAttribute(attr.name, attr.value));
      newScript.textContent = oldScript.textContent;
      oldScript.replaceWith(newScript);
    });
  }

  function injectHeadCode(id, code) {
    if (!code || !String(code).trim() || document.getElementById(id)) return;
    const wrap = document.createElement('div');
    wrap.id = id;
    wrap.style.display = 'none';
    wrap.innerHTML = code;
    document.head.appendChild(wrap);
    executeScripts(wrap);
  }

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
    } catch (_) {}

    let res = await fetch('data/index.json?v=' + Date.now()).catch(() => null);
    if (!res || !res.ok) {
      res = await fetch('data/content.json?v=' + Date.now()).catch(() => null);
    }
    if (!res || !res.ok) return null;
    const data = await res.json();
    window.PHANTOM_CONTENT_CACHE = data;
    try {
      sessionStorage.setItem('phantom_content_cache_v7', JSON.stringify(data));
      sessionStorage.setItem('phantom_content_time_v7', String(Date.now()));
    } catch (_) {}
    return data;
  }

  function isWatchOrDownloadPage() {
    const path = (window.location.pathname || '').toLowerCase();
    return /\/(movie|series|download)\.html$/.test(path) || /[?&]id=/.test(window.location.search || '');
  }

  async function loadGlobalAds() {
    try {
      // Never inject click/popunder head scripts on watch/player/download pages
      if (isWatchOrDownloadPage()) return;
      const data = await getContentData();
      if (!data) return;
      const ads = data.settings && data.settings.ads;
      if (!ads || ads.enabled !== true) return;

      injectHeadCode('monetag-head-code', ads.monetagHead || '');
      injectHeadCode('monetag-multitag-code', ads.monetagMultitag || '');
      injectHeadCode('adsterra-head-code', ads.adsterraHead || '');
      injectHeadCode('adsterra-socialbar-code', ads.adsterraSocialBar || '');
    } catch (err) {
      console.warn('Global ads failed to load:', err);
    }
  }

  loadGlobalAds();
})();

// ─── PHANTOM ANTI-REDIRECT & POPUP SHIELD ───
// Permanently protects users from rogue iframe top-navigation redirects and spam popups
(function initAntiHijackShield() {
  if (window.PhantomAdShield && window.PhantomAdShield.__initialized) return;

  const nativeOpen = window.__phantomNativeOpen || window.open;
  window.__phantomNativeOpen = nativeOpen;

  let lastSafeDownloadIntentAt = 0;
  let lastBackupIframeInteractionAt = 0;

  function hasActiveBackupAdShield() {
    return Boolean(typeof document !== 'undefined' && document.querySelector('iframe[data-backup-ad-shield="1"]'));
  }

  function isBackupShieldIframeFocused() {
    const active = typeof document !== 'undefined' ? document.activeElement : null;
    return Boolean(active && active.tagName === 'IFRAME' && active.getAttribute('data-backup-ad-shield') === '1');
  }

  // Track focus loss / visibility return / pointer touch on Backup/Global Mirror embeds (autoembed / 2embed) ONLY
  if (typeof window !== 'undefined') {
    const reclaimFocusOnBackup = function() {
      [15, 60, 150, 350].forEach(function(delay) {
        setTimeout(function() {
          try { window.focus(); } catch (_) {}
        }, delay);
      });
    };

    window.addEventListener('blur', function() {
      if (!hasActiveBackupAdShield()) return;
      if (isBackupShieldIframeFocused()) {
        lastBackupIframeInteractionAt = Date.now();
        clearSafeIntent();
        reclaimFocusOnBackup();
      }
    });

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', function() {
        if (!hasActiveBackupAdShield()) return;
        if (!document.hidden && (Date.now() - lastBackupIframeInteractionAt < 6000)) {
          clearSafeIntent();
          reclaimFocusOnBackup();
        }
      });

      document.addEventListener('pointerdown', function(e) {
        if (!hasActiveBackupAdShield()) return;
        if (e.target && typeof e.target.closest === 'function' && e.target.closest('.player-box')) {
          lastBackupIframeInteractionAt = Date.now();
          clearSafeIntent();
        }
      }, true);
    }

    window.addEventListener('beforeunload', function(e) {
      if (!hasActiveBackupAdShield()) return;
      if (window.__phantomAllowUserNav) return;
      if (isBackupShieldIframeFocused() || (Date.now() - lastBackupIframeInteractionAt < 5000)) {
        e.preventDefault();
        e.returnValue = '';
      }
    });
  }

  function createMockWindow(url = '') {
    return {
      closed: false,
      focus: function() {},
      blur: function() {},
      close: function() {},
      location: { href: url || '' },
      document: {}
    };
  }

  function isPlayerControlTarget(el) {
    if (!el || typeof el.closest !== 'function') return false;
    return Boolean(el.closest(
      '.player-box, .player-curtain, .stream-server-btn, .failover-quick-btn, ' +
      '.player-pill-select, .episode-item, .season-tab, .binge-next-btn, ' +
      '.source-server-card, .stream-failover-bar, .btn-watchlist-toggle'
    ));
  }

  function isDownloadTriggerTarget(el) {
    if (!el || typeof el.closest !== 'function') return false;
    return Boolean(el.closest(
      '.btn-dl-direct, .btn-dl-multi, .download-card, .batch-dl-btn, ' +
      '#btnPlayerQuickDl, #btnSeriesPlayerQuickDl, #movieDownloadSubBtn, #seriesDownloadSubBtn, ' +
      'a[href][target="_blank"]'
    ));
  }

  function markSafeIntent() {
    lastSafeDownloadIntentAt = Date.now();
  }

  function clearSafeIntent() {
    lastSafeDownloadIntentAt = 0;
  }

  function hasValidDownloadIntent() {
    return Date.now() - lastSafeDownloadIntentAt < 2500;
  }

  // Track legitimate outbound download/external clicks while explicitly excluding player/option controls
  window.addEventListener('click', function(e) {
    const target = e.target;
    const dlTrigger = isDownloadTriggerTarget(target);
    if (dlTrigger) {
      markSafeIntent();
      return;
    }
    if (isPlayerControlTarget(target)) {
      clearSafeIntent();
    }
  }, true);

  function isBlacklistedPopupUrl(url) {
    const clean = String(url || '').toLowerCase();
    return (
      clean.includes('greenmotors') ||
      clean.includes('4khdhub') ||
      clean.includes('azonahub') ||
      clean.includes('linkrit.com') ||
      clean.includes('explorclk.com') ||
      clean.includes('kmphotos.cv') ||
      clean.includes('magiclinks.my') ||
      clean.includes('winexch.com') ||
      clean.includes('inventoryidea') ||
      clean.includes('bonuscaf') ||
      clean.includes('gussiessmutchy') ||
      clean.includes('tagivi') ||
      clean.includes('profitablecpmrate') ||
      clean.includes('highperformanceformat') ||
      clean.includes('topcreativeformat') ||
      clean.includes('monetag') ||
      clean.includes('adsterra') ||
      clean.includes('popads') ||
      clean.includes('popcash') ||
      clean.includes('acscdn') ||
      clean.includes('adplox.com') ||
      clean.includes('clickadu') ||
      clean.includes('hilltopads') ||
      clean.includes('propellerads') ||
      clean.includes('exoclick') ||
      clean.includes('realsrv')
    );
  }

  function isAllowedPopupHost(clean) {
    return (
      clean.startsWith('magnet:') ||
      clean.startsWith('blob:') ||
      (window.location.hostname && clean.includes(window.location.hostname.toLowerCase())) ||
      clean.includes('/api/dl') ||
      clean.includes('/api/d1') ||
      clean.includes('workers.dev') ||
      clean.includes('.vercel.app') ||
      clean.includes('.r2.dev') ||
      clean.includes('r2.cloudflarestorage.com') ||
      clean.includes('storage.googleapis.com') ||
      clean.includes('googleusercontent.com') ||
      clean.includes('alcyone.so') ||
      clean.includes('hubcdn') ||
      clean.includes('hubdrive') ||
      clean.includes('hubcloud') ||
      clean.includes('vcloud') ||
      clean.includes('fastdl') ||
      clean.includes('magiclinks.lol') ||
      clean.includes('kmcloud') ||
      clean.includes('gofile') ||
      clean.includes('drive.google') ||
      clean.includes('pixeldrain') ||
      clean.includes('buzzheavier') ||
      clean.includes('vikingfile') ||
      clean.includes('thepiratebay') ||
      clean.includes('mega.nz') ||
      clean.includes('mediafire') ||
      clean.includes('gdflix') ||
      clean.includes('streamtape') ||
      clean.includes('filepress') ||
      clean.includes('gdtot') ||
      clean.includes('katdrive') ||
      clean.includes('drivehub') ||
      clean.includes('strem.io') ||
      clean.includes('opensubtitles')
    );
  }

  function isPopupAllowed(url) {
    if (!url || typeof url !== 'string') return false;
    const trimmed = url.trim();
    const clean = trimmed.toLowerCase();
    if (!clean || clean === 'about:blank' || clean.startsWith('javascript:')) return false;

    if (isBlacklistedPopupUrl(clean)) {
      console.warn('[Phantom Ad-Shield] BLOCKED rogue redirect attempt:', url);
      return false;
    }

    const active = document.activeElement;
    if (active && (active.tagName === 'IFRAME' || active.closest('.player-box'))) {
      console.warn('[Phantom Ad-Shield] Defused popup attempt while player embed focused:', url);
      return false;
    }

    if (hasActiveBackupAdShield() && (Date.now() - lastBackupIframeInteractionAt < 5000)) {
      console.warn('[Phantom Ad-Shield] Defused delayed backup-server popup attempt:', url);
      return false;
    }

    return hasValidDownloadIntent() && isAllowedPopupHost(clean);
  }

  function guardedOpen(url, target, features) {
    if (isPopupAllowed(url)) {
      return nativeOpen.call(window, url, target, features);
    }
    console.warn('[Phantom Ad-Shield] Defused rogue redirect popup:', url);
    return createMockWindow(url);
  }

  window.open = guardedOpen;

  if (!window.__phantomAnchorClickGuarded && typeof HTMLAnchorElement !== 'undefined') {
    window.__phantomAnchorClickGuarded = true;
    const origAnchorClick = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function() {
      if (this.target === '_blank' && !this.hasAttribute('download')) {
        const href = this.getAttribute('href') || this.href || '';
        const lower = href.trim().toLowerCase();
        if (!lower.startsWith('blob:') && !lower.startsWith('magnet:') && !isPopupAllowed(href)) {
          console.warn('[Phantom Ad-Shield] Blocked synthetic popup anchor click:', href);
          return;
        }
      }
      return origAnchorClick.apply(this, arguments);
    };
  }

  window.PhantomAdShield = {
    __initialized: true,
    markSafeIntent,
    clearSafeIntent,
    isPopupAllowed,
    isBlacklistedPopupUrl,
    createMockWindow,
    open: guardedOpen
  };
})();

