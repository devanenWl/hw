# Huawei WatchFace Bridge — Surge module

Module [Surge](https://nssurge.com) (iOS/Mac) cho Huawei Health: hiện mặt trả phí là **đã mua** trong store,
rồi lấy license của mặt đó qua nhánh **dùng thử** (`experience/apply`) thay vì nhánh mua (`downloadinfo/query`).
License vẫn do server Huawei cấp; script chỉ đổi request/response ở phía client.

> Chỉ dùng với tài khoản và thiết bị của bạn. Cần Surge đã bật MITM và đã tin CA của Surge.

## Cài (một chạm)

```
surge:///install-module?url=https%3A%2F%2Fraw.githubusercontent.com%2FdevanenWl%2Fhw%2Fmain%2Fhuawei-watchface.sgmodule
```

1. Mở link trên trên thiết bị có Surge → **Install** (module tự thêm hostname MITM `api-dra.theme.dbankcloud.com`).
2. Bật module; trong profile chính phải bật **MITM** và đã cài CA.
3. Tắt hẳn rồi mở lại Huawei Health (trang store được cache), mở mặt đã cấu hình → nút tải thay vì nút mua.

Muốn tách hẳn khỏi profile đang dùng, có [profile mẫu](profile/huawei-watchface.conf) (mọi lưu lượng đi `DIRECT`):

```
surge:///install-config?url=https%3A%2F%2Fraw.githubusercontent.com%2FdevanenWl%2Fhw%2Fmain%2Fprofile%2Fhuawei-watchface.conf
```

## Tham số

Sửa trong Surge: **Modules → Huawei WatchFace Bridge → Parameters**. Không cần sửa file nào.

| Tham số | Mặc định | Ý nghĩa |
|---|---|---|
| `faces` | `2183629533-3e660348253a4a56af00-2.1.1` | Danh sách mặt: `hitopId-productId-version`, nhiều mặt cách nhau bằng `\|`. Để rỗng = tắt bridge. |
| `precheck_fix` | `true` | Pre-check `downloadinfo/query` của trang store bị `order auth failed` → trả về "đã mua". |
| `sign_fix` | `false` | Đổi `getresourcesign` sang `operateType=1` và `content.status` `2→0`. Thử nghiệm, xem mục Hạn chế. |
| `all_paid` | `false` | Trong `getBuySourceByIds`, coi **mọi** mặt trả phí là đã mua (không chỉ mặt trong `faces`). |

Lấy `hitopId` / `productId` / `version` của một mặt: bật HTTP capture trong Surge, mở trang chi tiết của mặt,
xem response của `…/v2/getDetailResourceInfo.do` (các trường cùng tên).

## Nó làm gì

| Bước | API | Script | Việc |
|---|---|---|---|
| 1 | `POST …/tis/service/v2/getBuySourceByIds` | response | `isOrdered` của mặt trong `faces`: `0 → 1` |
| 2 | `POST …/tis/service/v2/downloadinfo/query` (`licenseReq` rỗng) | response | lỗi order-auth → body "đã mua" |
| 3 | `POST …/tis/service/v2/downloadinfo/query` (có `licenseReq`) | request | đổi URL sang `…/experience/apply`, dựng lại body |
| 4 | response của `experience/apply` | response | bổ sung trường theo dạng response của `downloadinfo/query` |

`licenseReq` do app sinh ra được giữ nguyên từng byte (body form của Huawei không URL-encode, script không decode/encode).
Response lỗi của `experience/apply` được trả nguyên cho app.

**`isOrdered` có hai ngữ nghĩa ngược nhau** (Huawei Health 17.0.10.300):

| Nơi | "Đã mua" |
|---|---|
| `getBuySourceByIds` (tra cứu quyền) | `1` |
| Response `downloadinfo/query` — app so với enum `m0`: `ORDERED("0")`, `NOT_ORDERED("1")` | `"0"` |

Script ghi `1` ở chỗ đầu và `"0"` ở chỗ sau.

## Hạn chế

- **Hạn mức dùng thử do server quyết.** Mỗi lượt `experience/apply` thành công được server ghi vào lịch sử dùng thử
  (`getTrialList` trả `trialTime`). Khi server từ chối, app báo lỗi và không có license.
- **`getresourcesign`**: nhánh cài "đã mua" gửi `operateType=0`; server trả `status="2"` cho mặt chưa mua ở
  `operateType=1`. Hành vi với mặt chưa mua ở `operateType=0` chưa được quan sát. Nếu việc cài dừng ở bước này,
  bật `sign_fix` để thử. Lưu ý `contentSign` của server ký trên nội dung có `status="2"` gốc.
- Chỉ xử lý host `api-dra.theme.dbankcloud.com` (vùng DRA). Vùng khác phải đổi `pattern` và hostname MITM.
- Xem log: mỗi request có ghi chú `[hwf] …` (`debug=true`).

## Cấu trúc

```
huawei-watchface.sgmodule      module (Parameter Tables + [Script] + [MITM])
profile/huawei-watchface.conf  profile mẫu độc lập
scripts/hwf-reroute.js         http-request: bước 3 (+ sign_fix)
scripts/hwf-store.js           http-response: bước 1, 2, 4 (+ sign_fix)
test/test_scripts.js           kiểm logic script bằng Node (mô phỏng API của Surge)
test/test_module.py            kiểm tĩnh module/profile (pattern, argument, MITM)
```

```
node test/test_scripts.js
python3 test/test_module.py
```

Logic script đã kiểm bằng Node; chưa chạy thử trên Surge/iPhone.
