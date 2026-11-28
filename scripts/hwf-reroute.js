// Surge http-request script — Huawei Health watchface bridge (request side)
//
//   downloadinfo/query  -> rewritten to experience/apply for the configured faces
//   getresourcesign     -> operateType 0 -> 1 (only with signfix=true)
//
// Config comes from $argument, produced by the module's parameter table:
//   faces=<hitopId>-<productId>-<version>|<hitopId>-<productId>-<version>;precheck=true;signfix=false;allpaid=false
// (`:` is accepted as the field separator too.)
//
// The app sends form bodies as RAW "k=v&..." (no URL-encoding), so the form is
// parsed and rebuilt without any decode/encode step: licenseReq stays byte-identical.

const HWF_DEFAULT_FACES = '2183629533-3e660348253a4a56af00-2.1.1'; // JND491
const HWF_MARK_PREFIX = 'hwf-rerouted-';
const HWF_MARK_TTL_MS = 10 * 60 * 1000;

function hwfBool(value, fallback) {
  const v = String(value).toLowerCase();
  if (v === 'true' || v === '1' || v === 'yes' || v === 'on') return true;
  if (v === 'false' || v === '0' || v === 'no' || v === 'off') return false;
  return fallback;
}

function hwfParseConfig(raw) {
  const cfg = { faces: {}, allPaid: false, precheck: true, signFix: false };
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
    else if (key === 'signfix') cfg.signFix = hwfBool(value, false);
    else if (key === 'allpaid') cfg.allPaid = hwfBool(value, false);
  }
  // No faces= token at all (or no argument) -> the built-in default list.
  // An explicit empty faces= disables the bridge.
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

// The reroute is flagged per request so the response script can tell a bridged
// download from a genuine trial even if it only sees the original URL.
function hwfMarkKey(id) {
  const safe = String(id === undefined || id === null ? 'na' : id).replace(/[^A-Za-z0-9_-]/g, '_');
  return HWF_MARK_PREFIX + safe;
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

// Exact end-of-path match: "downloadinfo/query" must not also catch "downloadinfo/queryfree".
function hwfEndsWith(path, tail) {
  return path.length >= tail.length && path.slice(-tail.length) === tail;
}

(function main() {
  const req = $request || {};
  const url = req.url || '';
  const path = url.split('?')[0];
  const cfg = hwfParseConfig(typeof $argument !== 'undefined' ? $argument : undefined);

  if ((req.method || 'POST').toUpperCase() !== 'POST') return $done({});
  const isQuery = hwfEndsWith(path, '/tis/service/v2/downloadinfo/query');
  const isSign = hwfEndsWith(path, '/v2/service/resource/getresourcesign');
  if (!isQuery && !isSign) return $done({});

  // ---- getresourcesign: ask for a trial-type sign (signfix) ------------------
  if (isSign) {
    if (!cfg.signFix) return $done({});
    let j;
    try { j = JSON.parse(req.body || '{}'); } catch (e) { return $done({}); }
    const hid = j && j.hitopId !== undefined ? String(j.hitopId) : '';
    if (!hid || !cfg.faces[hid] || String(j.operateType) !== '0') return $done({});
    j.operateType = '1';
    const signBody = JSON.stringify(j);
    console.log('[hwf] getresourcesign ' + hid + ': operateType 0 -> 1');
    return $done({ headers: hwfHeadersForBody(req.headers, signBody), body: signBody });
  }

  // ---- downloadinfo/query -> experience/apply --------------------------------
  const pairs = hwfParseForm(req.body || '');
  const hitopId = hwfPick(pairs, 'hitopid');
  const licenseReq = hwfPick(pairs, 'licenseReq') || '';
  const face = hitopId ? cfg.faces[hitopId] : undefined;

  // Empty licenseReq is the H5 pre-check; unknown faces are left alone.
  if (!face || !licenseReq) return $done({});

  const out = [];
  const put = function (key, value) {
    if (value !== undefined && value !== null) out.push([key, String(value)]);
  };
  put('productId', face.productId);
  put('ver', hwfPick(pairs, 'version') !== undefined ? hwfPick(pairs, 'version')
    : (hwfPick(pairs, 'ver') !== undefined ? hwfPick(pairs, 'ver')
      : (face.version ? face.version : '1.6')));
  put('licenseReq', licenseReq);
  put('userId', hwfPick(pairs, 'userId'));
  put('emuiVersion', hwfPick(pairs, 'emuiVersion'));
  put('isZip', hwfPick(pairs, 'isZip') !== undefined ? hwfPick(pairs, 'isZip') : 'true');
  put('isFontGzip', hwfPick(pairs, 'isFontGzip') !== undefined ? hwfPick(pairs, 'isFontGzip') : 'true');
  put('hitopid', hitopId);
  put('type', hwfPick(pairs, 'type') !== undefined ? hwfPick(pairs, 'type') : '1');
  put('isVipVersion', hwfPick(pairs, 'isVipVersion') !== undefined ? hwfPick(pairs, 'isVipVersion') : '1');

  // Everything else the paid request carried (versionCode, screen, ...) stays, in its original order.
  const placed = {};
  for (let i = 0; i < out.length; i++) placed[out[i][0]] = true;
  for (let i = 0; i < pairs.length; i++) {
    if (!placed[pairs[i][0]]) {
      out.push(pairs[i]);
      placed[pairs[i][0]] = true;
    }
  }

  const newBody = hwfBuildForm(out);
  const newUrl = url.replace('/tis/service/v2/downloadinfo/query', '/tis/service/v2/experience/apply');
  try { $persistentStore.write(String(Date.now()), hwfMarkKey(req.id)); } catch (e) { /* marker only */ }
  console.log('[hwf] downloadinfo/query -> experience/apply for ' + hitopId);
  return $done({ url: newUrl, headers: hwfHeadersForBody(req.headers, newBody), body: newBody });
})();
