let failed = false, reported = false, accountRequested = false;
function reportLoad(stage, detail) {
  if (reported || document.querySelector('#game').dataset.mode === 'editor') return;
  reported = true;
  // Query strings can carry browser session IDs; the server rejects control characters.
  const body = JSON.stringify({stage, detail: `${detail} [${navigator.userAgent}]`.replace(/\?\S*/g, '').replace(/[\x00-\x1f\x7f-\x9f]/g, ' ').slice(0, 300)});
  void Promise.resolve().then(() => OpenRotMGBackend.fetch('/api/client-load', {method: 'POST', headers: {'content-type': 'application/json'}, body, keepalive: true, redirect: 'error'})).then(response => {
    if (!response.ok) console.error('Client load report rejected', response.status);
  }).catch(error => console.error('Client load report failed', error));
}
// Ruffle's own failure screen blames the site; a dropped connection only needs a retry.
function showFailure(detail, error) {
  if (failed) return;
  failed = true;
  console.error(detail, error);
  document.querySelector('#game').dataset.failed = 'true';
  document.querySelector('#startup').hidden = false;
  document.querySelector('#startup span').textContent = 'The game could not finish loading. Check your connection and try again.';
  document.querySelector('#startup progress').hidden = true;
  const retry = document.querySelector('#startup button');
  retry.hidden = false;
  retry.addEventListener('click', () => location.reload());
  reportLoad('failed', detail);
  const notice = document.querySelector('#load-error');
  notice.textContent = detail;
  notice.hidden = false;
}

// Ruffle reports no download progress, so count its runtime and movie bytes as its own fetches stream them.
function showDownloads(movie, movieName, runtimeSizes, assetHashes, characterList) {
  const bar = document.querySelector('#startup progress');
  const label = document.querySelector('#startup span');
  const vendor = new URL('/vendor/', document.baseURI);
  const send = window.fetch;
  // The movie retries by itself. A terminal error screen would hide a successful retry.
  const warning = 'Could not load your characters. Check your connection and reload the page if this continues.';
  let accountFailure;
  function warnAccount(reason) {
    if (accountFailure) return;
    accountFailure = reason;
    setTimeout(() => {
      if (!characterList || failed) return;
      const notice = document.querySelector('#load-error');
      notice.textContent = warning;
      notice.hidden = false;
      reportLoad('failed', `Character list request failed: ${accountFailure}`);
    }, 10000);
  }
  window.fetch = async (input, init) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url, document.baseURI);
    if (characterList && url.origin === characterList.origin && url.pathname === characterList.pathname) {
      accountRequested = true;
      const response = await send(input, init).catch(error => {
        warnAccount('network error');
        throw error;
      });
      if (response.ok) {
        characterList = null;
        const notice = document.querySelector('#load-error');
        if (notice?.textContent === warning) notice.hidden = true;
      } else warnAccount(`HTTP ${response.status}`);
      return response;
    }
    const runtime = url.origin === vendor.origin && url.pathname.startsWith(vendor.pathname) && url.pathname.endsWith('.wasm');
    if (!runtime && url.href !== movie.href) return send(input, init);
    const interrupted = error => {
      showFailure(`Download of ${url.pathname} failed: ${error.message}`, error);
      throw error;
    };
    const name = runtime ? 'game engine' : movieName;
    const version = assetHashes[url.pathname];
    const versioned = new URL(url);
    let cache;
    if (version) {
      versioned.searchParams.set('v', version);
      cache = await caches.open('openrotmg-game-assets-v1');
      const cached = await cache.match(versioned.href);
      if (cached) {
        label.textContent = `Loading cached ${name}`;
        bar.value = 1;
        Object.defineProperty(cached, 'url', {value: url.href});
        return cached;
      }
    }
    const options = version ? {...init, integrity: 'sha256-' + btoa(String.fromCharCode(...version.match(/../g).map(byte => parseInt(byte, 16))))} : init;
    const response = await send(version ? versioned.href : input, options).catch(interrupted);
    if (!response.ok) interrupted(new Error(`HTTP ${response.status}`));
    // Pages gzips the runtime, so its streamed size comes from the build rather than Content-Length.
    const total = runtime ? runtimeSizes[url.pathname.slice(vendor.pathname.length)] : !response.headers.get('content-encoding') && Number(response.headers.get('content-length'));
    if (!total) throw new Error(`Unknown download size for ${url.pathname}`);
    // Cache API ignores Pages' ten-minute HTTP expiry; only a published content hash selects reusable bytes.
    // https://developer.mozilla.org/en-US/docs/Web/API/Cache
    const stored = cache ? cache.put(versioned.href, response.clone()).then(async () => {
      for (const key of await cache.keys()) {
        const path = new URL(key.url).pathname;
        if (!Object.hasOwn(assetHashes, path) || (path === url.pathname && key.url !== versioned.href)) await cache.delete(key);
      }
      return null;
    }).catch(error => error) : Promise.resolve(null);
    const reader = response.body.getReader();
    let loaded = 0;
    const counted = new Response(new ReadableStream({async pull(output) {
      const {done, value} = await reader.read().catch(interrupted);
      if (done) {
        const error = await stored;
        if (error) interrupted(new Error(`Asset cache write failed: ${error.message}`));
        return output.close();
      }
      loaded += value.length;
      bar.value = loaded / total;
      label.textContent = `Downloading ${name}: ${(loaded / 1e6).toFixed(1)} of ${(total / 1e6).toFixed(1)} MB`;
      output.enqueue(value);
    }}), response);
    Object.defineProperty(counted, 'url', {value: response.url});
    return counted;
  };
}

