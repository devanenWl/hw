// Kiểm tra logic hai script Surge bằng Node (mô phỏng API của Surge: $request/$response/$done/$argument/$persistentStore).
// Chạy: node test/test_scripts.js
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const rerouteSrc = fs.readFileSync(path.join(ROOT, 'scripts', 'hwf-reroute.js'), 'utf8');
const storeSrc = fs.readFileSync(path.join(ROOT, 'scripts', 'hwf-store.js'), 'utf8');

const API = 'https://api-dra.theme.dbankcloud.com/servicesupport/theme';
const QUERY = API + '/tis/service/v2/downloadinfo/query';
const APPLY = API + '/tis/service/v2/experience/apply';
const BUY = API + '/tis/service/v2/getBuySourceByIds';
const SIGN = API + '/v2/service/resource/getresourcesign';
const DETAIL = API + '/v2/getDetailResourceInfo.do';
const LIC = 'eyJhbGciOiJub25lIn0.eyJrZXlJZCI6IjIxODM2Mjk1MzMxIn0.kK_x-Ye8abc';
const JND491 = '2183629533';
const ASTRO = '2181399699';            // "Astronaut LCD": mặt đã thử trong HAR 2026-11-28-173012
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

function run(src, env) {
  const captured = { done: undefined, logs: [] };
  const sandbox = {
    console: { log: function (m) { captured.logs.push(String(m)); } },
    $done: function (obj) { captured.done = obj || {}; },
  };
  Object.keys(env || {}).forEach(function (key) { sandbox[key] = env[key]; });
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox, { timeout: 2000 });
  if (captured.done === undefined) throw new Error('$done() was not called');
  return captured;
}

