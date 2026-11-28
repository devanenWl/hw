# Kiểm tra tĩnh module/profile Surge: [Script] lines, regex pattern, argument, MITM.
# Chạy: python3 test/test_module.py
import re
import sys
from pathlib import Path
from urllib.parse import quote

ROOT = Path(__file__).resolve().parent.parent
OWNER, REPO, BRANCH = "devanenWl", "hw", "main"
VERSION = 12  # phải khớp HWF_VERSION trong scripts/*.js và ?v= trong script-path
RAW = f"https://raw.githubusercontent.com/{OWNER}/{REPO}/{BRANCH}"
API = "https://api-dra.theme.dbankcloud.com/servicesupport/theme"
JND491 = "2183629533-3e660348253a4a56af00-2.1.1"

# Mặc định bắt buộc của mỗi module: trial_sign, sign_tamper, export_faces.
MODULES = {
    "huawei-watchface.sgmodule": ("trial", "off", "none"),
    "huawei-watchface-mars.sgmodule": ("trial", "off", "2187143733"),
    "huawei-watchface-iphone.sgmodule": ("trial", "off", "*"),     # cho app iPhone: lấy key mọi mặt + địa chỉ file
    "huawei-watchface-exp-a.sgmodule": ("normal", "off", "none"),   # thí nghiệm a: để nguyên operateType 0
    "huawei-watchface-exp-b.sgmodule": ("trial", "1", "none"),      # thí nghiệm b: status "2" -> "1"
    "huawei-watchface-exp-b0.sgmodule": ("trial", "0", "none"),     # thí nghiệm b, dự phòng: status "2" -> "0"
    "huawei-watchface-exp-n.sgmodule": ("none", "off", "none"),      # thí nghiệm N: không kèm chứng thực nào
}

SHOULD_MATCH_REQUEST = [
    API + "/tis/service/v2/downloadinfo/query",
    API + "/tis/service/v2/downloadinfo/queryfree",
    API + "/tis/service/v2/downloadinfo/query?ts=1",
    API + "/v2/service/resource/getresourcesign",
]
SHOULD_MATCH_RESPONSE = [
    API + "/tis/service/v2/downloadinfo/query",
    API + "/tis/service/v2/downloadinfo/queryfree",
    API + "/tis/service/v2/downloadinfo/query?ts=1",
    API + "/tis/service/v2/experience/apply",
    API + "/tis/service/v2/getBuySourceByIds",
    API + "/v2/getDetailResourceInfo.do",
    API + "/v2/service/resource/getresourcesign",  # từ bản 9: log status, và thí nghiệm tamper
]
SHOULD_MATCH_API = ["http://203.0.113.1/faces", "http://203.0.113.1/license?hitopId=2187143733",
                    "https://api-dra.theme.dbankcloud.com/hwf/faces", "https://api-dra.theme.dbankcloud.com/hwf/license?hitopId=2187143733"]
SHOULD_NOT_MATCH = [
    "http://hwf.bridge/faces", "http://203.0.113.1/faces/extra", "https://api-dra.theme.dbankcloud.com/faces",
    "https://api-dra.theme.dbankcloud.com/hwf/faces/extra", "https://api-dra.theme.dbankcloud.com/servicesupport/theme/v2/getThemeList.do", "https://example.com/?u=http://203.0.113.1/faces", "http://203.0.113.2/faces",
    "http://api-dra.theme.dbankcloud.com.evil.example" + API + "/tis/service/v2/experience/apply",
    "https://contentcenter-vali-dra.dbankcdn.com/pvt_16/x/encrypted_2_ABC.hwt?HW-CC-KV=V1",
    "https://metrics-dra.dt.dbankcloud.com/webv2",
    API + "/tis/service/v2/downloadinfo/queryfree-extra",
]

failures = 0


def check(name, cond, extra=None):
    global failures
    if cond:
        return
    failures += 1
    print(f"  FAIL {name}" + (f" :: {extra!r}" if extra is not None else ""))


