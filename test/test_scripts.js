// Kiểm tra logic hai script Surge bằng Node (mô phỏng API của Surge: $request/$response/$done/$argument/$persistentStore).
// Chạy: node test/test_scripts.js
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const rerouteSrc = fs.readFileSync(path.join(ROOT, 'scripts', 'hwf-reroute.js'), 'utf8');
const storeSrc = fs.readFileSync(path.join(ROOT, 'scripts', 'hwf-store.js'), 'utf8');
const apiSrc = fs.readFileSync(path.join(ROOT, 'scripts', 'hwf-export-api.js'), 'utf8');

const API = 'https://api-dra.theme.dbankcloud.com/servicesupport/theme';
const QUERY = API + '/tis/service/v2/downloadinfo/query';
const APPLY = API + '/tis/service/v2/experience/apply';
const BUY = API + '/tis/service/v2/getBuySourceByIds';
const SIGN = API + '/v2/service/resource/getresourcesign';
const DETAIL = API + '/v2/getDetailResourceInfo.do';
const LIC = 'eyJhbGciOiJub25lIn0.eyJrZXlJZCI6IjIxODM2Mjk1MzMxIn0.kK_x-Ye8abc';
const JND491 = '2183629533';
const ASTRO = '2181399699';            // "Astronaut LCD": mặt đã thử trong các HAR 2026-11-28-17xxxx/18xxxx
const ASTRO_PID = 'cnaf443e3be6cee4cf89a2b';

let failures = 0;
let passed = 0;
function check(name, cond, extra) {
  if (cond) { passed++; return; }
  failures++;
  console.log('  FAIL ' + name + (extra !== undefined ? ' :: ' + JSON.stringify(extra) : ''));
}

function makeStore(init) {
  const map = new Map(Object.entries(init || {}));
  return {
    read: function (key) { return map.has(key) ? map.get(key) : null; },
    write: function (value, key) { if (value === null) map.delete(key); else map.set(key, String(value)); return true; },
    has: function (key) { return map.has(key); },
    get: function (key) { return map.get(key); },
  };
}

// Deterministic timers: callbacks are queued and drained after main() returns, so a side request that
// never answers still reaches the watchdog. $httpClient stubs answer synchronously.
function run(src, env) {
  env = env || {};
  const timers = env.__timers || { setTimeout: function (f) { queue.push(f); return queue.length; }, clearTimeout: function () {} };
  const queue = [];
  const captured = { done: undefined, logs: [], notes: [], sandbox: null };
  const sandbox = {
    console: { log: function (m) { captured.logs.push(String(m)); } },
    $done: function (obj) { captured.done = obj || {}; },
    setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout,
    // $notification.post(title, subtitle, body) of Surge, recorded instead of shown
    $notification: { post: function (t, sub, b) { captured.notes.push([t, sub, b]); } },
  };
  Object.keys(env).forEach(function (key) {
    if (key !== '__timers') sandbox[key] = env[key];
    if (key === '__nonotify') delete sandbox.$notification; // Surge without $notification: the script must still run
  });
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox, { timeout: 2000 });
  while (captured.done === undefined && queue.length) queue.shift()();
  if (captured.done === undefined) throw new Error('$done() was not called');
  captured.sandbox = sandbox;
  return captured;
}

function reroute(req, options) {
  options = options || {};
  return run(rerouteSrc, { $request: req, $argument: options.argument, $persistentStore: options.store || makeStore(),
    $httpClient: options.http, __timers: options.timers });
}
// Surge only exposes url/method/headers/id of the request to an http-response script (no body).
function store(req, resp, options) {
  options = options || {};
  const visible = { url: req.url, method: req.method, headers: req.headers, id: req.id };
  return run(storeSrc, { $request: visible, $response: resp, $argument: options.argument, $persistentStore: options.store || makeStore() });
}
// Trình tự thật của một pre-check: script request (có body) rồi script response (không có body), cùng $request.id.
function precheck(st, id, body, respBody, argument) {
  reroute({ url: QUERY, method: 'POST', id: id, headers: {}, body: body }, { store: st, argument: argument });
  return store({ url: QUERY, method: 'POST', id: id }, { status: 200, body: respBody }, { store: st, argument: argument });
}
function formToObj(body) {
  const out = {};
  String(body || '').split('&').forEach(function (part) {
    if (!part) return;
    const i = part.indexOf('=');
    out[part.slice(0, i)] = part.slice(i + 1);
  });
  return out;
}
const MIN = 60 * 1000;
const denied = JSON.stringify({ subscriptionStatus: 0, resultinfo: 'failed, order auth failed!', memberStatus: '0', resultcode: -3, isOrdered: 1 });
const applyOk = JSON.stringify({ resultcode: '0', resultinfo: 'Success', licenseResp: 'LR', downUrl: 'https://cdn/x.hwt?sig=1', cipherVersion: '2', hashCode: '' });
const detailBody = JSON.stringify({ resultCode: '0', list: [{ hitopId: ASTRO, id: 'hcn1673341376496036992', productId: ASTRO_PID, version: '2.1.3', isCharge: '1', price: '19000.00' }] });
const pageLoadPrecheck = 'licenseReq=&hitopid=' + ASTRO + '&type=1&isSupportedFreeDiscount=1&productId=undefined&userId=U1&screen=466*466&isZip=undefined&isVipVersion=1&versionCode=201035311&contentPrivType=1,2,4';
const tapPrecheck = 'licenseReq=&hitopid=' + ASTRO + '&type=1&isSupportedFreeDiscount=1&productId=' + ASTRO_PID + '&userId=U1&screen=466*466&isZip=true&isVipVersion=1&versionCode=201035311&contentPrivType=1,2,4';
const nativeBody = 'productId=' + ASTRO_PID + '&hitopid=' + ASTRO + '&licenseReq=' + LIC + '&userId=U1&type=1&screen=466*466&isVipVersion=1&versionCode=1700010308';

console.log('== store: pre-check (downloadinfo/query, licenseReq rỗng) ==');
{
  check('script response không được đọc body của request', !/req\.body|\$request\.body/.test(storeSrc));
  const r0 = store({ url: QUERY, id: 'x0', body: pageLoadPrecheck }, { status: 200, body: denied });
  check('không có dữ liệu từ script request -> không bịa gì', r0.done.body === undefined);
}
{
  const st = makeStore();
  const r = precheck(st, 'p0', pageLoadPrecheck, denied);
  const j = JSON.parse(r.done.body);
  check('server -3 -> resultcode 0', j.resultcode === 0, j);
  check('isOrdered = "0" (chuỗi: H5 so isOrdered === "0")', j.isOrdered === '0' && typeof j.isOrdered === 'string', j.isOrdered);
  check('downUrl KHÔNG rỗng (H5 cần fileUrl để chuyển cho native)', typeof j.downUrl === 'string' && j.downUrl.length > 0, j.downUrl);
  check('các trường query đầy đủ', j.licenseResp === '' && j.hashCode === '' && j.cipherVersion === '2');
  check('productId chưa biết -> chưa arm bridge', st.has('hwf-bridge-' + ASTRO) === false);
  check('dữ liệu pre-check được dùng rồi xoá', st.has('hwf-pre-p0') === false);
}
{
  const st = makeStore({ ['hwf-face-' + ASTRO]: ASTRO_PID + '|2.1.3' });
  precheck(st, 'p1', pageLoadPrecheck, denied);
  const mark = String(st.get('hwf-bridge-' + ASTRO)).split('|');
  check('đã học mặt -> arm bridge với productId|version từ cache', mark[0] === ASTRO_PID && mark[1] === '2.1.3', mark);
}
{
  const st = makeStore();
  precheck(st, 'p2', tapPrecheck, denied);
  const mark = String(st.get('hwf-bridge-' + ASTRO)).split('|');
  check('pre-check lúc bấm (productId thật) -> arm bridge', mark[0] === ASTRO_PID, mark);
}
{
  const st = makeStore();
  const r = precheck(st, 'p3', tapPrecheck, denied, 'auto=false');
  check('auto=tắt, mặt ngoài faces -> không bịa', r.done.body === undefined);
  const jnd = 'licenseReq=&hitopid=' + JND491 + '&productId=undefined';
  const r2 = precheck(st, 'p4', jnd, denied, 'auto=false');
  check('auto=tắt nhưng mặt trong faces -> vẫn bịa', r2.done.body !== undefined && JSON.parse(r2.done.body).isOrdered === '0');
  const mark = String(st.get('hwf-bridge-' + JND491)).split('|');
  check('mặt trong faces: bridge arm bằng productId của faces', mark[0] === '3e660348253a4a56af00' && mark[1] === '2.1.1', mark);
}
{
  const r = precheck(makeStore(), 'p5', pageLoadPrecheck, applyOk);
  check('server đã trả OK (mặt đã mua thật) -> không đụng', r.done.body === undefined);
  const r3 = precheck(makeStore(), 'p7', pageLoadPrecheck, denied, 'precheck=false');
  check('precheck_fix=tắt -> không đổi', r3.done.body === undefined);
  const r4 = precheck(makeStore(), 'p8', pageLoadPrecheck, denied, 'faces={{{faces}}};auto={{{auto}}}');
  const j4 = JSON.parse(r4.done.body || '{}');
  check('placeholder chưa thay thế -> auto về mặc định true, vẫn bịa', j4.isOrdered === '0', j4);
  const st = makeStore({ 'hwf-pre-p9': ASTRO + '|' + ASTRO_PID + '|true|' + (Date.now() - 3 * MIN) });
  const r5 = store({ url: QUERY, id: 'p9' }, { status: 200, body: denied }, { store: st });
  check('dữ liệu pre-check quá hạn -> không bịa', r5.done.body === undefined);
  const st2 = makeStore();
  reroute({ url: QUERY, method: 'POST', id: 'n0', headers: {}, body: nativeBody }, { store: st2 });
  check('request native (có licenseReq) không ghi dữ liệu pre-check', st2.has('hwf-pre-n0') === false);
  const r6 = store({ url: QUERY, id: 'n0' }, { status: 200, body: denied }, { store: st2 });
  check('response của request native -> không bịa', r6.done.body === undefined);
}

