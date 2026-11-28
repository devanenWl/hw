// Surge http-request script — Huawei Health watchface bridge (request side)
//
//   downloadinfo/query (native, with licenseReq) -> experience/apply for bridged faces
//   getresourcesign                           -> sign mode for a bridged download (see HWF sign modes below)
//
// Config comes from $argument, produced by the module's parameter table:
//   faces=<hitopId>-<productId>-<version>|<hitopId>-<productId>-<version>;precheck=true;sign=trial;auto=true
//
// sign modes (what the phone forwards to the band as TLV tag 8):
//   trial  ask the server for the try-out type (operateType 0 -> 1); the band then treats the face as a try-out
//   normal leave the request alone (operateType 0); the server answers for an unowned face however it answers
//   none   answer the request locally with an empty body, so no signature is attached at all
// (`:` is accepted as the field separator too.)
//
// Shared state in $persistentStore (plain names, no path separators):
//   hwf-face-<hitopId>    productId|version           learned by hwf-store.js from getDetailResourceInfo.do
//   hwf-bridge-<hitopId>  productId|version|timestamp set by hwf-store.js when the H5 pre-check was answered "not
//                                                   owned" and faked; consumed here by the next native download
//   hwf-sign-<hitopId>    timestamp                   set here when a download is bridged; scopes the sign fix
//   hwf-pre-<id>         hitopId|productId|isZip|timestamp  set here for an H5 pre-check (the response script cannot
//                                                   read the request body); consumed by hwf-store.js
//   hwf-rerouted-<id>     timestamp                   set here, consumed by hwf-store.js for the same $request.id
//
// The app sends form bodies as RAW "k=v&..." (no URL-encoding), so forms are parsed
// and rebuilt without any decode/encode step: licenseReq stays byte-identical.

const HWF_VERSION = 5;
const HWF_DEFAULT_FACES = '2183629533-3e660348253a4a56af00-2.1.1'; // JND491
const HWF_MARK_TTL_MS = 10 * 60 * 1000;
const HWF_BRIDGE_TTL_MS = 30 * 60 * 1000;
const HWF_APPLY_PATH = '/tis/service/v2/experience/apply';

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

function hwfParseConfig(raw) {
  const cfg = { faces: {}, auto: true, precheck: true, signMode: 'trial' };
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
    else if (key === 'auto') cfg.auto = hwfBool(value, true);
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

(function main() {
  const req = $request || {};
  const url = req.url || '';
  const method = (req.method || 'POST').toUpperCase();
  const path = url.split('?')[0];
  const cfg = hwfParseConfig(typeof $argument !== 'undefined' ? $argument : undefined);

  const isQuery = hwfEndsWith(path, '/tis/service/v2/downloadinfo/query');
  const isSign = hwfEndsWith(path, '/v2/service/resource/getresourcesign');
  if (!isQuery && !isSign) return $done({});

  // One line per matched request (visible in the request notes): version and effective configuration.
  // Only `faces`, `precheck`, `sign`, `auto` are read; `allpaid`/`signfix` from an older module are ignored,
  // so values saved with that module cannot switch the bridge off.
  console.log('[hwf v' + HWF_VERSION + '] request ' + (isSign ? 'getresourcesign' : 'downloadinfo/query') +
    ' auto=' + cfg.auto + ' sign=' + cfg.signMode + ' faces=' + Object.keys(cfg.faces).length);

  // ---- getresourcesign: ask for the sign type the server issues for an unowned face ----
  // The phone does not read this response; it forwards it verbatim to the band (TLV tag 8),
  // which verifies the signature itself, so the response must stay untouched.
  if (isSign) {
    if (cfg.signMode === 'normal' || method !== 'POST') return $done({});
    let j;
    try { j = JSON.parse(req.body || '{}'); } catch (e) { return $done({}); }
    const hid = j && j.hitopId !== undefined ? String(j.hitopId) : '';
    if (!hid || String(j.operateType) !== '0') return $done({});
    if (!hwfIsFresh(hwfSafeKey('hwf-sign-', hid), HWF_MARK_TTL_MS)) return $done({});
    if (cfg.signMode === 'none') {
      // Empty body: the app caches nothing as the signature and sends the command without TLV tag 8.
      console.log('[hwf v' + HWF_VERSION + '] getresourcesign ' + hid + ': answered locally with an empty body');
      return $done({ response: { status: 200, headers: { 'Content-Type': 'application/json;charset=UTF-8' }, body: '' } });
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
  console.log('[hwf] downloadinfo/query -> experience/apply for ' + hitopId + ' (' + productId + ', ver ' + version + ')');

  if (isGet) return $done({ url: applyPath + '?' + form });
  return $done({ url: applyPath, headers: hwfHeadersForBody(req.headers, form), body: form });
})();
