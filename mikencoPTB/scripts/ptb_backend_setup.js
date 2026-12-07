// Local setup form. /preview and /delivery only read the owner's existing session.
(function () {
  var ORIGIN = "http://mkc-ptb-setup.invalid";
  var BACKEND = "https://mkc-photobooth.onrender.com";
  var CONFIG_KEY = "MKC_PTB_BACKEND_CONFIG_V1";
  var NONCE_KEY = "MKC_PTB_SETUP_NONCE_V1";
  var BUILD = "20261207_m0_m1_28";
  var setupOutcome = null;
  var ERRORS = {
    STORAGE_UNAVAILABLE: "Shadowrocket chưa cung cấp storage cho script.",
    NONCE_WRITE_FAILED: "Không ghi được phiên cấu hình. Mở lại trang.",
    NONCE_READ_FAILED: "Không đọc lại được phiên cấu hình. Mở lại trang.",
    NONCE_INVALID: "Phiên cấu hình đã hết hạn hoặc không khớp. Mở lại trang.",
    FORM_ORIGIN: "Nguồn gửi form không hợp lệ. Mở trang cấu hình trực tiếp trong Safari.",
    FORM_CONTENT_TYPE: "Form không đúng định dạng. Mở lại trang cấu hình.",
    FORM_BODY_MISSING: "Script không nhận được nội dung form. Kiểm tra M2 Build 28 và tải lại script.",
    FORM_BODY_UNSUPPORTED: "Kiểu nội dung form chưa được hỗ trợ.",
    FORM_TOO_LARGE: "Nội dung form vượt giới hạn.",
    FORM_INVALID: "Nội dung form không hợp lệ. Mở lại trang cấu hình.",
    TOKEN_INVALID: "Token phải có 32–128 ký tự base64 hoặc base64url.",
    NONCE_INVALIDATE_FAILED: "Không khóa được phiên cấu hình sau khi gửi. Mở lại trang.",
    SESSION_RESET_FAILED: "Không đặt lại được phiên chụp trong storage.",
    CONFIG_WRITE_FAILED: "Không ghi được cấu hình vào storage.",
    CONFIG_VERIFY_FAILED: "Đã gọi ghi nhưng chưa đọc lại được cấu hình đúng từ storage.",
    SETUP_ERROR: "Không lưu được cấu hình. Gửi mã lỗi này để kiểm tra.",
    PREVIEW_NOT_READY: "Chưa có cấu hình hoặc phiên chụp đang hoạt động. Chụp lại một ảnh Noel rồi mở /preview.",
    PREVIEW_CLIENT_UNAVAILABLE: "Script chưa có HTTP client để đọc phiên backend."
  };
  var response = { status: 400, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" }, body: "Invalid setup request." };
  function reply(status, body, html) {
    response = { status: status, headers: {
      "Content-Type": html ? "text/html; charset=utf-8" : "text/plain; charset=utf-8",
      "Cache-Control": "no-store", "Pragma": "no-cache", "Referrer-Policy": "no-referrer",
      "X-Frame-Options": "DENY", "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'"
    }, body: body };
  }
  function label(state) {
    // Only fixed local state codes are logged, never form data or exceptions.
    try { console.log("[MKC-PTB-SETUP] " + JSON.stringify({ build: BUILD, state: state })); } catch (ignored) {}
  }
  function stop(code) { throw { setupCode: code }; }
  function writeChecked(value, key, writeCode, verifyCode) {
    // Read-back determines success even if a host write has no boolean return.
    try { $persistentStore.write(value, key); } catch (ignored) { stop(writeCode); }
    var saved;
    try { saved = $persistentStore.read(key); } catch (ignored) { stop(verifyCode); }
    if (saved !== value) stop(verifyCode);
  }
  function formBody(request) {
    var value = request.body;
    if (value === undefined || value === null || (value === "" && request.bodyBytes !== undefined)) value = request.bodyBytes;
    if (value === undefined || value === null) stop("FORM_BODY_MISSING");
    if (typeof value === "string") {
      if (value.length > 4096) stop("FORM_TOO_LARGE");
      return value;
    }
    // Form encoding is ASCII on the wire. Do not decode arbitrary binary/UTF-8.
    var bytes;
    if (typeof ArrayBuffer !== "undefined" && Object.prototype.toString.call(value) === "[object ArrayBuffer]") bytes = new Uint8Array(value);
    else if (typeof ArrayBuffer !== "undefined" && ArrayBuffer.isView(value)) bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    else stop("FORM_BODY_UNSUPPORTED");
    if (bytes.length > 4096) stop("FORM_TOO_LARGE");
    var text = "";
    for (var i = 0; i < bytes.length; i++) {
      if (bytes[i] > 127) stop("FORM_INVALID");
      text += String.fromCharCode(bytes[i]);
    }
    return text;
  }
  function statusCode(code) {
    return code === "NONCE_INVALID" || code === "FORM_ORIGIN" ? 403 : /^(?:FORM_|TOKEN_)/.test(code) ? 400 : 500;
  }
  function readCurrentSession(deliveryOnly) {
    if (safeStatus("").configuration !== "stored") stop("PREVIEW_NOT_READY");
    var config, session;
    try {
      config = JSON.parse($persistentStore.read(CONFIG_KEY));
      session = JSON.parse($persistentStore.read("MKC_PTB_ACTIVE_SESSION_V1") || "null");
    } catch (ignored) { stop("PREVIEW_NOT_READY"); }
    if (!session || session.origin !== BACKEND || session.template_id !== "mkc_ptb_noel_4" ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(session.session_id || "") ||
        !(Date.parse(session.expires_at) > Date.now())) stop("PREVIEW_NOT_READY");
    if (typeof $httpClient === "undefined" || typeof $httpClient.get !== "function") stop("PREVIEW_CLIENT_UNAVAILABLE");
    var settled = false, timer;
    function complete(code, imageUrl, delivery) {
      if (settled) return;
      settled = true;
      if (timer !== undefined && typeof clearTimeout === "function") clearTimeout(timer);
      if (deliveryOnly) {
        reply(code ? 503 : 200, JSON.stringify(delivery || { setup_build: BUILD, state: code }), false);
        response.headers["Content-Type"] = "application/json; charset=utf-8";
      } else if (imageUrl) {
        reply(302, "", false);
        response.headers.Location = imageUrl;
      } else reply(503, "Không mở được ảnh backend. Mã lỗi: " + code + ". Chỉ gửi mã lỗi; không gửi URL ảnh hoặc token.", false);
      $done({ response: response });
    }
    if (typeof setTimeout === "function") timer = setTimeout(function () { complete("PREVIEW_TIMEOUT"); }, 8000);
    try {
      // This GET neither creates a session nor advances/deletes an accepted slot.
      $httpClient.get({ url: BACKEND + "/v1/photobooth/sessions/" + session.session_id, timeout: 6,
        headers: { Authorization: "Bearer " + config.backend_token, Accept: "application/json" } }, function (error, result, body) {
        if (settled) return;
        try {
          if (error || !result) return complete("PREVIEW_NETWORK");
          var status = Number(result.status || result.statusCode);
          if (status === 401) return complete("PREVIEW_UNAUTHORIZED");
          if (status === 404) return complete("PREVIEW_EXPIRED");
          if (status !== 200 || typeof body !== "string" || body.length > 16384) return complete("PREVIEW_RESPONSE_INVALID");
          var receipt = JSON.parse(body);
          var prefix = BACKEND + "/v1/photobooth/images/";
          if (!receipt || receipt.session_id !== session.session_id || receipt.template_id !== "mkc_ptb_noel_4" ||
              !Number.isInteger(receipt.received) || receipt.received < 1 || receipt.received > 4 ||
              typeof receipt.preview_url !== "string" || receipt.preview_url.indexOf(prefix) !== 0 ||
              !/^[A-Za-z0-9_-]{43}\.png$/.test(receipt.preview_url.slice(prefix.length))) return complete("PREVIEW_RESPONSE_INVALID");
          if (deliveryOnly) {
            if (!Array.isArray(receipt.image_delivery)) return complete("BACKEND_UPDATE_REQUIRED");
            if (receipt.image_delivery.length !== receipt.received) return complete("DELIVERY_RESPONSE_INVALID");
            var delivery = receipt.image_delivery.map(function (row, index) {
              if (!row || row.received !== index + 1) throw new Error("Invalid delivery slot");
              var item = { received: row.received };
              ["get_started", "get_completed", "head_started", "head_completed"].forEach(function (key) {
                if (!Number.isInteger(row[key]) || row[key] < 0 || row[key] > 999) throw new Error("Invalid delivery count");
                item[key] = row[key];
              });
              if (item.get_completed > item.get_started || item.head_completed > item.head_started) throw new Error("Invalid delivery completion");
              item.last_client = ["locket", "browser", "other", "unknown"].indexOf(row.last_client) !== -1 ? row.last_client : "unknown";
              item.last_requested_at = typeof row.last_requested_at === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(row.last_requested_at) && isFinite(Date.parse(row.last_requested_at)) ? row.last_requested_at : null;
              return item;
            });
            return complete(null, null, { setup_build: BUILD, state: "delivery_checked", received: receipt.received,
              client_is_hint_only: true, image_delivery: delivery });
          }
          complete(null, receipt.preview_url);
        } catch (ignored) { complete("PREVIEW_RESPONSE_INVALID"); }
      });
    } catch (ignored) { complete("PREVIEW_NETWORK"); }
  }
  function safeStatus(code) {
    var configuration = "missing", last = null, lastReturn = null, lastImage = null, currentProfile = null, captureMode = "photobooth";
    try {
      var raw = $persistentStore.read(CONFIG_KEY);
      if (raw && (typeof raw !== "string" || raw.length > 16384)) configuration = "invalid";
      else if (raw) {
        var config = JSON.parse(raw);
        configuration = config && config.enabled === true && config.backend_origin === BACKEND &&
          /^[A-Za-z0-9_+/=-]{32,128}$/.test(config.backend_token || "") &&
          JSON.stringify(config.filter_path) === '["data","filter_id"]' &&
          JSON.stringify(config.image_path) === '["data","image_url"]' && config.allow_image_url === true &&
          config.response_template && typeof config.response_template === "object" && !Array.isArray(config.response_template) &&
          JSON.stringify(config.response_template).indexOf('"$MKC_PREVIEW_URL"') !== -1 ? "stored" : "invalid";
        if (configuration === "stored") currentProfile = config.response_profile === "minimal" ? "minimal" : "legacy";
        if (configuration === "stored" && config.diagnostic_source_check === true) captureMode = "source_check";
      }
    } catch (ignored) { configuration = "unavailable"; }
    try {
      var rawLast = $persistentStore.read("MKC_PTB_LAST_BRIDGE_V1");
      var value = typeof rawLast === "string" && rawLast.length <= 4096 ? JSON.parse(rawLast) : null;
      var states = ["backend_request", "source_check", "captured", "backend_error", "backend_update_required", "backend_timeout", "backend_transport_error", "backend_response_missing", "backend_body_unsupported", "backend_invalid_json", "configuration_missing", "configuration_or_input_error", "profile_filter_path_mismatch", "unsupported_image_transport", "unsupported_capture_id", "native_return_invalid", "native_return_storage_failed"];
      var codes = ["UNAUTHORIZED", "SESSIONS_NOT_CONFIGURED", "SESSION_NOT_FOUND", "SESSION_COMPLETE", "SESSION_BUSY", "SERVER_BUSY", "SESSION_MEMORY_LIMIT", "IMAGE_URL_NOT_ALLOWED", "IMAGE_DOWNLOAD_FAILED", "IMAGE_DOWNLOAD_TIMEOUT", "UNSUPPORTED_IMAGE_SOURCE", "IMAGE_TOO_LARGE", "INVALID_INPUT", "INTERNAL_ERROR"];
      if (value && states.indexOf(value.state) !== -1) last = {
        build: ["20261206_m0_m1_15", "20261206_m0_m1_17", "20261206_m0_m1_19", "20261207_m0_m1_20", "20261207_m0_m1_21", "20261207_m0_m1_22", "20261207_m0_m1_23", "20261207_m0_m1_24", "20261207_m0_m1_25", "20261207_m0_m1_27", "20261207_m0_m1_28"].indexOf(value.build) !== -1 ? value.build : "unknown",
        state: value.state,
        native_accept: ["event_stream", "json", "any", "missing", "other"].indexOf(value.native_accept) !== -1 ? value.native_accept : "unknown",
        native_filter_type: ["normal", "cutout", "missing", "other"].indexOf(value.native_filter_type) !== -1 ? value.native_filter_type : "unknown",
        recorded_at: typeof value.recorded_at === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value.recorded_at) && isFinite(Date.parse(value.recorded_at)) ? value.recorded_at : null,
        phase: ["none", "create_session", "capture"].indexOf(value.phase) !== -1 ? value.phase : "unknown",
        backend_http_status: Number.isInteger(value.backend_http_status) && value.backend_http_status >= 100 && value.backend_http_status <= 599 ? value.backend_http_status : null,
        backend_error_code: codes.indexOf(value.backend_error_code) !== -1 ? value.backend_error_code : null,
        transport_error: ["timeout", "dns", "tls", "offline", "network_error"].indexOf(value.transport_error) !== -1 ? value.transport_error : null,
        response_body_kind: ["string", "arraybuffer", "typed_array", "missing", "object", "other"].indexOf(value.response_body_kind) !== -1 ? value.response_body_kind : null,
        received: Number.isInteger(value.received) && value.received >= 1 && value.received <= 4 ? value.received : null,
        elapsed_ms: Number.isInteger(value.elapsed_ms) && value.elapsed_ms >= 0 && value.elapsed_ms <= 60000 ? value.elapsed_ms : null
      };
    } catch (ignored) {}
    try {
      var returnRaw = $persistentStore.read("MKC_PTB_LAST_RETURN_V1");
      var returned = typeof returnRaw === "string" && returnRaw.length <= 2048 ? JSON.parse(returnRaw) : null;
      if (returned && ["source_check_ready", "awaiting_native_response", "awaiting_native_redirect", "redirect_guard_error", "backend_response", "native_error", "unrecognized_response", "fetching_result", "result_ready", "result_error", "result_transport_error", "result_timeout", "result_invalid"].indexOf(returned.state) !== -1) lastReturn = {
        state: returned.state,
        profile: ["legacy", "minimal"].indexOf(returned.profile) !== -1 ? returned.profile : null,
        backend_marker: returned.backend_marker === true,
        observer_seen: returned.observer_seen === true,
        transport: ["http_client", "local_response", "http_redirect"].indexOf(returned.transport) !== -1 ? returned.transport : null,
        response_protocol: ["json", "sse"].indexOf(returned.response_protocol) !== -1 ? returned.response_protocol : null,
        transport_error: ["timeout", "dns", "tls", "offline", "network_error"].indexOf(returned.transport_error) !== -1 ? returned.transport_error : null,
        response_body_kind: ["string", "arraybuffer", "typed_array", "missing", "object", "other"].indexOf(returned.response_body_kind) !== -1 ? returned.response_body_kind : null,
        elapsed_ms: Number.isInteger(returned.elapsed_ms) && returned.elapsed_ms >= 0 && returned.elapsed_ms <= 60000 ? returned.elapsed_ms : null,
        error_code: ["UNAUTHORIZED", "RESULT_NOT_FOUND", "SESSION_NOT_FOUND", "SESSIONS_NOT_CONFIGURED", "INVALID_INPUT", "INVALID_JSON", "REQUEST_TOO_LARGE", "METHOD_NOT_ALLOWED", "UNSUPPORTED_MEDIA_TYPE", "UNEXPECTED_CREDENTIALS", "INTERNAL_ERROR"].indexOf(returned.error_code) !== -1 ? returned.error_code : null,
        recorded_at: typeof returned.recorded_at === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(returned.recorded_at) && isFinite(Date.parse(returned.recorded_at)) ? returned.recorded_at : null,
        http_status: Number.isInteger(returned.http_status) && returned.http_status >= 100 && returned.http_status <= 599 ? returned.http_status : null,
        received: Number.isInteger(returned.received) && returned.received >= 1 && returned.received <= 4 ? returned.received : null
      };
    } catch (ignored) {}
    try {
      var imageRaw = $persistentStore.read("MKC_PTB_LAST_IMAGE_V1");
      var image = typeof imageRaw === "string" && imageRaw.length <= 2048 ? JSON.parse(imageRaw) : null;
      if (image && ["served", "backend_error", "invalid_image", "timeout", "invalid_route", "expired", "configuration_error"].indexOf(image.state) !== -1) lastImage = {
        state: image.state,
        http_status: Number.isInteger(image.http_status) && image.http_status >= 100 && image.http_status <= 599 ? image.http_status : null,
        received: Number.isInteger(image.received) && image.received >= 1 && image.received <= 4 ? image.received : null,
        bytes: Number.isInteger(image.bytes) && image.bytes >= 8 && image.bytes <= 8388608 ? image.bytes : null,
        body_kind: ["typed_array", "arraybuffer", "binary_string"].indexOf(image.body_kind) !== -1 ? image.body_kind : null
      };
    } catch (ignored) {}
    if (code === "SAVED" && configuration !== "stored") code = "CONFIG_VERIFY_FAILED";
    return { setup_build: BUILD, configuration: configuration, setup_result: code || "not_observed", capture_mode: captureMode, response_profile: currentProfile, last_capture: last, last_return: lastReturn, last_image: lastImage };
  }
  try {
    var request = typeof $request === "object" && $request ? $request : {};
    if (!/^http:\/\/mkc-ptb-setup\.invalid(?:\/(?:save|preview|delivery|favicon\.ico|status(?:\?code=[A-Z_]{1,40})?)?)?$/.test(request.url || "")) {
      $done({}); return;
    }
    if (typeof $persistentStore === "undefined" || !$persistentStore ||
        typeof $persistentStore.read !== "function" || typeof $persistentStore.write !== "function") stop("STORAGE_UNAVAILABLE");
    var route = request.url.slice(ORIGIN.length) || "/";
    if (request.method === "GET" && route === "/favicon.ico") reply(204, "", false);
    else if (request.method === "GET" && (route === "/preview" || route === "/delivery")) return readCurrentSession(route === "/delivery");
    else if (request.method === "GET" && /^\/status(?:\?code=[A-Z_]{1,40})?$/.test(route)) {
      var code = route.indexOf("?code=") === -1 ? "" : route.split("?code=")[1];
      if (code && code !== "SAVED" && !Object.prototype.hasOwnProperty.call(ERRORS, code)) stop("FORM_INVALID");
      var result = safeStatus(code);
      reply(result.setup_result === "SAVED" || !code ? 200 : statusCode(result.setup_result), JSON.stringify(result, null, 2), false);
      response.headers["Content-Type"] = "application/json; charset=utf-8";
    }
    else if (request.method === "GET" && route === "/") {
      var nonce = Date.now().toString(36) + Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
      writeChecked(JSON.stringify({ value: nonce, expires: Date.now() + 600000 }), NONCE_KEY, "NONCE_WRITE_FAILED", "NONCE_READ_FAILED");
      var savedStatus = safeStatus("");
      var hasConfig = savedStatus.configuration === "stored";
      reply(200, '<!doctype html><html lang="vi"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
        '<title>MKC Photobooth</title><style>body{font:17px system-ui;max-width:560px;margin:36px auto;padding:20px;line-height:1.5}input,select,button{box-sizing:border-box;width:100%;padding:14px;font:inherit;margin:10px 0}button{background:#1456a0;color:white;border:0;border-radius:8px}</style>' +
        '<h1>Noel 4 ảnh</h1><p>Setup Build 28</p><p>Backend: ' + BACKEND + '</p>' +
        '<p><a href="/status">Xem trạng thái cấu hình và lần chụp gần nhất</a></p>' +
        '<p><a href="/delivery">Kiểm tra lượt tải ảnh từ backend</a></p>' +
        '<p><a href="/preview">Mở ảnh backend gần nhất</a></p>' +
        '<p>Nhập IMAGE_API_TOKEN lấy từ Environment của service Render. Token chỉ được lưu trên thiết bị này.</p>' +
        '<p>Profile trả ảnh đang thử nghiệm trên Locket. Sau khi lưu, chụp một ảnh để kiểm tra thông báo 1/4.</p>' +
        '<form method="post" action="/save"><input type="hidden" name="nonce" value="' + nonce + '">' +
        '<label for="token">Token backend MKC</label><input id="token" name="token" type="password" ' + (hasConfig ? 'placeholder="Để trống để giữ token đã lưu"' : 'required') + ' minlength="32" maxlength="128" autocomplete="off" autocapitalize="off" spellcheck="false">' +
        '<label for="profile">Dạng JSON trả ảnh (thử nghiệm)</label><select id="profile" name="profile">' +
        '<option value="legacy"' + (savedStatus.response_profile === 'minimal' ? '' : ' selected') + '>Tương thích hiện tại</option>' +
        '<option value="minimal"' + (savedStatus.response_profile === 'minimal' ? ' selected' : '') + '>Tối giản output_url</option></select>' +
        '<label for="mode">Chế độ chụp</label><select id="mode" name="mode">' +
        '<option value="photobooth"' + (savedStatus.capture_mode === 'source_check' ? '' : ' selected') + '>Ghép Photobooth</option>' +
        '<option value="source_check"' + (savedStatus.capture_mode === 'source_check' ? ' selected' : '') + '>Đối chứng: trả lại ảnh gốc (không ghép)</option></select>' +
        '<p>Đối chứng không gửi ảnh tới backend và không tăng ô PTB. Chọn lại Ghép Photobooth sau khi kiểm tra.</p>' +
        '<button type="submit">Lưu cấu hình MKC</button></form></html>', true);
      label("page_ready");
    } else if (request.method === "POST" && route === "/save") {
      var headers = request.headers || {}, type = "", browserOrigin = "";
      Object.keys(headers).forEach(function (key) {
        if (key.toLowerCase() === "content-type") type = String(headers[key]);
        if (key.toLowerCase() === "origin") browserOrigin = String(headers[key]);
      });
      // Safari may supply an opaque Origin. The private, expiring nonce remains
      // mandatory; a different non-opaque origin is always rejected.
      if (browserOrigin && browserOrigin !== ORIGIN && browserOrigin !== "null") stop("FORM_ORIGIN");
      if (!/^application\/x-www-form-urlencoded(?:\s*;|$)/i.test(type)) stop("FORM_CONTENT_TYPE");
      var body = formBody(request);
      var fields = Object.create(null);
      body.split("&").forEach(function (part) {
        var index = part.indexOf("=");
        if (index < 0) stop("FORM_INVALID");
        var key, value;
        try {
          key = decodeURIComponent(part.slice(0, index).replace(/\+/g, " "));
          value = decodeURIComponent(part.slice(index + 1).replace(/\+/g, " "));
        } catch (ignored) { stop("FORM_INVALID"); }
        if (["nonce", "token", "profile", "mode"].indexOf(key) === -1 || Object.prototype.hasOwnProperty.call(fields, key)) stop("FORM_INVALID");
        fields[key] = value;
      });
      var saved;
      try { saved = JSON.parse($persistentStore.read(NONCE_KEY) || "null"); } catch (ignored) { stop("NONCE_READ_FAILED"); }
      if (!saved || typeof fields.nonce !== "string" || fields.nonce !== saved.value || !(saved.expires > Date.now())) {
        stop("NONCE_INVALID");
      }
      // Ignore accidental surrounding whitespace from copying the Render value.
      if (typeof fields.token === "string") fields.token = fields.token.trim();
      var previous;
      if (safeStatus("").configuration === "stored") {
        try { previous = JSON.parse($persistentStore.read(CONFIG_KEY)); } catch (ignored) {}
      }
      if ((!fields.token || fields.token === "") && previous) fields.token = previous.backend_token;
      if (typeof fields.token !== "string" || !/^[A-Za-z0-9_+/=-]{32,128}$/.test(fields.token)) stop("TOKEN_INVALID");
      var profile = fields.profile === undefined ? (previous && previous.response_profile === "minimal" ? "minimal" : "legacy") : fields.profile;
      if (["legacy", "minimal"].indexOf(profile) === -1) stop("FORM_INVALID");
      var mode = fields.mode === undefined ? (previous && previous.diagnostic_source_check === true ? "source_check" : "photobooth") : fields.mode;
      if (["photobooth", "source_check"].indexOf(mode) === -1) stop("FORM_INVALID");
      // The request paths are observed in the user's metadata. The output URL
      // object is a compatibility candidate, not a verified native response.
      var urls = { outputUrl: "$MKC_PREVIEW_URL", output_url: "$MKC_PREVIEW_URL",
        imageUrl: "$MKC_PREVIEW_URL", image_url: "$MKC_PREVIEW_URL", url: "$MKC_PREVIEW_URL" };
      var candidate = Object.assign({}, urls, { status: 200, data: Object.assign({}, urls) });
      var config = { enabled: true, backend_origin: BACKEND, backend_token: fields.token,
        filter_path: ["data", "filter_id"], image_path: ["data", "image_url"], allow_image_url: true,
        response_profile_status: "compatibility-candidate-not-device-verified",
        response_profile: profile, diagnostic_source_check: mode === "source_check",
        response_template: profile === "minimal" ? { result: { data: { output_url: "$MKC_PREVIEW_URL" } } } : { result: candidate } };
      // Non-empty JSON sentinels avoid relying on host-specific empty writes.
      writeChecked("null", NONCE_KEY, "NONCE_INVALIDATE_FAILED", "NONCE_INVALIDATE_FAILED");
      if (!previous || previous.backend_token !== fields.token) writeChecked("null", "MKC_PTB_ACTIVE_SESSION_V1", "SESSION_RESET_FAILED", "SESSION_RESET_FAILED");
      writeChecked(JSON.stringify(config), CONFIG_KEY, "CONFIG_WRITE_FAILED", "CONFIG_VERIFY_FAILED");
      setupOutcome = "SAVED";
      reply(200, "Đã lưu cấu hình trên thiết bị.", false);
      label("saved");
    } else reply(405, "Unsupported setup method.", false);
  } catch (ignored) {
    var code = ignored && Object.prototype.hasOwnProperty.call(ERRORS, ignored.setupCode) ? ignored.setupCode : "SETUP_ERROR";
    var status = statusCode(code);
    // Never serialize the submitted value, storage content or original exception.
    setupOutcome = code;
    reply(status, ERRORS[code] + "\nMã lỗi: " + code + "\nSetup Build 28. Không gửi token; chỉ gửi mã lỗi hoặc dòng [MKC-PTB-SETUP].", false);
    label(code);
  }
  // Read the result through a separate GET instead of rendering a POST response.
  // Only a fixed result code enters the URL; the form/token never does.
  if (setupOutcome && request.method === "POST" && request.url === ORIGIN + "/save") {
    response.status = 303;
    response.headers.Location = ORIGIN + "/status?code=" + setupOutcome;
    response.body = "";
  }
  $done({ response: response });
})();