console.log('== store: học mặt từ getDetailResourceInfo.do ==');
{
  const st = makeStore();
  const r = store({ url: DETAIL, id: 'd1' }, { status: 200, body: detailBody }, { store: st });
  check('body detail không bị sửa', r.done.body === undefined);
  check('hwf-face-<hitopId> = productId|version', st.get('hwf-face-' + ASTRO) === ASTRO_PID + '|2.1.3', st.get('hwf-face-' + ASTRO));
  const st2 = makeStore({ ['hwf-face-' + ASTRO]: ASTRO_PID + '|2.1.3' });
  const r2 = store({ url: DETAIL, id: 'd2' }, { status: 200, body: detailBody }, { store: st2 });
  check('không ghi lại khi không đổi', r2.logs.join('\n').indexOf('learned') === -1, r2.logs);
}

console.log('== reroute: native downloadinfo/query (có licenseReq) ==');
{
  const st = makeStore();
  const r = reroute({ url: QUERY, method: 'POST', id: 'n1', headers: { 'content-type': 'application/x-www-form-urlencoded', 'content-length': '999' }, body: 'productId=old&hitopid=' + JND491 + '&licenseReq=' + LIC + '&userId=U1&type=1&versionCode=201035311&screen=466*466' }, { store: st });
  const d = r.done; const kv = formToObj(d.body);
  check('mặt trong faces: URL -> experience/apply', d.url === APPLY, d.url);
  check('productId của request là nguồn tin cậy nhất', kv.productId === 'old', kv.productId);
  check('productId lấy từ faces khi request không có', formToObj(reroute({ url: QUERY, method: 'POST', id: 'n1b', headers: {}, body: 'hitopid=' + JND491 + '&licenseReq=' + LIC }).done.body).productId === '3e660348253a4a56af00');
  check('ver lấy từ faces', kv.ver === '2.1.1');
  check('licenseReq nguyên ven', kv.licenseReq === LIC);
  check('isZip/isFontGzip mặc định true', kv.isZip === 'true' && kv.isFontGzip === 'true');
  check('carry-over versionCode + screen', kv.versionCode === '201035311' && kv.screen === '466*466');
  check('Content-Length khớp body mới', d.headers['content-length'] === String(d.body.length));
  check('header khác giữ nguyên', d.headers['content-type'] === 'application/x-www-form-urlencoded');
  check('đặt cờ rerouted theo $request.id', st.has('hwf-rerouted-n1'));
  check('đặt cờ sign cho mặt này', st.has('hwf-sign-' + JND491));
}
{
  const st = makeStore({ ['hwf-bridge-' + ASTRO]: ASTRO_PID + '|2.1.3|' + Date.now() });
  const r = reroute({ url: QUERY, method: 'POST', id: 'n2', headers: {}, body: 'hitopid=' + ASTRO + '&licenseReq=' + LIC + '&type=1' }, { store: st });
  const kv = formToObj(r.done.body);
  check('mặt ngoài faces + bridge mark -> reroute', r.done.url === APPLY, r.done);
  check('productId/version lấy từ bridge mark', kv.productId === ASTRO_PID && kv.ver === '2.1.3', kv);
  check('bridge mark được dùng rồi xoá', st.has('hwf-bridge-' + ASTRO) === false);
  const r2 = reroute({ url: QUERY, method: 'POST', id: 'n3', headers: {}, body: 'hitopid=' + ASTRO + '&licenseReq=' + LIC }, { store: st });
  check('lần thứ hai không còn mark -> không reroute', r2.done.url === undefined, r2.done);
}
{
  const st = makeStore();
  const r = reroute({ url: QUERY, method: 'POST', id: 'n4', headers: {}, body: 'hitopid=' + ASTRO + '&licenseReq=' + LIC });
  check('mặt ngoài faces, chưa có pre-check "chưa mua" -> không reroute (mặt đã mua thật không bị đụng)', r.done.url === undefined);
  const st2 = makeStore({ ['hwf-bridge-' + ASTRO]: ASTRO_PID + '|2.1.3|' + (Date.now() - 31 * MIN) });
  const r2 = reroute({ url: QUERY, method: 'POST', id: 'n5', headers: {}, body: 'hitopid=' + ASTRO + '&licenseReq=' + LIC }, { store: st2 });
  check('bridge mark quá hạn -> không reroute', r2.done.url === undefined);
  const st3 = makeStore({ ['hwf-bridge-' + ASTRO]: ASTRO_PID + '|2.1.3|' + Date.now() });
  const r3 = reroute({ url: QUERY, method: 'POST', id: 'n6', headers: {}, body: 'hitopid=' + ASTRO + '&licenseReq=' + LIC }, { store: st3, argument: 'auto=false' });
  check('auto=tắt -> không reroute mặt ngoài faces, mark giữ nguyên', r3.done.url === undefined && st3.has('hwf-bridge-' + ASTRO));
}
{
  const st = makeStore({ ['hwf-bridge-' + ASTRO]: '|2.1.3|' + Date.now() });
  const r = reroute({ url: QUERY, method: 'POST', id: 'n7', headers: {}, body: 'hitopid=' + ASTRO + '&licenseReq=' + LIC + '&productId=undefined' }, { store: st });
  check('không có productId ở đâu -> không reroute', r.done.url === undefined, r.done);
  const r2 = reroute({ url: QUERY, method: 'POST', id: 'n9', headers: {}, body: 'hitopid=' + JND491 + '&licenseReq=' + LIC }, { argument: 'faces=' + JND491 + '-' + ASTRO_PID });
  check('ver fallback "1.6" khi không biết version', formToObj(r2.done.body).ver === '1.6');
}
{
  const st = makeStore({ ['hwf-bridge-' + ASTRO]: ASTRO_PID + '|2.1.3|' + Date.now() });
  const get = QUERY + '?hitopid=' + ASTRO + '&licenseReq=' + LIC + '&type=1&screen=466%2A466';
  const r = reroute({ url: get, method: 'GET', id: 'g1', headers: {}, body: '' }, { store: st });
  const kv = formToObj(String(r.done.url || '').split('?')[1]);
  check('GET: URL -> apply?params, không có body', r.done.url.indexOf(APPLY + '?') === 0 && r.done.body === undefined, r.done);
  check('GET: productId/ver từ mark', kv.productId === ASTRO_PID && kv.ver === '2.1.3', kv);
  check('GET: giữ nguyên giá trị đã encode của request (screen)', kv.screen === '466%2A466', kv.screen);
}
{
  const st = makeStore();
  const r = reroute({ url: QUERY, method: 'OPTIONS', id: 'o0', headers: {}, body: '' }, { store: st });
  check('OPTIONS preflight: không làm gì, không ghi dữ liệu', r.done.url === undefined && st.has('hwf-pre-o0') === false);
  const r2 = reroute({ url: API + '/tis/service/v2/downloadinfo/queryfree?' + 'hitopid=' + JND491 + '&licenseReq=' + LIC, method: 'GET', headers: {}, body: '' });
  check('queryfree -> không đụng', r2.done.url === undefined);
}