function reroute(req, options) {
  options = options || {};
  return run(rerouteSrc, { $request: req, $argument: options.argument, $persistentStore: options.store || makeStore() });
}
function store(req, resp, options) {
  options = options || {};
  return run(storeSrc, { $request: req, $response: resp, $argument: options.argument, $persistentStore: options.store || makeStore() });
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
const pageLoadPrecheck = 'licenseReq=&hitopid=' + ASTRO + '&type=1&isSupportedFreeDiscount=1&productId=undefined&userId=U1&screen=466*466&isZip=undefined&isVipVersion=1&versionCode=201035311&contentPrivType=1,2,4';
const tapPrecheck = 'licenseReq=&hitopid=' + ASTRO + '&type=1&isSupportedFreeDiscount=1&productId=' + ASTRO_PID + '&userId=U1&screen=466*466&isZip=true&isVipVersion=1&versionCode=201035311&contentPrivType=1,2,4';
const nativeBody = 'productId=' + ASTRO_PID + '&hitopid=' + ASTRO + '&licenseReq=' + LIC + '&userId=U1&type=1&screen=466*466&isVipVersion=1&versionCode=1700010308';

console.log('== store: pre-check (downloadinfo/query, licenseReq rỗng) ==');
{
  const st = makeStore();
  const r = store({ url: QUERY, id: 'p0', body: pageLoadPrecheck }, { status: 200, body: denied }, { store: st });
  const j = JSON.parse(r.done.body);
  check('server -3 -> resultcode 0', j.resultcode === 0, j);
  check('isOrdered = "0" (chuỗi: H5 so isOrdered === "0")', j.isOrdered === '0' && typeof j.isOrdered === 'string', j.isOrdered);
  check('downUrl KHÔNG rỗng (H5 cần fileUrl để chuyển cho native)', typeof j.downUrl === 'string' && j.downUrl.length > 0, j.downUrl);
  check('các trường query đầy đủ', j.licenseResp === '' && j.hashCode === '' && j.cipherVersion === '2');
  check('productId chưa biết -> chưa arm bridge', st.has('hwf-bridge-' + ASTRO) === false);
}
{
  const st = makeStore({ ['hwf-face-' + ASTRO]: ASTRO_PID + '|2.1.3' });
  store({ url: QUERY, id: 'p1', body: pageLoadPrecheck }, { status: 200, body: denied }, { store: st });
  const mark = String(st.get('hwf-bridge-' + ASTRO)).split('|');
  check('đã học mặt -> arm bridge với productId|version từ cache', mark[0] === ASTRO_PID && mark[1] === '2.1.3', mark);
}
{
  const st = makeStore();
  store({ url: QUERY, id: 'p2', body: tapPrecheck }, { status: 200, body: denied }, { store: st });
  const mark = String(st.get('hwf-bridge-' + ASTRO)).split('|');
  check('pre-check lúc bấm (productId thật) -> arm bridge', mark[0] === ASTRO_PID, mark);
}
{
  const st = makeStore();
  const r = store({ url: QUERY, id: 'p3', body: tapPrecheck }, { status: 200, body: denied }, { store: st, argument: 'auto=false' });
  check('auto=tắt, mặt ngoài faces -> không bịa', r.done.body === undefined);
  const jnd = 'licenseReq=&hitopid=' + JND491 + '&productId=undefined';
  const r2 = store({ url: QUERY, id: 'p4', body: jnd }, { status: 200, body: denied }, { store: st, argument: 'auto=false' });
  check('auto=tắt nhưng mặt trong faces -> vẫn bịa', r2.done.body !== undefined && JSON.parse(r2.done.body).isOrdered === '0');
  const mark = String(st.get('hwf-bridge-' + JND491)).split('|');
  check('mặt trong faces: bridge arm bằng productId của faces', mark[0] === '3e660348253a4a56af00' && mark[1] === '2.1.1', mark);
}
{
  const r = store({ url: QUERY, id: 'p5', body: 'licenseReq=' }, { status: 200, body: applyOk });
  check('server đã trả OK (mặt đã mua thật) -> không đụng', r.done.body === undefined);
  const r2 = store({ url: QUERY, id: 'p6', body: 'hitopid=' + ASTRO + '&licenseReq=' + LIC }, { status: 200, body: denied });
  check('request native (có licenseReq) -> không bịa', r2.done.body === undefined);
  const r3 = store({ url: QUERY, id: 'p7', body: pageLoadPrecheck }, { status: 200, body: denied }, { argument: 'precheck=false' });
  check('precheck_fix=tắt -> không đổi', r3.done.body === undefined);
  const r4 = store({ url: QUERY, id: 'p8', body: pageLoadPrecheck }, { status: 200, body: denied }, { argument: 'faces={{{faces}}};auto={{{auto}}}' });
  const j4 = JSON.parse(r4.done.body || '{}');
  check('placeholder chưa thay thế -> auto về mặc định true, vẫn bịa', j4.isOrdered === '0', j4);
}

console.log('== store: học mặt từ getDetailResourceInfo.do ==');
{
  const st = makeStore();
  const detail = JSON.stringify({ resultCode: '0', list: [{ hitopId: ASTRO, id: 'hcn1673341376496036992', productId: ASTRO_PID, version: '2.1.3', isCharge: '1', price: '19000.00' }] });
  const r = store({ url: DETAIL, id: 'd1', body: '{}' }, { status: 200, body: detail }, { store: st });
  check('body detail không bị sửa', r.done.body === undefined);
  check('hwf-face-<hitopId> = productId|version', st.get('hwf-face-' + ASTRO) === ASTRO_PID + '|2.1.3', st.get('hwf-face-' + ASTRO));
  const st2 = makeStore({ ['hwf-face-' + ASTRO]: ASTRO_PID + '|2.1.3' });
  const r2 = store({ url: DETAIL, id: 'd2', body: '{}' }, { status: 200, body: detail }, { store: st2 });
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
  const st2 = makeStore({ ['hwf-face-' + ASTRO]: ASTRO_PID + '|2.1.3' });
  const r2 = reroute({ url: QUERY, method: 'POST', id: 'n8', headers: {}, body: 'hitopid=' + ASTRO + '&licenseReq=' + LIC }, { store: st2, argument: 'auto=false;faces=' });
  check('ver fallback "1.6" khi không biết version', formToObj(reroute({ url: QUERY, method: 'POST', id: 'n9', headers: {}, body: 'hitopid=' + JND491 + '&licenseReq=' + LIC }, { argument: 'faces=' + JND491 + '-' + ASTRO_PID }).done.body).ver === '1.6');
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
  const r = reroute({ url: QUERY, method: 'POST', id: 'h1', headers: {}, body: 'hitopid=' + ASTRO + '&licenseReq=' }, { store: st });
  check('licenseReq rỗng (pre-check H5) -> request script không làm gì', r.done.url === undefined && st.has('hwf-rerouted-h1') === false);
  const r2 = reroute({ url: API + '/tis/service/v2/downloadinfo/queryfree?' + 'hitopid=' + JND491 + '&licenseReq=' + LIC, method: 'GET', headers: {}, body: '' });
  check('queryfree -> không đụng', r2.done.url === undefined);
}

console.log('== reroute: getresourcesign (sign_fix) ==');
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
  const r6 = reroute(signReq(ASTRO, '0'), { store: makeStore({ ['hwf-sign-' + ASTRO]: String(Date.now()) }), argument: 'sign=false' });
  check('sign=tắt -> không đổi', r6.done.body === undefined);
}

