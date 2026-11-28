// Surge http-response script — Huawei Health watchface bridge (response side)
//
//   downloadinfo/query (H5 pre-check) : for a face the server does NOT own-answer, reply "purchased" with a
//                                      non-empty downUrl so the H5 hands the install to the native app, and
//                                      remember the product for the native download that follows
//   experience/apply                 : add the fields of a downloadinfo/query response
//   experience/apply, downloadinfo/queryfree : add `hwf_export_license` = license issued for our own key (key export)
//   getDetailResourceInfo.do         : learn hitopId -> productId|version (nothing is modified)
//   getBuySourceByIds                : isOrdered 0 -> 1 for the configured faces (HERE 1 = purchased)
//   getresourcesign (bridged download): log the status the server issued; pass the body through unchanged. With
//                                      `tamper`, an experiment: content.status "2" -> "1"/"0", contentSign untouched
//   experience/apply, downloadinfo/queryfree : remember the download address of the encrypted file under
//                                      hwf-downurl-<hitopId> (the iPhone app fetches the file itself and decrypts it)
//
// How the H5 store decides (watchFace bundle X59PCZNHRmi_WjPs8Iot1w, WatchDial.vue):
//   querySingleDialHasBuy():  Query response isOrdered === "0"  -> addBuyHistory  (button becomes "install")
//   downLoadInstallDial():    y = getPayDialDownloadInfo(); if (y.fileUrl) -> native install; else -> order/add
//   getPayDialDownloadInfo(): fileUrl = downUrl || ""             -> the pre-check needs a non-empty downUrl
// The pre-check carries an empty licenseReq, so no real URL exists at that point; on DRM builds the value is
// never used (the native app asks downloadinfo/query again with a real licenseReq).
//
// isOrdered has TWO opposite encodings (Huawei Health 17.0.10.300 + H5 constants):
//   getBuySourceByIds (entitlement lookup): 1 = purchased
//   downloadinfo/query response: "0" = purchased (H5: isOrdered === "0"; Android: enum m0 ORDERED("0"))
//
// Shared state in $persistentStore (plain names, no path separators):
//   hwf-face-<hitopId>    productId|version           learned here from getDetailResourceInfo.do
//   hwf-bridge-<hitopId>  productId|version|timestamp set here when a pre-check is faked; consumed by hwf-reroute.js
//   hwf-pre-<id>         hitopId|productId|isZip|timestamp  set by hwf-reroute.js for an H5 pre-check (its body is not
//                                                   readable here); consumed by fixPrecheck()
//   hwf-rerouted-<id>     timestamp                   set by hwf-reroute.js; consumed here for the same $request.id
//   hwf-export-<id>       licenseResp JWT             set by hwf-reroute.js (key export); consumed here for the same $request.id
//   hwf-signreq-<id>      hitopId|signMode|timestamp  set by hwf-reroute.js for the getresourcesign of a bridged download;
//                                                   consumed here for the same $request.id
//   hwf-faceid-<id>       hitopId                     set by hwf-reroute.js for a bridged download; consumed here
//   hwf-downurl-<hitopId> downUrl                      kept here for a face whose license was exported (read by hwf-export-api.js)
//   hwf-title-<hitopId>  title (English)              learned here from getDetailResourceInfo.do, for the iPhone app's list
//
// Config comes from $argument, produced by the module's parameter table:
//   faces=<hitopId>-<productId>-<version>|...;precheck=true;auto=true;tamper=1   (`sign` is read by hwf-reroute.js only)
// tamper: the status written over "2" in the getresourcesign response ("1" or "0"); missing/off = never modify it.

const HWF_VERSION = 13;
const HWF_DEFAULT_FACES = '2183629533-3e660348253a4a56af00-2.1.1'; // JND491
const HWF_MARK_TTL_MS = 10 * 60 * 1000;
const HWF_PRE_TTL_MS = 2 * 60 * 1000;
const HWF_BRIDGE_TTL_MS = 30 * 60 * 1000;
const HWF_ENTITLED_VALUE = 1;   // getBuySourceByIds
const HWF_QUERY_ORDERED = '0';  // downloadinfo/query response
const HWF_PLACEHOLDER_URL = 'https://hwf-bridge.invalid/download'; // non-empty, never fetched on DRM builds