def script_lines(text):
    out = {}
    section = None
    for line in text.splitlines():
        s = line.strip()
        if s.startswith("[") and s.endswith("]"):
            section = s
            continue
        if not s or s[0] in "#;" or s.startswith("//"):
            continue
        if section == "[Script]" and "=" in s:
            name, _, params = s.partition("=")
            out[name.strip()] = params.strip()
    return out


def parse_params(params):
    # key=value separated by commas, values may be double-quoted
    out, buf, quoted = {}, [], False
    for ch in params:
        if ch == '"':
            quoted = not quoted
            buf.append(ch)
        elif ch == "," and not quoted:
            k, _, v = "".join(buf).partition("=")
            out[k.strip()] = v.strip()
            buf = []
        else:
            buf.append(ch)
    if buf:
        k, _, v = "".join(buf).partition("=")
        out[k.strip()] = v.strip()
    return out


def parse_arguments(line):
    # #!arguments = name:value,name:value (giá trị không chứa dấu phẩy)
    out, order = {}, []
    for part in line.split(","):
        name, sep, value = part.partition(":")
        if not sep:
            continue
        out[name.strip()] = value.strip()
        order.append(name.strip())
    return out, order


def validate(name, text, is_module, defaults=None):
    print(f"== {name} ==")
    lines = script_lines(text)
    check("có 3 script (hwf-reroute, hwf-store, hwf-api)", set(lines) == {"hwf-reroute", "hwf-store", "hwf-api"}, list(lines))
    expect = {
        "hwf-reroute": ("http-request", SHOULD_MATCH_REQUEST, ("faces", "precheck_fix", "trial_sign", "sign_tamper", "auto", "export_faces", "export_pubkey")),
        "hwf-store": ("http-response", SHOULD_MATCH_RESPONSE, ("faces", "precheck_fix", "auto", "sign_tamper")),
        "hwf-api": ("http-request", SHOULD_MATCH_API, ()),
    }
    for script, (kind, urls, placeholders) in expect.items():
        p = parse_params(lines.get(script, ""))
        check(f"{script}: type", p.get("type") == kind, p.get("type"))
        if script != "hwf-api":
            check(f"{script}: requires-body=true", p.get("requires-body") == "true")
        check(f"{script}: timeout hợp lệ", p.get("timeout", "").isdigit() and int(p["timeout"]) >= 5, p.get("timeout"))
        check(f"{script}: debug=true (log hiện trong ghi chú)", p.get("debug") == "true", p.get("debug"))
        path = "scripts/" + ("hwf-export-api.js" if script == "hwf-api" else script + ".js")
        check(f"{script}: script-path trỏ tới repo", p.get("script-path") == f"{RAW}/{path}?v={VERSION}", p.get("script-path"))
        check(f"{script}: file script tồn tại", (ROOT / path).is_file())
        arg = p.get("argument", "")
        if script == "hwf-api":
            check("hwf-api: không có argument, không requires-body", "argument=" not in lines[script] and "requires-body" not in lines[script], lines[script])
        if script != "hwf-api":
            check(f"{script}: argument được bọc trong dấu ngoặc kép", arg.startswith('"') and arg.endswith('"'), arg)
            check(f"{script}: argument không chứa dấu phẩy", "," not in arg)
        if is_module:
            check(f"{script}: argument dùng placeholder cho mọi tham số", all("{{{%s}}}" % k in arg for k in placeholders), arg)
            check(f"{script}: argument không còn giá trị literal của tham số", not re.search(r"(^|;)(faces|precheck|sign|tamper|auto|export|export_pubkey)=[^;{]", arg), arg)
        else:
            if script == "hwf-api": arg = '"-"'   # script API không có argument: bỏ qua các kiểm tra về argument
            if script != "hwf-api":
                check(f"{script}: argument là giá trị literal", "{{{" not in arg and f"faces={JND491}" in arg and "auto=true" in arg and "tamper=off" in arg, arg)
            else:
                check(f"{script}: (profile) không có argument", "argument=" not in lines[script], lines[script])
            if script == "hwf-reroute":
                check(f"{script}: profile mặc định trial + export tắt", "sign=trial" in arg and "export=none;export_pubkey=" in arg, arg)
            else:
                check(f"{script}: profile: script response không nhận `sign`", "sign=" not in arg, arg)
        rx = re.compile(p.get("pattern", ""))
        for u in urls:
            check(f"{script}: khớp {u.rsplit('/', 1)[-1]}", rx.search(u) is not None)
        for u in SHOULD_NOT_MATCH:
            check(f"{script}: KHÔNG khớp {u.rsplit('/', 1)[-1]}", rx.search(u) is None, u)
    mitm = re.search(r"^\[MITM\]\s*$\n(?:^\s*#.*\n)*^hostname\s*=\s*(.+)$", text, re.M)
    check("[MITM] hostname khai báo host API", mitm is not None and "api-dra.theme.dbankcloud.com" in mitm.group(1))
    if is_module:
        check("[MITM] hostname dùng %APPEND%", mitm is not None and "%APPEND%" in mitm.group(1))
        for key in ("name", "desc", "arguments", "arguments-desc"):
            check(f"metadata #!{key}", re.search(rf"^#!{key}=.+$", text, re.M) is not None)
        args_line = re.search(r"^#!arguments=(.+)$", text, re.M).group(1)
        args, order = parse_arguments(args_line)
        check("#!arguments khai báo đủ tham số", sorted(order) == ["auto", "export_faces", "export_pubkey", "faces", "precheck_fix", "sign_tamper", "trial_sign"], order)
        check("mặc định faces của JND491 đứng đầu", args.get("faces") == JND491, args.get("faces"))
        check("mặc định auto:true, precheck_fix:true", args.get("auto") == "true" and args.get("precheck_fix") == "true", args)
        trial, tamper, export = defaults
        check(f"mặc định trial_sign:{trial}, sign_tamper:{tamper}, export_faces:{export}",
              args.get("trial_sign") == trial and args.get("sign_tamper") == tamper and args.get("export_faces") == export, args)
        check("#!arguments không chứa + / = (tránh Surge bỏ qua dòng)", not any(c in args_line for c in "+/="), args_line[-60:])
        pk = re.search(r"export_pubkey:([0-9a-f]+)$", args_line)
        check("export_pubkey mặc định là khoá RSA của ta (hex, 588 ký tự), đứng cuối", pk is not None and len(pk.group(1)) == 588, args_line[-60:])
        desc_line = re.search(r"^#!arguments-desc=(.+)$", text, re.M).group(1)
        check("#!arguments-desc nhắc tới sign_tamper", "sign_tamper" in desc_line)
    else:
        check("profile có FINAL", re.search(r"^FINAL,DIRECT$", text, re.M) is not None)


