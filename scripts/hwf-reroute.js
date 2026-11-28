// Surge http-request script — Huawei Health watchface bridge (request side)
//
//   downloadinfo/query (native, with licenseReq) -> experience/apply for bridged faces
//   downloadinfo/queryfree (native, GET)         -> nothing, except the optional key export below
//   getresourcesign                           -> sign mode for a bridged download (see HWF sign modes below)
//
// Config comes from $argument, produced by the module's parameter table:
//   faces=<hitopId>-<productId>-<version>|<hitopId>-<productId>-<version>;precheck=true;sign=trial;auto=true
//   export=<hitopId>|<hitopId> (or *);export_pubkey=<SPKI RSA public key, hex or base64>
//   tamper=1 | 0   (off unless set; see below)
//
// sign modes (what the phone forwards to the band as TLV tag 8):
//   trial  ask the server for the try-out type (operateType 0 -> 1); the band then treats the face as a try-out
//   normal leave the request alone (operateType 0); the server answers for an unowned face however it answers
//   none   answer the request locally with an empty body, so no signature is attached at all
// (`:` is accepted as the field separator too.)
//
// tamper is an experiment, carried out by hwf-store.js: in the getresourcesign response of a bridged download it
// rewrites content.status "2" (try-out) to "1" or "0" and leaves contentSign as the server signed it. The phone
// forwards the whole response to the band without reading it, so whether the band still applies the face shows
// whether the band verifies the server signature. Without `tamper` the response is never modified.
//
// Key export (off unless `export` names the face and `export_pubkey` is set): a second license request is sent
// with a licenseReq of our own, carrying an RSA public key whose private half stays offline. The returned
// licenseResp is stashed under $request.id, and hwf-store.js adds it to the response JSON of the app's own request
// as an extra field `hwf_export_license` (ignored by the app, kept in full by the HAR export). It is also written to
// the request notes in short lines as a fallback (Surge abbreviates long note lines with <...N...>).
// licenseReq format = Android DRM client (HwDrmClient.generateLicenseReq): base64url(header) "." base64url(payload)
//   "." base64url(HMAC-SHA256(shareKey, header "." payload)), shareKey reversed from libdrmlib.so.
//
// Shared state in $persistentStore (plain names, no path separators):
//   hwf-face-<hitopId>    productId|version           learned by hwf-store.js from getDetailResourceInfo.do
//   hwf-bridge-<hitopId>  productId|version|timestamp set by hwf-store.js when the H5 pre-check was answered "not
//                                                   owned" and faked; consumed here by the next native download
//   hwf-sign-<hitopId>    timestamp                   set here when a download is bridged; scopes the sign fix
//   hwf-pre-<id>         hitopId|productId|isZip|timestamp  set here for an H5 pre-check (the response script cannot
//                                                   read the request body); consumed by hwf-store.js
//   hwf-rerouted-<id>     timestamp                   set here, consumed by hwf-store.js for the same $request.id
//   hwf-signreq-<id>      hitopId|signMode|timestamp  set here for the getresourcesign of a bridged download (modes trial and
//                                                   normal); consumed by hwf-store.js for the same $request.id
//   hwf-faceid-<id>       hitopId                     set here when a native download is bridged; consumed by hwf-store.js,
//                                                   which keeps the download address under hwf-downurl-<hitopId>
//   hwf-ids               hitopId|hitopId|…          every face a license was exported for; read by hwf-export-api.js
//   hwf-lictime-<hitopId> timestamp                  when the license was exported
//
// The app sends form bodies as RAW "k=v&..." (no URL-encoding), so forms are parsed
// and rebuilt without any decode/encode step: licenseReq stays byte-identical.

const HWF_VERSION = 12;
const HWF_DEFAULT_FACES = '2183629533-3e660348253a4a56af00-2.1.1'; // JND491
const HWF_MARK_TTL_MS = 10 * 60 * 1000;
const HWF_BRIDGE_TTL_MS = 30 * 60 * 1000;
const HWF_APPLY_PATH = '/tis/service/v2/experience/apply';
const HWF_EXPORT_WAIT_MS = 6000;
const HWF_NOTE_CHUNK = 96;      // Surge cuts a note line at ~190 chars; keep every line far below that
const HWF_SHARE_KEY = '9063a558b0b9170b45c9bbc0b6731f78559f5b622f49e33f8d9135c18e240dbe';

