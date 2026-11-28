// Surge http-request script — the address the iPhone app reads exported faces from. Surge answers it itself:
// nothing stands behind the address, nothing leaves the phone. It is an IP literal (documentation range) so the app
// needs no DNS lookup before the script runs.
//
//   GET http://203.0.113.1/faces                         {"faces":[{"hitopId","version","downUrl","license":true,"time"}]}
//   GET http://203.0.113.1/license?hitopId=ID            {"hitopId","licenseResp","downUrl"}   (404 when there is no license)
//   GET https://api-dra.theme.dbankcloud.com/hwf/faces   the same, on the host the module already decrypts (MITM);
//                                                      the app tries this when the plain address is not answered
//
// Written by the other two scripts of the module:
//   hwf-ids               hitopId|hitopId|…     every face a license was exported for (hwf-reroute.js)
//   hwf-license-<hitopId> licenseResp          the license issued for our own RSA key (hwf-reroute.js)
//   hwf-downurl-<hitopId> downUrl              where the encrypted .hwt comes from, a signed CDN link (hwf-store.js)
//   hwf-facever-<hitopId> version              the face's version, when the store page told it (hwf-store.js)
//   hwf-title-<hitopId>  title                 the face's English title, when the store page told it (hwf-store.js)
//   hwf-lictime-<hitopId> timestamp            when the license was exported
// The app opens the license with the private half of the key, fetches the file and decrypts it itself.

function apiRead(key) {
  try { return $persistentStore.read(key); } catch (e) { return null; }
}

// The id part of a key only (prefixes are plain); same rule as hwfSafeKey() in the other scripts
function apiSafe(id) {
  return String(id === undefined || id === null ? 'na' : id).replace(/[^A-Za-z0-9_-]/g, '_');
}

function apiAnswer(status, object) {
  return $done({ response: { status: status, headers: { 'Content-Type': 'application/json;charset=UTF-8', 'Cache-Control': 'no-store' },
                             body: JSON.stringify(object) } });
}

(function main() {
  const req = $request || {};
  const url = String(req.url || '');
  const path = url.split('?')[0].replace(/^https?:\/\/203\.0\.113\.1/, '').replace(/^https:\/\/api-dra\.theme\.dbankcloud\.com\/hwf/, '');
  const params = (url.split('?')[1] || '').split('&');
  let hitopId = '';
  for (let i = 0; i < params.length; i++) {
    const kv = params[i].split('=');
    if (kv[0] === 'hitopId') hitopId = decodeURIComponent(kv[1] || '');
  }
  console.log('[hwf-api] ' + path + (hitopId ? ' hitopId=' + hitopId : ''));

  if (path === '/faces') {
    const seen = {};
    const ids = String(apiRead('hwf-ids') || '').split('|').filter(function (id) {
      if (!id || seen[id]) return false;
      seen[id] = true;
      return true;
    });
    const faces = ids.map(function (id) {
      const key = apiSafe(id);
      const lic = String(apiRead('hwf-license-' + key) || '');
      return { hitopId: id, version: String(apiRead('hwf-facever-' + key) || ''), title: String(apiRead('hwf-title-' + key) || ''),
               downUrl: String(apiRead('hwf-downurl-' + key) || ''), license: lic.length > 40,
               time: parseInt(apiRead('hwf-lictime-' + key), 10) || 0 };
    });
    return apiAnswer(200, { faces: faces });
  }
  if (path === '/license') {
    if (!/^\d{5,12}$/.test(hitopId)) return apiAnswer(400, { error: 'bad hitopId' });
    const key = apiSafe(hitopId);
    const lic = String(apiRead('hwf-license-' + key) || '');
    if (lic.length <= 40) return apiAnswer(404, { hitopId: hitopId, error: 'no license for this face; install it once in Huawei Health with Surge running' });
    return apiAnswer(200, { hitopId: hitopId, licenseResp: lic, downUrl: String(apiRead('hwf-downurl-' + key) || ''),
                            title: String(apiRead('hwf-title-' + key) || '') });
  }
  apiAnswer(404, { error: 'unknown path' });
})();
