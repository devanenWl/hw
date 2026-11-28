# Huawei WatchFace Bridge — Surge module

Module [Surge](https://nssurge.com) (iOS/Mac) cho Huawei Health: mặt trả phí **chưa mua** hiện là **đã mua** trong store,
rồi license của mặt đó được lấy qua nhánh **dùng thử** (`experience/apply`) thay vì nhánh mua (`downloadinfo/query`).
License vẫn do server Huawei cấp; script chỉ đổi request/response ở phía client.

> Chỉ dùng với tài khoản và thiết bị của bạn. Cần Surge đã bật MITM và đã tin CA của Surge.

## Cài (một chạm)

```
surge:///install-module?url=https%3A%2F%2Fraw.githubusercontent.com%2FdevanenWl%2Fhw%2Fmain%2Fhuawei-watchface.sgmodule%3Fv%3D5
```

1. **Nếu đã cài bản cũ: xoá module cũ trước** (Modules → vuốt trái để xoá). Giá trị tham số được lưu theo module, và
   module cũ giữ tham số cũ (`all_paid: false`) làm script bỏ qua mọi mặt ngoài `faces`.
2. Mở link trên trên thiết bị có Surge → **Install** (module tự thêm hostname MITM `api-dra.theme.dbankcloud.com`).
3. Bật module; trong profile chính phải bật **MITM** và đã cài CA.
4. Tắt hẳn rồi mở lại Huawei Health (trang store được cache), mở mặt trả phí bất kỳ → nút chuyển thành **Cài đặt**.

`?v=5` ở cuối link (và ở cuối mỗi `script-path` trong module) là số phiên bản. Surge cache script theo URL, nên mỗi lần
script đổi, số này tăng để máy bạn chắc chắn tải bản mới.

Muốn tách hẳn khỏi profile đang dùng, có [profile mẫu](profile/huawei-watchface.conf) (mọi lưu lượng đi `DIRECT`):

```
surge:///install-config?url=https%3A%2F%2Fraw.githubusercontent.com%2FdevanenWl%2Fhw%2Fmain%2Fprofile%2Fhuawei-watchface.conf
```

## Tham số

Sửa trong Surge: **Modules → Huawei WatchFace Bridge → Parameters**. Không cần sửa file nào.

| Tham số | Mặc định | Ý nghĩa |
|---|---|---|
| `auto` | `true` | Tự áp dụng cho **mọi** mặt trả phí mà server trả lời là chưa mua (ở pre-check). Mặt đã mua thật không bị đụng. |
| `precheck_fix` | `true` | Trả lời pre-check của trang store là "đã mua" kèm `downUrl` giả để H5 chuyển việc cài sang app. |
| `trial_sign` | `trial` | Kiểu chứng thực mặt (`getresourcesign`) cho lượt cài đã bridge. `trial`: xin theo kiểu dùng thử (`operateType 0 → 1`) — cài được nhưng band coi là bản dùng thử. `normal`: để app xin kiểu thường. `none`: trả response rỗng, không kèm chứng thực. |
| `faces` | `2183629533-3e660348253a4a56af00-2.1.1` | Danh sách mặt **luôn** được bridge dù không có pre-check: `hitopId-productId-version`, nhiều mặt cách nhau bằng `\|`. |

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

## Hạn chế / chưa kiểm

- **Đã kiểm trên máy thật (HAR 18:44, bản 4, `trial_sign=trial`)**: bridge cài được mặt — `experience/apply` trả license
  đúng `keyId`, `getresourcesign` trả chứng thực, `downloadFeedback` báo thành công — nhưng chứng thực đó là loại dùng thử
  (`status "2"`), nên band coi mặt là **bản dùng thử**: mặt bị gỡ sau vài phút, và cài một mặt thử khác sẽ thay mặt đang thử.
  Đây là giới hạn của cách "lấy license qua dùng thử", không phải lỗi của script. Thử `trial_sign = normal` rồi `none` để
  biết server trả gì cho chứng thực kiểu thường ở mặt chưa mua, và band phản ứng ra sao.
- **Lỗi đã sửa ở bản 4**: từ bản 2, script response lấy `hitopid` từ body của request, nhưng ở `http-response` script
  Surge không cung cấp `$request.body` (chỉ có `url`, `method`, `headers`, `id`) nên pre-check bị bỏ qua im lặng và nút
  vẫn là "Dùng thử miễn phí". Bản 4 để script request chuyển `hitopid`/`productId` sang script response qua
  `$persistentStore` theo `$request.id`.
- **Hạn mức dùng thử do server quyết.** Mỗi lượt `experience/apply` thành công được server ghi vào lịch sử dùng thử
  (`getTrialList` trả `trialTime`). Khi server từ chối, app báo lỗi và không có license.
- Request native iOS cho `downloadinfo/query` là POST form (đã thấy trong HAR 18:44): `productId`, `ver`, `hitopid`,
  `licenseReq`, `isZip`, `isFontGzip`, `type`, `screen`, `verify`, …
- Chỉ xử lý host `api-dra.theme.dbankcloud.com` (vùng DRA). Vùng khác phải đổi `pattern` và hostname MITM.
- **Kiểm tra nhanh module đã đúng bản chưa**: mỗi request liên quan có một dòng `[hwf v5] request …` /
  `[hwf v5] response …` trong ghi chú của Surge (HTTP capture → chọn request → Notes), kèm cấu hình đang hiệu lực
  (`auto=… precheck=…`). Không thấy dòng này ở `downloadinfo/query` hay `getDetailResourceInfo.do` nghĩa là module trên
  máy vẫn là bản cũ.

## Cấu trúc

```
huawei-watchface.sgmodule      module (Parameter Tables + [Script] + [MITM])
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