console.log('== store: response apply / sign / getBuySourceByIds ==');
{
  const st = makeStore({ 'hwf-rerouted-req-1': String(Date.now()), ['hwf-sign-' + ASTRO]: String(Date.now()) });
  const r = store({ url: APPLY, id: 'req-1', body: nativeBody }, { status: 200, body: applyOk }, { store: st });
  const j = JSON.parse(r.done.body);
  check('apply (đã đánh dấu) -> isOrdered="0"', j.isOrdered === '0', j.isOrdered);
  check('apply -> giữ licenseResp/downUrl', j.licenseResp === 'LR' && j.downUrl === 'https://cdn/x.hwt?sig=1');
  check('cờ rerouted được dùng rồi xoá', st.has('hwf-rerouted-req-1') === false);
  const r2 = store({ url: QUERY, id: 'req-3', body: nativeBody }, { status: 200, body: applyOk }, { store: makeStore({ 'hwf-rerouted-req-3': String(Date.now()) }) });
  check('thấy URL gốc + cờ -> vẫn chuẩn hoá', JSON.parse(r2.done.body).licenseResp === 'LR');
  const bad = JSON.stringify({ resultcode: -1, resultinfo: 'failed, parameter error' });
  const r3 = store({ url: APPLY, id: 'req-4', body: '' }, { status: 200, body: bad });
  check('apply lỗi -> trả nguyên', r3.done.body === undefined);

  const signResp = JSON.stringify({ resultcode: '0', result: { content: { hitopId: ASTRO, status: '2', recycle: '0' }, contentSign: 'SIG' } });
  const r4 = store({ url: SIGN, id: 's1', body: '{}' }, { status: 200, body: signResp }, { store: st });
  check('getresourcesign response KHÔNG bị sửa (band tự verify chữ ký)', r4.done.body === undefined, r4.done);
}
{
  const rows = JSON.stringify({ resultinfo: 'success', resultcode: '0', body: [
    { id: ASTRO, isCharge: '1', contentprivtype: '2', isOrdered: 0 },
    { id: '2186713333', isCharge: '1', contentprivtype: '2', isOrdered: 1 },
    { id: '2177195735', isCharge: '0', contentprivtype: '1', isOrdered: 0 },
    { id: JND491, isCharge: '1', contentprivtype: '2', isOrdered: 0 },
  ] });
  const j = JSON.parse(store({ url: BUY, body: '[]' }, { status: 200, body: rows }).done.body);
  check('auto mặc định: mặt trả phí chưa mua -> 1, free giữ 0', j.body[0].isOrdered === 1 && j.body[1].isOrdered === 1 && j.body[2].isOrdered === 0 && j.body[3].isOrdered === 1, j.body);
  const j2 = JSON.parse(store({ url: BUY, body: '[]' }, { status: 200, body: rows }, { argument: 'auto=false' }).done.body);
  check('auto=tắt: chỉ mặt trong faces', j2.body[0].isOrdered === 0 && j2.body[1].isOrdered === 1 && j2.body[3].isOrdered === 1, j2.body);
}
{
  const stale = makeStore({ 'hwf-rerouted-old': String(Date.now() - 11 * MIN) });
  const r = store({ url: APPLY, id: 'old', body: '' }, { status: 200, body: applyOk }, { store: stale });
  check('cờ quá hạn -> bridged=false, vẫn dọn', r.logs.join('\n').indexOf('bridged=false') !== -1 && stale.has('hwf-rerouted-old') === false);
  const broken = { read: function () { throw new Error('no store'); }, write: function () { throw new Error('no store'); } };
  const r2 = store({ url: APPLY, id: 'z', body: '' }, { status: 200, body: applyOk }, { store: broken });
  check('$persistentStore hỏng -> script vẫn chạy', JSON.parse(r2.done.body).isOrdered === '0');
  const r3 = store({ url: API + '/v2/getThemeList.do', id: 'q', body: '' }, { status: 200, body: '{"list":[]}' });
  check('endpoint khác -> không đổi', r3.done.body === undefined);
}