console.log('== reroute: getresourcesign (trial_sign) ==');
{
  const signReq = function (hitopId, operateType) {
    return { url: SIGN, method: 'POST', headers: { 'content-length': '10' }, body: JSON.stringify({ operateType: operateType, hitopId: hitopId, mode: '0', watchDeviceInfo: { screen: '466*466' } }) };
  };
  const r = reroute(signReq(ASTRO, '0'));
  check('không có cờ bridge -> không đổi', r.done.body === undefined);
  const st = makeStore({ ['hwf-sign-' + ASTRO]: String(Date.now()) });
  const r2 = reroute(signReq(ASTRO, '0'), { store: st });
  const j2 = JSON.parse(r2.done.body);
  check('có cờ bridge -> operateType "1"', j2.operateType === '1', j2);
  check('giữ watchDeviceInfo + Content-Length', j2.watchDeviceInfo.screen === '466*466' && r2.done.headers['content-length'] === String(r2.done.body.length));
  const r3 = reroute(signReq('999', '0'), { store: st });
  check('mặt khác -> không đổi', r3.done.body === undefined);
  const r4 = reroute(signReq(ASTRO, '1'), { store: st });
  check('operateType đã là 1 -> không đổi', r4.done.body === undefined);
  const st2 = makeStore({ ['hwf-sign-' + ASTRO]: String(Date.now() - 11 * MIN) });
  const r5 = reroute(signReq(ASTRO, '0'), { store: st2 });
  check('cờ quá hạn -> không đổi và được dọn', r5.done.body === undefined && st2.has('hwf-sign-' + ASTRO) === false);
  const stN = makeStore({ ['hwf-sign-' + ASTRO]: String(Date.now()) });
  const r6 = reroute(signReq(ASTRO, '0'), { store: stN, argument: 'sign=normal' });
  check('sign=normal -> không đổi request', r6.done.body === undefined && r6.done.response === undefined);
  check('sign=normal -> vẫn ghi hitopId|mode cho script response theo $request.id', String(stN.get('hwf-signreq-na')).indexOf(ASTRO + '|normal|') === 0, stN.get('hwf-signreq-na'));
  check('sign=normal: cờ sign của mặt giữ nguyên (chưa dùng xong)', stN.has('hwf-sign-' + ASTRO));
  const stN2 = makeStore({ ['hwf-sign-' + ASTRO]: String(Date.now()) });
  reroute(signReq('999', '0'), { store: stN2, argument: 'sign=normal' });
  reroute(signReq(ASTRO, '1'), { store: stN2, argument: 'sign=normal' });
  check('sign=normal: mặt ngoài bridge / operateType đã là 1 -> không ghi gì', stN2.has('hwf-signreq-na') === false);
  const stN3 = makeStore({ ['hwf-sign-' + ASTRO]: String(Date.now()) });
  const r6n = reroute({ url: SIGN, method: 'GET', id: 'g9', headers: {}, body: '' }, { store: stN3, argument: 'sign=normal' });
  check('sign=normal: method không phải POST -> không đụng, không ghi', r6n.done.body === undefined && stN3.has('hwf-signreq-g9') === false);
  const stT = makeStore({ ['hwf-sign-' + ASTRO]: String(Date.now()) });
  reroute(signReq(ASTRO, '0'), { store: stT });
  check('sign=trial -> ghi hitopId|trial cho script response', String(stT.get('hwf-signreq-na')) === ASTRO + '|trial|' + String(stT.get('hwf-signreq-na')).split('|')[2]);
  const stNone = makeStore({ ['hwf-sign-' + ASTRO]: String(Date.now()) });
  reroute(signReq(ASTRO, '0'), { store: stNone, argument: 'sign=none' });
  check('sign=none -> response tự trả, không ghi cho script response', stNone.has('hwf-signreq-na') === false);
  const stNone2 = makeStore({ ['hwf-sign-' + ASTRO]: String(Date.now()) });
  const rNone = reroute(signReq(ASTRO, '0'), { store: stNone2, argument: 'sign=none' });
  check('sign=none: thông báo "no signature sent" đúng 1 lần', rNone.notes.length === 1 && String(rNone.notes[0][0]).indexOf('no signature sent') !== -1, rNone.notes);
  const rNoneOff = reroute(signReq('999', '0'), { store: stNone2, argument: 'sign=none' });
  check('sign=none: mặt ngoài bridge -> không thông báo', rNoneOff.notes.length === 0 && rNoneOff.done.response === undefined);
  const r7 = reroute(signReq(ASTRO, '0'), { store: makeStore({ ['hwf-sign-' + ASTRO]: String(Date.now()) }), argument: 'sign=none' });
  check('sign=none: trả response rỗng ngay tại Surge, không gửi lên server', r7.done.response && r7.done.response.status === 200 && r7.done.response.body === '' && r7.done.body === undefined, r7.done);
  const r8 = reroute(signReq('999', '0'), { store: makeStore({ ['hwf-sign-' + ASTRO]: String(Date.now()) }), argument: 'sign=none' });
  check('sign=none: mặt ngoài bridge -> vẫn không đụng', r8.done.response === undefined && r8.done.body === undefined);
  const r9 = reroute(signReq(ASTRO, '0'), { store: makeStore({ ['hwf-sign-' + ASTRO]: String(Date.now()) }), argument: 'sign=bogus' });
  check('giá trị lạ -> về trial', JSON.parse(r9.done.body).operateType === '1');
  const r10 = reroute(signReq(ASTRO, '0'), { store: makeStore({ ['hwf-sign-' + ASTRO]: String(Date.now()) }), argument: 'faces=x-y;precheck=true;signfix=false;allpaid=false' });
  check('khoá cũ signfix=false bị bỏ qua -> trial', JSON.parse(r10.done.body).operateType === '1');
}

console.log('== store: response apply / sign / getBuySourceByIds ==');
{
  const st = makeStore({ 'hwf-rerouted-req-1': String(Date.now()), ['hwf-sign-' + ASTRO]: String(Date.now()) });
  const r = store({ url: APPLY, id: 'req-1' }, { status: 200, body: applyOk }, { store: st });
  const j = JSON.parse(r.done.body);
  check('apply (đã đánh dấu) -> isOrdered="0"', j.isOrdered === '0', j.isOrdered);
  check('apply -> giữ licenseResp/downUrl', j.licenseResp === 'LR' && j.downUrl === 'https://cdn/x.hwt?sig=1');
  check('cờ rerouted được dùng rồi xoá', st.has('hwf-rerouted-req-1') === false);
  const r2 = store({ url: QUERY, id: 'req-3' }, { status: 200, body: applyOk }, { store: makeStore({ 'hwf-rerouted-req-3': String(Date.now()) }) });
  check('thấy URL gốc + cờ -> vẫn chuẩn hoá', JSON.parse(r2.done.body).licenseResp === 'LR');
  const bad = JSON.stringify({ resultcode: -1, resultinfo: 'failed, parameter error' });
  const r3 = store({ url: APPLY, id: 'req-4' }, { status: 200, body: bad });
  check('apply lỗi -> trả nguyên', r3.done.body === undefined);

  const signResp = JSON.stringify({ resultcode: '0', result: { content: { hitopId: ASTRO, status: '2', recycle: '0' }, contentSign: 'SIG' } });
  const r4 = store({ url: SIGN, id: 's1' }, { status: 200, body: signResp }, { store: st });
  check('getresourcesign response KHÔNG bị sửa (band tự verify chữ ký)', r4.done.body === undefined, r4.done);
}
{
  const rows = JSON.stringify({ resultinfo: 'success', resultcode: '0', body: [
    { id: ASTRO, isCharge: '1', contentprivtype: '2', isOrdered: 0 },
    { id: '2186713333', isCharge: '1', contentprivtype: '2', isOrdered: 1 },
    { id: '2177195735', isCharge: '0', contentprivtype: '1', isOrdered: 0 },
    { id: JND491, isCharge: '1', contentprivtype: '2', isOrdered: 0 },
  ] });
  const j = JSON.parse(store({ url: BUY, id: 'b' }, { status: 200, body: rows }).done.body);
  check('auto mặc định: mặt trả phí chưa mua -> 1, free giữ 0', j.body[0].isOrdered === 1 && j.body[1].isOrdered === 1 && j.body[2].isOrdered === 0 && j.body[3].isOrdered === 1, j.body);
  const j2 = JSON.parse(store({ url: BUY, id: 'b' }, { status: 200, body: rows }, { argument: 'auto=false' }).done.body);
  check('auto=tắt: chỉ mặt trong faces', j2.body[0].isOrdered === 0 && j2.body[1].isOrdered === 1 && j2.body[3].isOrdered === 1, j2.body);
}
{
  const stale = makeStore({ 'hwf-rerouted-old': String(Date.now() - 11 * MIN) });
  const r = store({ url: APPLY, id: 'old' }, { status: 200, body: applyOk }, { store: stale });
  check('cờ quá hạn -> bridged=false, vẫn dọn', r.logs.join('\n').indexOf('bridged=false') !== -1 && stale.has('hwf-rerouted-old') === false);
  const broken = { read: function () { throw new Error('no store'); }, write: function () { throw new Error('no store'); } };
  const r2 = store({ url: APPLY, id: 'z' }, { status: 200, body: applyOk }, { store: broken });
  check('$persistentStore hỏng -> script vẫn chạy', JSON.parse(r2.done.body).isOrdered === '0');
  const r3 = store({ url: API + '/v2/getThemeList.do', id: 'q' }, { status: 200, body: '{"list":[]}' });
  check('endpoint khác -> không đổi', r3.done.body === undefined);
}

