# Kiểm tra tĩnh module/profile Surge: [Script] lines, regex pattern, argument, MITM.
# Chạy: python3 test/test_module.py
import re
import sys
from pathlib import Path
from urllib.parse import quote

ROOT = Path(__file__).resolve().parent.parent
OWNER, REPO, BRANCH = "devanenWl", "hw", "main"
VERSION = 6  # phải khớp HWF_VERSION trong scripts/*.js và ?v= trong script-path
RAW = f"https://raw.githubusercontent.com/{OWNER}/{REPO}/{BRANCH}"
API = "https://api-dra.theme.dbankcloud.com/servicesupport/theme"

SHOULD_MATCH_REQUEST = [
    API + "/tis/service/v2/downloadinfo/query",
    API + "/tis/service/v2/downloadinfo/queryfree",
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
        path = "scripts/" + script + ".js"
        check(f"{script}: script-path trỏ tới repo", p.get("script-path") == f"{RAW}/{path}?v={VERSION}", p.get("script-path"))
        check(f"{script}: file script tồn tại", (ROOT / path).is_file())
        arg = p.get("argument", "")
        check(f"{script}: argument được bọc trong dấu ngoặc kép", arg.startswith('"') and arg.endswith('"'), arg)
        check(f"{script}: argument không chứa dấu phẩy", "," not in arg)
        if is_module:
            check(f"{script}: argument dùng placeholder", all("{{{%s}}}" % k in arg for k in (("faces", "precheck_fix", "trial_sign", "auto", "export_faces", "export_pubkey") if script == "hwf-reroute" else ("faces", "precheck_fix", "auto"))), arg)
        else:
            check(f"{script}: argument là giá trị literal", "{{{" not in arg and "faces=2183629533-3e660348253a4a56af00-2.1.1" in arg and "auto=true" in arg and (("sign=trial" in arg and "export=;" in arg) if script == "hwf-reroute" else ("sign=" not in arg)), arg)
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
        check("#!arguments khai báo đủ tham số", sorted(names) == ["auto", "export_faces", "export_pubkey", "faces", "precheck_fix", "trial_sign"], names)
        check("mặc định faces của JND491", args.startswith("faces:2183629533-3e660348253a4a56af00-2.1.1,"), args)
        check("mặc định auto:true, precheck_fix:true, trial_sign:trial, export_faces rỗng", "auto:true" in args and "precheck_fix:true" in args and "trial_sign:trial" in args and "export_faces:," in args, args)
        check("export_pubkey mặc định là khoá RSA của ta (base64, 392 ký tự)", re.search(r"export_pubkey:([A-Za-z0-9+/=]+)$", args) is not None and len(re.search(r"export_pubkey:([A-Za-z0-9+/=]+)$", args).group(1)) == 392, args[-60:])
    else:
        check("profile có FINAL", re.search(r"^FINAL,DIRECT$", text, re.M) is not None)


validate("huawei-watchface.sgmodule", (ROOT / "huawei-watchface.sgmodule").read_text(encoding="utf-8"), True)
validate("profile/huawei-watchface.conf", (ROOT / "profile" / "huawei-watchface.conf").read_text(encoding="utf-8"), False)

module_url = f"{RAW}/huawei-watchface.sgmodule?v={VERSION}"
profile_url = f"{RAW}/profile/huawei-watchface.conf"
print("== link cài ==")
for f in ("hwf-reroute.js", "hwf-store.js"):
    check(f"scripts/{f}: HWF_VERSION khớp module", f"const HWF_VERSION = {VERSION};" in (ROOT / "scripts" / f).read_text(encoding="utf-8"))
print("module :", "surge:///install-module?url=" + quote(module_url, safe=""))
print("profile:", "surge:///install-config?url=" + quote(profile_url, safe=""))

print("FAILED" if failures else "OK")
sys.exit(1 if failures else 0)
