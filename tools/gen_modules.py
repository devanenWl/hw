#!/usr/bin/env python3
# Sinh các file .sgmodule từ một mẫu chung. Chạy từ thư mục surge/:  python3 tools/gen_modules.py
# VERSION phải khớp HWF_VERSION trong scripts/*.js và VERSION trong test/test_module.py.
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
VERSION = 13
JND491 = "2183629533-3e660348253a4a56af00-2.1.1"
RAW = "https://raw.githubusercontent.com/devanenWl/hw/main"
PAT_REQ = r"^https?://api-dra\.theme\.dbankcloud\.com/servicesupport/theme/(tis/service/v2/(downloadinfo/query|downloadinfo/queryfree)|v2/service/resource/getresourcesign)(\?.*)?$"
PAT_RESP = (r"^https?://api-dra\.theme\.dbankcloud\.com/servicesupport/theme/(tis/service/v2/(experience/apply|downloadinfo/(query|queryfree)"
            r"|getBuySourceByIds)|v2/getDetailResourceInfo\.do|v2/service/resource/getresourcesign)(\?.*)?$")
PAT_API = r"^(http://203\.0\.113\.1|https://api-dra\.theme\.dbankcloud\.com/hwf)/(faces|license)(\?.*)?$"
ARGS_DESC = ("auto: tự áp dụng cho mọi mặt trả phí mà server trả lời là chưa mua — precheck_fix: trả lời pre-check của trang store là đã mua — "
             "trial_sign: kiểu chứng thực mặt sau khi bridge (trial / normal / none) — sign_tamper: phản thử, sửa status 2 thành 1 hoặc 0 trong chứng thực getresourcesign (off = tắt, mặc định) — "
             "export_faces: các mặt cần lấy content key, hitopId cách nhau bằng dấu gạch đứng, * là mọi mặt — export_pubkey: khoá công khai RSA dạng hex để nhận license — "
             "faces: hitopId-productId-version luôn được bridge")


def existing_pubkey() -> str:
    text = (ROOT / "huawei-watchface.sgmodule").read_text(encoding="utf-8")
    pk = re.search(r"export_pubkey:([0-9a-f]+)$", re.search(r"^#!arguments=(.+)$", text, re.M).group(1))
    assert pk and len(pk.group(1)) == 588, "export_pubkey not found in huawei-watchface.sgmodule"
    return pk.group(1)


def module(name, desc, comments, trial, tamper, export, pubkey):
    args = f"faces:{JND491},auto:true,precheck_fix:true,trial_sign:{trial},sign_tamper:{tamper},export_faces:{export},export_pubkey:{pubkey}"
    assert not any(c in args for c in "+/=")
    return "\n".join([
        f"#!name={name}", f"#!desc={desc}", f"#!arguments={args}", f"#!arguments-desc={ARGS_DESC}", "",
        *comments, "", "[Script]",
        f'hwf-reroute = type=http-request,pattern={PAT_REQ},requires-body=true,max-size=131072,timeout=10,debug=true,'
        f'script-path={RAW}/scripts/hwf-reroute.js?v={VERSION},'
        'argument="faces={{{faces}}};precheck={{{precheck_fix}}};sign={{{trial_sign}}};tamper={{{sign_tamper}}};auto={{{auto}}};export={{{export_faces}}};export_pubkey={{{export_pubkey}}}"',
        f'hwf-store = type=http-response,pattern={PAT_RESP},requires-body=true,max-size=1048576,timeout=20,debug=true,'
        f'script-path={RAW}/scripts/hwf-store.js?v={VERSION},'
        'argument="faces={{{faces}}};precheck={{{precheck_fix}}};auto={{{auto}}};tamper={{{sign_tamper}}}"',
        f"hwf-api = type=http-request,pattern={PAT_API},timeout=15,debug=true,script-path={RAW}/scripts/hwf-export-api.js?v={VERSION}",
        "", "[MITM]", "hostname = %APPEND% api-dra.theme.dbankcloud.com", "",
    ])


