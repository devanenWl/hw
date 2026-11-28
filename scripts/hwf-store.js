// Surge http-response script — Huawei Health watchface bridge (response side)
//
//   getBuySourceByIds        : isOrdered 0 -> 1 for the configured faces (HERE 1 = purchased)
//   downloadinfo/query       : pre-check failure (empty licenseReq) -> "purchased" body
//   experience/apply         : add the fields of a downloadinfo/query response
//   getresourcesign          : content.status "2" -> "0" (only with signfix=true)
//
// isOrdered has TWO opposite encodings (Huawei Health 17.0.10.300 + captures):
//   getBuySourceByIds (entitlement lookup): 1 = purchased
//   downloadinfo/query response, compared with enum m0: "0" = ORDERED, "1" = NOT_ORDERED
// The response of a bridged download must therefore say "0"; saying "1" makes the
// app treat the face as not purchased (and send it down the VIP-free branch).
//
// Config comes from $argument, produced by the module's parameter table:
//   faces=<hitopId>-<productId>-<version>|<hitopId>-<productId>-<version>;precheck=true;signfix=false;allpaid=false
// (`:` is accepted as the field separator too.)

const HWF_DEFAULT_FACES = '2183629533-3e660348253a4a56af00-2.1.1'; // JND491
const HWF_MARK_PREFIX = 'hwf-rerouted-';
const HWF_MARK_TTL_MS = 10 * 60 * 1000;
const HWF_ENTITLED_VALUE = 1;   // getBuySourceByIds
const HWF_QUERY_ORDERED = '0';  // downloadinfo/query response (m0.ORDERED)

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

function hwfMarkKey(id) {
  const safe = String(id === undefined || id === null ? 'na' : id).replace(/[^A-Za-z0-9_-]/g, '_');
  return HWF_MARK_PREFIX + safe;
}

// Consume the flag written by the request script for this request id.
function hwfTakeMark(id) {
  const key = hwfMarkKey(id);
  let value = null;
  try { value = $persistentStore.read(key); } catch (e) { return false; }
  if (value === null || value === undefined || value === '') return false;
  try { $persistentStore.write(null, key); } catch (e) { /* best effort */ }
  const stamp = parseInt(value, 10);
  if (isFinite(stamp) && Date.now() - stamp > HWF_MARK_TTL_MS) return false;
  return true;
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

function hwfPick(pairs, key) {
  for (let i = 0; i < pairs.length; i++) if (pairs[i][0] === key) return pairs[i][1];
  return undefined;
}

// Exact end-of-path match: "downloadinfo/query" must not also catch "downloadinfo/queryfree".
function hwfEndsWith(path, tail) {
  return path.length >= tail.length && path.slice(-tail.length) === tail;
}

(function main() {
  const resp = $response;
  const req = $request || {};
  if (!resp || typeof resp.body !== 'string' || !resp.body) return $done({});
  const path = (req.url || '').split('?')[0];
  const cfg = hwfParseConfig(typeof $argument !== 'undefined' ? $argument : undefined);
  const bridged = hwfTakeMark(req.id);

  const isApply = hwfEndsWith(path, '/tis/service/v2/experience/apply');
  const isQuery = hwfEndsWith(path, '/tis/service/v2/downloadinfo/query');
  const isBuy = hwfEndsWith(path, '/tis/service/v2/getBuySourceByIds');
  const isSign = hwfEndsWith(path, '/v2/service/resource/getresourcesign');

  let body = resp.body;
  let changed = false;

  // A bridged download arrives on the apply path; the flag covers the case where
  // only the original query URL is visible here.
  if (isApply || (bridged && isQuery)) changed = normalizeApply();
  else if (isQuery && cfg.precheck) changed = fixPrecheck();
  else if (isBuy) changed = spoofEntitlement(cfg);
  else if (isSign && cfg.signFix) changed = fixResourceSign(cfg);

  if (changed) return $done({ body: body });
  return $done({});

  // ---------------------------------------------------------------------------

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
    console.log('[hwf] apply response -> downloadinfo/query shape (isOrdered=' + HWF_QUERY_ORDERED + ', bridged=' + bridged + ')');
    return true;
  }

  function fixPrecheck() {
    let j;
    try { j = JSON.parse(body); } catch (e) { return false; }
    if (parseInt(j.resultcode, 10) === 0) return false;
    const licenseReq = hwfPick(hwfParseForm(req.body || ''), 'licenseReq') || '';
    if (licenseReq) return false; // a real native request: never fake it
    if (j.isOrdered !== undefined) j.isOrdered = HWF_QUERY_ORDERED;
    j.resultcode = 0;
    j.resultinfo = 'success';
    if (j.downUrl === undefined) j.downUrl = '';
    if (j.licenseResp === undefined) j.licenseResp = '';
    if (j.hashCode === undefined) j.hashCode = '';
    if (!j.cipherVersion) j.cipherVersion = '2';
    body = JSON.stringify(j);
    console.log('[hwf] pre-check (empty licenseReq) -> purchased');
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
        if (isListed || (config.allPaid && isPaid)) {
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

  function fixResourceSign(config) {
    let j;
    try { j = JSON.parse(body); } catch (e) { return false; }
    const content = j && j.result && j.result.content;
    if (!content || content.hitopId === undefined) return false;
    const hid = String(content.hitopId);
    if (!config.faces[hid] || String(content.status) === '0') return false;
    content.status = '0';
    body = JSON.stringify(j);
    console.log('[hwf] getresourcesign ' + hid + ': status -> 0');
    return true;
  }
})();
