// Shadowrocket M1 probe. No network, storage writes, payload values or traffic changes.
// Build 15: bounded transport hints, fixed source-host classes and auth presence.
// REF02: optional reference response metadata; numeric names use a fixed vocabulary.
(function () {
  var reference = typeof $argument === "string" && $argument === "reference-metadata";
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
    "imageData image_data imageBytes base64 b64 dataURL dataUrl " +
    "filter_type output_urls image_urls is_gold is_locked requires_gold unlocked out_of_credits ai_credits").split(" ");
  var OPAQUE = /^(?:token|access_token|refresh_token|authorization|cookie|headers|auth|prompt)$/;
  var IMAGE_FIELDS = /^(?:image|imageData|image_data|imageBytes|base64|b64|dataURL|dataUrl|image_url|imageUrl|imageURL|original_image|originalImage|original_image_url|originalImageUrl|input_image|inputImage|input_url|inputUrl|source_url|sourceUrl|photo|photo_url|photoUrl|output_image|outputImage|output_url|outputUrl|output_image_url|outputImageUrl|url|uri|downloadURL)$/;
  // Only structural metadata words. Never admit arbitrary identifiers or keys
  // containing digits, punctuation, unknown words, email addresses or object IDs.
  var NUMBER_WORDS = ("ai api image filter filters photo photos capture captures generation generations " +
    "request requests credit credits count counts remaining total used usage limit limits daily day days " +
    "weekly week weeks monthly month months current available max min maximum minimum quota reset resets " +
    "at time timestamp expires expiration expiry next retry after seconds second minute minutes hour hours " +
    "created updated today free paid allowance allowances refresh balance spent consumed successful failed " +
    "ms unix cost token tokens budget number num per generated processed processing elapsed duration width " +
    "height quality resolution size version code status cooldown resettable lifetime overall granted " +
    "left usedup usedtoday resetat updatedat createdat user users usagecount resettime").split(" ");

  function referenceNumberName(key) {
    if (/^[0-2]$/.test(key)) return true;
    if (!/^[A-Za-z][A-Za-z_]{0,63}$/.test(key)) return false;
    var words = key.replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2")
      .replace(/([a-z])([A-Z])/g, "$1_$2").toLowerCase().split("_");
    return words.length <= 6 && words.every(function (word) { return NUMBER_WORDS.indexOf(word) !== -1; });
  }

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
    if (reference && /^https:\/\/tocams\.xyz(?::443)?\//i.test(value)) return "reference_backend";
    if (/^https:\/\/firebasestorage\.googleapis\.com(?::443)?\//i.test(value)) return "firebase_storage";
    if (/^https:\/\/storage\.googleapis\.com(?::443)?\//i.test(value)) return "google_storage";
    return /^https?:\/\//i.test(value) ? "other_http_origin" : "not_http_url";
  }

  function referenceUrlShape(value) {
    // Fixed labels only: never print a host, filename, object key or query value.
    var match = /^https?:\/\/[^/?#]+(\/[^?#]*)?(?:\?([^#]*))?/i.exec(value);
    if (!match) return { empty: value.length === 0 };
    var path = match[1] || "/";
    return {
      path_class: /^\/v0\/b\/locket-filters\/o\//.test(path) ? "firebase_filter_object" :
        /^\/v0\/b\/[^/]+\/o\//.test(path) ? "firebase_other_object" :
        /^\/(?:LocketCloud\/)?ai-filters\//.test(path) ? "ai_filters" :
        /^\/v1\/photobooth\/images\//.test(path) ? "mkc_photobooth_image" : "other",
      extension: /\.png$/i.test(path) ? "png" : /\.jpe?g$/i.test(path) ? "jpeg" : /\.webp$/i.test(path) ? "webp" : "other",
      has_query: match[2] !== undefined
    };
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
        var child = item[key];
        var numericMetadata = reference && (prefix === "result" || prefix === "result.data") &&
          typeof child === "number" && referenceNumberName(key);
        var allowed = FIELD_NAMES.indexOf(key) !== -1 || numericMetadata;
        var path = prefix ? prefix + "." : "";
        path += allowed ? key : "<other>";
        var field = { name: path, type: child === null ? "null" : Array.isArray(child) ? "array" : typeof child };
        if (allowed && child === "mkc_ptb_noel_4") { templateSeen = true; field.mkc_template_match = true; }
        if (allowed && IMAGE_FIELDS.test(key) && typeof child === "string") {
          field.transport = transportOf(child);
          field.source_class = sourceClass(child);
          if (reference) {
            var urlShape = referenceUrlShape(child);
            Object.keys(urlShape).forEach(function (name) { field[name] = urlShape[name]; });
          }
        }
        if (reference && key === "status" && typeof child === "number" && child % 1 === 0 && child >= 100 && child <= 599) field.http_status = child;
        fields.push(field);
        if (allowed && !OPAQUE.test(key)) visit(child, path, depth + 1);
      });
    }
    visit(value, "", 0);
    return { fields: fields, fields_truncated: truncated, mkc_template_in_allowed_fields: templateSeen };
  }

  try {
    if (typeof $argument !== "string" || ($argument !== "metadata" && !reference)) throw new Error("Disabled");
    var request = typeof $request === "object" && $request ? $request : {};
    var match = reference
      ? /^https:\/\/tocams\.xyz\/(generateFilteredImage)(?:\?[^#]*)?$/.exec(request.url || "")
      : /^https:\/\/(?:api\.locketcamera\.com|us-central1-locket-4252a\.cloudfunctions\.net)\/(generateFilteredImage|applyFilter)(?:\?[^#]*)?$/.exec(request.url || "");
    if (!match) throw new Error("Outside scope");
    var response = typeof $response === "object" && $response ? $response : null;
    var current = response || request;
    var rawType = header(current.headers, "content-type").split(";")[0].trim().toLowerCase();
    var types = ["application/json", "application/octet-stream", "application/protobuf", "application/x-protobuf", "multipart/form-data", "application/x-www-form-urlencoded", "image/jpeg", "image/png", "image/webp", "text/plain", "text/event-stream"];
    var contentType = types.indexOf(rawType) !== -1 ? rawType : rawType ? "other" : "unknown";
    var declared = header(current.headers, "content-length");
    var body = current.body;
    var bytes = typeof body === "string" ? (body.length <= MAX_BYTES ? byteLength(body) : null) :
      body && typeof body.byteLength === "number" && body.byteLength <= MAX_BYTES ? body.byteLength : null;
    var status = response ? /^(?:HTTP\/\d(?:\.\d)?\s+)?([1-5][0-9]{2})(?:\s|$)/.exec(String(response.statusCode || response.status || "")) : null;
    var summary = {
      build: reference ? "20261207_ref_02" : "20261206_m0_m1_15",
      phase: response ? "response" : "request",
      path: "/" + match[1],
      request_host_class: reference ? "reference_backend" : request.url.indexOf("https://api.locketcamera.com/") === 0 ? "locket_api" : "locket_cloud_function",
      native_bearer_present: /^Bearer\s+\S+$/i.test(header(request.headers, "authorization")),
      method: /^(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/.test(request.method || "") ? request.method : "unknown",
      content_type: contentType,
      declared_bytes: /^[0-9]{1,9}$/.test(declared) ? Number(declared) : null,
      body_bytes: bytes,
      body_state: body === undefined || body === null ? "unavailable" : bytes === null ? "over_limit_or_unknown" : "not_inspected",
      persisted_bridge_config: reference ? "not_read" : persistedBridgeState(),
      mkc_template_in_allowed_fields: null,
      fields: []
    };
    if (reference) {
      delete summary.native_bearer_present;
      delete summary.persisted_bridge_config;
      delete summary.mkc_template_in_allowed_fields;
      var accept = header(request.headers, "accept").toLowerCase();
      summary.request_accept = accept.length > 1024 ? "other" : accept === "*/*" ? "any" :
        /^application\/json(?:\s*;[^,]*)?$/.test(accept) ? "json" :
        /^text\/event-stream(?:\s*;[^,]*)?$/.test(accept) ? "event_stream" : accept ? "other" : "missing";
    }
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
          if (reference) {
            delete summary.mkc_template_in_allowed_fields;
            summary.root_type = parsed === null ? "null" : Array.isArray(parsed) ? "array" : typeof parsed;
          }
          summary.body_state = "json_shape_only";
          if (response && parsed && parsed.error && typeof parsed.error === "object") {
            var errorStatus = parsed.error.status || parsed.error.code;
            var errorLabels = ["UNAVAILABLE", "RESOURCE_EXHAUSTED", "INVALID_ARGUMENT", "PERMISSION_DENIED", "UNAUTHENTICATED", "INTERNAL", "NOT_FOUND", "FAILED_PRECONDITION", "DEADLINE_EXCEEDED", "UNKNOWN", "UNAUTHORIZED", "SESSIONS_NOT_CONFIGURED", "SERVER_BUSY", "PROCESSING_TIMEOUT", "SESSION_NOT_FOUND", "INVALID_INPUT"];
            summary.error_status = typeof errorStatus === "string" && errorLabels.indexOf(errorStatus) !== -1 ? errorStatus : "other";
          }
        } catch (error) { summary.body_state = "invalid_json"; }
      }
    }
    if (reference && typeof body === "string" && bytes !== null && contentType === "text/event-stream") {
      summary.body_state = "sse_shape_only";
      summary.frames = [];
      // Bound frame count and scanning; never log event text or parser exceptions.
      var start = 0, scanned = 0, next;
      while (start < body.length && scanned < 128 && summary.frames.length < 4) {
        next = body.indexOf("\n", start);
        if (next < 0) next = body.length;
        var line = body.slice(start, next).replace(/\r$/, "");
        start = next + 1; scanned++;
        if (line.indexOf("data:") !== 0) continue;
        try {
          var frame = JSON.parse(line.slice(5).trim());
          summary.frames.push(fieldsOf(frame));
        } catch (ignored) { summary.sse_has_unparsed_data = true; }
      }
      summary.frames_truncated = start < body.length;
      delete summary.fields;
    }
    console.log((reference ? "[MKC-PTB-REF] " : "[MKC-PTB-M1] ") + JSON.stringify(summary));
  } catch (error) {
    // No raw exception messages: parsers can embed fragments of the input.
  }
  $done({});
})();