def main():
    pk = existing_pubkey()

    def make(*args):
        return module(*args, pubkey=pk)

    out = {
        "huawei-watchface.sgmodule": make(
            "Huawei WatchFace Bridge",
            'Huawei Health: mặt trả phí chưa mua hiện là "đã mua" trong store và lấy license qua nhánh dùng thử (experience/apply). Cần bật MITM và đã tin CA của Surge. '
            f"Bản {VERSION}: thêm địa chỉ http://203.0.113.1 (do Surge tự trả lời) để app iPhone lấy license, tên và file đã mã hoá; bản 12 đường dẫn dự phòng, bản 13 tên mặt; tham số phản thử sign_tamper (mặc định tắt).",
            ["# Script tải từ repo này. Đổi mặt / bật tắt trong Parameters của module: tắt rồi bật công tắc của module, bảng Parameters hiện ra lúc bật.",
             f'# "?v={VERSION}" ở cuối mỗi script-path là số phiên bản script: bump số này khi script đổi để Surge không dùng bản cache.',
             "# Muốn lấy key cho một mặt ngay mà không chỉnh Parameters: dùng huawei-watchface-mars.sgmodule.",
             "# Muốn chạy phản thử mà không chỉnh Parameters: dùng huawei-watchface-exp-a / exp-b / exp-n.sgmodule (chỉ bật một module HWF).",
             "# Muốn lấy key cho MỌI mặt (cho app iPhone thay thế mặt): dùng huawei-watchface-iphone.sgmodule."],
            "trial", "off", "none"),
        "huawei-watchface-mars.sgmodule": make(
            "Huawei WatchFace Bridge (Mars key export)",
            f"như Huawei WatchFace Bridge bản {VERSION}, cài sẵn lấy content key cho Mars Trajectory (hitopId 2187143733): cài Mars Trajectory qua bridge thì license cho khoá của ta "
            "được thêm vào response JSON của request experience/apply (field hwf_export_license). Cần bật MITM và đã tin CA của Surge.",
            ["# Bản cài sẵn cho Mars Trajectory: không cần chỉnh Parameters. Xoá module Huawei WatchFace Bridge thường trước khi bật bản này."],
            "trial", "off", "2187143733"),
        "huawei-watchface-iphone.sgmodule": make(
            "HWF iPhone Bridge (export all faces)",
            "Dùng kèm app iPhone (HuaSideload bản vá): như Huawei WatchFace Bridge nhưng lấy content key của MỌI mặt cài qua bridge và giữ địa chỉ file, "
            "để app tự tải, giải mã và thay thế lên band. Cần bật MITM và đã tin CA của Surge.",
            ["# Chỉ bật một module HWF cùng lúc. Cài mặt trả phí bất kỳ trong Health như thường (bằng bridge) → mở app iPhone → Load from Surge.",
             f"# App đọc http://203.0.113.1/faces và …/license?hitopId=… (dự phòng: https://api-dra.theme.dbankcloud.com/hwf/…) — chính Surge trả lời (script hwf-export-api.js, bản {VERSION})."],
            "trial", "off", "*"),
        "huawei-watchface-exp-a.sgmodule": make(
            "HWF Experiment A (sign normal)",
            "PHẢN THỬ A: như Huawei WatchFace Bridge nhưng để app xin chứng thực kiểu THƯỜNG (operateType 0) cho mặt chưa mua. "
            "Đã kiểm: server trả status 1, recycle 1 nhưng band từ chối. Chỉ bật một module HWF; tắt sau khi thử. Cần MITM.",
            ["# Thử nghiệm, không dùng lâu dài. trial_sign=normal, sign_tamper=off, export tắt. Xoá/tắt module Huawei WatchFace Bridge khác trước khi bật.",
             '# Sau khi cài mặt xong: Surge hiện thông báo "HWF sign <hitopId>" ghi status server trả; theo dõi band ít nhất 10 phút.'],
            "normal", "off", "none"),
        "huawei-watchface-exp-b.sgmodule": make(
            "HWF Experiment B (status 2 to 1)",
            "PHẢN THỬ B: sửa status 2 thành 1 trong chứng thực getresourcesign (chữ ký giữ nguyên). Đã kiểm: band từ chối ngay. "
            "Chỉ bật một module HWF; tắt sau khi thử. Cần MITM.",
            ["# Thử nghiệm, không dùng lâu dài. trial_sign=trial, sign_tamper=1, export tắt. Xoá/tắt module Huawei WatchFace Bridge khác trước khi bật.",
             '# Sau khi cài mặt xong: Surge hiện thông báo "HWF sign <hitopId>: TAMPERED"; theo dõi band ít nhất 10 phút.'],
            "trial", "1", "none"),
        "huawei-watchface-exp-b0.sgmodule": make(
            "HWF Experiment B0 (status 2 to 0)",
            "PHẢN THỬ B0: như thí nghiệm B nhưng sửa status 2 thành 0 (giá trị của mặt free). Chưa chạy; không cần nữa vì B đã bị từ chối vì chữ ký. Cần MITM.",
            ["# Thử nghiệm, không dùng lâu dài. trial_sign=trial, sign_tamper=0, export tắt. Xoá/tắt module Huawei WatchFace Bridge khác trước khi bật."],
            "trial", "0", "none"),
        "huawei-watchface-exp-n.sgmodule": make(
            "HWF Experiment N (no signature)",
            "PHẢN THỬ N: KHÔNG kèm chứng thực nào cho band (getresourcesign trả rỗng). Đã kiểm: band từ chối y hệt A và B. Chỉ bật một module HWF; tắt sau khi thử. Cần MITM.",
            ["# Thử nghiệm, không dùng lâu dài. trial_sign=none, sign_tamper=off, export tắt. Xoá/tắt module Huawei WatchFace Bridge khác trước khi bật.",
             '# Sau khi bấm Cài đặt: Surge hiện thông báo "HWF sign <hitopId>: no signature sent"; theo dõi band ít nhất 10 phút.'],
            "none", "off", "none"),
    }
    for name, text in out.items():
        (ROOT / name).write_text(text, encoding="utf-8")
        print("wrote", name)


if __name__ == "__main__":
    main()