print("== scripts ==")
for f in ("hwf-reroute.js", "hwf-store.js"):
    src = (ROOT / "scripts" / f).read_text(encoding="utf-8")
    check(f"scripts/{f}: HWF_VERSION khớp module", f"const HWF_VERSION = {VERSION};" in src)
    check(f"scripts/{f}: đọc khoá tamper", "key === 'tamper'" in src)
api_src = (ROOT / "scripts" / "hwf-export-api.js").read_text(encoding="utf-8")
check("scripts/hwf-export-api.js: có mặt", "203\\.0\\.113\\.1" in api_src and "$done({ response:" in api_src)

names = []
for mod, defaults in MODULES.items():
    text = (ROOT / mod).read_text(encoding="utf-8")
    validate(mod, text, True, defaults)
    names.append(re.search(r"^#!name=(.+)$", text, re.M).group(1))
check("mỗi module một tên riêng (để phân biệt trong danh sách module của Surge)", len(set(names)) == len(names), names)
validate("profile/huawei-watchface.conf", (ROOT / "profile/huawei-watchface.conf").read_text(encoding="utf-8"), False)

print("== link cài ==")
for mod in MODULES:
    url = f"{RAW}/{mod}?v={VERSION}"
    print(f"{mod:36s}: surge:///install-module?url=" + quote(url, safe=""))
profile_url = f"{RAW}/profile/huawei-watchface.conf"
print(f"{'profile/huawei-watchface.conf':36s}: surge:///install-config?url=" + quote(profile_url, safe=""))

print("FAILED" if failures else "OK")
sys.exit(1 if failures else 0)
