# Huawei WatchFace Bridge — Surge module

Module [Surge](https://nssurge.com) (iOS/Mac) cho Huawei Health: mặt trả phí **chưa mua** hiện là **đã mua** trong store,
rồi license của mặt đó được lấy qua nhánh **dùng thử** (`experience/apply`) thay vì nhánh mua (`downloadinfo/query`).
License vẫn do server Huawei cấp; script chỉ đổi request/response ở phía client.

> Chỉ dùng với tài khoản và thiết bị của bạn. Cần Surge đã bật MITM và đã tin CA của Surge.

## Cài (một chạm)

```
surge:///install-module?url=https%3A%2F%2Fraw.githubusercontent.com%2FdevanenWl%2Fhw%2Fmain%2Fhuawei-watchface.sgmodule%3Fv%3D8
```

1. **Nếu đã cài bản cũ: xoá module cũ trước** (Modules → vuốt trái để xoá). Giá trị tham số được lưu theo module, và
   module cũ giữ tham số cũ (`all_paid: false`) làm script bỏ qua mọi mặt ngoài `faces`.
2. Mở link trên trên thiết bị có Surge → **Install** (module tự thêm hostname MITM `api-dra.theme.dbankcloud.com`).
3. Bật module; trong profile chính phải bật **MITM** và đã cài CA.
4. Tắt hẳn rồi mở lại Huawei Health (trang store được cache), mở mặt trả phí bất kỳ → nút chuyển thành **Cài đặt**.

`?v=8` ở cuối link (và ở cuối mỗi `script-path` trong module) là số phiên bản. Surge cache script theo URL, nên mỗi lần
script đổi, số này tăng để máy bạn chắc chắn tải bản mới.

Muốn tách hẳn khỏi profile đang dùng, có [profile mẫu](profile/huawei-watchface.conf) (mọi lưu lượng đi `DIRECT`):

```
surge:///install-config?url=https%3A%2F%2Fraw.githubusercontent.com%2FdevanenWl%2Fhw%2Fmain%2Fprofile%2Fhuawei-watchface.conf
```

## Bản cài sẵn cho Mars Trajectory (không cần chỉnh gì)

```
surge:///install-module?url=https%3A%2F%2Fraw.githubusercontent.com%2FdevanenWl%2Fhw%2Fmain%2Fhuawei-watchface-mars.sgmodule%3Fv%3D8
```

Giống module thường nhưng `export_faces` mặc định là `2187143733`: cài Mars Trajectory qua bridge thì license cho khoá của ta
được thêm vào **response JSON** của request `experience/apply` dưới field `hwf_export_license` (app bỏ qua field lạ; trong HAR lấy
nguyên vẹn). Xoá module thường trước khi bật bản này (hai module cùng lúc sẽ tranh script).

## Tham số

Sửa trong Surge: **Modules → tắt rồi bật công tắc của module** → bảng Parameters hiện ra lúc bật (nó không nằm trong trang
chi tiết của module). Không cần sửa file nào.

| Tham số | Mặc định | Ý nghĩa |
|---|---|---|
| `auto` | `true` | Tự áp dụng cho **mọi** mặt trả phí mà server trả lời là chưa mua (ở pre-check). Mặt đã mua thật không bị đụng. |
| `precheck_fix` | `true` | Trả lời pre-check của trang store là "đã mua" kèm `downUrl` giả để H5 chuyển việc cài sang app. |
| `trial_sign` | `trial` | Kiểu chứng thực mặt (`getresourcesign`) cho lượt cài đã bridge. `trial`: xin theo kiểu dùng thử (`operateType 0 → 1`) — cài được nhưng band coi là bản dùng thử. `normal`: để app xin kiểu thường. `none`: trả response rỗng, không kèm chứng thực. |
| `faces` | `2183629533-3e660348253a4a56af00-2.1.1` | Danh sách mặt **luôn** được bridge dù không có pre-check: `hitopId-productId-version`, nhiều mặt cách nhau bằng `\|`. |
| `export_faces` | `none` (tắt) | Các mặt cần **lấy content key**: `hitopId` cách nhau bằng `\|`, hoặc `*`. Xem mục bên dưới. |
| `export_pubkey` | khoá RSA-2048 của repo | Khoá công khai SPKI (hex, base64 cũng được) để server cấp license; private key đi kèm nằm ngoài repo. |

(`all_paid`, `sign_fix` là tên cũ từ bản 1; script hiện tại không đọc hai khoá đó.)

Mặc định không cần cấu hình gì thêm. Lấy `hitopId` / `productId` / `version` của một mặt nếu muốn liệt kê tay:
bật HTTP capture trong Surge, mở trang chi tiết của mặt, xem response của `…/v2/getDetailResourceInfo.do`.

## Nó làm gì

Trang store là một H5 (`watchFace/X59PCZNHRmi_WjPs8Iot1w`). Với app bản DRM, khi bấm nút ở mặt có giá nó làm hai việc:

- `querySingleDialHasBuy()`: gọi `downloadinfo/query` với `licenseReq` rỗng; nếu response có `isOrdered === "0"` thì ghi vào
  lịch sử mua → nút thành **Cài đặt**.
- `downLoadInstallDial()`: gọi lại pre-check đó; **có `downUrl`** thì chuyển cho app native cài, **không có** thì tạo đơn
  (`tis/webpay/v1/order/add`) và mở trang thanh toán.

| Bước | API | Script | Việc |
|---|---|---|---|
| 1 | `POST …/v2/getDetailResourceInfo.do` | response | Ghi nhớ `hitopId → productId\|version` (không sửa body) |
| 2 | `POST …/tis/service/v2/downloadinfo/query` (`licenseReq` rỗng) | response | Server trả lỗi "chưa mua" → trả `resultcode 0`, `isOrdered "0"`, `downUrl` khác rỗng; ghi nhớ sản phẩm để bridge |
| 3 | `POST/GET …/downloadinfo/query` (app native, có `licenseReq`) | request | Đổi URL sang `…/experience/apply`, dựng lại body |
| 4 | response của `experience/apply` | response | Bổ sung trường theo dạng response của `downloadinfo/query` |
| 5 | `POST …/v2/service/resource/getresourcesign` | request | Theo `trial_sign`: `0 → 1` (trial) / không đụng (normal) / response rỗng (none) cho mặt vừa bridge |

- `licenseReq` do app sinh ra được giữ nguyên từng byte (body form của Huawei không URL-encode).
- Response lỗi của `experience/apply` được trả nguyên cho app.
- Mặt **đã mua thật**: pre-check không còn là lỗi "chưa mua" → script không can thiệp.
- **`getresourcesign` response không bao giờ bị sửa**: app không đọc `status`, nó chuyển nguyên response xuống band
  (TLV tag 8) và band tự kiểm chữ ký. Sửa `status` sẽ làm chữ ký sai.

**`isOrdered` có hai ngữ nghĩa ngược nhau** (Huawei Health 17.0.10.300 và chính constant của H5):

| Nơi | "Đã mua" |
|---|---|
| `getBuySourceByIds` (tra cứu quyền cho danh sách) | `1` |
| Response `downloadinfo/query` — H5: `isOrdered === "0"`; Android: enum `m0` `ORDERED("0")`, `NOT_ORDERED("1")` | `"0"` |

Script ghi `1` ở chỗ đầu và `"0"` ở chỗ sau.

## Lấy content key để giải mã `.hwt` (thử nghiệm)

MITM không "thấy" được content key: license trên mạng chỉ chứa `ENCR_KEY` đã bị mã hoá bằng một session key, session key
lại được mã hoá cho cặp khoá riêng của app (Keychain). Cách làm được là **xin thêm một license dành cho khoá của ta**:
khi app vừa gửi request còn token còn hiệu lực, script gửi kèm một request phụ giống hệt nhưng với `licenseReq` tự dựng
(định dạng DRM Android: `header.payload.HMAC-SHA256(K)`, `K` reverse từ `libdrmlib.so`), mang khoá công khai RSA của ta.
Server đã chấp nhận cách này trên máy thật (HAR 19:54: `resultcode=0`, license 1.494 ký tự). License nhận được được giữ theo
`$request.id`, rồi script response thêm vào response JSON của request chính dưới field `hwf_export_license` (dự phòng: ghi
vào ghi chú request thành các dòng 96 ký tự `licenseResp part i/N`, vì Surge cắt bớt dòng ghi chú dài).

1. Parameters → `export_faces` = `2177195735` (JND398, mặt free — thử trước trên mặt free), hoặc dùng bản cài sẵn cho Mars ở trên.
2. Mở JND398 trong store rồi bấm **Cài đặt** (bật HTTP capture). Response của request `downloadinfo/queryfree` có thêm
   field `"hwf_export_license":"…"`; ghi chú request có dòng `[hwf-export] 2177195735 resultcode=0 … licenseResp length=…`.
3. Xuất HAR, chạy `python3 research/selflic_export.py --har FILE.har --download` (hoặc `--hwt FILE.hwt` nếu đã có file;
   đọc field `hwf_export_license`, dự phòng là các dòng ghi chú) → `ENCR_KEY`, `IV`, và
   `<hitopId>.plain.hwt` (ZIP gốc, dạng WristMirror nhập được; đổi đuôi thành `.hwt`). Với mặt trả phí thì đặt `export_faces` = hitopId của mặt đó;
   license được xin qua chính lượt `experience/apply` của bridge.
4. Đưa `plain.hwt` vào WristMirror / harmony-watch-assistant (Android) và **thay thế** một mặt free trên band.

Đã kiểm trên máy thật (HAR 19:54 và 20:15): server cấp license cho khoá tự dựng (`resultcode=0`), field `hwf_export_license` có
đủ trong response, và Mars Trajectory giải mã được với chữ ký RSA-3072 của Huawei verify OK. Chưa kiểm: thay thế lên band bằng
WristMirror/harmony-watch-assistant (cần Android), và Health có giữ mặt đã thay sau khi đồng bộ lại không.

## Hạn chế / chưa kiểm

- **Đã kiểm trên máy thật (HAR 18:44, bản 4, `trial_sign=trial`)**: bridge cài được mặt — `experience/apply` trả license
  đúng `keyId`, `getresourcesign` trả chứng thực, `downloadFeedback` báo thành công — nhưng chứng thực đó là loại dùng thử
  (`status "2"`), nên band coi mặt là **bản dùng thử**: mặt bị gỡ sau vài phút, và cài một mặt thử khác sẽ thay mặt đang thử.
  Đây là giới hạn của cách "lấy license qua dùng thử", không phải lỗi của script. Thử `trial_sign = normal` rồi `none` để
  biết server trả gì cho chứng thực kiểu thường ở mặt chưa mua, và band phản ứng ra sao.
- Logic script được kiểm bằng Node (117 case, gồm kịch bản end-to-end); pipeline giải mã được kiểm bằng dữ liệu tổng hợp
  (`python3 research/selflic_selftest.py`).
- **Lỗi đã sửa ở bản 4**: từ bản 2, script response lấy `hitopid` từ body của request, nhưng ở `http-response` script
  Surge không cung cấp `$request.body` (chỉ có `url`, `method`, `headers`, `id`) nên pre-check bị bỏ qua im lặng và nút
  vẫn là "Dùng thử miễn phí". Bản 4 để script request chuyển `hitopid`/`productId` sang script response qua
  `$persistentStore` theo `$request.id`.
- **Hạn mức dùng thử do server quyết.** Mỗi lượt `experience/apply` thành công được server ghi vào lịch sử dùng thử
  (`getTrialList` trả `trialTime`). Khi server từ chối, app báo lỗi và không có license.
- Request native iOS cho `downloadinfo/query` là POST form (đã thấy trong HAR 18:44): `productId`, `ver`, `hitopid`,
  `licenseReq`, `isZip`, `isFontGzip`, `type`, `screen`, `verify`, …
- Chỉ xử lý host `api-dra.theme.dbankcloud.com` (vùng DRA). Vùng khác phải đổi `pattern` và hostname MITM.
- **Kiểm tra nhanh module đã đúng bản chưa**: mỗi request liên quan có một dòng `[hwf v8] request …` /
  `[hwf v8] response …` trong ghi chú của Surge (HTTP capture → chọn request → Notes), kèm cấu hình đang hiệu lực
  (`auto=… precheck=…`). Không thấy dòng này ở `downloadinfo/query` hay `getDetailResourceInfo.do` nghĩa là module trên
  máy vẫn là bản cũ.

## Cấu trúc

```
huawei-watchface.sgmodule      module (Parameter Tables + [Script] + [MITM])
huawei-watchface-mars.sgmodule  module cài sẵn lấy key cho Mars Trajectory
profile/huawei-watchface.conf  profile mẫu độc lập
scripts/hwf-reroute.js         http-request: bước 3, 5
scripts/hwf-store.js           http-response: bước 1, 2, 4 + getBuySourceByIds
test/test_scripts.js           kiểm logic script bằng Node (mô phỏng API của Surge)
test/test_module.py            kiểm tĩnh module/profile (pattern, argument, MITM)
```

```
node test/test_scripts.js
python3 test/test_module.py
```
