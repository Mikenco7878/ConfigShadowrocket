// Convert only a marked, authenticated owner-session GET into the configured
// native image envelope. A 502 may use an authenticated owner-only receipt read.
// No pixels, credentials, URLs or raw error messages are logged.
(function () {
  var ORIGIN = "https://mkc-photobooth.onrender.com";
  var KEY = "MKC_PTB_PENDING_RETURN_V1";
  var output = {}, selected = false, status = null, received = null;
  var originClass = "unknown", methodClass = "unknown", hostClass = "missing", contentClass = "missing", errorCode = null;
  var readbackStatus = null, finished = false, timer;
  function finish() {
    if (finished) return;
    finished = true;
    if (timer !== undefined && typeof clearTimeout === "function") clearTimeout(timer);
    $done(output);
  }
  function httpStatus(response) {
    var code = /^(?:HTTP\/\d(?:\.\d)?\s+)?([1-5][0-9]{2})(?:\s|$)/.exec(String(response && (response.status || response.statusCode) || ""));
    return code ? Number(code[1]) : null;
  }
  function record(state) {
    var value = { build: "20261207_m0_m1_20", state: state, recorded_at: new Date().toISOString(),
      http_status: status, received: received, request_origin_class: originClass, request_method: methodClass,
      request_host_class: hostClass, upstream_content_type: contentClass, upstream_error_code: errorCode,
      readback_http_status: readbackStatus };
    try { $persistentStore.write(JSON.stringify(value), "MKC_PTB_LAST_RETURN_V1"); } catch (ignored) {}
    try { console.log("[MKC-PTB-RETURN] " + JSON.stringify(value)); } catch (ignored) {}
  }
  function fail(state) {
    record(state);
    output = { status: 503, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
      body: JSON.stringify({ error: { status: "UNAVAILABLE", message: "Photobooth result is unavailable. Retry this photo." } }) };
  }
  function applyReceipt(body, pending) {
    if (!(pending.expires_at > Date.now())) return fail("pending_invalid");
    if (typeof body !== "string" || body.length > 16384) return fail("receipt_invalid");
    var receipt = JSON.parse(body);
    var native = JSON.parse(pending.body);
    var prefix = ORIGIN + "/v1/photobooth/images/";
    if (!receipt || receipt.session_id !== pending.session_id || receipt.template_id !== "mkc_ptb_noel_4" ||
        !Number.isInteger(receipt.received) || receipt.received < pending.received || receipt.received > 4 || receipt.total !== 4 ||
        receipt.status !== (receipt.received === 4 ? "complete" : "collecting") ||
        typeof receipt.preview_url !== "string" || receipt.preview_url.indexOf(prefix) !== 0 ||
        !/^[A-Za-z0-9_-]{43}\.png$/.test(receipt.preview_url.slice(prefix.length)) ||
        !native || typeof native !== "object" || Array.isArray(native)) return fail("receipt_invalid");
    received = pending.received;
    // No inherited Content-Length/Encoding from the carrier response is retained.
    output = { status: 200, headers: { "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" }, body: pending.body };
    record("applied");
    try { $persistentStore.write("null", KEY); } catch (ignored) {}
  }
  function readback(pending) {
    if (typeof $httpClient === "undefined" || typeof $httpClient.get !== "function") return false;
    var config;
    try {
      var rawConfig = $persistentStore.read("MKC_PTB_BACKEND_CONFIG_V1");
      config = typeof rawConfig === "string" && rawConfig.length <= 16384 ? JSON.parse(rawConfig) : null;
    } catch (ignored) { return false; }
    if (!config || config.enabled !== true || config.backend_origin !== ORIGIN ||
        typeof config.backend_token !== "string" || !/^[A-Za-z0-9_+/=-]{32,128}$/.test(config.backend_token)) return false;
    record("readback_request");
    if (typeof setTimeout === "function") timer = setTimeout(function () { if (finished) return; fail("readback_error"); finish(); }, 8000);
    try {
      $httpClient.get({ url: ORIGIN + "/v1/photobooth/sessions/" + pending.session_id, timeout: 6,
        headers: { Authorization: "Bearer " + config.backend_token, Accept: "application/json" } }, function (error, response, body) {
        if (finished) return;
        try {
          readbackStatus = httpStatus(response);
          if (error || readbackStatus !== 200) fail("readback_error");
          else applyReceipt(body, pending);
        } catch (ignored) { fail("return_error"); }
        finish();
      });
    } catch (ignored) { fail("readback_error"); finish(); }
    return true;
  }
  try {
    var request = typeof $request === "object" && $request ? $request : {};
    var match = /^https:\/\/mkc-photobooth\.onrender\.com\/v1\/photobooth\/sessions\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/.exec(request.url || "");
    var originalUrl = /^https:\/\/(?:api\.locketcamera\.com|us-central1-locket-4252a\.cloudfunctions\.net)\/(?:generateFilteredImage|applyFilter)(?:\?[^#]*)?$/.test(request.url || "");
    originClass = match ? "owner" : originalUrl ? "native" : "other";
    methodClass = ["GET", "POST"].indexOf(request.method) !== -1 ? request.method : "other";
    var marker = "";
    Object.keys(request.headers || {}).forEach(function (key) {
      if (key.toLowerCase() === "x-mkc-ptb-return") marker = request.headers[key];
      if (key.toLowerCase() === "host") {
        var host = request.headers[key];
        hostClass = typeof host === "string" && /^mkc-photobooth\.onrender\.com(?::443)?$/i.test(host) ? "owner" :
          typeof host === "string" && /^(?:api\.locketcamera\.com|us-central1-locket-4252a\.cloudfunctions\.net)(?::443)?$/i.test(host) ? "native" : "other";
      }
    });
    // Runtimes may expose either the rewritten or original request URL here.
    if ((match || originalUrl) && typeof marker === "string" && /^[a-z0-9]{8,96}$/.test(marker)) {
      selected = true;
      var response = typeof $response === "object" && $response ? $response : {};
      status = httpStatus(response);
      Object.keys(response.headers || {}).forEach(function (key) {
        if (key.toLowerCase() !== "content-type") return;
        var type = response.headers[key];
        contentClass = typeof type === "string" && /^application\/json(?:\s*;|$)/i.test(type) ? "json" :
          typeof type === "string" && /^text\/html(?:\s*;|$)/i.test(type) ? "html" :
          typeof type === "string" && /^text\/plain(?:\s*;|$)/i.test(type) ? "plain" : "other";
      });
      if (status !== 200 && typeof response.body === "string" && response.body.length <= 16384) {
        try {
          var failure = JSON.parse(response.body);
          var candidate = failure && failure.error && failure.error.code;
          if (["UNAUTHORIZED", "SESSION_NOT_FOUND", "SESSIONS_NOT_CONFIGURED", "NOT_FOUND", "METHOD_NOT_ALLOWED", "INTERNAL_ERROR"].indexOf(candidate) !== -1) errorCode = candidate;
        } catch (ignored) {}
      }
      var raw = $persistentStore.read(KEY);
      var pending = typeof raw === "string" && raw.length <= 20000 ? JSON.parse(raw) : null;
      if (!pending || pending.origin !== ORIGIN || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(pending.session_id || "") ||
          (match && pending.session_id !== match[1]) || pending.nonce !== marker ||
          !Number.isInteger(pending.expires_at) || !(pending.expires_at > Date.now()) || pending.expires_at > Date.now() + 65000 ||
          !Number.isInteger(pending.received) || pending.received < 1 || pending.received > 4 ||
          typeof pending.body !== "string" || pending.body.length > 16384) fail("pending_invalid");
      else if (status === 405 && request.method !== "GET") fail("method_not_rewritten");
      else if (status === 502 && readback(pending)) return;
      else if (status !== 200) fail("upstream_error");
      else applyReceipt(response.body, pending);
    }
  } catch (ignored) { if (selected) fail("return_error"); }
  finish();
})();
