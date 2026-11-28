# Kiểm tra tĩnh module/profile Surge: [Script] lines, regex pattern, argument, MITM.
# Chạy: python3 test/test_module.py
import re
import sys
from pathlib import Path
from urllib.parse import quote

ROOT = Path(__file__).resolve().parent.parent
OWNER, REPO, BRANCH = "devanenWl", "hw", "main"
RAW = f"https://raw.githubusercontent.com/{OWNER}/{REPO}/{BRANCH}"
API = "https://api-dra.theme.dbankcloud.com/servicesupport/theme"

SHOULD_MATCH_REQUEST = [
    API + "/tis/service/v2/downloadinfo/query",
    API + "/tis/service/v2/downloadinfo/query?ts=1",
    API + "/v2/service/resource/getresourcesign",
]
SHOULD_MATCH_RESPONSE = [
    API + "/tis/service/v2/downloadinfo/query",
    API + "/tis/service/v2/downloadinfo/query?ts=1",
    API + "/tis/service/v2/experience/apply",
    API + "/tis/service/v2/getBuySourceByIds",
    API + "/v2/getDetailResourceInfo.do",
]
SHOULD_NOT_MATCH = [
    API + "/tis/service/v2/downloadinfo/queryfree",
    "http://api-dra.theme.dbankcloud.com.evil.example" + API + "/tis/service/v2/experience/apply",
    "https://contentcenter-vali-dra.dbankcdn.com/pvt_16/x/encrypted_2_ABC.hwt?HW-CC-KV=V1",
    "https://metrics-dra.dt.dbankcloud.com/webv2",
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


def validate(name, text, is_module):
    print(f"== {name} ==")
    lines = script_lines(text)
    check("có 2 script (hwf-reroute, hwf-store)", set(lines) == {"hwf-reroute", "hwf-store"}, list(lines))
    expect = {
        "hwf-reroute": ("http-request", SHOULD_MATCH_REQUEST),
        "hwf-store": ("http-response", SHOULD_MATCH_RESPONSE),
    }
    for script, (kind, urls) in expect.items():
        p = parse_params(lines.get(script, ""))
        check(f"{script}: type", p.get("type") == kind, p.get("type"))
        check(f"{script}: requires-body=true", p.get("requires-body") == "true")
        check(f"{script}: timeout hợp lệ", p.get("timeout", "").isdigit() and int(p["timeout"]) >= 5, p.get("timeout"))
        check(f"{script}: script-update-interval <= 300s (tránh cache script cũ)", p.get("script-update-interval", "").isdigit() and int(p["script-update-interval"]) <= 300, p.get("script-update-interval"))
        path = "scripts/" + script + ".js"
        check(f"{script}: script-path trỏ tới repo", p.get("script-path") == f"{RAW}/{path}", p.get("script-path"))
        check(f"{script}: file script tồn tại", (ROOT / path).is_file())
        arg = p.get("argument", "")
        check(f"{script}: argument được bọc trong dấu ngoặc kép", arg.startswith('"') and arg.endswith('"'), arg)
        check(f"{script}: argument không chứa dấu phẩy", "," not in arg)
        if is_module:
            check(f"{script}: argument dùng placeholder", all("{{{%s}}}" % k in arg for k in ("faces", "precheck_fix", "sign_fix", "all_paid")), arg)
        else:
            check(f"{script}: argument là giá trị literal", "{{{" not in arg and "faces=2183629533-3e660348253a4a56af00-2.1.1" in arg and "allpaid=true" in arg and "signfix=true" in arg, arg)
        rx = re.compile(p.get("pattern", ""))
        for u in urls:
            check(f"{script}: khớp {u.rsplit('/', 1)[-1]}", rx.search(u) is not None)
        not_match = SHOULD_NOT_MATCH + ([] if kind == "http-request" else [API + "/v2/service/resource/getresourcesign"])
        for u in not_match:
            check(f"{script}: KHÔNG khớp {u.rsplit('/', 1)[-1]}", rx.search(u) is None, u)
    mitm = re.search(r"^\[MITM\]\s*$\n(?:^\s*#.*\n)*^hostname\s*=\s*(.+)$", text, re.M)
    check("[MITM] hostname khai báo host API", mitm is not None and "api-dra.theme.dbankcloud.com" in mitm.group(1))
    if is_module:
        check("[MITM] hostname dùng %APPEND%", mitm is not None and "%APPEND%" in mitm.group(1))
        for key in ("name", "desc", "arguments", "arguments-desc"):
            check(f"metadata #!{key}", re.search(rf"^#!{key}=.+$", text, re.M) is not None)
        args = re.search(r"^#!arguments=(.+)$", text, re.M).group(1)
        names = [a.partition(":")[0] for a in args.split(",")]
        check("#!arguments khai báo đủ tham số", sorted(names) == ["all_paid", "faces", "precheck_fix", "sign_fix"], names)
        check("mặc định faces của JND491", args.startswith("faces:2183629533-3e660348253a4a56af00-2.1.1,"), args)
        check("mặc định all_paid/precheck_fix/sign_fix = true", all(f"{k}:true" in args for k in ("all_paid", "precheck_fix", "sign_fix")), args)
    else:
        check("profile có FINAL", re.search(r"^FINAL,DIRECT$", text, re.M) is not None)


validate("huawei-watchface.sgmodule", (ROOT / "huawei-watchface.sgmodule").read_text(encoding="utf-8"), True)
validate("profile/huawei-watchface.conf", (ROOT / "profile" / "huawei-watchface.conf").read_text(encoding="utf-8"), False)

module_url = f"{RAW}/huawei-watchface.sgmodule"
profile_url = f"{RAW}/profile/huawei-watchface.conf"
print("== link cài ==")
print("module :", "surge:///install-module?url=" + quote(module_url, safe=""))
print("profile:", "surge:///install-config?url=" + quote(profile_url, safe=""))

print("FAILED" if failures else "OK")
sys.exit(1 if failures else 0)