function hwfBool(value, fallback) {
  const v = String(value).toLowerCase();
  if (v === 'true' || v === '1' || v === 'yes' || v === 'on') return true;
  if (v === 'false' || v === '0' || v === 'no' || v === 'off') return false;
  return fallback;
}

// Same rule as hwfTamperStatus() in hwf-reroute.js: only "1" and "0" switch the experiment on.
function hwfTamperStatus(value) {
  const v = String(value === undefined || value === null ? '' : value).trim().toLowerCase();
  if (v === '0' || v === 'free') return '0';
  if (v === '1' || v === 'owned') return '1';
  return '';
}

function hwfParseConfig(raw) {
  const cfg = { faces: {}, auto: true, precheck: true, tamperStatus: '' }; // the sign request is handled by hwf-reroute.js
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
    else if (key === 'auto') cfg.auto = hwfBool(value, true);
    else if (key === 'tamper') cfg.tamperStatus = hwfTamperStatus(value);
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

// A short banner on the phone for the sign experiments (never for the default trial flow).
function hwfNotify(title, subtitle, text) {
  try {
    if (typeof $notification !== 'undefined' && $notification && typeof $notification.post === 'function') {
      $notification.post(title, subtitle, text);
    }
  } catch (e) { /* a failed banner must not touch the response */ }
}

function hwfStoreRead(key) {
  try { return $persistentStore.read(key); } catch (e) { return null; }
}

function hwfStoreWrite(value, key) {
  try { return $persistentStore.write(value, key); } catch (e) { return false; }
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

function hwfSafeKey(prefix, id) {
  return prefix + String(id === undefined || id === null ? 'na' : id).replace(/[^A-Za-z0-9_-]/g, '_');
}

// Consume the flag written by the request script for this request id (a timestamp, fresh for HWF_MARK_TTL_MS).
function hwfTakeMark(id) {
  const key = hwfSafeKey('hwf-rerouted-', id);
  const raw = hwfStoreRead(key);
  if (raw === null || raw === undefined || raw === '') return false;
  hwfStoreWrite(null, key);
  const stamp = parseInt(raw, 10);
  return !(isFinite(stamp) && Date.now() - stamp > HWF_MARK_TTL_MS);
}

// Same, for a text value stashed by the request script for this request id.
function hwfTakeText(id) {
  const key = hwfSafeKey('hwf-export-', id);
  const raw = hwfStoreRead(key);
  if (raw === null || raw === undefined || raw === '') return '';
  hwfStoreWrite(null, key);
  return String(raw);
}

// Exact end-of-path match: "downloadinfo/query" must not also catch "downloadinfo/queryfree".
function hwfEndsWith(path, tail) {
  return path.length >= tail.length && path.slice(-tail.length) === tail;
}

// The H5 sends the literal string "undefined" when it has no productId yet.
function hwfUsable(value) {
  const v = String(value === undefined || value === null ? '' : value).trim();
  return v !== '' && v.toLowerCase() !== 'undefined' && v.toLowerCase() !== 'null' ? v : '';
}

(function main() {
  const resp = $response;
  const req = $request || {};
  if (!resp || typeof resp.body !== 'string' || !resp.body) return $done({});
  const path = (req.url || '').split('?')[0];
  const cfg = hwfParseConfig(typeof $argument !== 'undefined' ? $argument : undefined);

  const isApply = hwfEndsWith(path, '/tis/service/v2/experience/apply');
  const isQuery = hwfEndsWith(path, '/tis/service/v2/downloadinfo/query');
  const isBuy = hwfEndsWith(path, '/tis/service/v2/getBuySourceByIds');
  const isFree = hwfEndsWith(path, '/tis/service/v2/downloadinfo/queryfree');
  const isDetail = hwfEndsWith(path, '/v2/getDetailResourceInfo.do');
  const isSign = hwfEndsWith(path, '/v2/service/resource/getresourcesign');

  // One line per matched response (visible in the request notes): version and effective configuration.
  // Only `faces`, `precheck`, `sign`, `auto`, `tamper` are read; `allpaid`/`signfix` from an older module are ignored,
  // so values saved with that module cannot switch the bridge off.
  console.log('[hwf v' + HWF_VERSION + '] response ' + (isApply ? 'apply' : isQuery ? 'query' : isBuy ? 'buy' : isDetail ? 'detail' : isSign ? 'sign' : isFree ? 'queryfree' : '') +
    ' auto=' + cfg.auto + ' precheck=' + cfg.precheck + ' faces=' + Object.keys(cfg.faces).length +
    ' tamper=' + (cfg.tamperStatus ? 'status-' + cfg.tamperStatus : 'off'));

  let body = resp.body;
  let changed = false;

  if (isSign) return signResponse();
  if (isDetail) {
    learnFaces();
    return $done({});
  }

  const bridged = hwfTakeMark(req.id);
  const exported = hwfTakeText(req.id);
  // A bridged download arrives on the apply path; the flag covers the case where
  // only the original query URL is visible here.
  if (isApply || (bridged && isQuery)) changed = normalizeApply();
  else if (isQuery && cfg.precheck) changed = fixPrecheck(cfg);
  else if (isBuy) changed = spoofEntitlement(cfg);
  // The download address for the iPhone app: kept only when the license of this very request was exported
  // (the request script leaves the license under this $request.id), never for a plain download.
  if (exported && (isApply || bridged || isFree)) rememberDownload(exported);
  else hwfStoreWrite(null, hwfSafeKey('hwf-faceid-', req.id));   // nothing exported: drop the face id the request script left

  // Key export: hand the license issued for our own key to the app's response as an extra field. The app ignores
  // unknown fields; the HAR export keeps the whole body, so nothing is truncated.
  if (exported) {
    try {
      const j = JSON.parse(body);
      if (j && typeof j === 'object' && !Array.isArray(j) && typeof j.licenseResp === 'string' && j.hwf_export_license === undefined) {
        j.hwf_export_license = exported;
        body = JSON.stringify(j);
        changed = true;
        console.log('[hwf] response: added hwf_export_license (' + exported.length + ' chars)');
      }
    } catch (e) { /* not a JSON object: nothing to add to */ }
  }

  if (changed) return $done({ body: body });
  return $done({});

  // ---------------------------------------------------------------------------

  // getresourcesign of a bridged download. hwf-reroute.js stashed the face id under $request.id (the request body is
  // not readable here); without that entry — a free or a purchased face, any other caller — nothing is touched.
  // Default: log what the server issued and pass the body through byte for byte.
  // `tamper`: the status becomes a non-try-out value while contentSign stays as the server signed it, so the band
  // receives a signature that no longer matches its content. Whether the band still applies the face is the measurement.
  function signResponse() {
    const info = hwfTakeStamped(hwfSafeKey('hwf-signreq-', req.id), HWF_MARK_TTL_MS);
    if (info === null) return $done({});
    const fields = info.split('|');
    const hitopId = fields[0];
    const mode = fields.length > 1 ? fields[1] : '';
    const setting = 'trial_sign=' + mode + ', tamper=' + (cfg.tamperStatus ? 'status ' + cfg.tamperStatus : 'off');
    const experiment = !!cfg.tamperStatus || mode !== 'trial';

    let j = null;
    try { j = JSON.parse(body); } catch (e) { j = null; }
    const content = j && j.result && j.result.content && typeof j.result.content === 'object' ? j.result.content : null;
    const sign = j && j.result && typeof j.result.contentSign === 'string' ? j.result.contentSign : '';
    let line;
    if (!body) line = 'empty body';
    else if (content) line = 'server status=' + String(content.status) + (sign ? '' : ', no contentSign');
    else if (j && j.resultcode !== undefined) line = 'server error resultcode=' + String(j.resultcode).slice(0, 12) + ' ' + String(j.resultinfo === undefined ? '' : j.resultinfo).slice(0, 40);
    else line = 'not the expected JSON (' + body.length + ' chars)';
    console.log('[hwf] getresourcesign ' + hitopId + ': ' + line + ' [' + mode + ']');

    if (!content || !cfg.tamperStatus || String(content.status) !== '2') {
      if (experiment) hwfNotify('HWF sign ' + hitopId, line, setting + ' - response untouched');
      return $done({});
    }
    // One character of the body changes; the signature stays exactly as the server signed it.
    const patched = body.replace(/"status"\s*:\s*"2"/, '"status":"' + cfg.tamperStatus + '"');
    // The result must equal the server's answer with nothing but result.content.status changed: any difference
    // (another "status" field hit, a signature byte) means the response is left as it was.
    const expected = j;
    expected.result.content.status = cfg.tamperStatus;
    let after = null;
    try { after = JSON.parse(patched); } catch (e) { after = null; }
    if (!after || JSON.stringify(after) !== JSON.stringify(expected)) {
      console.log('[hwf] getresourcesign ' + hitopId + ': status not found verbatim, response left untouched');
      hwfNotify('HWF sign ' + hitopId, 'status field not found, response untouched', setting);
      return $done({});
    }
    console.log('[hwf] getresourcesign ' + hitopId + ': TAMPER status 2 -> ' + cfg.tamperStatus + ', contentSign unchanged [' + mode + ']');
    hwfNotify('HWF sign ' + hitopId + ': TAMPERED', 'status 2 -> ' + cfg.tamperStatus + ', signature unchanged',
      'trial_sign=' + mode + '. Watch the band: applied? still there after 10 min?');
    return $done({ body: patched });
  }

  // hwf-downurl-<hitopId> = the encrypted file's address, for a face whose license went to our key
  function rememberDownload(license) {
    let hitopId = '';
    if (isFree) {
      const params = (req.url || '').split('?')[1] || '';
      hitopId = params.split('&').map(function (kv) { const p = kv.split('='); return p[0] === 'hitopid' ? decodeURIComponent(p[1] || '') : ''; }).join('');
    } else {
      const raw = hwfStoreRead(hwfSafeKey('hwf-faceid-', req.id));
      hwfStoreWrite(null, hwfSafeKey('hwf-faceid-', req.id));
      hitopId = raw === null || raw === undefined ? '' : String(raw);
    }
    let j;
    try { j = JSON.parse(body); } catch (e) { return; }
    if (!/^\d{5,12}$/.test(hitopId) || !j || !j.downUrl || /hwf-bridge\.invalid/.test(j.downUrl)) return;
    hwfStoreWrite(String(j.downUrl), hwfSafeKey('hwf-downurl-', hitopId));
    const learned = String(hwfStoreRead(hwfSafeKey('hwf-face-', hitopId)) || '').split('|');
    if (learned[1]) hwfStoreWrite(learned[1], hwfSafeKey('hwf-facever-', hitopId));
    console.log('[hwf-export] ' + hitopId + ': download address kept for the iPhone app');
  }

  // hitopId -> productId|version, so a bridged apply request can carry the right product.
  function learnFaces() {
    let j;
    try { j = JSON.parse(body); } catch (e) { return; }
    if (!j || !Array.isArray(j.list)) return;
    for (let i = 0; i < j.list.length; i++) {
      const item = j.list[i];
      if (!item || item.hitopId === undefined) continue;
      const hitopId = String(item.hitopId);
      const productId = hwfUsable(item.productId);
      if (!hitopId || !productId) continue;
      const key = hwfSafeKey('hwf-face-', hitopId);
      const value = productId + '|' + hwfUsable(item.version);
      if (String(hwfStoreRead(key) || '') !== value) {
        hwfStoreWrite(value, key);
        console.log('[hwf] learned face ' + hitopId + ' -> ' + value);
      }
      // The face's title for the iPhone app's list: English (language "65") when there is one, else the first
      if (Array.isArray(item.title) && item.title.length) {
        const english = item.title.filter(function (t) { return t && String(t.language) === '65' && t.title; })[0];
        const title = english || item.title[0];
        if (title && title.title && String(hwfStoreRead(hwfSafeKey('hwf-title-', hitopId)) || '') !== String(title.title)) {
          hwfStoreWrite(String(title.title).slice(0, 128), hwfSafeKey('hwf-title-', hitopId));
        }
      }
    }
  }

  function normalizeApply() {
    let j;
    try { j = JSON.parse(body); } catch (e) { return false; }
    const rc = parseInt(j.resultcode, 10);
    if (rc !== 0 || !j.licenseResp || !j.downUrl) return false; // failures pass through untouched
    if (!j.cipherVersion) j.cipherVersion = '2';
    if (j.hashCode === undefined) j.hashCode = '';
    if (!j.resultinfo) j.resultinfo = 'Success';
    j.isOrdered = HWF_QUERY_ORDERED;
    if (j.subscriptionStatus === undefined) j.subscriptionStatus = 0;
    if (j.memberStatus === undefined) j.memberStatus = '0';
    body = JSON.stringify(j);
    console.log('[hwf] apply response -> downloadinfo/query shape (bridged=' + bridged + ')');
    return true;
  }

  function fixPrecheck(config) {
    // The request script stashed this pre-check's parameters under $request.id (an http-response script
    // cannot read the request body). A native request carries a real licenseReq and never writes the entry.
    const pre = hwfTakeStamped(hwfSafeKey('hwf-pre-', req.id), HWF_PRE_TTL_MS);
    if (pre === null) return false;
    const preFields = pre.split('|');
    const hitopId = preFields[0];
    if (!hitopId) return false;
    let j;
    try { j = JSON.parse(body); } catch (e) { return false; }
    if (parseInt(j.resultcode, 10) === 0) return false; // the server already answered OK (e.g. a purchased face)
    const listed = config.faces[hitopId];
    if (!listed && !config.auto) return false;

    // Remember the product so the native download that follows can be bridged to experience/apply.
    const learned = String(hwfStoreRead(hwfSafeKey('hwf-face-', hitopId)) || '').split('|');
    const productId = hwfUsable(preFields[1]) || hwfUsable(listed && listed.productId) || hwfUsable(learned[0]);
    const version = hwfUsable(learned[1]) || hwfUsable(listed && listed.version);
    if (productId) {
      hwfStoreWrite(productId + '|' + version + '|' + String(Date.now()), hwfSafeKey('hwf-bridge-', hitopId));
    }

    j.resultcode = 0;
    j.resultinfo = 'success';
    j.isOrdered = HWF_QUERY_ORDERED;
    j.downUrl = HWF_PLACEHOLDER_URL;
    j.licenseResp = '';
    j.hashCode = '';
    j.cipherVersion = '2';
    body = JSON.stringify(j);
    console.log('[hwf] pre-check ' + hitopId + ' -> purchased' + (productId ? ' (bridge armed for ' + productId + ')' : ' (no productId: bridge not armed)'));
    return true;
  }

  function spoofEntitlement(config) {
    let j;
    try { j = JSON.parse(body); } catch (e) { return false; }
    const wanted = {};
    Object.keys(config.faces).forEach(function (hitopId) { wanted[hitopId] = true; });
    let n = 0;
    const flip = function (node) {
      if (String(node.isOrdered) === String(HWF_ENTITLED_VALUE)) return false;
      node.isOrdered = typeof node.isOrdered === 'string' ? String(HWF_ENTITLED_VALUE) : HWF_ENTITLED_VALUE;
      return true;
    };
    (function walk(node) {
      if (Array.isArray(node)) {
        for (let i = 0; i < node.length; i++) walk(node[i]);
        return;
      }
      if (!node || typeof node !== 'object') return;
      if (node.isOrdered !== undefined) {
        // getBuySourceByIds rows carry the hitopId in `id`; catalog rows carry it in hitopId/hitopid
        const hid = node.hitopId !== undefined ? String(node.hitopId)
          : (node.hitopid !== undefined ? String(node.hitopid) : String(node.id));
        const isListed = wanted[hid] === true;
        const isPaid = String(node.isCharge) === '1';
        if (isListed || (config.auto && isPaid)) {
          if (flip(node)) n++;
        }
      }
      Object.keys(node).forEach(function (key) { walk(node[key]); });
    })(j);
    if (n === 0) return false;
    body = JSON.stringify(j);
    console.log('[hwf] getBuySourceByIds: ' + n + ' row(s) isOrdered -> ' + HWF_ENTITLED_VALUE);
    return true;
  }
})();
