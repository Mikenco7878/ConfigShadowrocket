// Sanitize only the known accepted result destination after a native 307.
// No network, image processing, original body/header reads, or payload logging.
(function () {
  var scoped = false;
  try {
    var request = typeof $request === 'object' && $request ? $request : {};
    var match = /^https:\/\/mkc-photobooth\.onrender\.com(?::443)?\/v1\/photobooth\/results\/([A-Za-z0-9_-]{43})\.json\?profile=(legacy|minimal)&protocol=(json|sse)$/.exec(request.url || '');
    if (!match) { $done({}); return; }
    scoped = true;
    if (typeof $persistentStore === 'undefined') throw new Error('Unavailable');
    var raw = $persistentStore.read('MKC_PTB_BACKEND_CONFIG_V1');
    var config = typeof raw === 'string' && raw.length <= 16384 ? JSON.parse(raw) : null;
    if (!config || config.enabled !== true || config.backend_origin !== 'https://mkc-photobooth.onrender.com') throw new Error('Unavailable');
    raw = $persistentStore.read('MKC_PTB_IMAGE_ROUTES_V1');
    var routes = typeof raw === 'string' && raw.length <= 8192 ? JSON.parse(raw) : null;
    if (!Array.isArray(routes) || routes.length > 16 || !routes.some(function (route) {
      return route && route.ticket === match[1] && Number.isInteger(route.received) && route.received >= 1 && route.received <= 4 &&
        typeof route.expires_at === 'number' && route.expires_at > Date.now() && route.expires_at <= Date.now() + 900000;
    })) throw new Error('Unavailable');
    if (request.method !== 'POST' && request.method !== 'GET') throw new Error('Unavailable');
    // Replace the entire header dictionary. No native bearer, cookie, prompt,
    // image URL or account field is forwarded to this read-only endpoint.
    $done({ headers: { Host: 'mkc-photobooth.onrender.com',
      Accept: match[3] === 'sse' ? 'text/event-stream' : 'application/json',
      'Content-Type': 'application/json', 'Content-Length': request.method === 'POST' ? '2' : '0' },
      body: request.method === 'POST' ? '{}' : '' });
    return;
  } catch (ignored) {
    if (scoped) {
      try {
        $persistentStore.write(JSON.stringify({ build: '20261207_m0_m1_28', state: 'redirect_guard_error',
          transport: 'http_redirect', recorded_at: new Date().toISOString(), http_status: 503,
          backend_marker: false, observer_seen: false }), 'MKC_PTB_LAST_RETURN_V1');
      } catch (ignoredWrite) {}
      $done({ response: { status: 503, headers: { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' },
        body: 'Accepted result route is unavailable. Retry this photo.' } });
      return;
    }
  }
  $done({});
})();
