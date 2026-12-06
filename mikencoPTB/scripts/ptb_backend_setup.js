// Local-only virtual HTTP page. Never forwards the form or credentials to a server.
(function () {
  var ORIGIN = "http://mkc-ptb-setup.invalid";
  var BACKEND = "https://mkc-photobooth.onrender.com";
  var CONFIG_KEY = "MKC_PTB_BACKEND_CONFIG_V1";
  var NONCE_KEY = "MKC_PTB_SETUP_NONCE_V1";
  var BUILD = "20261206_m0_m1_16";
  var ERRORS = {
    STORAGE_UNAVAILABLE: "Shadowrocket chưa cung cấp storage cho script.",
    NONCE_WRITE_FAILED: "Không ghi được phiên cấu hình. Mở lại trang.",
    NONCE_READ_FAILED: "Không đọc lại được phiên cấu hình. Mở lại trang.",
    NONCE_INVALID: "Phiên cấu hình đã hết hạn hoặc không khớp. Mở lại trang.",
    FORM_ORIGIN: "Nguồn gửi form không hợp lệ. Mở trang cấu hình trực tiếp trong Safari.",
    FORM_CONTENT_TYPE: "Form không đúng định dạng. Mở lại trang cấu hình.",
    FORM_BODY_MISSING: "Script không nhận được nội dung form. Kiểm tra M2 Build 16 và tải lại script.",
    FORM_BODY_UNSUPPORTED: "Kiểu nội dung form chưa được hỗ trợ.",
    FORM_TOO_LARGE: "Nội dung form vượt giới hạn.",
    FORM_INVALID: "Nội dung form không hợp lệ. Mở lại trang cấu hình.",
    TOKEN_INVALID: "Token phải có 32–128 ký tự base64 hoặc base64url.",
    NONCE_INVALIDATE_FAILED: "Không khóa được phiên cấu hình sau khi gửi. Mở lại trang.",
    SESSION_RESET_FAILED: "Không đặt lại được phiên chụp trong storage.",
    CONFIG_WRITE_FAILED: "Không ghi được cấu hình vào storage.",
    CONFIG_VERIFY_FAILED: "Đã gọi ghi nhưng chưa đọc lại được cấu hình đúng từ storage.",
    SETUP_ERROR: "Không lưu được cấu hình. Gửi mã lỗi này để kiểm tra."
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
  try {
    var request = typeof $request === "object" && $request ? $request : {};
    if (!/^http:\/\/mkc-ptb-setup\.invalid(?:\/(?:save|favicon\.ico)?)?$/.test(request.url || "")) {
      $done({}); return;
    }
    if (typeof $persistentStore === "undefined" || !$persistentStore ||
        typeof $persistentStore.read !== "function" || typeof $persistentStore.write !== "function") stop("STORAGE_UNAVAILABLE");
    var route = request.url.slice(ORIGIN.length) || "/";
    if (request.method === "GET" && route === "/favicon.ico") reply(204, "", false);
    else if (request.method === "GET" && route === "/") {
      var nonce = Date.now().toString(36) + Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
      writeChecked(JSON.stringify({ value: nonce, expires: Date.now() + 600000 }), NONCE_KEY, "NONCE_WRITE_FAILED", "NONCE_READ_FAILED");
      reply(200, '<!doctype html><html lang="vi"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
        '<title>MKC Photobooth</title><style>body{font:17px system-ui;max-width:560px;margin:36px auto;padding:20px;line-height:1.5}input,button{box-sizing:border-box;width:100%;padding:14px;font:inherit;margin:10px 0}button{background:#1456a0;color:white;border:0;border-radius:8px}</style>' +
        '<h1>Noel 4 ảnh</h1><p>Setup Build 16</p><p>Backend: ' + BACKEND + '</p>' +
        '<p>Nhập IMAGE_API_TOKEN lấy từ Environment của service Render. Token chỉ được lưu trên thiết bị này.</p>' +
        '<p>Profile trả ảnh đang thử nghiệm trên Locket. Sau khi lưu, chụp một ảnh để kiểm tra thông báo 1/4.</p>' +
        '<form method="post" action="/save"><input type="hidden" name="nonce" value="' + nonce + '">' +
        '<label for="token">Token backend MKC</label><input id="token" name="token" type="password" required minlength="32" maxlength="128" autocomplete="off" autocapitalize="off" spellcheck="false">' +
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
        if (["nonce", "token"].indexOf(key) === -1 || Object.prototype.hasOwnProperty.call(fields, key)) stop("FORM_INVALID");
        fields[key] = value;
      });
      var saved;
      try { saved = JSON.parse($persistentStore.read(NONCE_KEY) || "null"); } catch (ignored) { stop("NONCE_READ_FAILED"); }
      if (!saved || typeof fields.nonce !== "string" || fields.nonce !== saved.value || !(saved.expires > Date.now())) {
        stop("NONCE_INVALID");
      }
      // Ignore accidental surrounding whitespace from copying the Render value.
      if (typeof fields.token === "string") fields.token = fields.token.trim();
      if (typeof fields.token !== "string" || !/^[A-Za-z0-9_+/=-]{32,128}$/.test(fields.token)) stop("TOKEN_INVALID");
      // The request paths are observed in the user's metadata. The output URL
      // object is a compatibility candidate, not a verified native response.
      var urls = { outputUrl: "$MKC_PREVIEW_URL", output_url: "$MKC_PREVIEW_URL",
        imageUrl: "$MKC_PREVIEW_URL", image_url: "$MKC_PREVIEW_URL", url: "$MKC_PREVIEW_URL" };
      var candidate = Object.assign({}, urls, { status: 200, data: Object.assign({}, urls) });
      var config = { enabled: true, backend_origin: BACKEND, backend_token: fields.token,
        filter_path: ["data", "filter_id"], image_path: ["data", "image_url"], allow_image_url: true,
        response_profile_status: "compatibility-candidate-not-device-verified",
        response_template: { result: candidate } };
      // Non-empty JSON sentinels avoid relying on host-specific empty writes.
      writeChecked("null", NONCE_KEY, "NONCE_INVALIDATE_FAILED", "NONCE_INVALIDATE_FAILED");
      writeChecked("null", "MKC_PTB_ACTIVE_SESSION_V1", "SESSION_RESET_FAILED", "SESSION_RESET_FAILED");
      writeChecked(JSON.stringify(config), CONFIG_KEY, "CONFIG_WRITE_FAILED", "CONFIG_VERIFY_FAILED");
      reply(200, "Đã lưu cấu hình trên thiết bị. Mở Locket, chọn Noel 4 ảnh và chụp thử một ảnh. Nếu lỗi, gửi dòng [MKC-PTB-BRIDGE] trong nhật ký script; không gửi token.", false);
      label("saved");
    } else reply(405, "Unsupported setup method.", false);
  } catch (ignored) {
    var code = ignored && Object.prototype.hasOwnProperty.call(ERRORS, ignored.setupCode) ? ignored.setupCode : "SETUP_ERROR";
    var status = code === "NONCE_INVALID" || code === "FORM_ORIGIN" ? 403 :
      /^(?:FORM_|TOKEN_)/.test(code) ? 400 : 500;
    // Never serialize the submitted value, storage content or original exception.
    reply(status, ERRORS[code] + "\nMã lỗi: " + code + "\nSetup Build 16. Không gửi token; chỉ gửi mã lỗi hoặc dòng [MKC-PTB-SETUP].", false);
    label(code);
  }
  $done({ response: response });
})();
