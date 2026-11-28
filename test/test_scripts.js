// Kiểm tra logic hai script Surge bằng Node (mô phỏng $request/$response/$done/$argument/$persistentStore).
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
const LIC = 'eyJhbGciOiJub25lIn0.eyJrZXlJZCI6IjIxODM2Mjk1MzMxIn0.kK_x-Ye8abc';
const JND491 = '2183629533';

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
  return run(rerouteSrc, {
    $request: req,
    $argument: options.argument,
    $persistentStore: options.store || makeStore(),
  });
}

function store(req, resp, options) {
  options = options || {};
  return run(storeSrc, {
    $request: req,
    $response: resp,
    $argument: options.argument,
    $persistentStore: options.store || makeStore(),
  });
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

const paidBody = 'productId=old&hitopid=' + JND491 + '&licenseReq=' + LIC + '&userId=U1&type=1&isVipVersion=1&versionCode=201035311&screen=466*466';

console.log('== reroute: downloadinfo/query -> experience/apply ==');
{
  const st = makeStore();
  const r = reroute({ url: QUERY + '?ts=1', method: 'POST', id: 'req-1', headers: { 'content-type': 'application/x-www-form-urlencoded', 'content-length': '123' }, body: paidBody }, { store: st });
  const d = r.done;
  const kv = formToObj(d.body);
  check('URL đổi sang experience/apply, giữ query', d.url === APPLY + '?ts=1', d.url);
  check('productId lấy từ faces', kv.productId === '3e660348253a4a56af00', kv.productId);
  check('ver lấy từ faces', kv.ver === '2.1.1', kv.ver);
  check('licenseReq nguyên ven từng byte', kv.licenseReq === LIC, kv.licenseReq);
  check('hitopid/type/isVipVersion giữ nguyên', kv.hitopid === JND491 && kv.type === '1' && kv.isVipVersion === '1');
  check('isZip/isFontGzip mặc định true', kv.isZip === 'true' && kv.isFontGzip === 'true');
  check('carry-over versionCode + screen', kv.versionCode === '201035311' && kv.screen === '466*466');
  check('productId cũ bị thay, không trùng khóa', d.body.indexOf('productId=old') === -1);
  check('Content-Length khớp body mới', d.headers['content-length'] === String(d.body.length), d.headers);
  check('header khác được giữ', d.headers['content-type'] === 'application/x-www-form-urlencoded');
  check('đánh dấu request theo $request.id', st.has('hwf-rerouted-req-1') === true);
}
{
  const st = makeStore();
  const r = reroute({ url: QUERY, method: 'POST', id: 'a/b c', headers: {}, body: 'hitopid=111&licenseReq=' + LIC },
    { store: st, argument: 'faces=111-PID1-9.9.9|222:PID2:3.0.0' });
  const kv = formToObj(r.done.body);
  check('argument tùy chỉnh: mặt 111 reroute', r.done.url === APPLY);
  check('tách trường bằng "-"', kv.productId === 'PID1' && kv.ver === '9.9.9', kv);
  check('key đánh dấu được làm sạch', st.has('hwf-rerouted-a_b_c') === true);
  const r2 = reroute({ url: QUERY, method: 'POST', headers: {}, body: 'hitopid=222&licenseReq=' + LIC }, { argument: 'faces=111-PID1-9.9.9|222:PID2:3.0.0' });
  const kv2 = formToObj(r2.done.body);
  check('tách trường bằng ":"', kv2.productId === 'PID2' && kv2.ver === '3.0.0', kv2);
  const r3 = reroute({ url: QUERY, method: 'POST', headers: {}, body: 'hitopid=' + JND491 + '&licenseReq=' + LIC }, { argument: 'faces=111-PID1-9.9.9' });
  check('mặt không nằm trong faces -> không reroute', r3.done.url === undefined, r3.done);
}
{
  const r = reroute({ url: QUERY, method: 'POST', headers: {}, body: 'hitopid=' + JND491 + '&licenseReq=' + LIC }, { argument: 'faces=' });
  check('faces rỗng -> tắt', r.done.url === undefined);
  const r2 = reroute({ url: QUERY, method: 'POST', headers: {}, body: 'hitopid=' + JND491 + '&licenseReq=' + LIC }, { argument: 'faces={{{faces}}};precheck={{{precheck_fix}}}' });
  check('placeholder chưa được thay thế -> không làm gì', r2.done.url === undefined, r2.done);
  const r3 = reroute({ url: QUERY, method: 'POST', headers: {}, body: 'hitopid=222&licenseReq=' + LIC }, { argument: 'faces=222-PID2;precheck=no;signfix=on' });
  check('thiếu version -> ver "1.6"', formToObj(r3.done.body).ver === '1.6');
}
{
  const st = makeStore();
  const r = reroute({ url: QUERY, method: 'POST', id: 'x', headers: {}, body: 'hitopid=' + JND491 + '&licenseReq=' }, { store: st });
  check('licenseReq rỗng (pre-check) -> không reroute', r.done.url === undefined);
  check('không đánh dấu khi không reroute', st.has('hwf-rerouted-x') === false);
  const r2 = reroute({ url: QUERY, method: 'GET', headers: {}, body: '' });
  check('GET -> không reroute', r2.done.url === undefined);
  const r3 = reroute({ url: API + '/tis/service/v2/downloadinfo/queryfree', method: 'POST', headers: {}, body: 'hitopid=' + JND491 + '&licenseReq=' + LIC });
  check('queryfree -> không đụng', r3.done.url === undefined);
}
{
  const signReq = function (hitopId, operateType) {
    return { url: SIGN, method: 'POST', headers: { 'content-length': '10' }, body: JSON.stringify({ operateType: operateType, hitopId: hitopId, watchDeviceInfo: { screen: '466*466' } }) };
  };
  const r = reroute(signReq(JND491, '0'));
  check('signfix mặc định tắt -> getresourcesign không đổi', r.done.body === undefined);
  const r2 = reroute(signReq(JND491, '0'), { argument: 'signfix=true' });
  const j2 = JSON.parse(r2.done.body);
  check('signfix bật -> operateType 1', j2.operateType === '1', j2);
  check('signfix -> giữ watchDeviceInfo + Content-Length', j2.watchDeviceInfo.screen === '466*466' && r2.done.headers['content-length'] === String(r2.done.body.length));
  const r3 = reroute(signReq('999', '0'), { argument: 'signfix=true' });
  check('signfix: mặt ngoài faces -> không đổi', r3.done.body === undefined);
  const r4 = reroute(signReq(JND491, '1'), { argument: 'signfix=true' });
  check('signfix: operateType đã là 1 -> không đổi', r4.done.body === undefined);
  const r5 = reroute(signReq(JND491, '0'), { argument: 'faces=;signfix=true' });
  check('faces= rỗng tường minh -> sign không đổi', r5.done.body === undefined);
  const r6 = reroute({ url: QUERY, method: 'POST', headers: {}, body: 'hitopid=' + JND491 + '&licenseReq=' + LIC }, { argument: 'precheck=false' });
  check('thiếu token faces -> dùng mặt mặc định', r6.done.url === APPLY, r6.done);
}

console.log('== store: response transforms ==');
const applyOk = JSON.stringify({ resultcode: '0', resultinfo: 'Success', licenseResp: 'LR', downUrl: 'https://cdn/x.hwt?sig=1', cipherVersion: '2', hashCode: '' });
{
  const st = makeStore({ 'hwf-rerouted-req-1': String(Date.now()) });
  const r = store({ url: APPLY, id: 'req-1', body: paidBody }, { status: 200, body: applyOk }, { store: st });
  const j = JSON.parse(r.done.body);
  check('apply (đã đánh dấu) -> isOrdered="0"', j.isOrdered === '0', j.isOrdered);
  check('apply -> giữ licenseResp/downUrl', j.licenseResp === 'LR' && j.downUrl === 'https://cdn/x.hwt?sig=1');
  check('apply -> đủ cipherVersion/hashCode/subscriptionStatus/memberStatus', j.cipherVersion === '2' && j.hashCode === '' && j.subscriptionStatus === 0 && j.memberStatus === '0');
  check('cờ đánh dấu được dùng rồi xoá', st.has('hwf-rerouted-req-1') === false);
  check('log ghi bridged=true', r.logs.join('\n').indexOf('bridged=true') !== -1, r.logs);
}
{
  const r = store({ url: APPLY, id: 'req-2', body: 'hitopid=x' }, { status: 200, body: applyOk });
  check('apply thật (không cờ) vẫn được chuẩn hoá', JSON.parse(r.done.body).isOrdered === '0');
  check('log ghi bridged=false', r.logs.join('\n').indexOf('bridged=false') !== -1, r.logs);

  const st = makeStore({ 'hwf-rerouted-req-3': String(Date.now()) });
  const r3 = store({ url: QUERY, id: 'req-3', body: paidBody }, { status: 200, body: applyOk }, { store: st });
  const j3 = JSON.parse(r3.done.body);
  check('thấy URL gốc + cờ -> vẫn chuẩn hoá (không vào nhánh pre-check)', j3.isOrdered === '0' && j3.licenseResp === 'LR', j3);

  const bad = JSON.stringify({ resultcode: -1, resultinfo: 'failed, parameter error' });
  const r4 = store({ url: APPLY, id: 'req-4', body: '' }, { status: 200, body: bad });
  check('apply lỗi -> trả nguyên', r4.done.body === undefined);
}
{
  const rows = JSON.stringify({ resultinfo: 'success', resultcode: '0', body: [
    { id: JND491, isCharge: '1', contentprivtype: '2', isOrdered: 0 },
    { id: '2186713333', isCharge: '1', contentprivtype: '2', isOrdered: 1 },
    { id: '2177195735', isCharge: '0', contentprivtype: '1', isOrdered: 0 },
    { id: '9990001', isCharge: '1', contentprivtype: '2', isOrdered: 0 },
  ] });
  const r = store({ url: BUY, body: '[]' }, { status: 200, body: rows });
  const j = JSON.parse(r.done.body);
  check('JND491 isOrdered -> 1', j.body[0].isOrdered === 1, j.body[0]);
  check('KNA083 giữ nguyên 1', j.body[1].isOrdered === 1);
  check('JND398 (free) không đổi', j.body[2].isOrdered === 0);
  check('mặt trả phí khác không đổi', j.body[3].isOrdered === 0);
  const r2 = store({ url: BUY, body: '[]' }, { status: 200, body: rows }, { argument: 'allpaid=true' });
  const j2 = JSON.parse(r2.done.body);
  check('all_paid: mọi mặt trả phí -> 1', j2.body[0].isOrdered === 1 && j2.body[1].isOrdered === 1 && j2.body[3].isOrdered === 1, j2.body);
  check('all_paid: mặt free vẫn 0', j2.body[2].isOrdered === 0);
  const catalog = JSON.stringify({ list: [{ id: '703513522', hitopId: JND491, isCharge: '1' }] });
  const r3 = store({ url: BUY, body: '' }, { status: 200, body: catalog });
  check('hàng không có isOrdered -> không thêm', r3.done.body === undefined);
}
{
  const denied = JSON.stringify({ subscriptionStatus: 0, resultinfo: 'failed, order auth failed!', memberStatus: '0', resultcode: -3, isOrdered: 1 });
  const r = store({ url: QUERY, id: 'p1', body: 'hitopid=' + JND491 + '&licenseReq=&type=1' }, { status: 200, body: denied });
  const j = JSON.parse(r.done.body);
  check('pre-check -3 (licenseReq rỗng) -> resultcode 0', j.resultcode === 0, j);
  check('pre-check -> isOrdered="0" theo m0', j.isOrdered === '0', j.isOrdered);
  check('pre-check -> đủ trường của query', j.downUrl === '' && j.licenseResp === '' && j.cipherVersion === '2' && j.hashCode === '');
  const r2 = store({ url: QUERY, id: 'p2', body: paidBody }, { status: 200, body: denied });
  check('query thật (có licenseReq) lỗi -> không bịa', r2.done.body === undefined);
  const r3 = store({ url: QUERY, id: 'p3', body: 'licenseReq=' }, { status: 200, body: denied }, { argument: 'precheck=false' });
  check('precheck_fix tắt -> không đổi', r3.done.body === undefined);
  const r4 = store({ url: QUERY, id: 'p4', body: 'licenseReq=' }, { status: 200, body: applyOk });
  check('query thành công -> không đụng', r4.done.body === undefined);
}
{
  const signResp = JSON.stringify({ resultcode: '0', result: { content: { hitopId: JND491, status: '2', recycle: '0' }, contentSign: 'SIG' } });
  const r = store({ url: SIGN, body: '{}' }, { status: 200, body: signResp }, { argument: 'signfix=true' });
  check('signfix: content.status 2 -> 0', JSON.parse(r.done.body).result.content.status === '0');
  const r2 = store({ url: SIGN, body: '{}' }, { status: 200, body: signResp });
  check('signfix tắt: response không đổi', r2.done.body === undefined);
  const other = JSON.stringify({ result: { content: { hitopId: '999', status: '2' }, contentSign: 'S' } });
  const r3 = store({ url: SIGN, body: '{}' }, { status: 200, body: other }, { argument: 'signfix=true' });
  check('signfix: mặt ngoài faces không đổi', r3.done.body === undefined);
}
{
  const stale = String(Date.now() - 11 * 60 * 1000);
  const st = makeStore({ 'hwf-rerouted-old': stale });
  const r = store({ url: APPLY, id: 'old', body: '' }, { status: 200, body: applyOk }, { store: st });
  check('cờ quá hạn -> coi như không bridged', r.logs.join('\n').indexOf('bridged=false') !== -1, r.logs);
  check('cờ quá hạn vẫn bị dọn', st.has('hwf-rerouted-old') === false);

  const broken = { read: function () { throw new Error('no store'); }, write: function () { throw new Error('no store'); } };
  const r2 = store({ url: APPLY, id: 'z', body: '' }, { status: 200, body: applyOk }, { store: broken });
  check('$persistentStore hỏng -> script vẫn chạy', JSON.parse(r2.done.body).isOrdered === '0');

  const r3 = store({ url: API + '/v2/getDetailResourceInfo.do', id: 'q', body: '' }, { status: 200, body: '{"list":[]}' });
  check('endpoint khác -> không đổi', r3.done.body === undefined);
  const r4 = store({ url: BUY, id: 'e', body: '' }, { status: 200, body: '' });
  check('body rỗng -> $done({})', r4.done.body === undefined);
}

console.log(passed + ' passed, ' + failures + ' failed');
process.exit(failures ? 1 : 0);