function hwfBool(value, fallback) {
  const v = String(value).toLowerCase();
  if (v === 'true' || v === '1' || v === 'yes' || v === 'on') return true;
  if (v === 'false' || v === '0' || v === 'no' || v === 'off') return false;
  return fallback;
}

function hwfSignMode(value) {
  const v = String(value).toLowerCase();
  if (v === 'none' || v === 'block') return 'none';
  if (v === 'normal' || v === 'false' || v === '0' || v === 'no') return 'normal';
  return 'trial'; // "", "trial", "true", "1", anything unknown
}

// The status value to write over "2" in the getresourcesign response; '' = the response is never modified.
// Only "1" and "0" switch it on: anything else (also a placeholder the module did not substitute) leaves it off.
function hwfTamperStatus(value) {
  const v = String(value === undefined || value === null ? '' : value).trim().toLowerCase();
  if (v === '0' || v === 'free') return '0';
  if (v === '1' || v === 'owned') return '1';
  return '';
}

function hwfParseConfig(raw) {
  const cfg = { faces: {}, auto: true, precheck: true, signMode: 'trial', tamperStatus: '', exportAll: false, exportFaces: {}, exportPub: '' };
  const text = typeof raw === 'string' ? raw.trim() : '';
  const faceTokens = [];
  const tokens = text.split(';');
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i].trim();
    if (!token) continue;
    const eq = token.indexOf('=');
    if (eq === -1) continue;
    const key = token.slice(0, eq).trim().toLowerCase();
    const value = token.slice(eq + 1).trim();
    if (key === 'faces') faceTokens.push(value);
    else if (key === 'precheck') cfg.precheck = hwfBool(value, true);
    else if (key === 'sign') cfg.signMode = hwfSignMode(value);
    else if (key === 'tamper') cfg.tamperStatus = hwfTamperStatus(value);
    else if (key === 'auto') cfg.auto = hwfBool(value, true);
    else if (key === 'export') {
      if (value === '*' || value === 'all') cfg.exportAll = true;
      else if (value === 'none' || value === 'off' || value === '-') cfg.exportFaces = {};
      else value.split('|').forEach(function (id) { id = id.trim(); if (id) cfg.exportFaces[id] = true; });
    } else if (key === 'export_pubkey') cfg.exportPub = hwfPubKeyB64(value);
  }
  // No faces= token at all (or no argument) -> the built-in default list.
  // An explicit empty faces= means "no explicitly listed face" (auto still applies).
  const items = (faceTokens.length ? faceTokens.join('|') : HWF_DEFAULT_FACES).split('|');
  for (let i = 0; i < items.length; i++) {
    const fields = items[i].split(/[:\-]/);
    const hitopId = fields[0].trim();
    const productId = fields.length > 1 ? fields[1].trim() : '';
    if (!hitopId || !productId) continue;
    cfg.faces[hitopId] = { productId: productId, version: fields.length > 2 ? fields[2].trim() : '' };
  }
  return cfg;
}

function hwfStoreRead(key) {
  try { return $persistentStore.read(key); } catch (e) { return null; }
}

function hwfStoreWrite(value, key) {
  try { $persistentStore.write(value, key); } catch (e) { /* state only */ }
}

// Read a "<value...>|<timestamp>" entry and delete it; null when absent or too old.
function hwfTakeStamped(key, ttlMs) {
  const raw = hwfStoreRead(key);
  if (raw === null || raw === undefined || raw === '') return null;
  hwfStoreWrite(null, key);
  const cut = raw.lastIndexOf('|');
  const stamp = parseInt(cut === -1 ? raw : raw.slice(cut + 1), 10);
  if (isFinite(stamp) && Date.now() - stamp > ttlMs) return null;
  return cut === -1 ? '' : raw.slice(0, cut);
}

// Whether a "<timestamp>" entry exists and is still young (not consumed).
function hwfIsFresh(key, ttlMs) {
  const stamp = parseInt(hwfStoreRead(key), 10);
  if (!isFinite(stamp)) return false;
  if (Date.now() - stamp > ttlMs) {
    hwfStoreWrite(null, key);
    return false;
  }
  return true;
}

