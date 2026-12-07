// Observe headers only. This script never constructs or modifies a response.
(function () {
  try {
    var request = typeof $request === "object" && $request ? $request : {};
    var redirected = /^https:\/\/mkc-photobooth\.onrender\.com(?::443)?\/v1\/photobooth\/results\/[A-Za-z0-9_-]{43}\.json\?profile=(legacy|minimal)&protocol=(json|sse)$/.test(request.url || '');
    if (!redirected && !/^https:\/\/(?:api\.locketcamera\.com|us-central1-locket-4252a\.cloudfunctions\.net|mkc-photobooth\.onrender\.com)(?::443)?\/(?:generateFilteredImage|applyFilter)(?:\?[^#]*)?$/.test(request.url || "")) {
      $done({}); return;
    }
    var response = typeof $response === "object" && $response ? $response : {};
    function header(name) {
      var keys = Object.keys(response.headers || {});
      for (var i = 0; i < keys.length; i++) if (keys[i].toLowerCase() === name) return response.headers[keys[i]];
      return "";
    }
    var marker = header("x-mkc-ptb-result") === "native-v1";
    var expected;
    if (typeof $persistentStore !== "undefined") {
      try {
        var raw = $persistentStore.read("MKC_PTB_LAST_RETURN_V1");
        expected = typeof raw === "string" && raw.length <= 2048 ? JSON.parse(raw) : null;
      } catch (ignored) {}
    }
    // Missing server marker is only a diagnostic correlation, never permission
    // to change a native response. Other native filter responses stay untouched.
    var age = expected && Date.now() - Date.parse(expected.recorded_at);
    if (marker || (expected && ["awaiting_native_response", "awaiting_native_redirect"].indexOf(expected.state) !== -1 && age >= 0 && age <= 60000)) {
      var match = /^(?:HTTP\/\d(?:\.\d)?\s+)?([1-5][0-9]{2})(?:\s|$)/.exec(String(response.status || response.statusCode || ""));
      var status = match ? Number(match[1]) : null;
      // The first 307 is intentional. Keep waiting for the destination response.
      if (!marker && !redirected && status === 307 && expected && expected.state === 'awaiting_native_redirect') { $done({}); return; }
      var count = header("x-mkc-ptb-received");
      var profile = header("x-mkc-ptb-profile");
      var code = header("x-mkc-ptb-error");
      var known = ["UNAUTHORIZED", "RESULT_NOT_FOUND", "SESSION_NOT_FOUND", "SESSIONS_NOT_CONFIGURED", "INVALID_INPUT", "INVALID_JSON", "REQUEST_TOO_LARGE", "METHOD_NOT_ALLOWED", "UNSUPPORTED_MEDIA_TYPE", "UNEXPECTED_CREDENTIALS", "INTERNAL_ERROR"];
      var value = { build: "20261207_m0_m1_28", recorded_at: new Date().toISOString(),
        state: marker ? status === 200 ? "backend_response" : "native_error" : "unrecognized_response",
        http_status: status, backend_marker: marker, observer_seen: true,
        received: marker && typeof count === "string" && /^[1-4]$/.test(count) ? Number(count) : null,
        profile: marker && ["legacy", "minimal"].indexOf(profile) !== -1 ? profile : null,
        error_code: marker && known.indexOf(code) !== -1 ? code : null };
      if (redirected) {
        value.transport = 'http_redirect';
        value.response_protocol = /^text\/event-stream(?:\s*;|$)/i.test(header('content-type')) ? 'sse' :
          /^application\/json(?:\s*;|$)/i.test(header('content-type')) ? 'json' : null;
      }
      try { $persistentStore.write(JSON.stringify(value), "MKC_PTB_LAST_RETURN_V1"); } catch (ignored) {}
      try { console.log("[MKC-PTB-RETURN] " + JSON.stringify(value)); } catch (ignored) {}
    }
  } catch (ignored) {}
  $done({});
})();