console.log('== getresourcesign response: mặc định nguyên vẹn, thí nghiệm tamper, sign=normal ==');
{
  const SIGN_PID = 'cna54cdfde39e6d4973b5b7';
  const signBodyOf = function (status, spaced) {
    // hình dạng thật của response (HAR 2026-11-28-201524): resultinfo, result.content, contentSign 768 hex
    const o = { resultinfo: 'success', result: { content: { huid: 'H', hitopId: ASTRO, version: '2.1.3', deviceId: 'D', watchContentHash: 'F', status: status, recycle: '0' },
      contentSign: 'ab'.repeat(384) } };
    return JSON.stringify(o, null, spaced ? 0 : undefined).replace(spaced ? /"status": "2"/ : /$^/, '"status": "2"');
  };
  const plain = signBodyOf('2');
  const flow = function (argument, respBody, init, id) {
    id = id || 't1';
    const st = makeStore(init || {});
    const marked = Object.assign({}, init || {}, { ['hwf-sign-' + ASTRO]: String(Date.now()) });
    const st2 = makeStore(marked);
    reroute({ url: SIGN, method: 'POST', id: id, headers: { 'content-length': '9' }, body: JSON.stringify({ watchDeviceInfo: { screen: '466*466' }, operateType: '0', version: '2.1.3', hitopId: ASTRO, mode: '0' }) },
      { store: st2, argument: argument });
    const out = store({ url: SIGN, id: id }, { status: 200, body: respBody }, { store: st2, argument: argument });
    out.st = st2;
    return out;
  };
  const withoutStatus = function (text) { return JSON.parse(text).result.content; };

  const d = flow(undefined, plain);
  check('mặc định (tamper tắt): response sign nguyên vẹn từng byte', d.done.body === undefined, d.done);
  check('mặc định: log status server trả', d.logs.join('\n').indexOf('[hwf] getresourcesign ' + ASTRO + ': server status=2 [trial]') !== -1, d.logs);
  check('mặc định (trial): không bật thông báo', d.notes.length === 0, d.notes);
  check('dữ liệu signreq được dùng rồi xoá', d.st.has('hwf-signreq-t1') === false);

  const t1 = flow('tamper=1', plain);
  const c1 = JSON.parse(t1.done.body);
  check('tamper=1: status "2" -> "1"', c1.result.content.status === '1', c1.result.content);
  check('tamper=1: contentSign giữ nguyên', c1.result.contentSign === 'ab'.repeat(384));
  const rest = Object.assign({}, c1.result.content); delete rest.status;
  const orig = JSON.parse(plain); const origRest = Object.assign({}, orig.result.content); delete origRest.status;
  check('tamper=1: mọi trường khác giữ nguyên', JSON.stringify(rest) === JSON.stringify(origRest) && c1.resultinfo === 'success');
  check('tamper=1: body chỉ khác đúng 1 ký tự', t1.done.body.length === plain.length && t1.done.body.split('').filter(function (ch, i) { return ch !== plain[i]; }).length === 1);
  check('tamper=1: log + thông báo TAMPER', t1.logs.join('\n').indexOf('TAMPER status 2 -> 1, contentSign unchanged') !== -1 && t1.notes.length === 1 && t1.notes[0][0].indexOf('TAMPERED') !== -1, t1.notes);
  check('mọi dòng ghi chú đủ ngắn (<140 ký tự)', t1.logs.every(function (l) { return l.length <= 140; }), t1.logs.filter(function (l) { return l.length > 140; }));

  const t0 = flow('tamper=0', plain);
  check('tamper=0: status "2" -> "0"', JSON.parse(t0.done.body).result.content.status === '0');

  const sp = flow('tamper=1', signBodyOf('2', true));
  check('tamper=1: JSON có khoảng trắng ("status": "2") vẫn sửa được', sp.done.body !== undefined && JSON.parse(sp.done.body).result.content.status === '1', sp.done);

  // một field "status":"2" KHÁC đứng trước result.content (không có trong response thật): chỉ đúng trường trong content được sửa
  const decoy = flow('tamper=1', JSON.stringify({ extra: { status: '2' }, result: JSON.parse(plain).result }), undefined, 't-decoy');
  check('có field status khác đứng trước -> nhận ra không sửa đúng chỗ, bỏ nguyên vẹn', decoy.done.body === undefined && decoy.notes.length === 1);
  const nested = flow('tamper=1', JSON.stringify({ result: Object.assign({}, JSON.parse(plain).result, { contentSign: 'a'.repeat(384) }) }), undefined, 't-n');
  check('chữ ký khác chiều dài: vẫn chỉ đổi status', nested.done.body !== undefined && JSON.parse(nested.done.body).result.contentSign === 'a'.repeat(384));
  const owned = flow('tamper=1', signBodyOf('0'));
  check('tamper=1 nhưng server trả status "0" -> không đụng', owned.done.body === undefined && owned.notes.length === 1 && owned.notes[0][1] === 'server status=0', owned.notes);

  const err = flow('tamper=1', '{"resultcode":"11001","resultinfo":"up auth failed."}');
  check('tamper=1 nhưng server trả lỗi -> nguyên vẹn + thông báo lỗi', err.done.body === undefined && err.notes.length === 1 && String(err.notes[0][1]).indexOf('resultcode=11001') !== -1, err.notes);

  const garbage = flow('tamper=1', '<html>502</html>');
  check('tamper=1 nhưng body không phải JSON -> nguyên vẹn', garbage.done.body === undefined && garbage.notes.length === 1);

  const n1 = flow('sign=normal', plain);
  check('sign=normal: request không đổi, response nguyên vẹn', n1.done.body === undefined && n1.st.get('hwf-signreq-t1') === undefined);
  check('sign=normal: thông báo status server trả (thí nghiệm a)', n1.notes.length === 1 && n1.notes[0][1] === 'server status=2' && n1.notes[0][2].indexOf('trial_sign=normal') === 0, n1.notes);
  const n2 = flow('sign=normal', '{"resultcode":"11001","resultinfo":"up auth failed."}', undefined, 't2');
  check('sign=normal, server lỗi: thông báo resultcode, response nguyên vẹn', n2.done.body === undefined && n2.notes.length === 1 && String(n2.notes[0][1]).indexOf('resultcode=11001') !== -1, n2.notes);

  // không có dấu vết từ script request: mặt free / mặt đã mua / người gọi khác -> không bao giờ đụng, kể cả khi tamper bật
  const stF = makeStore();
  const f1 = store({ url: SIGN, id: 'free-1' }, { status: 200, body: plain }, { store: stF, argument: 'tamper=1' });
  check('tamper=1 nhưng không phải lượt bridge -> nguyên vẹn, không thông báo', f1.done.body === undefined && f1.notes.length === 0 && stF.has('hwf-signreq-free-1') === false);
  const stale = makeStore({ 'hwf-signreq-old': ASTRO + '|trial|' + (Date.now() - 11 * MIN) });
  const f2 = store({ url: SIGN, id: 'old' }, { status: 200, body: plain }, { store: stale, argument: 'tamper=1' });
  check('dữ liệu signreq quá hạn -> không sửa và được dọn', f2.done.body === undefined && stale.has('hwf-signreq-old') === false);

  [['tamper=off', ''], ['tamper=none', ''], ['tamper=', ''], ['tamper={{{sign_tamper}}}', ''], ['tamper=2', ''], ['tamper=abc', ''], ['tamper=true', '']].forEach(function (kv) {
    const r = flow(kv[0], plain, undefined, 'p-' + kv[0].length);
    check("tham số '" + kv[0] + "' -> tắt (response nguyên vẹn)", r.done.body === undefined);
  });
  const broken = flow('tamper=1', plain, {});
  const run2 = run(storeSrc, { $request: { url: SIGN, method: 'POST', id: 'z9' }, $response: { status: 200, body: plain }, $argument: 'tamper=1',
    $persistentStore: { read: function () { throw new Error('no store'); }, write: function () { throw new Error('no store'); } } });
  check('$persistentStore hỏng -> script response vẫn chạy, body nguyên vẹn', run2.done.body === undefined);
  const run3 = run(storeSrc, { $request: { url: SIGN, method: 'POST', id: 'z8' }, $response: { status: 200, body: '' }, $argument: 'tamper=1' });
  check('response rỗng (sign=none nếu script response vẫn chạy) -> không lỗi', run3.done.body === undefined);
  const noNotify = makeStore({ 'hwf-signreq-nn': ASTRO + '|trial|' + Date.now() });
  const run4 = run(storeSrc, { $request: { url: SIGN, method: 'POST', id: 'nn' }, $response: { status: 200, body: plain }, $argument: 'tamper=1', $persistentStore: noNotify, __nonotify: true });
  check('không có $notification -> vẫn tamper được', run4.done.body !== undefined && JSON.parse(run4.done.body).result.content.status === '1');
  const throwing = makeStore({ 'hwf-signreq-tn': ASTRO + '|trial|' + Date.now() });
  const run5 = run(storeSrc, { $request: { url: SIGN, method: 'POST', id: 'tn' }, $response: { status: 200, body: plain }, $argument: 'tamper=1', $persistentStore: throwing,
    $notification: { post: function () { throw new Error('banner failed'); } } });
  check('$notification.post ném lỗi -> response vẫn được sửa', run5.done.body !== undefined && JSON.parse(run5.done.body).result.content.status === '1');
  check('script response không đọc body của request (vẫn giữ nguyên tắc cũ)', !/req\.body|\$request\.body/.test(storeSrc));
  void broken; void withoutStatus; void SIGN_PID;
}