function hwfSafeKey(prefix, id) {
  return prefix + String(id === undefined || id === null ? 'na' : id).replace(/[^A-Za-z0-9_-]/g, '_');
}

// Exact end-of-path match: "downloadinfo/query" must not also catch "downloadinfo/queryfree".
function hwfEndsWith(path, tail) {
  return path.length >= tail.length && path.slice(-tail.length) === tail;
}

function hwfParseForm(text) {
  const pairs = [];
  if (!text) return pairs;
  const parts = String(text).split('&');
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (!part) continue;
    const eq = part.indexOf('=');
    if (eq === -1) pairs.push([part, '']);
    else pairs.push([part.slice(0, eq), part.slice(eq + 1)]);
  }
  return pairs;
}

function hwfBuildForm(pairs) {
  const parts = [];
  for (let i = 0; i < pairs.length; i++) parts.push(pairs[i][0] + '=' + pairs[i][1]);
  return parts.join('&');
}

function hwfPick(pairs, key) {
  for (let i = 0; i < pairs.length; i++) if (pairs[i][0] === key) return pairs[i][1];
  return undefined;
}

// The H5 sends the literal string "undefined" when it has no productId yet.
function hwfUsable(value) {
  const v = String(value === undefined || value === null ? '' : value).trim();
  return v !== '' && v.toLowerCase() !== 'undefined' && v.toLowerCase() !== 'null' ? v : '';
}

function hwfUtf8Length(text) {
  let n = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff) { n += 4; i++; }
    else n += 3;
  }
  return n;
}

// Keep the original headers but make Content-Length agree with the new body.
function hwfHeadersForBody(headers, body) {
  const out = {};
  const src = headers && typeof headers === 'object' ? headers : {};
  let seen = false;
  Object.keys(src).forEach(function (key) {
    if (String(key).toLowerCase() === 'content-length') {
      out[key] = String(hwfUtf8Length(body));
      seen = true;
    } else {
      out[key] = src[key];
    }
  });
  if (!seen) out['Content-Length'] = String(hwfUtf8Length(body));
  return out;
}

function hwfAscii(text) {
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i) & 0xff;
  return out;
}

function hwfHex(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i++) out += (bytes[i] < 16 ? '0' : '') + bytes[i].toString(16);
  return out;
}

function hwfSha256(bytes) {
  const K = [0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2];
  const H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
  const l = bytes.length;
  const total = (((l + 9) + 63) >> 6) << 6;
  const m = new Uint8Array(total);
  m.set(bytes);
  m[l] = 0x80;
  const hi = Math.floor(l / 0x20000000), lo = (l << 3) >>> 0;
  m[total - 8] = (hi >>> 24) & 0xff; m[total - 7] = (hi >>> 16) & 0xff; m[total - 6] = (hi >>> 8) & 0xff; m[total - 5] = hi & 0xff;
  m[total - 4] = (lo >>> 24) & 0xff; m[total - 3] = (lo >>> 16) & 0xff; m[total - 2] = (lo >>> 8) & 0xff; m[total - 1] = lo & 0xff;
  const w = new Uint32Array(64);
  for (let off = 0; off < total; off += 64) {
    for (let i = 0; i < 16; i++) {
      const j = off + i * 4;
      w[i] = ((m[j] << 24) | (m[j + 1] << 16) | (m[j + 2] << 8) | m[j + 3]) >>> 0;
    }
    for (let i = 16; i < 64; i++) {
      const x = w[i - 15], y = w[i - 2];
      const s0 = ((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3);
      const s1 = ((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let a = H[0], b = H[1], c = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7];
    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const t1 = (h + S1 + ((e & f) ^ (~e & g)) + K[i] + w[i]) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const t2 = (S0 + ((a & b) ^ (a & c) ^ (b & c))) >>> 0;
      h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + b) >>> 0; H[2] = (H[2] + c) >>> 0; H[3] = (H[3] + d) >>> 0;
    H[4] = (H[4] + e) >>> 0; H[5] = (H[5] + f) >>> 0; H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + h) >>> 0;
  }
  const out = new Uint8Array(32);
  for (let i = 0; i < 8; i++) {
    out[i * 4] = (H[i] >>> 24) & 0xff; out[i * 4 + 1] = (H[i] >>> 16) & 0xff;
    out[i * 4 + 2] = (H[i] >>> 8) & 0xff; out[i * 4 + 3] = H[i] & 0xff;
  }
  return out;
}

function hwfHmacSha256(key, msg) {
  const k = key.length > 64 ? hwfSha256(key) : key;
  const inner = new Uint8Array(64 + msg.length), outer = new Uint8Array(96);
  for (let i = 0; i < 64; i++) { inner[i] = (k[i] || 0) ^ 0x36; outer[i] = (k[i] || 0) ^ 0x5c; }
  inner.set(msg, 64);
  outer.set(hwfSha256(inner), 64);
  return hwfSha256(outer);
}

// Standard base64 over bytes, then URL-safe alphabet; '=' padding kept (Android Base64 URL_SAFE|NO_WRAP).
function hwfB64url(bytes) {
  const tbl = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i], has1 = i + 1 < bytes.length, has2 = i + 2 < bytes.length;
    const b1 = has1 ? bytes[i + 1] : 0, b2 = has2 ? bytes[i + 2] : 0;
    out += tbl[b0 >> 2] + tbl[((b0 & 3) << 4) | (b1 >> 4)];
    out += has1 ? tbl[((b1 & 15) << 2) | (b2 >> 6)] : '=';
    out += has2 ? tbl[b2 & 63] : '=';
  }
  return out;
}

