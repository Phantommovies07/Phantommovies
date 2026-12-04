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
      const cached = sessionStorage.getItem('phantom_content_cache');
      const cacheTime = sessionStorage.getItem('phantom_content_time');
      if (cached && cacheTime && (Date.now() - Number(cacheTime) < 10 * 60 * 1000)) {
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
      sessionStorage.setItem('phantom_content_cache', JSON.stringify(data));
      sessionStorage.setItem('phantom_content_time', String(Date.now()));
    } catch (_) {}
    return data;
  }

  async function loadGlobalAds() {
    try {
      const data = await getContentData();
      if (!data) return;
      const ads = data.settings && data.settings.ads;
      if (!ads || ads.enabled === false) return;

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
  let userNavigationIntent = false;

  // Track legitimate user navigation clicks on our site
  window.addEventListener('click', function(e) {
    const link = e.target.closest('a, button, input');
    if (link) {
      userNavigationIntent = true;
      setTimeout(() => { userNavigationIntent = false; }, 4000);
    }
  }, true);

  // Guard window.open against unprompted pop-under ads
  const _origOpen = window.open;
  window.open = function(url, target, features) {
    if (!url || typeof url !== 'string') return null;
    const clean = url.toLowerCase();
    // Allow internal site links, magnet protocol, and valid cloud file hosts
    // Strictly block any blacklisted rogue domains from ever opening popups
    if (
      clean.includes('greenmotors') ||
      clean.includes('4khdhub') ||
      clean.includes('azonahub') ||
      clean.includes('linkrit.com') ||
      clean.includes('explorclk.com') ||
      clean.includes('kmphotos.cv') ||
      clean.includes('magiclinks.my') ||
      clean.includes('winexch.com')
    ) {
      console.warn('[Phantom Ad-Shield] BLOCKED rogue redirect attempt:', url);
      return {
        closed: false,
        focus: function() {},
        blur: function() {},
        close: function() {},
        location: { href: url || '' },
        document: {}
      };
    }

    if (
      userNavigationIntent && (
        clean.startsWith('magnet:') ||
        clean.includes(window.location.hostname) ||
        clean.includes('/api/dl') ||
        clean.includes('/api/d1') ||
        clean.includes('workers.dev') ||
        clean.includes('.vercel.app') ||
        clean.includes('.onrender.com') ||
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
        clean.includes('nexdrive') ||
        clean.includes('vegadrive') ||
        clean.includes('magiclinks.lol') ||
        clean.includes('kmcloud') ||
        clean.includes('gofile') ||
        clean.includes('drive.google') ||
        clean.includes('pixeldrain') ||
        clean.includes('buzzheavier') ||
        clean.includes('vikingfile') ||
        clean.includes('thepiratebay')
      )
    ) {
      return _origOpen.call(window, url, target, features);
    }
    console.warn('[Phantom Ad-Shield] Defused rogue redirect popup:', url);
    return {
      closed: false,
      focus: function() {},
      blur: function() {},
      close: function() {},
      location: { href: url || '' },
      document: {}
    };
  };
})();