console.log('== module cũ vẫn lưu tham số cũ (allpaid=false; signfix=false) ==');
{
  const stale = 'faces=2183629533-3e660348253a4a56af00-2.1.1;precheck=true;signfix=false;allpaid=false'; // mặc định của bản module 1
  const st = makeStore();
  const r = precheck(st, 'o1', pageLoadPrecheck, denied, stale);
  check('khoá cũ allpaid=false bị bỏ qua: pre-check vẫn thành "đã mua"', JSON.parse(r.done.body).downUrl, r.done);
  const st2 = makeStore({ ['hwf-bridge-' + ASTRO]: ASTRO_PID + '|2.1.3|' + Date.now(), ['hwf-sign-' + ASTRO]: String(Date.now()) });
  const n = reroute({ url: QUERY, method: 'POST', id: 'o2', headers: {}, body: 'hitopid=' + ASTRO + '&licenseReq=' + LIC }, { store: st2, argument: stale });
  check('khoá cũ allpaid=false: native query vẫn được bridge', n.done.url === APPLY, n.done);
  const sg = reroute({ url: SIGN, method: 'POST', id: 'o3', headers: {}, body: JSON.stringify({ operateType: '0', hitopId: ASTRO }) }, { store: makeStore({ ['hwf-sign-' + ASTRO]: String(Date.now()) }), argument: stale });
  check('khoá cũ signfix=false bị bỏ qua: vẫn xin chứng thực kiểu dùng thử', JSON.parse(sg.done.body).operateType === '1', sg.done);
  const off = precheck(makeStore(), 'o4', pageLoadPrecheck, denied, stale + ';auto=false');
  check('auto=false tường minh (khoá mới) vẫn được tôn trọng', off.done.body === undefined);
}

console.log('== log banner ==');
{
  const r = precheck(makeStore(), 'b1', pageLoadPrecheck, denied);
  check('response: phiên bản + cấu hình hiệu lực', r.logs.join('\n').indexOf('[hwf v13] response query auto=true precheck=true') !== -1, r.logs);
  const n = reroute({ url: QUERY, method: 'POST', id: 'b2', headers: {}, body: 'hitopid=' + JND491 + '&licenseReq=' + LIC });
  check('request: phiên bản + cấu hình hiệu lực', n.logs.join('\n').indexOf('[hwf v13] request downloadinfo/query auto=true sign=trial') !== -1, n.logs);
  check('request: tamper tắt ghi rõ trong banner', n.logs.join('\n').indexOf(' tamper=off') !== -1, n.logs);
  const q = reroute({ url: API + '/v2/getThemeList.do', method: 'POST', headers: {}, body: '' });
  check('endpoint không khớp: không log, không làm gì', q.logs.length === 0 && q.done.url === undefined);
}

console.log('== kịch bản end-to-end (cùng một $persistentStore) ==');
{
  const st = makeStore();
  store({ url: DETAIL, id: 's0' }, { status: 200, body: detailBody }, { store: st });
  const p1 = precheck(st, 's1', pageLoadPrecheck, denied);
  const p2 = precheck(st, 's2', tapPrecheck, denied);
  check('1-2. hai pre-check đều thành "đã mua" + downUrl khác rỗng', JSON.parse(p1.done.body).downUrl && JSON.parse(p2.done.body).downUrl);
  const n = reroute({ url: QUERY, method: 'POST', id: 's3', headers: { 'content-length': '1' }, body: nativeBody }, { store: st });
  check('3. native query -> experience/apply', n.done.url === APPLY && formToObj(n.done.body).licenseReq === LIC);
  const a = store({ url: APPLY, id: 's3' }, { status: 200, body: applyOk }, { store: st });
  check('4. response apply được chuẩn hoá', JSON.parse(a.done.body).isOrdered === '0');
  const sg = reroute({ url: SIGN, method: 'POST', id: 's4', headers: {}, body: JSON.stringify({ operateType: '0', hitopId: ASTRO, mode: '0' }) }, { store: st });
  check('5. getresourcesign -> operateType 1', JSON.parse(sg.done.body).operateType === '1');
  const sr = store({ url: SIGN, id: 's4' }, { status: 200, body: JSON.stringify({ result: { content: { hitopId: ASTRO, status: '2' }, contentSign: 'SIG' } }) }, { store: st });
  check('6. response sign nguyên vẹn', sr.done.body === undefined);
}