function hwfStamp() {
  const d = new Date();
  const p = function (n) { return (n < 10 ? '0' : '') + n; };
  return '' + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());
}

function hwfNonce() {
  let out = '';
  for (let i = 0; i < 6; i++) out += ('00000000' + (Math.floor(Math.random() * 0x100000000) >>> 0).toString(16)).slice(-8);
  return out;
}

function hwfBuildLicenseReq(keyId, pubB64) {
  const header = { version: '1.0', nonce: hwfNonce(), signAlg: 1 };
  const payload = { clientInfo: { clientTimestamp: hwfStamp(), clientVersion: '1.0', clientOSAPIVersion: 34, clientPubKey: pubB64 },
    contentInfo: { keyid: keyId } };
  const h = hwfB64url(hwfAscii(JSON.stringify(header)));
  const p = hwfB64url(hwfAscii(JSON.stringify(payload)));
  return h + '.' + p + '.' + hwfB64url(hwfHmacSha256(hwfAscii(HWF_SHARE_KEY), hwfAscii(h + '.' + p)));
}

// The module passes the key as hex (only 0-9a-f, so the parameter line stays simple); base64 is accepted too.
function hwfPubKeyB64(value) {
  const v = String(value).trim();
  if (!/^[0-9a-fA-F]+$/.test(v) || v.length % 2 !== 0) return v;
  const bytes = new Uint8Array(v.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(v.substr(i * 2, 2), 16);
  return hwfB64url(bytes).replace(/-/g, '+').replace(/_/g, '/');
}

// A face with an exported license, for the list the iPhone app reads (hwf-export-api.js)
function hwfRememberFace(hitopId) {
  const ids = String(hwfStoreRead('hwf-ids') || '').split('|').filter(Boolean);
  if (ids.indexOf(hitopId) === -1) ids.push(hitopId);
  hwfStoreWrite(ids.join('|'), 'hwf-ids');
  hwfStoreWrite(String(Date.now()), hwfSafeKey('hwf-lictime-', hitopId));
}

function hwfExportWanted(cfg, hitopId) {
  return !!cfg.exportPub && !!hitopId && (cfg.exportAll || cfg.exportFaces[hitopId] === true);
}

// A short banner on the phone for the sign experiments (never for the default trial flow).
function hwfNotify(title, subtitle, text) {
  try {
    if (typeof $notification !== 'undefined' && $notification && typeof $notification.post === 'function') {
      $notification.post(title, subtitle, text);
    }
  } catch (e) { /* a failed banner must not touch the request */ }
}

function hwfHeader(headers, name) {
  const src = headers && typeof headers === 'object' ? headers : {};
  const keys = Object.keys(src);
  for (let i = 0; i < keys.length; i++) if (keys[i].toLowerCase() === name) return src[keys[i]];
  return undefined;
}

function hwfExportHeaders(headers) {
  const out = {};
  const src = headers && typeof headers === 'object' ? headers : {};
  Object.keys(src).forEach(function (key) {
    const lk = key.toLowerCase();
    if (lk === 'content-length' || lk === 'host') return;
    out[key] = src[key];
  });
  out['x-hwf-export'] = '1'; // marks our own request so this script never acts on it again
  return out;
}

// Surge abbreviates long note lines, so a long value is logged as numbered 96-character parts.
function hwfLogLong(label, text) {
  const total = Math.max(1, Math.ceil(text.length / HWF_NOTE_CHUNK));
  for (let i = 0; i < total; i++) {
    console.log(label + ' part ' + (i + 1) + '/' + total + ' ' + text.substr(i * HWF_NOTE_CHUNK, HWF_NOTE_CHUNK));
  }
}

// Send the side request and call proceed() exactly once, whether or not it answers in time.
function hwfRunExport(spec, hitopId, proceed, exportKey) {
  let finished = false;
  const finish = function () { if (finished) return; finished = true; proceed(); };
  const timer = setTimeout(finish, HWF_EXPORT_WAIT_MS);
  const done = function (error, response, data) {
    if (finished) return;
    if (typeof clearTimeout === 'function') clearTimeout(timer);
    hwfStoreWrite(null, exportKey);
    if (error) {
      console.log('[hwf-export] ' + hitopId + ' side request failed: ' + error);
    } else {
      try {
        const j = JSON.parse(data);
        const lic = j.licenseResp || '';
        console.log('[hwf-export] ' + hitopId + ' resultcode=' + j.resultcode + ' resultinfo=' + j.resultinfo + ' licenseResp length=' + lic.length);
        if (lic) {
          hwfStoreWrite(lic, hwfSafeKey('hwf-license-', hitopId)); // also kept on the phone
          hwfRememberFace(hitopId);
          hwfStoreWrite(lic, exportKey);                            // picked up by hwf-store.js for this request id
          hwfLogLong('[hwf-export] ' + hitopId + ' licenseResp', lic);
        } else {
          hwfStoreWrite(null, exportKey);
        }
      } catch (e) {
        hwfLogLong('[hwf-export] ' + hitopId + ' non-JSON reply', String(data).slice(0, 600));
      }
    }
    finish();
  };
  try {
    if (typeof $httpClient === 'undefined') { finish(); return; }
    if (spec.method === 'GET') $httpClient.get({ url: spec.url, headers: spec.headers, timeout: 5 }, done);
    else $httpClient.post({ url: spec.url, headers: spec.headers, body: spec.body, timeout: 5 }, done);
  } catch (e) {
    console.log('[hwf-export] ' + hitopId + ' could not start: ' + e);
    finish();
  }
}

(function main() {
  const req = $request || {};
  const url = req.url || '';
  const method = (req.method || 'POST').toUpperCase();
  const path = url.split('?')[0];
  const cfg = hwfParseConfig(typeof $argument !== 'undefined' ? $argument : undefined);

  const isQuery = hwfEndsWith(path, '/tis/service/v2/downloadinfo/query');
  const isSign = hwfEndsWith(path, '/v2/service/resource/getresourcesign');
  const isFree = hwfEndsWith(path, '/tis/service/v2/downloadinfo/queryfree');
  if (!isQuery && !isSign && !isFree) return $done({});
  if (hwfHeader(req.headers, 'x-hwf-export') !== undefined) return $done({}); // our own side request

  // One line per matched request (visible in the request notes): version and effective configuration.
  // Only `faces`, `precheck`, `sign`, `auto` are read; `allpaid`/`signfix` from an older module are ignored,
  // so values saved with that module cannot switch the bridge off.
  console.log('[hwf v' + HWF_VERSION + '] request ' + (isSign ? 'getresourcesign' : isFree ? 'downloadinfo/queryfree' : 'downloadinfo/query') +
    ' auto=' + cfg.auto + ' sign=' + cfg.signMode + ' faces=' + Object.keys(cfg.faces).length +
    ' export=' + (cfg.exportAll ? '*' : Object.keys(cfg.exportFaces).join('|') || 'off') + (cfg.exportPub ? '+key' : '') +
    ' tamper=' + (cfg.tamperStatus ? 'status-' + cfg.tamperStatus : 'off'));

  // ---- downloadinfo/queryfree: free face, nothing to bridge; only the optional key export ----
  if (isFree) {
    const freePairs = hwfParseForm(url.split('?')[1]);
    const freeId = hwfPick(freePairs, 'hitopid');
    if (method !== 'GET' || !freeId || !hwfPick(freePairs, 'licenseReq') || !hwfExportWanted(cfg, freeId)) return $done({});
    const freeOut = freePairs.map(function (kv) {
      return kv[0] === 'licenseReq' ? ['licenseReq', hwfBuildLicenseReq(freeId + (hwfPick(freePairs, 'type') || '1'), cfg.exportPub)] : kv;
    });
    console.log('[hwf-export] ' + freeId + ': asking a license for our own key (queryfree)');
    hwfRunExport({ method: 'GET', url: url.split('?')[0] + '?' + hwfBuildForm(freeOut), headers: hwfExportHeaders(req.headers) }, freeId,
      function () { $done({}); }, hwfSafeKey('hwf-export-', req.id));
    return;
  }

  // ---- getresourcesign: ask for the sign type the server issues for an unowned face ----
  // The phone does not read this response; it forwards it verbatim to the band (TLV tag 8). By default the
  // response is never modified (hwf-store.js only logs the status the server issued); with `tamper` it is an experiment.
  if (isSign) {
    if (method !== 'POST') return $done({});
    let j;
    try { j = JSON.parse(req.body || '{}'); } catch (e) { return $done({}); }
    const hid = j && j.hitopId !== undefined ? String(j.hitopId) : '';
    if (!hid || String(j.operateType) !== '0') return $done({});
    if (!hwfIsFresh(hwfSafeKey('hwf-sign-', hid), HWF_MARK_TTL_MS)) return $done({});
    if (cfg.signMode === 'none') {
      // Empty body: the app caches nothing as the signature and sends the command without TLV tag 8.
      console.log('[hwf v' + HWF_VERSION + '] getresourcesign ' + hid + ': answered locally with an empty body');
      hwfNotify('HWF sign ' + hid + ': no signature sent', 'getresourcesign answered locally with an empty body',
        'trial_sign=none. Watch the band: applied? still there after 10 min?');
      return $done({ response: { status: 200, headers: { 'Content-Type': 'application/json;charset=UTF-8' }, body: '' } });
    }
    // Tell hwf-store.js which face this is: the response script cannot read the request body.
    hwfStoreWrite(hid + '|' + cfg.signMode + '|' + String(Date.now()), hwfSafeKey('hwf-signreq-', req.id));
    if (cfg.signMode === 'normal') {
      console.log('[hwf v' + HWF_VERSION + '] getresourcesign ' + hid + ': request left as sent (operateType 0)');
      return $done({});
    }
    j.operateType = '1';
    const signBody = JSON.stringify(j);
    console.log('[hwf] getresourcesign ' + hid + ': operateType 0 -> 1 (bridged install)');
    return $done({ headers: hwfHeadersForBody(req.headers, signBody), body: signBody });
  }

  // ---- downloadinfo/query ----------------------------------------------------
  const isGet = method === 'GET';
  const pairs = hwfParseForm(isGet ? url.split('?')[1] : (req.body || ''));
  const hitopId = hwfPick(pairs, 'hitopid');
  const licenseReq = hwfPick(pairs, 'licenseReq') || '';
  if (!licenseReq) {
    // H5 pre-check. An http-response script cannot read the request body, so hand over what it needs
    // under $request.id (stable between the paired http-request and http-response scripts).
    if (method === 'POST' && hitopId) {
      hwfStoreWrite([hitopId, hwfUsable(hwfPick(pairs, 'productId')), hwfPick(pairs, 'isZip') || '', Date.now()].join('|'),
        hwfSafeKey('hwf-pre-', req.id));
    }
    return $done({});
  }

  const listed = cfg.faces[hitopId];
  // The H5 pre-check for this face was answered "not owned" a moment ago; only then may an
  // unlisted face be bridged, so purchased faces and real trials are never touched.
  let bridged = [];
  if (!listed) {
    if (!cfg.auto) return $done({});
    const bridgeRaw = hwfTakeStamped(hwfSafeKey('hwf-bridge-', hitopId), HWF_BRIDGE_TTL_MS);
    if (bridgeRaw === null) return $done({});
    bridged = bridgeRaw.split('|');
  }

  const learned = String(hwfStoreRead(hwfSafeKey('hwf-face-', hitopId)) || '').split('|');
  const productId = hwfUsable(hwfPick(pairs, 'productId')) || hwfUsable(listed && listed.productId) ||
    hwfUsable(bridged[0]) || hwfUsable(learned[0]);
  if (!productId) {
    console.log('[hwf] no productId for ' + hitopId + ': request left untouched');
    return $done({});
  }
  const version = hwfUsable(hwfPick(pairs, 'version')) || hwfUsable(hwfPick(pairs, 'ver')) ||
    hwfUsable(listed && listed.version) || hwfUsable(bridged[1]) || hwfUsable(learned[1]) || '1.6';

  const out = [];
  const put = function (key, value) {
    if (value !== undefined && value !== null && value !== '') out.push([key, String(value)]);
  };
  put('productId', productId);
  put('ver', version);
  put('licenseReq', licenseReq);
  put('userId', hwfPick(pairs, 'userId'));
  put('emuiVersion', hwfPick(pairs, 'emuiVersion'));
  put('isZip', hwfPick(pairs, 'isZip') !== undefined ? hwfPick(pairs, 'isZip') : 'true');
  put('isFontGzip', hwfPick(pairs, 'isFontGzip') !== undefined ? hwfPick(pairs, 'isFontGzip') : 'true');
  put('hitopid', hitopId);
  put('type', hwfPick(pairs, 'type') !== undefined ? hwfPick(pairs, 'type') : '1');
  put('isVipVersion', hwfPick(pairs, 'isVipVersion') !== undefined ? hwfPick(pairs, 'isVipVersion') : '1');

  // Everything else the paid request carried (screen, versionCode, ...) stays, in its original order.
  const placed = {};
  for (let i = 0; i < out.length; i++) placed[out[i][0]] = true;
  for (let i = 0; i < pairs.length; i++) {
    if (!placed[pairs[i][0]]) {
      out.push(pairs[i]);
      placed[pairs[i][0]] = true;
    }
  }

  const form = hwfBuildForm(out);
  const base = url.split('?')[0];
  const applyPath = base.replace('/tis/service/v2/downloadinfo/query', HWF_APPLY_PATH);
  hwfStoreWrite(String(Date.now()), hwfSafeKey('hwf-sign-', hitopId));
  hwfStoreWrite(String(Date.now()), hwfSafeKey('hwf-rerouted-', req.id));
  hwfStoreWrite(hitopId, hwfSafeKey('hwf-faceid-', req.id));   // hwf-store.js keeps the download address for this face
  console.log('[hwf] downloadinfo/query -> experience/apply for ' + hitopId + ' (' + productId + ', ver ' + version + ')');

  const result = isGet ? { url: applyPath + '?' + form }
    : { url: applyPath, headers: hwfHeadersForBody(req.headers, form), body: form };
  if (!hwfExportWanted(cfg, hitopId)) return $done(result);
  const exportBody = hwfBuildForm(out.map(function (kv) {
    return kv[0] === 'licenseReq' ? ['licenseReq', hwfBuildLicenseReq(hitopId + (hwfPick(pairs, 'type') || '1'), cfg.exportPub)] : kv;
  }));
  console.log('[hwf-export] ' + hitopId + ': asking a license for our own key (experience/apply)');
  hwfRunExport({ method: 'POST', url: applyPath, headers: hwfExportHeaders(req.headers), body: exportBody }, hitopId,
    function () { $done(result); }, hwfSafeKey('hwf-export-', req.id));
})();