console.log('== module cũ vẫn lưu tham số cũ (allpaid=false; signfix=false) ==');
{
  const stale = 'faces=2183629533-3e660348253a4a56af00-2.1.1;precheck=true;signfix=false;allpaid=false'; // mặc định của bản module 1
  const st = makeStore();
  const r = store({ url: QUERY, id: 'o1', body: pageLoadPrecheck }, { status: 200, body: denied }, { store: st, argument: stale });
  check('khoá cũ allpaid=false bị bỏ qua: pre-check vẫn thành "đã mua"', JSON.parse(r.done.body).downUrl, r.done);
  const st2 = makeStore({ ['hwf-bridge-' + ASTRO]: ASTRO_PID + '|2.1.3|' + Date.now(), ['hwf-sign-' + ASTRO]: String(Date.now()) });
  const n = reroute({ url: QUERY, method: 'POST', id: 'o2', headers: {}, body: 'hitopid=' + ASTRO + '&licenseReq=' + LIC }, { store: st2, argument: stale });
  check('khoá cũ allpaid=false: native query vẫn được bridge', n.done.url === APPLY, n.done);
  const sg = reroute({ url: SIGN, method: 'POST', id: 'o3', headers: {}, body: JSON.stringify({ operateType: '0', hitopId: ASTRO }) }, { store: makeStore({ ['hwf-sign-' + ASTRO]: String(Date.now()) }), argument: stale });
  check('khoá cũ signfix=false bị bỏ qua: vẫn xin chứng thực kiểu dùng thử', JSON.parse(sg.done.body).operateType === '1', sg.done);
  const off = store({ url: QUERY, id: 'o4', body: pageLoadPrecheck }, { status: 200, body: denied }, { argument: stale + ';auto=false' });
  check('auto=false tường minh (khoá mới) vẫn được tôn trọng', off.done.body === undefined);
}
{
  const r = store({ url: QUERY, id: 'b1', body: pageLoadPrecheck }, { status: 200, body: denied });
  check('log banner có phiên bản + cấu hình hiệu lực', r.logs.join('\n').indexOf('[hwf v3] response query auto=true precheck=true') !== -1, r.logs);
  const n = reroute({ url: QUERY, method: 'POST', id: 'b2', headers: {}, body: 'hitopid=' + JND491 + '&licenseReq=' + LIC });
  check('request cũng có banner', n.logs.join('\n').indexOf('[hwf v3] request downloadinfo/query auto=true sign=true') !== -1, n.logs);
  const q = reroute({ url: API + '/tis/service/v2/downloadinfo/queryfree?hitopid=' + JND491, method: 'GET', headers: {}, body: '' });
  check('endpoint không khớp: không log, không làm gì', q.logs.length === 0 && q.done.url === undefined);
}

console.log('== kịch bản end-to-end (cùng một $persistentStore) ==');
{
  const st = makeStore();
  const detail = JSON.stringify({ resultCode: '0', list: [{ hitopId: ASTRO, productId: ASTRO_PID, version: '2.1.3', isCharge: '1' }] });
  store({ url: DETAIL, id: 's0', body: '{}' }, { status: 200, body: detail }, { store: st });
  const p1 = store({ url: QUERY, id: 's1', body: pageLoadPrecheck }, { status: 200, body: denied }, { store: st });
  const p2 = store({ url: QUERY, id: 's2', body: tapPrecheck }, { status: 200, body: denied }, { store: st });
  check('1-2. hai pre-check đều thành "đã mua" + downUrl khác rỗng', JSON.parse(p1.done.body).downUrl && JSON.parse(p2.done.body).downUrl);
  const n = reroute({ url: QUERY, method: 'POST', id: 's3', headers: { 'content-length': '1' }, body: nativeBody }, { store: st });
  check('3. native query -> experience/apply', n.done.url === APPLY && formToObj(n.done.body).licenseReq === LIC);
  const a = store({ url: APPLY, id: 's3', body: n.done.body }, { status: 200, body: applyOk }, { store: st });
  check('4. response apply được chuẩn hoá', JSON.parse(a.done.body).isOrdered === '0');
  const sg = reroute({ url: SIGN, method: 'POST', id: 's4', headers: {}, body: JSON.stringify({ operateType: '0', hitopId: ASTRO, mode: '0' }) }, { store: st });
  check('5. getresourcesign -> operateType 1', JSON.parse(sg.done.body).operateType === '1');
  const sr = store({ url: SIGN, id: 's4', body: '{}' }, { status: 200, body: JSON.stringify({ result: { content: { hitopId: ASTRO, status: '2' }, contentSign: 'SIG' } }) }, { store: st });
  check('6. response sign nguyên vẹn', sr.done.body === undefined);
}

console.log(passed + ' passed, ' + failures + ' failed');
process.exit(failures ? 1 : 0);