console.log('== export: xin thêm một license cho khoá RSA của ta ==');
{
  const PUB = 'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA0DgnMscs1b46JKV0iSbLCUC+8R//cuHIS4ACICalIYR5Q6k/4ks/z4K/bJcP0gHbCCzPnvlBWa1op2Tx7XuZ5+XW1No8cQI4Fku6d9QMVvYtSqwe4IHZ6iLJi42DZje+mSRgJzEgqEVe8RkqdetejAyUDUrvTRk9J7MyPVDKqmTv0eUz2psjYDh4XpoSF7wnXZXXzk69l7PJ+aSqEOmfjluXCCNRsn+iUwAUVv5TxDRokgauExh8skvRhAS4ow0s4UZ1lOoGrdHzTw3Y8Ufaw7C3kZXaGuX4OFiXw1n+FfWtBZxlKWR+PVX8SB3Yjg1ztoIw6NWPzdaAS016iN3O0wIDAQAB';
  const FREE = '2177195735';
  const freeUrl = API + '/tis/service/v2/downloadinfo/queryfree?hitopid=' + FREE + '&licenseReq=' + LIC + '&screen=466*466&type=1';
  const sha = require('crypto');
  const hexOf = function (u8) { return Buffer.from(u8).toString('hex'); };
  const b64u = function (buf) { return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_'); };

  const prim = run(rerouteSrc, { $request: { url: 'https://example.invalid/other', method: 'GET', headers: {} } }).sandbox;
  check('SHA-256("")', hexOf(prim.hwfSha256(new Uint8Array(0))) === sha.createHash('sha256').update('').digest('hex'));
  check('SHA-256("abc")', hexOf(prim.hwfSha256(prim.hwfAscii('abc'))) === sha.createHash('sha256').update('abc').digest('hex'));
  const long = 'abc'.repeat(200);
  check('SHA-256 600 byte (nhiều khối)', hexOf(prim.hwfSha256(prim.hwfAscii(long))) === sha.createHash('sha256').update(long).digest('hex'));
  const longKey = 'k'.repeat(100);
  check('HMAC-SHA256 với khoá > 64 byte', hexOf(prim.hwfHmacSha256(prim.hwfAscii(longKey), prim.hwfAscii(long))) === sha.createHmac('sha256', longKey).update(long).digest('hex'));
  check('base64url giữ padding "="', prim.hwfB64url(prim.hwfAscii('{"a":1}')) === b64u(Buffer.from('{"a":1}')));

  prim.hwfNonce = function () { return '00112233445566778899aabbccddeeff'; };
  prim.hwfStamp = function () { return '20261128120000'; };
  const parts = prim.hwfBuildLicenseReq(FREE + '1', PUB).split('.');
  const dec = function (x) { return Buffer.from(x.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString(); };
  check('licenseReq header đúng dạng Android', dec(parts[0]) === '{"version":"1.0","nonce":"00112233445566778899aabbccddeeff","signAlg":1}', dec(parts[0]));
  check('licenseReq payload mang pubkey của ta + keyId', dec(parts[1]) === '{"clientInfo":{"clientTimestamp":"20261128120000","clientVersion":"1.0","clientOSAPIVersion":34,"clientPubKey":"' + PUB + '"},"contentInfo":{"keyid":"21771957351"}}', dec(parts[1]));
  check('chữ ký = HMAC-SHA256(K, header.payload)', parts[2] === b64u(sha.createHmac('sha256', '9063a558b0b9170b45c9bbc0b6731f78559f5b622f49e33f8d9135c18e240dbe').update(parts[0] + '.' + parts[1]).digest()), parts[2]);

  const stub = function () {
    const c = { calls: [] };
    c.client = {
      get: function (o, cb) { c.calls.push(['GET', o]); cb(null, { status: 200 }, JSON.stringify({ resultcode: '0', licenseResp: 'LRX' })); },
      post: function (o, cb) { c.calls.push(['POST', o]); cb(null, { status: 200 }, JSON.stringify({ resultcode: '0', licenseResp: 'LRP' })); },
    };
    return c;
  };
  const arg = 'export=' + FREE + ';export_pubkey=' + PUB;
  {
    const st = stub();
    const r = reroute({ url: freeUrl, method: 'GET', headers: { 'user-agent': 'X', 'x-usertoken': 'T', 'content-length': '3' } }, { argument: arg, http: st.client });
    check('queryfree + export: request gốc không bị sửa', r.done.url === undefined && r.done.body === undefined);
    check('gửi đúng 1 request phụ (GET)', st.calls.length === 1 && st.calls[0][0] === 'GET', st.calls.length);
    const o = st.calls[0][1]; const kv = formToObj(String(o.url).split('?')[1]);
    check('request phụ giữ hitopid/screen/type, chỉ đổi licenseReq', kv.hitopid === FREE && kv.screen === '466*466' && kv.type === '1' && kv.licenseReq !== LIC && kv.licenseReq.split('.').length === 3, kv);
    check('request phụ mang token của app, bỏ content-length, đánh dấu x-hwf-export', o.headers['x-usertoken'] === 'T' && o.headers['content-length'] === undefined && o.headers['x-hwf-export'] === '1', o.headers);
    check('licenseResp được ghi vào log của request (dòng đầu + part)', r.logs.join('\n').indexOf('[hwf-export] 2177195735 resultcode=0') !== -1 && r.logs.join('\n').indexOf('licenseResp length=3') !== -1 && r.logs.some(function (l) { return / licenseResp part 1\/1 LRX$/.test(l); }), r.logs);
  }
  {
    const st = stub();
    reroute({ url: freeUrl, method: 'GET', headers: {} }, { http: st.client });
    check('export tắt mặc định: không gửi request phụ', st.calls.length === 0);
    const st2 = stub();
    const r2 = reroute({ url: freeUrl, method: 'GET', headers: { 'x-hwf-export': '1' } }, { argument: arg, http: st2.client });
    check('request phụ của chính mình không bị xử lý lại', st2.calls.length === 0 && r2.logs.length === 0, r2.logs);
    const st3 = stub();
    reroute({ url: freeUrl, method: 'GET', headers: {} }, { argument: 'export=' + FREE, http: st3.client });
    check('thiếu export_pubkey -> tắt', st3.calls.length === 0);
    const st4 = stub();
    reroute({ url: freeUrl, method: 'GET', headers: {} }, { argument: 'export=*;export_pubkey=' + PUB, http: st4.client });
    check('export=* : mọi mặt', st4.calls.length === 1);
    const st5 = stub();
    reroute({ url: freeUrl, method: 'GET', headers: {} }, { argument: 'export=none;export_pubkey=' + PUB, http: st5.client });
    check('export=none : tắt', st5.calls.length === 0);
    const HEX = Buffer.from(PUB, 'base64').toString('hex');
    const st6 = stub();
    reroute({ url: freeUrl, method: 'GET', headers: {} }, { argument: 'export=' + FREE + ';export_pubkey=' + HEX, http: st6.client });
    const kv6 = formToObj(String(st6.calls[0][1].url).split('?')[1]);
    const pl6 = JSON.parse(Buffer.from(kv6.licenseReq.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString());
    check('export_pubkey dạng hex -> clientPubKey base64 chuẩn trong licenseReq', st6.calls.length === 1 && pl6.clientInfo.clientPubKey === PUB, pl6.clientInfo.clientPubKey);
  }
  {
    const st = stub();
    const st2 = makeStore({ ['hwf-bridge-' + ASTRO]: ASTRO_PID + '|2.1.3|' + Date.now() });
    const r = reroute({ url: QUERY, method: 'POST', id: 'e1', headers: { 'x-usertoken': 'T', 'content-type': 'application/x-www-form-urlencoded' }, body: nativeBody },
      { store: st2, argument: 'export=' + ASTRO + ';export_pubkey=' + PUB, http: st.client });
    check('bridge + export: request chính vẫn được chuyển sang apply', r.done.url === APPLY && formToObj(r.done.body).licenseReq === LIC, r.done);
    check('request phụ là POST tới apply', st.calls.length === 1 && st.calls[0][0] === 'POST' && st.calls[0][1].url === APPLY, st.calls);
    const kv = formToObj(st.calls[0][1].body), main = formToObj(r.done.body);
    check('request phụ giống request chính trừ licenseReq', kv.productId === main.productId && kv.hitopid === main.hitopid && kv.ver === main.ver && kv.isZip === main.isZip && kv.licenseReq !== LIC && kv.licenseReq.indexOf('.') > 0, kv);
    check('request phụ có token + đánh dấu', st.calls[0][1].headers['x-usertoken'] === 'T' && st.calls[0][1].headers['x-hwf-export'] === '1');
    check('log có licenseResp của apply (dòng đầu + part)', r.logs.join('\n').indexOf('licenseResp length=3') !== -1 && r.logs.some(function (l) { return / licenseResp part 1\/1 LRP$/.test(l); }), r.logs);
    check('license được cầm theo $request.id cho script response', st2.get('hwf-export-e1') === 'LRP', st2.get('hwf-export-e1'));
    check('mọi dòng ghi chú đủ ngắn để Surge không cắt (<140 ký tự)', r.logs.every(function (l) { return l.length <= 140; }), r.logs.filter(function (l) { return l.length > 140; }));
    const inj = store({ url: APPLY, id: 'e1' }, { status: 200, body: applyOk }, { store: st2 });
    const jj = JSON.parse(inj.done.body);
    check('script response thêm field hwf_export_license vào JSON của app', jj.hwf_export_license === 'LRP', jj);
    check('các field gốc vẫn nguyên', jj.resultcode === '0' && jj.licenseResp === 'LR' && jj.downUrl === 'https://cdn/x.hwt?sig=1' && jj.isOrdered === '0');
    check('stash được dùng rồi xoá', st2.has('hwf-export-e1') === false);
    const again = store({ url: APPLY, id: 'e1' }, { status: 200, body: applyOk }, { store: st2 });
    check('lần sau không thêm nữa', JSON.parse(again.done.body || applyOk).hwf_export_license === undefined);
  }
  {
    const st = makeStore(); const http = { get: function (o, cb) { cb(null, { status: 200 }, JSON.stringify({ resultcode: '0', licenseResp: 'LRX' })); } };
    reroute({ url: freeUrl, method: 'GET', id: 'f1', headers: {} }, { argument: 'export=' + FREE + ';export_pubkey=' + PUB, http: http, store: st });
    const r = store({ url: API + '/tis/service/v2/downloadinfo/queryfree', id: 'f1' }, { status: 200, body: JSON.stringify({ resultcode: '0', resultinfo: 'Success', licenseResp: 'APP', downUrl: 'https://cdn/f.hwt', hashCode: '' }) }, { store: st });
    const j = JSON.parse(r.done.body);
    check('queryfree: field hwf_export_license thêm vào response, field gốc nguyên vẹn', j.hwf_export_license === 'LRX' && j.licenseResp === 'APP' && j.downUrl === 'https://cdn/f.hwt', j);
    const st2 = makeStore({ 'hwf-export-n1': 'STALE' });
    const r2 = store({ url: BUY, id: 'n1' }, { status: 200, body: '{"resultcode":"0","body":[]}' }, { store: st2 });
    check('response không phải license: không thêm field', r2.done.body === undefined && st2.has('hwf-export-n1') === false);
    const st3 = makeStore({ 'hwf-export-n2': 'NEW' });
    const r3 = store({ url: APPLY, id: 'n2' }, { status: 200, body: JSON.stringify({ resultcode: '0', licenseResp: 'LR', downUrl: 'u', hwf_export_license: 'OLD' }) }, { store: st3 });
    check('field đã có thì không ghi đè', JSON.parse(r3.done.body).hwf_export_license === 'OLD');
  }
  {
    const failing = { post: function (o, cb) { cb(new Error('boom')); } };
    const st = makeStore({ ['hwf-bridge-' + ASTRO]: ASTRO_PID + '|2.1.3|' + Date.now() });
    const r = reroute({ url: QUERY, method: 'POST', id: 'e2', headers: {}, body: nativeBody }, { store: st, argument: 'export=' + ASTRO + ';export_pubkey=' + PUB, http: failing });
    check('request phụ lỗi: request chính vẫn đi tiếp', r.done.url === APPLY && r.logs.join('\n').indexOf('side request failed') !== -1, r.logs);
    const silent = { post: function () {} };
    const st2 = makeStore({ ['hwf-bridge-' + ASTRO]: ASTRO_PID + '|2.1.3|' + Date.now() });
    const r2 = reroute({ url: QUERY, method: 'POST', id: 'e3', headers: {}, body: nativeBody }, { store: st2, argument: 'export=' + ASTRO + ';export_pubkey=' + PUB, http: silent,
      });
    check('request phụ không trả lời: hết chờ vẫn đi tiếp, $done gọi một lần', r2.done.url === APPLY);
    const st3 = makeStore({ ['hwf-bridge-' + ASTRO]: ASTRO_PID + '|2.1.3|' + Date.now() });
    const r3 = reroute({ url: QUERY, method: 'POST', id: 'e4', headers: {}, body: nativeBody }, { store: st3 });
    check('không có $httpClient: bridge vẫn hoạt động', r3.done.url === APPLY);
  }
}

console.log('== module thật: thay placeholder bằng #!arguments rồi chạy end-to-end ==');
{
  // Đọc file module như Surge đọc: lấy #!arguments, thay {{{name}}} trong argument của mỗi dòng script,
  // rồi chạy đúng kịch bản: pre-check -> native query -> apply response -> getresourcesign request -> response.
  const readModule = function (file) {
    const text = fs.readFileSync(path.join(ROOT, file), 'utf8');
    const argsText = /#!arguments=(.+)/.exec(text)[1];
    const values = {};
    argsText.split(',').forEach(function (part) { const kv = part.split(':'); values[kv[0]] = kv.slice(1).join(':'); });
    const script = function (name) {
      const line = text.split('\n').filter(function (l) { return l.indexOf(name + ' = ') === 0; })[0];
      // Surge thay {{{tên_tham_số}}} (ba cặp ngoặc) bằng giá trị tương ứng của #!arguments
      const argMatch = /argument="([^"]*)"/.exec(line);     // script API (hwf-api) không có argument
      const arg = argMatch ? argMatch[1].replace(/\{\{\{(\w+)\}\}\}/g, function (m, k) { return values[k] === undefined ? m : values[k]; }) : '';
      const path2 = /script-path=([^,]+)/.exec(line)[1];
      return { argument: arg, scriptPath: path2 };
    };
      return { values: values, reroute: script('hwf-reroute'), store: script('hwf-store'), api: script('hwf-api') };
  };
  const trialBody = JSON.stringify({ resultinfo: 'success', result: { content: { huid: 'H', hitopId: ASTRO, version: '2.1.3', deviceId: 'D', watchContentHash: 'F', status: '2', recycle: '0' }, contentSign: 'ab'.repeat(384) } });
  [
    ['huawei-watchface.sgmodule', 'trial', undefined],
    ['huawei-watchface-mars.sgmodule', 'trial', undefined],
    ['huawei-watchface-exp-a.sgmodule', 'normal', undefined],
    ['huawei-watchface-exp-b.sgmodule', 'trial', '1'],
    ['huawei-watchface-exp-b0.sgmodule', 'trial', '0'],
    ['huawei-watchface-exp-n.sgmodule', 'none', undefined],
    ['huawei-watchface-iphone.sgmodule', 'trial', undefined],
  ].forEach(function (row) {
    const m = readModule(row[0]);
    check(row[0] + ': placeholder được thay hết', !/[{}]{3}/.test(m.reroute.argument) && !/[{}]{3}/.test(m.store.argument), [m.reroute.argument.slice(0, 80), m.store.argument]);
    const vRe = new RegExp('\\?v=' + 13 + '$');
    check(row[0] + ': script-path là bản ' + 13, vRe.test(m.reroute.scriptPath) && vRe.test(m.store.scriptPath) && vRe.test(m.api.scriptPath), [m.reroute.scriptPath, m.store.scriptPath, m.api.scriptPath]);
    const st = makeStore();
    const ra = m.reroute.argument, sa = m.store.argument;
    const detail = store({ url: DETAIL, id: 'm0' }, { status: 200, body: detailBody }, { store: st, argument: sa });
    check(row[0] + ': response detail không đổi', detail.done.body === undefined);
    const p1 = reroute({ url: QUERY, method: 'POST', id: 'm1', headers: {}, body: tapPrecheck }, { store: st, argument: ra });
    const p2 = store({ url: QUERY, id: 'm1' }, { status: 200, body: denied }, { store: st, argument: sa });
    check(row[0] + ': pre-check -> đã mua', p2.done.body !== undefined && JSON.parse(p2.done.body).isOrdered === '0');
    const n = reroute({ url: QUERY, method: 'POST', id: 'm2', headers: {}, body: nativeBody }, { store: st, argument: ra });
    check(row[0] + ': native query -> experience/apply', n.done.url === APPLY);
    const a = store({ url: APPLY, id: 'm2' }, { status: 200, body: applyOk }, { store: st, argument: sa });
    check(row[0] + ': apply response chuẩn hoá', JSON.parse(a.done.body).isOrdered === '0');
    const sg = reroute({ url: SIGN, method: 'POST', id: 'm3', headers: {}, body: JSON.stringify({ watchDeviceInfo: { screen: '466*466' }, operateType: '0', version: '2.1.3', hitopId: ASTRO, mode: '0' }) }, { store: st, argument: ra });
    if (row[1] === 'none') {
      check('exp-n: getresourcesign trả response rỗng ngay tại Surge', sg.done.response && sg.done.response.status === 200 && sg.done.response.body === '' && sg.notes.length === 1, sg.done);
    } else check(row[0] + ': getresourcesign request theo trial_sign=' + row[1], (JSON.parse(sg.done.body || '{}').operateType === '1') === (row[1] === 'trial'));
    const sr = store({ url: SIGN, id: 'm3' }, { status: 200, body: trialBody }, { store: st, argument: sa });
    if (row[2] === undefined && row[1] !== 'none') {
      check(row[0] + ': getresourcesign response nguyên vẹn', sr.done.body === undefined && sr.notes.length === (row[1] === 'normal' ? 1 : 0), sr.notes);
    } else if (row[2] !== undefined) {
      check(row[0] + ': status "2" -> "' + row[2] + '"', sr.done.body !== undefined && JSON.parse(sr.done.body).result.content.status === row[2] && sr.notes.length === 1, sr.notes);
    }
  });
}

console.log('== API cho app iPhone (http://203.0.113.1) và dữ liệu mà hai script kia giữ ==');
{
  const PUB = 'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA0DgnMscs1b46JKV0iSbLCUC+8R//cuHIS4ACICalIYR5Q6k/4ks/z4K/bJcP0gHbCCzPnvlBWa1op2Tx7XuZ5+XW1No8cQI4Fku6d9QMVvYtSqwe4IHZ6iLJi42DZje+mSRgJzEgqEVe8RkqdetejAyUDUrvTRk9J7MyPVDKqmTv0eUz2psjYDh4XpoSF7wnXZXXzk69l7PJ+aSqEOmfjluXCCNRsn+iUwAUVv5TxDRokgauExh8skvRhAS4ow0s4UZ1lOoGrdHzTw3Y8Ufaw7C3kZXaGuX4OFiXw1n+FfWtBZxlKWR+PVX8SB3Yjg1ztoIw6NWPzdaAS016iN3O0wIDAQAB';
  const api = function (url, init) {
    const r = run(apiSrc, { $request: { url: url, method: 'GET', headers: {}, id: 'a1' }, $persistentStore: makeStore(init || {}) });
    return { done: r.done, body: r.done.response ? JSON.parse(r.done.response.body) : null, status: r.done.response && r.done.response.status };
  };
  let r = api('http://203.0.113.1/faces');
  check('/faces: rỗng khi chưa có gì', r.status === 200 && r.body.faces.length === 0 && r.done.response.headers['Content-Type'].indexOf('application/json') === 0, r.done);
  r = api('http://203.0.113.1/license?hitopId=2187143733');
  check('/license chưa có: 404 với gợi ý', r.status === 404 && /no license/.test(r.body.error), r.done);
  r = api('http://203.0.113.1/license?hitopId=abc');
  check('/license hitopId sai: 400', r.status === 400, r.done);
  r = api('http://203.0.113.1/other');
  check('đường dẫn lạ: 404, không đi ra mạng', r.status === 404 && r.done.response, r.done);
  // getDetailResourceInfo.do: học tên tiếng Anh (language 65), dự phòng tên đầu
  {
    const st6 = makeStore();
    store({ url: DETAIL, id: 't1' }, { status: 200, body: detailBody }, { store: st6 });
    check('detail: học productId|version như trước', st6.get('hwf-face-' + ASTRO) === ASTRO_PID + '|2.1.3');
    const st7 = makeStore();
    store({ url: DETAIL, id: 't2' }, { status: 200, body: JSON.stringify({ resultCode: '0', list: [{ hitopId: ASTRO, productId: ASTRO_PID, version: '2.1.3', isCharge: '1',
      title: [{ language: '64', title: '太空液晶EN' }, { language: '65', title: 'Astronaut LCD' }] }] }) }, { store: st7 });
    check('detail: lưu tên tiếng Anh vào hwf-title-', st7.get('hwf-title-' + ASTRO) === 'Astronaut LCD', st7.get('hwf-title-' + ASTRO));
    const st8 = makeStore();
    store({ url: DETAIL, id: 't3' }, { status: 200, body: JSON.stringify({ resultCode: '0', list: [{ hitopId: ASTRO, productId: ASTRO_PID, version: '2.1.3', title: [{ language: '64', title: 'Chỉ tiếng Trung' }] }] }) }, { store: st8 });
    check('detail: không có tên tiếng Anh thì lấy tên đầu', st8.get('hwf-title-' + ASTRO) === 'Chỉ tiếng Trung');
    const st9 = makeStore();
    store({ url: DETAIL, id: 't4' }, { status: 200, body: JSON.stringify({ resultCode: '0', list: [{ hitopId: ASTRO, productId: ASTRO_PID, version: '2.1.3' }] }) }, { store: st9 });
    check('detail: không có title thì không ghi gì', st9.get('hwf-title-' + ASTRO) === undefined);
  }
  const kept = { 'hwf-ids': '2187143733|2177195735|2187143733', 'hwf-license-2187143733': 'L'.repeat(800), 'hwf-downurl-2187143733': 'https://cdn/x.hwt?s=1',
    'hwf-facever-2187143733': '2.1.1', 'hwf-lictime-2187143733': '1795000000000', 'hwf-title-2187143733': 'Mars Trajectory' };
  r = api('http://203.0.113.1/faces', kept);
  check('/faces: liệt kê mỗi mặt một lần, kèm license/downUrl/version/time', JSON.stringify(r.body.faces) === JSON.stringify([
    { hitopId: '2187143733', version: '2.1.1', title: 'Mars Trajectory', downUrl: 'https://cdn/x.hwt?s=1', license: true, time: 1795000000000 },
    { hitopId: '2177195735', version: '', title: '', downUrl: '', license: false, time: 0 }]), r.body);
  r = api('http://203.0.113.1/license?hitopId=2187143733', kept);
  check('/license: trả licenseResp, downUrl và title', r.status === 200 && r.body.licenseResp === 'L'.repeat(800) && r.body.downUrl === 'https://cdn/x.hwt?s=1' && r.body.hitopId === '2187143733' && r.body.title === 'Mars Trajectory', r.body);
  r = api('http://203.0.113.1/license?hitopId=2177195735', kept);
  check('/license của mặt chỉ có trong danh sách mà chưa có license: 404', r.status === 404, r.done);
  r = api('https://api-dra.theme.dbankcloud.com/hwf/license?hitopId=2187143733', kept);
  check('đường dẫn dự phòng qua MITM (…/hwf/…): cũng trả license', r.status === 200 && r.body.licenseResp === 'L'.repeat(800) && r.body.downUrl === 'https://cdn/x.hwt?s=1', r.body);

  // reroute ghi hwf-ids / hwf-lictime- khi xin được license, và hwf-faceid-<id> khi bridge
  const st = makeStore({ ['hwf-bridge-' + ASTRO]: ASTRO_PID + '|2.1.3|' + Date.now(), ['hwf-face-' + ASTRO]: ASTRO_PID + '|2.1.3' });
  const stub2 = { post: function (o, cb) { cb(null, { status: 200 }, JSON.stringify({ resultcode: '0', licenseResp: 'L'.repeat(900) })); }, get: function (o, cb) { cb(null, { status: 200 }, JSON.stringify({ resultcode: '0', licenseResp: 'L'.repeat(900) })); } };
  reroute({ url: QUERY, method: 'POST', id: 'x1', headers: {}, body: nativeBody }, { store: st, argument: 'export=' + ASTRO + ';export_pubkey=' + PUB, http: stub2 });
  check('xin được license -> nhớ mặt vào hwf-ids và hwf-lictime-', st.get('hwf-ids') === ASTRO && /^\d{12,}$/.test(String(st.get('hwf-lictime-' + ASTRO))) && st.get('hwf-license-' + ASTRO) === 'L'.repeat(900), st.get('hwf-ids'));
  check('bridge native query -> ghi hwf-faceid-<id>', st.get('hwf-faceid-x1') === ASTRO, st.get('hwf-faceid-x1'));
  // store: response apply của chính request đó -> giữ địa chỉ file
  const inj = store({ url: APPLY, id: 'x1' }, { status: 200, body: JSON.stringify({ resultcode: '0', resultinfo: 'Success', licenseResp: 'LR', downUrl: 'https://cdn/astro.hwt?sig=9', cipherVersion: '2', hashCode: '' }) }, { store: st });
  check('apply response: hwf-downurl-<hitopId> = downUrl, hwf-facever- từ cache, cờ faceid dùng rồi xoá',
    st.get('hwf-downurl-' + ASTRO) === 'https://cdn/astro.hwt?sig=9' && st.get('hwf-facever-' + ASTRO) === '2.1.3' && st.get('hwf-faceid-x1') === undefined, st.get('hwf-downurl-' + ASTRO));
  check('apply response vẫn được chuẩn hoá như trước', JSON.parse(inj.done.body).isOrdered === '0');
  // lượt bridge thường (không export) không giữ địa chỉ
  const st3 = makeStore({ 'hwf-rerouted-plain': String(Date.now()), 'hwf-faceid-plain': ASTRO });
  store({ url: APPLY, id: 'plain' }, { status: 200, body: applyOk }, { store: st3 });
  check('không export -> không giữ downUrl, cờ faceid vẫn được dọn', st3.get('hwf-downurl-' + ASTRO) === undefined && st3.get('hwf-faceid-plain') === undefined);
  // mặt free: địa chỉ lấy từ response queryfree, hitopId từ URL
  const st4 = makeStore({ 'hwf-export-free1': 'L'.repeat(900) });
  store({ url: API + '/tis/service/v2/downloadinfo/queryfree?hitopid=2177195735&licenseReq=' + LIC, id: 'free1' },
    { status: 200, body: JSON.stringify({ resultcode: '0', resultinfo: 'Success', licenseResp: 'APP', downUrl: 'https://cdn/f.hwt?sig=2', hashCode: '' }) }, { store: st4 });
  check('queryfree + export: giữ downUrl của mặt free', st4.get('hwf-downurl-2177195735') === 'https://cdn/f.hwt?sig=2', st4.get('hwf-downurl-2177195735'));
  // địa chỉ giả của pre-check không bao giờ được giữ
  const st5 = makeStore({ 'hwf-export-fake': 'L'.repeat(900), 'hwf-faceid-fake': ASTRO });
  store({ url: APPLY, id: 'fake' }, { status: 200, body: JSON.stringify({ resultcode: '0', licenseResp: 'LR', downUrl: 'https://hwf-bridge.invalid/download' }) }, { store: st5 });
  check('downUrl giả (placeholder) không được giữ', st5.get('hwf-downurl-' + ASTRO) === undefined);
}

console.log(passed + ' passed, ' + failures + ' failed');
process.exit(failures ? 1 : 0);
