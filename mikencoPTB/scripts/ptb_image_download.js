// Same-origin binary image relay inspired by mplocket/locketmphong.js:6892-6923.
// Reference: Vũ Minh Phong, modulelocket/locketmphong.js v7.6.
// Never forwards native credentials. Only short-lived MKC tickets can be served.
(function () {
  var finished = false, timer, slot = null;
  function finish(value) {
    if (finished) return;
    finished = true;
    if (timer !== undefined && typeof clearTimeout === "function") clearTimeout(timer);
    $done(value);
  }
  function outcome(state, status, bytes, kind) {
    var value = { state: state, http_status: status, received: slot, bytes: bytes, body_kind: kind,
      recorded_at: new Date().toISOString() };
    try { $persistentStore.write(JSON.stringify(value), "MKC_PTB_LAST_IMAGE_V1"); } catch (ignored) {}
    try { console.log("[MKC-PTB-IMAGE] " + JSON.stringify(value)); } catch (ignored) {}
  }
  function fail(state, status) {
    if (finished) return;
    outcome(state, status || null, null, null);
    finish({ response: { status: 503, headers: { "Content-Type": "text/plain", "Cache-Control": "no-store" }, body: "Image unavailable." } });
  }
  try {
    var request = typeof $request === "object" && $request ? $request : {};
    var match = /^https:\/\/api\.locketcamera\.com\/ai-filters\/([A-Za-z0-9_-]{43})\.png(?:\?[^#]*)?$/.exec(request.url || "");
    if (!match || ["GET", "HEAD"].indexOf(request.method) === -1) return finish({});
    var raw = $persistentStore.read("MKC_PTB_IMAGE_ROUTES_V1");
    var routes = typeof raw === "string" && raw.length <= 8192 ? JSON.parse(raw) : [];
    if (!Array.isArray(routes) || routes.length > 16) return finish({});
    var route = routes.filter(function (value) { return value && value.ticket === match[1]; })[0];
    if (!route) return finish({});
    if (!Number.isInteger(route.received) || route.received < 1 || route.received > 4) return fail("invalid_route");
    slot = route.received;
    if (!Number.isFinite(route.expires_at) || route.expires_at <= Date.now() || route.expires_at > Date.now() + 900000) return fail("expired");
    var configRaw = $persistentStore.read("MKC_PTB_BACKEND_CONFIG_V1");
    var config = typeof configRaw === "string" && configRaw.length <= 16384 ? JSON.parse(configRaw) : null;
    if (!config || config.enabled !== true || config.backend_origin !== "https://mkc-photobooth.onrender.com") return fail("configuration_error");
    if (typeof setTimeout === "function") timer = setTimeout(function () { fail("timeout"); }, 12000);
    $httpClient.get({ url: config.backend_origin + "/v1/photobooth/images/" + match[1] + ".png",
      "binary-mode": true, timeout: 10, headers: { Accept: "image/png" } }, function (error, response, data) {
      if (finished) return;
      try {
        var statusMatch = response && /^(?:HTTP\/\d(?:\.\d)?\s+)?([1-5][0-9]{2})(?:\s|$)/.exec(String(response.status || response.statusCode || ""));
        var status = statusMatch ? Number(statusMatch[1]) : null;
        if (error || status !== 200) return fail("backend_error", status);
        var bytes, kind;
        if (typeof data === "string") { kind = "binary_string"; bytes = data; }
        else if (typeof ArrayBuffer !== "undefined" && ArrayBuffer.isView(data)) {
          kind = "typed_array"; bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
        } else if (Object.prototype.toString.call(data) === "[object ArrayBuffer]") {
          kind = "arraybuffer"; bytes = new Uint8Array(data);
        } else return fail("invalid_image", status);
        var length = bytes.length, signature = [137, 80, 78, 71, 13, 10, 26, 10];
        if (length < 8 || length > 8388608 || !signature.every(function (value, index) {
          return value === (typeof bytes === "string" ? bytes.charCodeAt(index) : bytes[index]);
        })) return fail("invalid_image", status);
        outcome("served", status, length, kind);
        finish({ response: { status: 200, headers: { "Content-Type": "image/png", "Cache-Control": "no-store",
          "Access-Control-Allow-Origin": "*" }, body: request.method === "HEAD" ? "" : data } });
      } catch (ignored) { fail("invalid_image"); }
    });
  } catch (ignored) { fail("configuration_error"); }
})();
