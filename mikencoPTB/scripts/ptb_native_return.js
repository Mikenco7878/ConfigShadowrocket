// Convert only a marked, authenticated owner-session GET into the configured
// native image envelope. No network calls, pixels, credentials or URLs in logs.
(function () {
  var ORIGIN = "https://mkc-photobooth.onrender.com";
  var KEY = "MKC_PTB_PENDING_RETURN_V1";
  var output = {}, selected = false, status = null, received = null;
  function record(state) {
    var value = { build: "20261206_m0_m1_19", state: state, recorded_at: new Date().toISOString(),
      http_status: status, received: received };
    try { $persistentStore.write(JSON.stringify(value), "MKC_PTB_LAST_RETURN_V1"); } catch (ignored) {}
    try { console.log("[MKC-PTB-RETURN] " + JSON.stringify(value)); } catch (ignored) {}
  }
  function fail(state) {
    record(state);
    output = { status: 503, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
      body: JSON.stringify({ error: { status: "UNAVAILABLE", message: "Photobooth result is unavailable. Retry this photo." } }) };
  }
  try {
    var request = typeof $request === "object" && $request ? $request : {};
    var match = /^https:\/\/mkc-photobooth\.onrender\.com\/v1\/photobooth\/sessions\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/.exec(request.url || "");
    var originalUrl = /^https:\/\/(?:api\.locketcamera\.com|us-central1-locket-4252a\.cloudfunctions\.net)\/(?:generateFilteredImage|applyFilter)(?:\?[^#]*)?$/.test(request.url || "");
    var marker = "";
    Object.keys(request.headers || {}).forEach(function (key) {
      if (key.toLowerCase() === "x-mkc-ptb-return") marker = request.headers[key];
    });
    // Runtimes may expose either the rewritten or original request URL here.
    if ((match || originalUrl) && typeof marker === "string" && /^[a-z0-9]{8,96}$/.test(marker)) {
      selected = true;
      var raw = $persistentStore.read(KEY);
      var pending = typeof raw === "string" && raw.length <= 20000 ? JSON.parse(raw) : null;
      var response = typeof $response === "object" && $response ? $response : {};
      var code = /^(?:HTTP\/\d(?:\.\d)?\s+)?([1-5][0-9]{2})(?:\s|$)/.exec(String(response.status || response.statusCode || ""));
      status = code ? Number(code[1]) : null;
      if (!pending || pending.origin !== ORIGIN || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(pending.session_id || "") ||
          (match && pending.session_id !== match[1]) || pending.nonce !== marker ||
          !Number.isInteger(pending.expires_at) || !(pending.expires_at > Date.now()) || pending.expires_at > Date.now() + 65000 ||
          !Number.isInteger(pending.received) || pending.received < 1 || pending.received > 4 ||
          typeof pending.body !== "string" || pending.body.length > 16384) fail("pending_invalid");
      else if (status === 405 && request.method !== "GET") fail("method_not_rewritten");
      else if (status !== 200) fail("upstream_error");
      else if (typeof response.body !== "string" || response.body.length > 16384) fail("receipt_invalid");
      else {
        var receipt = JSON.parse(response.body);
        var native = JSON.parse(pending.body);
        var prefix = ORIGIN + "/v1/photobooth/images/";
        if (!receipt || receipt.session_id !== pending.session_id || receipt.template_id !== "mkc_ptb_noel_4" ||
            !Number.isInteger(receipt.received) || receipt.received < pending.received || receipt.received > 4 || receipt.total !== 4 ||
            receipt.status !== (receipt.received === 4 ? "complete" : "collecting") ||
            typeof receipt.preview_url !== "string" || receipt.preview_url.indexOf(prefix) !== 0 ||
            !/^[A-Za-z0-9_-]{43}\.png$/.test(receipt.preview_url.slice(prefix.length)) ||
            !native || typeof native !== "object" || Array.isArray(native)) fail("receipt_invalid");
        else {
          received = pending.received;
          // No inherited Content-Length/Encoding from the receipt is retained.
          output = { status: 200, headers: { "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" }, body: pending.body };
          record("applied");
          try { $persistentStore.write("null", KEY); } catch (ignored) {}
        }
      }
    }
  } catch (ignored) { if (selected) fail("return_error"); }
  $done(output);
})();
