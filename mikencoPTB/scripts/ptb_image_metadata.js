// Shadowrocket M1 probe. No network, storage writes, payload values or traffic changes.
// Build 15: bounded transport hints, fixed source-host classes and auth presence.
(function () {
  var MAX_BYTES = 8388608;
  // Unknown/dynamic keys are masked too: a JSON key can itself contain a secret.
  var FIELD_NAMES = ("data result error status code message details filter filter_id filterId filterID filters " +
    "image image_url imageUrl imageURL original_image originalImage original_image_url originalImageUrl " +
    "input input_image inputImage input_url inputUrl source source_url sourceUrl photo photo_url photoUrl " +
    "output output_url outputUrl output_image outputImage output_image_url outputImageUrl url uri downloadURL " +
    "storage_path storagePath bucket path filename content_type contentType mime_type mimeType width height " +
    "session session_id sessionId request_id requestId job_id jobId task_id taskId id uid user_id userId " +
    "client_id clientId installation_id installationId device_id deviceId token access_token refresh_token " +
    "authorization cookie headers auth metadata options parameters prompt seed version format images " +
    "thumbnail thumbnail_url thumbnailUrl created_at createdAt expires_at expiresAt success operation " +
    "imageData image_data imageBytes base64 b64 dataURL dataUrl").split(" ");
  var OPAQUE = /^(?:token|access_token|refresh_token|authorization|cookie|headers|auth|prompt)$/;
  var IMAGE_FIELDS = /^(?:image|imageData|image_data|imageBytes|base64|b64|dataURL|dataUrl|image_url|imageUrl|imageURL|original_image|originalImage|original_image_url|originalImageUrl|input_image|inputImage|input_url|inputUrl|source_url|sourceUrl|photo|photo_url|photoUrl|output_image|outputImage|output_url|outputUrl|output_image_url|outputImageUrl|url|uri|downloadURL)$/;

  function transportOf(value) {
    if (/^data:image\/(?:png|jpeg|webp);base64,/.test(value)) return "image_data_url";
    if (/^https:\/\//.test(value)) return "https_url";
    if (/^http:\/\//.test(value)) return "http_url";
    if (/^iVBORw0KGgo/.test(value)) return "png_base64_hint";
    if (/^\/9j\//.test(value)) return "jpeg_base64_hint";
    if (/^UklGR/.test(value)) return "webp_base64_hint";
    if (value.length >= 64 && /^[A-Za-z0-9+/]{64}$/.test(value.slice(0, 64))) return "base64_hint";
    return "other_string";
  }

  function sourceClass(value) {
    if (/^https:\/\/firebasestorage\.googleapis\.com(?::443)?\//i.test(value)) return "firebase_storage";
    if (/^https:\/\/storage\.googleapis\.com(?::443)?\//i.test(value)) return "google_storage";
    return /^https?:\/\//i.test(value) ? "other_http_origin" : "not_http_url";
  }

  function persistedBridgeState() {
    if (typeof $persistentStore === "undefined" || typeof $persistentStore.read !== "function") return "unavailable";
    try {
      var raw = $persistentStore.read("MKC_PTB_BACKEND_CONFIG_V1");
      if (!raw) return "missing";
      if (typeof raw !== "string" || raw.length > 16384) return "invalid";
      var config = JSON.parse(raw);
      if (!config || typeof config !== "object" || Array.isArray(config)) return "invalid";
      return config.enabled === true ? "enabled" : "disabled";
    } catch (ignored) { return "invalid"; }
  }

  function header(headers, name) {
    var keys = Object.keys(headers || {});
    for (var i = 0; i < keys.length; i++) {
      if (keys[i].toLowerCase() === name && typeof headers[keys[i]] === "string") return headers[keys[i]];
    }
    return "";
  }

  function byteLength(text) {
    var count = 0;
    for (var i = 0; i < text.length; i++) {
      var code = text.charCodeAt(i);
      if (code < 128) count++;
      else if (code < 2048) count += 2;
      else if (code >= 55296 && code <= 56319 && i + 1 < text.length && text.charCodeAt(i + 1) >= 56320 && text.charCodeAt(i + 1) <= 57343) { count += 4; i++; }
      else count += 3;
      if (count > MAX_BYTES) return null;
    }
    return count;
  }

  function fieldsOf(value) {
    var fields = [];
    var truncated = false;
    var templateSeen = false;
    function visit(item, prefix, depth) {
      if (!item || typeof item !== "object") return;
      if (depth > 4 || fields.length >= 96) { truncated = true; return; }
      if (Array.isArray(item)) {
        if (item.length) visit(item[0], prefix + "[]", depth + 1);
        return;
      }
      var keys = Object.keys(item);
      if (keys.length > 48) truncated = true;
      keys.slice(0, 48).forEach(function (key) {
        if (fields.length >= 96) { truncated = true; return; }
        var allowed = FIELD_NAMES.indexOf(key) !== -1;
        var path = prefix ? prefix + "." : "";
        path += allowed ? key : "<other>";
        var child = item[key];
        var field = { name: path, type: child === null ? "null" : Array.isArray(child) ? "array" : typeof child };
        if (allowed && child === "mkc_ptb_noel_4") { templateSeen = true; field.mkc_template_match = true; }
        if (allowed && IMAGE_FIELDS.test(key) && typeof child === "string") {
          field.transport = transportOf(child);
          field.source_class = sourceClass(child);
        }
        fields.push(field);
        if (allowed && !OPAQUE.test(key)) visit(child, path, depth + 1);
      });
    }
    visit(value, "", 0);
    return { fields: fields, fields_truncated: truncated, mkc_template_in_allowed_fields: templateSeen };
  }

  try {
    if (typeof $argument !== "string" || $argument !== "metadata") throw new Error("Disabled");
    var request = typeof $request === "object" && $request ? $request : {};
    var match = /^https:\/\/(?:api\.locketcamera\.com|us-central1-locket-4252a\.cloudfunctions\.net)\/(generateFilteredImage|applyFilter)(?:\?[^#]*)?$/.exec(request.url || "");
    if (!match) throw new Error("Outside scope");
    var response = typeof $response === "object" && $response ? $response : null;
    var current = response || request;
    var rawType = header(current.headers, "content-type").split(";")[0].trim().toLowerCase();
    var types = ["application/json", "application/octet-stream", "application/protobuf", "application/x-protobuf", "multipart/form-data", "application/x-www-form-urlencoded", "image/jpeg", "image/png", "image/webp", "text/plain"];
    var contentType = types.indexOf(rawType) !== -1 ? rawType : rawType ? "other" : "unknown";
    var declared = header(current.headers, "content-length");
    var body = current.body;
    var bytes = typeof body === "string" ? (body.length <= MAX_BYTES ? byteLength(body) : null) :
      body && typeof body.byteLength === "number" && body.byteLength <= MAX_BYTES ? body.byteLength : null;
    var status = response ? /^(?:HTTP\/\d(?:\.\d)?\s+)?([1-5][0-9]{2})(?:\s|$)/.exec(String(response.statusCode || response.status || "")) : null;
    var summary = {
      build: "20261206_m0_m1_15",
      phase: response ? "response" : "request",
      path: "/" + match[1],
      request_host_class: request.url.indexOf("https://api.locketcamera.com/") === 0 ? "locket_api" : "locket_cloud_function",
      native_bearer_present: /^Bearer\s+\S+$/i.test(header(request.headers, "authorization")),
      method: /^(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/.test(request.method || "") ? request.method : "unknown",
      content_type: contentType,
      declared_bytes: /^[0-9]{1,9}$/.test(declared) ? Number(declared) : null,
      body_bytes: bytes,
      body_state: body === undefined || body === null ? "unavailable" : bytes === null ? "over_limit_or_unknown" : "not_inspected",
      persisted_bridge_config: persistedBridgeState(),
      mkc_template_in_allowed_fields: null,
      fields: []
    };
    if (response) summary.http_status = status ? Number(status[1]) : null;
    if (typeof body === "string" && bytes !== null && contentType === "application/json") {
      if (!body.length) summary.body_state = "empty";
      else {
        try {
          var parsed = JSON.parse(body);
          var shape = fieldsOf(parsed);
          summary.fields = shape.fields;
          summary.fields_truncated = shape.fields_truncated;
          summary.mkc_template_in_allowed_fields = shape.mkc_template_in_allowed_fields;
          summary.body_state = "json_shape_only";
          if (response && parsed && parsed.error && typeof parsed.error === "object") {
            var errorStatus = parsed.error.status || parsed.error.code;
            var errorLabels = ["UNAVAILABLE", "RESOURCE_EXHAUSTED", "INVALID_ARGUMENT", "PERMISSION_DENIED", "UNAUTHENTICATED", "INTERNAL", "NOT_FOUND", "FAILED_PRECONDITION", "DEADLINE_EXCEEDED", "UNKNOWN", "UNAUTHORIZED", "SESSIONS_NOT_CONFIGURED", "SERVER_BUSY", "PROCESSING_TIMEOUT", "SESSION_NOT_FOUND", "INVALID_INPUT"];
            summary.error_status = typeof errorStatus === "string" && errorLabels.indexOf(errorStatus) !== -1 ? errorStatus : "other";
          }
        } catch (error) { summary.body_state = "invalid_json"; }
      }
    }
    console.log("[MKC-PTB-M1] " + JSON.stringify(summary));
  } catch (error) {
    // No raw exception messages: parsers can embed fragments of the input.
  }
  $done({});
})();