(async () => {
  if (!window.RufflePlayer) throw new Error('Pinned Ruffle runtime did not load.');
  const player = window.RufflePlayer.newest().createPlayer();
  document.querySelector('#game').append(player);
  // Ruffle lets the page scroll whenever the movie skips a wheel event (e.g. just after a zone change), so the game area never scrolls the page.
  player.addEventListener('wheel', event => event.preventDefault(), {passive: false});
  const socketEndpoint = OpenRotMGBackend.url('/game');
  socketEndpoint.protocol = socketEndpoint.protocol === 'https:' ? 'wss:' : 'ws:';
  window.OpenRotMGDiagnostics.start(socketEndpoint, player);
  // Pages may still have the pre-controls movie cached under its old URL.
  const movies = {game: '/client.swf?mobile-camera=4', easy: '/easy.swf', editor: '/draw/native-texture-editor.swf'};
  const mode = document.querySelector('#game').dataset.mode;
  if (!Object.hasOwn(movies, mode)) throw new Error(`Unknown client mode: ${mode}`);
  // Background tabs throttle timers and loading, so only an always-visible page proves a stall.
  let hidden = document.hidden, loaded = false;
  addEventListener('visibilitychange', () => { hidden ||= document.hidden; });
  setTimeout(() => { if (!loaded && !hidden) reportLoad('stuck', `Not loaded after 120 s: ${document.querySelector('#startup span').textContent}`); }, 120000);
  player.addEventListener('loadeddata', () => {
    if (failed) return;
    loaded = true;
    document.querySelector('#game').dataset.loaded = 'true';
    document.querySelector('#startup').hidden = true;
    setTimeout(() => { if (!accountRequested && !hidden) reportLoad('no_account_request', 'No /legacy-api/char/list request 60 s after movie loaded'); }, 60000);
  }, {once: true});
  // Browsers report a second mouse button as pointermove, but Ruffle needs down/up to cast while firing.
  if (mode === 'easy') player.addEventListener('pointermove', event => {
    if (!event.isTrusted || event.pointerType !== 'mouse' || (event.button !== 0 && event.button !== 2)) return;
    const canvas = event.composedPath()[0];
    if (!(canvas instanceof HTMLCanvasElement)) return;
    const pressed = event.buttons & (event.button === 2 ? 2 : 1);
    canvas.dispatchEvent(new PointerEvent(pressed ? 'pointerdown' : 'pointerup', event));
  });
  const playable = mode !== 'editor';
  if (playable) OpenRotMGMobile.start(player);
  if (playable) void OpenRotMGBackend.fetch('/health', {cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(8000)}).then(response => {
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
  }).catch(error => {
    const notice = document.querySelector('#load-error');
    notice.textContent = 'Game server unavailable. The website and client can still load. Try reconnecting shortly.';
    notice.hidden = false;
    console.error('Game server health check failed', error);
  });
  async function browserRequest(payload) {
    const response = await OpenRotMGBackend.fetch('/api/account/browser', {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(payload), credentials: 'include', mode: 'cors', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(15000)});
    const result = await response.json();
    if (!response.ok) throw new Error(typeof result.error === 'string' ? result.error : 'Invalid browser authentication error');
    if (result.state === 'waiting') return;
    if (result.tab !== payload.tab) throw new Error('Invalid browser authentication response');
    return result.tab;
  }
  const browser = playable ? Array.from(crypto.getRandomValues(new Uint8Array(32)), value => value.toString(16).padStart(2, '0')).join('') : null;
  const characterList = playable ? OpenRotMGBackend.url('/legacy-api/char/list') : null;
  const browserRules = browser ? [[/^https?:\/\/127\.0\.0\.1:8080\/char\/list$/, characterList.href + `?browser=${browser}`]] : [];
  const movie = new URL(movies[mode], document.baseURI);
  const assets = document.querySelector('#game').dataset.assetHashes;
  showDownloads(movie, playable ? 'game client' : 'pixel editor', JSON.parse(document.querySelector('#game').dataset.runtimeSizes), assets === undefined ? {} : JSON.parse(assets), characterList);
  await player.ruffle().load({
    url: movie.href,
    autoplay: 'on',
    splashScreen: false,
    unmuteOverlay: 'hidden',
    preferredRenderer: 'wgpu-webgl',
    openUrlMode: 'confirm',
    // A held touch, such as dragging an item, must not open Ruffle's menu.
    contextMenu: 'rightClickOnly',
    allowScriptAccess: false,
    logLevel: 'warn',
    credentialAllowList: [socketEndpoint.origin.replace(/^ws/, 'http')],
    socketProxy: [{ host: '127.0.0.1', port: 2050, proxyUrl: socketEndpoint.href }],
    urlRewriteRules: [
      ...browserRules,
      [/^https?:\/\/127\.0\.0\.1:8080\/(?=(?:char|account|fame|guild|picture)\/)/, OpenRotMGBackend.url('/legacy-api/').href],
      [/^https?:\/\/realmofthemadgod\.appspot\.com\/sfx\//, new URL('/sfx/', document.baseURI).href]
    ]
  });
  if (browser) {
    const timer = setInterval(() => void browserRequest({tab: browser}).catch(error => {
      clearInterval(timer);
      const notice = document.querySelector('#load-error');
      notice.textContent = 'Game connection failed: ' + error.message + '. The website and client are still available.';
      notice.hidden = false;
      console.error('Game browser authentication lost', error);
    }), 20000);
    addEventListener('pagehide', () => {
      clearInterval(timer);
      void OpenRotMGBackend.fetch('/api/account/browser/close', {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({tab: browser}), credentials: 'include', mode: 'cors', keepalive: true}).catch(error => console.error('Browser sign-out could not be confirmed', error));
    }, {once: true});
  }
})().catch(error => {
  showFailure('Client failed to load: ' + error.message, error);
});
