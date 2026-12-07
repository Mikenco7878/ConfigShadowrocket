// M2: opt-in bridge to the owner's backend. Native field paths/response shape
// come from an explicit private profile. The local setup's compatibility profile
// is experimental until validated on the device.
(function () {
  var CONFIG_KEY = "MKC_PTB_BACKEND_CONFIG_V1";
  var SESSION_KEY = "MKC_PTB_ACTIVE_SESSION_V1";
  var TEMPLATE_ID = "mkc_ptb_noel_4";
  var finished = false, config, request, selected = false, watchdog, returnWatchdog, returnReject, backendStatus = null, backendCode = null;
  var backendPhase = "none", transportError = null, bodyKind = null, started = Date.now();
  var nativeAccept = "missing", nativeFilterType = "missing";

  function finish(value) {
    if (finished) return;
    finished = true;
    if (watchdog !== undefined && typeof clearTimeout === "function") clearTimeout(watchdog);
    if (returnWatchdog !== undefined && typeof clearTimeout === "function") clearTimeout(returnWatchdog);
    $done(value);
  }
  function record(state, received) {
    var value = { build: "20261207_m0_m1_28", state: state, recorded_at: new Date().toISOString(),
      native_accept: nativeAccept, native_filter_type: nativeFilterType,
      received: typeof received === "number" ? received : null,
      backend_http_status: backendStatus, backend_error_code: backendCode,
      phase: backendPhase, transport_error: transportError, response_body_kind: bodyKind,
      elapsed_ms: Math.max(0, Math.min(60000, Date.now() - started)) };
    // A private status page can read this fixed metadata without console access.
    if (selected && typeof $persistentStore !== "undefined") {
      try { $persistentStore.write(JSON.stringify(value), "MKC_PTB_LAST_BRIDGE_V1"); } catch (ignored) {}
    }
    return value;
  }
  function label(state, received) {
    var value = record(state, received);
    try { console.log("[MKC-PTB-BRIDGE] " + JSON.stringify(value)); } catch (ignored) {}
  }
  function errorClass(error) {
    var message = typeof error === "string" ? error : error && typeof error.message === "string" ? error.message : "";
    message = message.slice(0, 1024);
    if (/timeout|timed.?out|(?:^|\D)-1001\b/i.test(message)) return "timeout";
    if (/dns|resolve|host.?not.?found|(?:^|\D)-100[36]\b/i.test(message)) return "dns";
    if (/tls|ssl|certificate|(?:^|\D)-120[0-6]\b/i.test(message)) return "tls";
    if (/offline|not.?connected|(?:^|\D)-1009\b/i.test(message)) return "offline";
    return "network_error";
  }
  function responseText(data) {
    if (typeof data === "string") { bodyKind = "string"; if (data.length > 16384) return null; return data; }
    if (data === undefined || data === null) { bodyKind = "missing"; return null; }
    var bytes;
    if (typeof ArrayBuffer !== "undefined" && Object.prototype.toString.call(data) === "[object ArrayBuffer]") {
      bodyKind = "arraybuffer"; bytes = new Uint8Array(data);
    } else if (typeof ArrayBuffer !== "undefined" && ArrayBuffer.isView(data)) {
      bodyKind = "typed_array"; bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    } else { bodyKind = typeof data === "object" ? "object" : "other"; return null; }
    if (bytes.length > 16384) return null;
    // MKC control responses contain ASCII JSON and encoded URLs, never pixels.
    var text = "";
    for (var i = 0; i < bytes.length; i++) {
      if (bytes[i] > 127) return null;
      text += String.fromCharCode(bytes[i]);
    }
    return text;
  }
  function fail(state) {
    label(state);
    // Once a selected capture reached our backend, do not fall through to the
    // native generator and submit the same photo to another service.
    finish(selected ? { response: { status: 503, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
      body: "Photobooth is unavailable. Retry this photo." } } : {});
  }
  function pathValid(path) {
    return Array.isArray(path) && path.length > 0 && path.length <= 6 && path.every(function (key) {
      return typeof key === "string" && /^[A-Za-z_][A-Za-z0-9_]*$/.test(key) &&
        ["__proto__", "prototype", "constructor"].indexOf(key) === -1;
    });
  }
  function acceptClass(headers) {
    var names = Object.keys(headers), value;
    for (var i = 0; i < names.length; i++) if (names[i].toLowerCase() === "accept") value = headers[names[i]];
    if (value === undefined || value === "") return "missing";
    if (typeof value !== "string" || value.length > 1024) return "other";
    var quality = { event_stream: 0, json: 0, any: 0, other: 0 };
    value.toLowerCase().split(",").forEach(function (part) {
      var pieces = part.split(";"), media = pieces.shift().trim(), weight = 1, qualitySeen = false;
      pieces.forEach(function (parameter) {
        var parameterMatch = /^\s*q\s*=\s*(.*?)\s*$/.exec(parameter);
        if (!parameterMatch) return;
        if (qualitySeen || !/^(?:0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/.test(parameterMatch[1])) weight = 0;
        else weight = Number(parameterMatch[1]);
        qualitySeen = true;
      });
      var type = media === "text/event-stream" ? "event_stream" : media === "application/json" ? "json" : media === "*/*" ? "any" : "other";
      quality[type] = Math.max(quality[type], weight);
    });
    // Only an explicitly preferred stream changes framing. Ties/mixed wildcard
    // preferences retain JSON; the Firebase SDK itself sends text/event-stream.
    if (quality.event_stream > Math.max(quality.json, quality.any, quality.other)) return "event_stream";
    if (quality.json > 0) return "json";
    return quality.any > 0 ? "any" : "other";
  }
  function nativeResponse(text, envelope) {
    // Firebase iOS .stream() requires data: SSE framing, even for one final result.
    // Source: firebase-ios-sdk/FunctionsStreamTests.swift testStream_nonSSEBody_throwsDataLoss.
    var streaming = nativeAccept === "event_stream";
    // MP's public wire response also exposes image aliases/status at the root.
    // Apply only to MKC legacy JSON using a real URL; never copy entitlement flags.
    if (!streaming && config.backend_origin === "https://mkc-photobooth.onrender.com" && config.response_profile !== "minimal") {
      var object = envelope || JSON.parse(text);
      var output = object && object.result && object.result.data && object.result.data.output_url;
      if (typeof output === "string" && /^https:\/\//.test(output)) {
        ["outputUrl", "output_url", "imageUrl", "image_url", "url"].forEach(function (key) { object[key] = output; });
        object.status = 200;
        text = JSON.stringify(object);
      }
    }
    return { response: { status: 200, headers: {
      "Content-Type": streaming ? "text/event-stream; charset=utf-8" : "application/json; charset=utf-8",
      "Access-Control-Allow-Origin": "*",
      "Cache-Control": "no-store"
    }, body: streaming ? "data: " + JSON.stringify(envelope || JSON.parse(text)) + "\n\n" : text } };
  }
  function at(object, path) {
    for (var i = 0; i < path.length; i++) {
      if (!object || typeof object !== "object" || !Object.prototype.hasOwnProperty.call(object, path[i])) return undefined;
      object = object[path[i]];
    }
    return object;
  }
  function post(path, payload, callback) {
    backendStatus = null; backendCode = null;
    transportError = null; bodyKind = null;
    backendPhase = /\/photos$/.test(path) ? "capture" : "create_session";
    record("backend_request");
    try {
      $httpClient.post({ url: config.backend_origin + path, timeout: /\/photos$/.test(path) ? 35 : 10,
        headers: { "Authorization": "Bearer " + config.backend_token, "Content-Type": "application/json" },
        body: JSON.stringify(payload) }, function (error, response, data) {
        if (finished) return;
        try {
          var match = response && /^(?:HTTP\/\d(?:\.\d)?\s+)?([1-5][0-9]{2})(?:\s|$)/.exec(String(response.status || response.statusCode || ""));
          backendStatus = match ? Number(match[1]) : null;
          var text = responseText(data);
          if (error) { transportError = errorClass(error); return fail("backend_transport_error"); }
          if (!response) return fail("backend_response_missing");
          if (text === null) return fail("backend_body_unsupported");
          var body;
          try { body = JSON.parse(text); } catch (ignored) { return fail("backend_invalid_json"); }
          var code = body && body.error && body.error.code;
          var knownCodes = ["UNAUTHORIZED", "SESSIONS_NOT_CONFIGURED", "SESSION_NOT_FOUND", "SESSION_COMPLETE", "SESSION_BUSY", "SERVER_BUSY", "SESSION_MEMORY_LIMIT", "IMAGE_URL_NOT_ALLOWED", "IMAGE_DOWNLOAD_FAILED", "IMAGE_DOWNLOAD_TIMEOUT", "UNSUPPORTED_IMAGE_SOURCE", "IMAGE_TOO_LARGE", "INVALID_INPUT", "INTERNAL_ERROR"];
          backendCode = typeof code === "string" && knownCodes.indexOf(code) !== -1 ? code : null;
          callback(backendStatus, body);
        } catch (ignored) { fail("backend_error"); }
      });
    } catch (error) { transportError = errorClass(error); fail("backend_transport_error"); }
  }
  function remember(state) {
    var value = JSON.stringify(state);
    $persistentStore.write(value, SESSION_KEY);
    if ($persistentStore.read(SESSION_KEY) !== value) throw new Error("Session persistence failed");
  }

  function relayResult(session, receipt) {
    var profile = config.response_profile === "minimal" ? "minimal" : "legacy";
    var began = Date.now(), status = null, marker = false, code = null, kind = null, transport = null;
    function saveReturn(state) {
      var value = { build: "20261207_m0_m1_28", state: state, recorded_at: new Date().toISOString(),
        response_protocol: nativeAccept === "event_stream" ? "sse" : "json",
        transport: "http_client", profile: profile, received: receipt.received, http_status: status,
        backend_marker: marker, observer_seen: false, error_code: code,
        transport_error: transport, response_body_kind: kind,
        elapsed_ms: Math.max(0, Math.min(60000, Date.now() - began)) };
      try { $persistentStore.write(JSON.stringify(value), "MKC_PTB_LAST_RETURN_V1"); } catch (ignored) {}
      try { console.log("[MKC-PTB-RETURN] " + JSON.stringify(value)); } catch (ignored) {}
    }
    function reject(state) {
      if (finished) return;
      saveReturn(state);
      finish({ response: { status: 503, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
        body: "Photobooth result is unavailable. Retry this photo." } });
    }
    function exactKeys(object, keys) {
      return object && typeof object === "object" && !Array.isArray(object) &&
        Object.keys(object).length === keys.length && keys.every(function (key) {
          return Object.prototype.hasOwnProperty.call(object, key);
        });
    }
    function urlsMatch(object, keys) {
      return exactKeys(object, keys) && keys.every(function (key) { return object[key] === receipt.preview_url; });
    }
    var prefix = config.backend_origin + "/v1/photobooth/images/";
    var locator = { session_id: session.session_id, received: receipt.received,
      ticket: receipt.preview_url.slice(prefix.length, -4), profile: profile };
    returnReject = reject;
    saveReturn("fetching_result");
    // Capture has completed. Give this read-only POST its own deadline and use
    // the same SDK path that successfully delivered the capture to the backend.
    if (typeof setTimeout === "function") returnWatchdog = setTimeout(function () { reject("result_timeout"); }, 8000);
    try {
      $httpClient.post({ url: config.backend_origin + "/generateFilteredImage", timeout: 6,
        headers: { Authorization: "Bearer " + config.backend_token, "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(locator) }, function (error, response, data) {
        if (finished) return;
        try {
          var match = response && /^(?:HTTP\/\d(?:\.\d)?\s+)?([1-5][0-9]{2})(?:\s|$)/.exec(String(response.status || response.statusCode || ""));
          status = match ? Number(match[1]) : null;
          var headers = response && response.headers || {};
          function header(name) {
            var names = Object.keys(headers);
            for (var i = 0; i < names.length; i++) if (names[i].toLowerCase() === name) return headers[names[i]];
            return "";
          }
          marker = header("x-mkc-ptb-result") === "native-v1";
          var known = ["UNAUTHORIZED", "RESULT_NOT_FOUND", "SESSION_NOT_FOUND", "SESSIONS_NOT_CONFIGURED", "INVALID_INPUT", "INVALID_JSON", "REQUEST_TOO_LARGE", "METHOD_NOT_ALLOWED", "UNSUPPORTED_MEDIA_TYPE", "INTERNAL_ERROR"];
          if (marker && known.indexOf(header("x-mkc-ptb-error")) !== -1) code = header("x-mkc-ptb-error");
          if (error) { transport = errorClass(error); return reject("result_transport_error"); }
          if (status !== 200) return reject("result_error");
          var text = responseText(data);
          kind = bodyKind;
          if (!marker || header("x-mkc-ptb-received") !== String(receipt.received) ||
              header("x-mkc-ptb-profile") !== profile || !/^application\/json(?:\s*;|$)/i.test(header("content-type")) || text === null) return reject("result_invalid");
          var envelope = JSON.parse(text), result = envelope && envelope.result;
          var aliases = ["outputUrl", "output_url", "imageUrl", "image_url", "url"];
          var valid = exactKeys(envelope, ["result"]) && (profile === "minimal"
            ? exactKeys(result, ["data"]) && urlsMatch(result.data, ["output_url"])
            : exactKeys(result, aliases.concat(["status", "data"])) && result.status === 200 &&
              aliases.every(function (key) { return result[key] === receipt.preview_url; }) && urlsMatch(result.data, aliases));
          if (!valid) return reject("result_invalid");
          if (config.native_image_proxy !== false) {
            // Same-origin binary delivery, following mplocket's /ai-filters GET branch.
            // Only accepted MKC tickets are routable; original app credentials stay local.
            var routes;
            try {
              var rawRoutes = $persistentStore.read("MKC_PTB_IMAGE_ROUTES_V1");
              routes = typeof rawRoutes === "string" && rawRoutes.length <= 8192 ? JSON.parse(rawRoutes) : [];
            } catch (ignored) { routes = []; }
            if (!Array.isArray(routes)) routes = [];
            routes = routes.filter(function (route) {
              return route && /^[A-Za-z0-9_-]{43}$/.test(route.ticket || "") && route.ticket !== locator.ticket &&
                typeof route.expires_at === "number" && route.expires_at > Date.now();
            }).slice(-15);
            routes.push({ ticket: locator.ticket, received: receipt.received,
              expires_at: Math.min(Date.parse(session.expires_at), Date.now() + 900000) });
            var routeText = JSON.stringify(routes);
            $persistentStore.write(routeText, "MKC_PTB_IMAGE_ROUTES_V1");
            if ($persistentStore.read("MKC_PTB_IMAGE_ROUTES_V1") !== routeText) return reject("result_invalid");
            try { $persistentStore.write("null", "MKC_PTB_LAST_IMAGE_V1"); } catch (ignored) {}
            var imageUrl = "https://api.locketcamera.com/ai-filters/" + locator.ticket + ".png";
            text = JSON.stringify(envelope, function (key, value) { return value === receipt.preview_url ? imageUrl : value; });
            envelope = JSON.parse(text);
          }
          saveReturn("result_ready");
          // Return the verified envelope with owned image routing and clean headers.
          // No cross-host request rewrite or response hook is required.
          finish(nativeResponse(text, envelope));
        } catch (ignored) { reject("result_invalid"); }
      });
    } catch (error) { transport = errorClass(error); reject("result_transport_error"); }
  }

  function redirectResult(session, receipt) {
    var prefix = config.backend_origin + '/v1/photobooth/images/';
    var ticket = receipt.preview_url.slice(prefix.length, -4);
    var resultUrl = config.backend_origin + '/v1/photobooth/results/' + ticket + '.json';
    if (receipt.native_result_url !== resultUrl) return fail('backend_update_required');
    var routes;
    try {
      var raw = $persistentStore.read('MKC_PTB_IMAGE_ROUTES_V1');
      routes = typeof raw === 'string' && raw.length <= 8192 ? JSON.parse(raw) : [];
    } catch (ignored) { routes = []; }
    if (!Array.isArray(routes)) routes = [];
    routes = routes.filter(function (route) {
      return route && /^[A-Za-z0-9_-]{43}$/.test(route.ticket || '') && route.ticket !== ticket &&
        typeof route.expires_at === 'number' && route.expires_at > Date.now();
    }).slice(-15);
    routes.push({ ticket: ticket, received: receipt.received,
      expires_at: Math.min(Date.parse(session.expires_at), Date.now() + 900000) });
    var routeText = JSON.stringify(routes);
    try {
      $persistentStore.write(routeText, 'MKC_PTB_IMAGE_ROUTES_V1');
      if ($persistentStore.read('MKC_PTB_IMAGE_ROUTES_V1') !== routeText) return fail('native_return_storage_failed');
    } catch (ignored) { return fail('native_return_storage_failed'); }
    var profile = config.response_profile === 'minimal' ? 'minimal' : 'legacy';
    var protocol = nativeAccept === 'event_stream' ? 'sse' : 'json';
    var value = { build: '20261207_m0_m1_28', state: 'awaiting_native_redirect', profile: profile,
      transport: 'http_redirect', response_protocol: protocol, received: receipt.received,
      recorded_at: new Date().toISOString(), http_status: 307, backend_marker: false, observer_seen: false };
    try {
      $persistentStore.write('null', 'MKC_PTB_LAST_IMAGE_V1');
      $persistentStore.write(JSON.stringify(value), 'MKC_PTB_LAST_RETURN_V1');
      console.log('[MKC-PTB-RETURN] ' + JSON.stringify(value));
    } catch (ignored) {}
    // Let the native HTTP client follow a real redirect, as in the working
    // reference. The destination hook removes all original headers/body.
    finish({ response: { status: 307, headers: {
      Location: resultUrl + '?profile=' + profile + '&protocol=' + protocol,
      'Cache-Control': 'no-store', 'Content-Length': '0'
    }, body: '' } });
  }

  try {
    request = typeof $request === "object" && $request ? $request : {};
    if (request.method !== "POST" ||
        !/^https:\/\/(?:api\.locketcamera\.com|us-central1-locket-4252a\.cloudfunctions\.net)\/(?:generateFilteredImage|applyFilter)(?:\?[^#]*)?$/.test(request.url || "")) return finish({});
    var headers = request.headers || {};
    var isLocket = Object.keys(headers).some(function (key) {
      return key.toLowerCase() === "user-agent" && typeof headers[key] === "string" && headers[key].indexOf("Locket") !== -1;
    });
    var isJson = Object.keys(headers).some(function (key) {
      return key.toLowerCase() === "content-type" && /^application\/json(?:\s*;|$)/i.test(headers[key]);
    });
    if (!isLocket || !isJson || typeof request.body !== "string" || request.body.length > 8 * 1024 * 1024) return finish({});
    var nativeBody = JSON.parse(request.body);
    nativeAccept = acceptClass(headers);
    if (nativeBody && nativeBody.data && Object.prototype.hasOwnProperty.call(nativeBody.data, "filter_type")) {
      nativeFilterType = ["normal", "cutout"].indexOf(nativeBody.data.filter_type) !== -1 ? nativeBody.data.filter_type : "other";
    }
    // Field name is observed in the user's request. An unconfigured MKC shot
    // should report setup failure instead of falling through to native generation.
    selected = !!(nativeBody && nativeBody.data && nativeBody.data.filter_id === TEMPLATE_ID);
    if (typeof $persistentStore === "undefined" || typeof $httpClient === "undefined") return fail("configuration_missing");
    var rawConfig = typeof $argument === "string" && $argument.charAt(0) === "%"
      ? decodeURIComponent($argument) : $persistentStore.read(CONFIG_KEY);
    if (typeof rawConfig !== "string" || rawConfig.length > 16384) return fail("configuration_missing");
    config = JSON.parse(rawConfig);
    var httpsOrigin = /^https:\/\/[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?(?::[0-9]{1,5})?$/;
    var localOrigin = /^http:\/\/(?:localhost|127\.0\.0\.1|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(?:1[6-9]|2\d|3[01])\.\d+\.\d+)(?::[0-9]{1,5})?$/;
    if (!config || config.enabled !== true || typeof config.backend_origin !== "string" ||
        !(httpsOrigin.test(config.backend_origin) || localOrigin.test(config.backend_origin)) ||
        !/^[A-Za-z0-9_+/=-]{32,128}$/.test(config.backend_token || "") ||
        !pathValid(config.filter_path) || !pathValid(config.image_path) ||
        (config.capture_id_path !== undefined && !pathValid(config.capture_id_path)) ||
        !config.response_template || typeof config.response_template !== "object" || Array.isArray(config.response_template) ||
        JSON.stringify(config.response_template).indexOf('"$MKC_PREVIEW_URL"') === -1) return fail("configuration_missing");
    if (at(nativeBody, config.filter_path) !== TEMPLATE_ID) return selected ? fail("profile_filter_path_mismatch") : finish({});
    selected = true;
    try { $persistentStore.write("null", "MKC_PTB_LAST_RETURN_V1"); } catch (ignored) {}
    if (typeof setTimeout === "function") watchdog = setTimeout(function () {
      if (returnReject) returnReject("result_timeout");
      else fail("backend_timeout");
    }, 55000);
    var image = at(nativeBody, config.image_path);
    if (typeof image !== "string") return fail("unsupported_image_transport");
    var payload;
    if (/^https:\/\//.test(image)) {
      if (config.allow_image_url !== true || image.length > 8192 || /[\u0000-\u0020\u007f\\#]/.test(image)) return fail("unsupported_image_transport");
      // Only the source locator is forwarded; the backend enforces source origins,
      // public DNS, TLS, redirect, byte and timeout limits before downloading it.
      payload = { image_url: image };
    } else {
      if (image.length > 7 * 1024 * 1024 || !/^(?:data:image\/(?:png|jpeg|webp);base64,)?[A-Za-z0-9+/]+={0,2}$/.test(image)) return fail("unsupported_image_transport");
      payload = { image: image };
    }
    if (config.diagnostic_source_check === true) {
      // Explicit control: echo the app's own photo; do not consume a PTB slot.
      if (!payload.image_url || config.backend_origin !== "https://mkc-photobooth.onrender.com") return fail("unsupported_image_transport");
      var sourceText = JSON.stringify(config.response_template, function (key, value) {
        return value === "$MKC_PREVIEW_URL" ? payload.image_url : value;
      });
      if (sourceText.indexOf("$MKC_") !== -1) return fail("configuration_or_input_error");
      label("source_check");
      try { $persistentStore.write(JSON.stringify({ state: "source_check_ready", profile: config.response_profile === "minimal" ? "minimal" : "legacy",
        recorded_at: new Date().toISOString(), transport: "local_response", response_protocol: nativeAccept === "event_stream" ? "sse" : "json",
        backend_marker: false, observer_seen: false, received: null, http_status: null }), "MKC_PTB_LAST_RETURN_V1"); } catch (ignored) {}
      return finish(nativeResponse(sourceText));
    }
    if (config.capture_id_path) {
      var captureId = at(nativeBody, config.capture_id_path);
      if (typeof captureId !== "string" || !/^[A-Za-z0-9_-]{8,128}$/.test(captureId)) return fail("unsupported_capture_id");
      payload.capture_id = captureId;
    }
    var state;
    try { state = JSON.parse($persistentStore.read(SESSION_KEY) || "null"); } catch (ignored) {}
    var recovered = false;
    function createSession() {
      post("/v1/photobooth/sessions", { template_id: TEMPLATE_ID }, function (status, body) {
        if (status !== 201 || !body || !/^[0-9a-f-]{36}$/.test(body.session_id || "") ||
            body.template_id !== TEMPLATE_ID || !isFinite(Date.parse(body.expires_at))) return fail("backend_error");
        state = { origin: config.backend_origin, template_id: TEMPLATE_ID, session_id: body.session_id, expires_at: body.expires_at };
        remember(state);
        capture();
      });
    }
    function capture() {
      post("/v1/photobooth/sessions/" + state.session_id + "/photos", payload, function (status, body) {
        if (!recovered && ((status === 409 && body && body.error && body.error.code === "SESSION_COMPLETE") ||
            (status === 404 && body && body.error && body.error.code === "SESSION_NOT_FOUND"))) {
          recovered = true;
          return createSession();
        }
        var prefix = config.backend_origin + "/v1/photobooth/images/";
        if (status !== 200 || !body || body.session_id !== state.session_id || body.template_id !== TEMPLATE_ID ||
            !Number.isInteger(body.received) || body.received < 1 || body.received > 4 || body.total !== 4 ||
            body.status !== (body.received === 4 ? "complete" : "collecting") ||
            typeof body.preview_url !== "string" || body.preview_url.indexOf(prefix) !== 0 ||
            !/^[A-Za-z0-9_-]{43}\.png$/.test(body.preview_url.slice(prefix.length))) return fail("backend_error");
        label("captured", body.received);
        // Default to native HTTP delivery; retain the explicit SDK fallback for rollback.
        if (config.backend_origin === "https://mkc-photobooth.onrender.com" && config.response_transport !== "synthetic") {
          return config.response_transport === 'http_client' ? relayResult(state, body) : redirectResult(state, body);
        }
        var nativeText = JSON.stringify(config.response_template, function (key, value) {
          if (value === "$MKC_PREVIEW_URL") return body.preview_url;
          if (value === "$MKC_RECEIVED") return body.received;
          if (value === "$MKC_TOTAL") return body.total;
          return value;
        });
        finish(nativeResponse(nativeText));
      });
    }
    if (!state || state.origin !== config.backend_origin || state.template_id !== TEMPLATE_ID ||
        !/^[0-9a-f-]{36}$/.test(state.session_id || "") || !(Date.parse(state.expires_at) > Date.now())) createSession();
    else capture();
  } catch (ignored) { fail("configuration_or_input_error"); }
})();
