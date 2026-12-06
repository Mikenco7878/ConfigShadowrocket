// Local-only virtual HTTP page. Never forwards the form or credentials to a server.
(function () {
  var ORIGIN = "http://mkc-ptb-setup.invalid";
  var BACKEND = "https://mkc-photobooth.onrender.com";
  var CONFIG_KEY = "MKC_PTB_BACKEND_CONFIG_V1";
  var NONCE_KEY = "MKC_PTB_SETUP_NONCE_V1";
  var response = { status: 400, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" }, body: "Invalid setup request." };
  function reply(status, body, html) {
    response = { status: status, headers: {
      "Content-Type": html ? "text/html; charset=utf-8" : "text/plain; charset=utf-8",
      "Cache-Control": "no-store", "Pragma": "no-cache", "Referrer-Policy": "no-referrer",
      "X-Frame-Options": "DENY", "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'"
    }, body: body };
  }
  try {
    var request = typeof $request === "object" && $request ? $request : {};
    if (!/^http:\/\/mkc-ptb-setup\.invalid(?:\/(?:save|favicon\.ico)?)?$/.test(request.url || "")) {
      $done({}); return;
    }
    if (typeof $persistentStore === "undefined") throw new Error("Storage unavailable");
    var route = request.url.slice(ORIGIN.length) || "/";
    if (request.method === "GET" && route === "/favicon.ico") reply(204, "", false);
    else if (request.method === "GET" && route === "/") {
      var nonce = Date.now().toString(36) + Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
      if ($persistentStore.write(JSON.stringify({ value: nonce, expires: Date.now() + 600000 }), NONCE_KEY) === false) throw new Error("Storage failed");
      reply(200, '<!doctype html><html lang="vi"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
        '<title>MKC Photobooth</title><style>body{font:17px system-ui;max-width:560px;margin:36px auto;padding:20px;line-height:1.5}input,button{box-sizing:border-box;width:100%;padding:14px;font:inherit;margin:10px 0}button{background:#1456a0;color:white;border:0;border-radius:8px}</style>' +
        '<h1>Noel 4 ảnh</h1><p>Backend: ' + BACKEND + '</p>' +
        '<p>Nhập IMAGE_API_TOKEN lấy từ Environment của service Render. Token chỉ được lưu trên thiết bị này.</p>' +
        '<p>Profile trả ảnh đang thử nghiệm trên Locket. Sau khi lưu, chụp một ảnh để kiểm tra thông báo 1/4.</p>' +
        '<form method="post" action="/save"><input type="hidden" name="nonce" value="' + nonce + '">' +
        '<label for="token">Token backend MKC</label><input id="token" name="token" type="password" required minlength="32" maxlength="128" autocomplete="off" autocapitalize="off" spellcheck="false">' +
        '<button type="submit">Lưu cấu hình MKC</button></form></html>', true);
    } else if (request.method === "POST" && route === "/save") {
      var headers = request.headers || {}, type = "", browserOrigin = "";
      Object.keys(headers).forEach(function (key) {
        if (key.toLowerCase() === "content-type") type = String(headers[key]);
        if (key.toLowerCase() === "origin") browserOrigin = String(headers[key]);
      });
      if ((browserOrigin && browserOrigin !== ORIGIN) || !/^application\/x-www-form-urlencoded(?:\s*;|$)/i.test(type) ||
          typeof request.body !== "string" || request.body.length > 4096) throw new Error("Unsupported form");
      var fields = Object.create(null);
      request.body.split("&").forEach(function (part) {
        var index = part.indexOf("=");
        if (index < 0) throw new Error("Invalid form");
        var key = decodeURIComponent(part.slice(0, index).replace(/\+/g, " "));
        if (["nonce", "token"].indexOf(key) === -1 || Object.prototype.hasOwnProperty.call(fields, key)) throw new Error("Invalid field");
        fields[key] = decodeURIComponent(part.slice(index + 1).replace(/\+/g, " "));
      });
      var saved = JSON.parse($persistentStore.read(NONCE_KEY) || "null");
      if (!saved || typeof fields.nonce !== "string" || fields.nonce !== saved.value || !(saved.expires > Date.now())) {
        reply(403, "Phiên cấu hình đã hết hạn. Mở lại trang cấu hình.", false);
      } else if (typeof fields.token !== "string" || !/^[A-Za-z0-9_+/=-]{32,128}$/.test(fields.token)) {
        reply(400, "Token phải có 32–128 ký tự base64 hoặc base64url. Mở lại trang để nhập lại.", false);
      } else {
        // The request paths are observed in the user's metadata. The output URL
        // object is a compatibility candidate, not a verified native response.
        var urls = { outputUrl: "$MKC_PREVIEW_URL", output_url: "$MKC_PREVIEW_URL",
          imageUrl: "$MKC_PREVIEW_URL", image_url: "$MKC_PREVIEW_URL", url: "$MKC_PREVIEW_URL" };
        var candidate = Object.assign({}, urls, { status: 200, data: Object.assign({}, urls) });
        var config = { enabled: true, backend_origin: BACKEND, backend_token: fields.token,
          filter_path: ["data", "filter_id"], image_path: ["data", "image_url"], allow_image_url: true,
          response_profile_status: "compatibility-candidate-not-device-verified",
          response_template: { result: candidate } };
        if ($persistentStore.write("", NONCE_KEY) === false ||
            $persistentStore.write("", "MKC_PTB_ACTIVE_SESSION_V1") === false ||
            $persistentStore.write(JSON.stringify(config), CONFIG_KEY) === false) throw new Error("Storage failed");
        reply(200, "Đã lưu cấu hình trên thiết bị. Mở Locket, chọn Noel 4 ảnh và chụp thử một ảnh. Nếu lỗi, gửi dòng [MKC-PTB-BRIDGE] trong nhật ký script; không gửi token.", false);
      }
    } else reply(405, "Unsupported setup method.", false);
  } catch (ignored) {
    // No submitted value, token, URL, or exception is logged or echoed back.
    reply(400, "Không lưu được cấu hình. Mở lại trang và kiểm tra dữ liệu hoặc storage.", false);
  }
  $done({ response: response });
})();
