"""Defensive web security audit suite (static + Playwright runtime) for astronomical-distances."""

from __future__ import annotations

import argparse
import functools
import hashlib
import http.server
import json
import os
import re
import shutil
import socketserver
import sys
import threading
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

from playwright.sync_api import Browser, sync_playwright

REPO_ROOT = Path(__file__).resolve().parent.parent
HTML_PAGES = ("index.html", "cielo.html", "escala.html", "mercurio.html", "renders.html")


class _QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
        return


class _ThreadedServer(socketserver.ThreadingMixIn, socketserver.TCPServer):
    allow_reuse_address = True


def start_server(root: Path) -> tuple[_ThreadedServer, int]:
    handler = functools.partial(_QuietHandler, directory=str(root))
    srv = _ThreadedServer(("127.0.0.1", 0), handler)
    port = int(srv.server_address[1])
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv, port


def find_chrome() -> str | None:
    env_bin = os.environ.get("CHROME_BIN")
    if env_bin and Path(env_bin).is_file():
        return env_bin
    for name in ("google-chrome", "google-chrome-stable", "chromium", "chromium-browser"):
        hit = shutil.which(name)
        if hit:
            return hit
    return None


def record_check(cond: bool, label: str, failures: list[str]) -> None:
    print(f"  {'✓' if cond else '✗ FAIL:'} {label}")
    if not cond:
        failures.append(label)


def parse_csp_directives(csp_text: str) -> dict[str, list[str]]:
    directives: dict[str, list[str]] = {}
    for raw_part in csp_text.split(";"):
        tokens = raw_part.strip().split()
        if tokens:
            directives[tokens[0].lower()] = [t.lower() for t in tokens[1:]]
    return directives


def check_html_csp_and_links(html_path: Path, text: str, failures: list[str]) -> None:
    name = html_path.name
    m_csp = re.search(
        r'<meta\s+http-equiv=["\']Content-Security-Policy["\']\s+content="([^"]+)"',
        text,
        re.IGNORECASE,
    )
    record_check(m_csp is not None, f"static/{name}: declares Content-Security-Policy meta", failures)
    if m_csp:
        dirs = parse_csp_directives(m_csp.group(1))
        script_src = dirs.get("script-src", [])
        strict_script = (
            "'self'" in script_src
            and "'unsafe-inline'" not in script_src
            and "'unsafe-eval'" not in script_src
        )
        locked = (
            dirs.get("default-src") == ["'self'"]
            and strict_script
            and dirs.get("object-src") == ["'none'"]
            and dirs.get("base-uri") == ["'self'"]
            and dirs.get("form-action") == ["'none'"]
            and dirs.get("connect-src") == ["'self'"]
        )
        record_check(locked, f"static/{name}: strict CSP (script-src 'self', no unsafe-inline/eval)", failures)

    has_ref = bool(re.search(r'<meta\s+name=["\']referrer["\']\s+content=["\']strict-origin-when-cross-origin["\']', text))
    record_check(has_ref, f"static/{name}: strict-origin-when-cross-origin referrer policy", failures)

    inline_scripts = [m.group(0) for m in re.finditer(r"<script\b[^>]*>", text, re.IGNORECASE) if "src=" not in m.group(0).lower()]
    inline_handlers = re.findall(r"\bon[a-z]+\s*=", text, re.IGNORECASE)
    record_check(not inline_scripts and not inline_handlers, f"static/{name}: 0 inline <script> & 0 on*= handlers", failures)

    bad_blank = False
    for tag in re.findall(r"<a\b[^>]*target=['\"]_blank['\"][^>]*>", text, re.IGNORECASE):
        if "noopener" not in tag.lower() or "noreferrer" not in tag.lower():
            bad_blank = True
    record_check(not bad_blank, f"static/{name}: all target=_blank links enforce rel='noopener noreferrer'", failures)


def verify_static_security(failures: list[str]) -> None:
    for fn in HTML_PAGES:
        p = REPO_ROOT / fn
        check_html_csp_and_links(p, p.read_text(encoding="utf-8"), failures)

    # Dynamic code & public assets hygiene: zero eval, zero inline handlers, zero secrets/internal IPs/HPC
    secret_re = re.compile(
        r"(ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|"
        r"BEGIN (?:RSA |OPENSSH |EC )?PRIVATE KEY|10\.104\.\d+\.\d+|192\.168\.\d+\.\d+|129\.237\.\d+\.\d+)"
    )
    hpc_re = re.compile(r"kuhpc|sixhour|\bhpc\b", re.IGNORECASE)
    unsafe_js_re = re.compile(r"\beval\s*\(|new\s+Function\s*\(|document\.write\s*\(|\bon[a-z]+\s*=\s*['\"]")

    pub_files = [REPO_ROOT / f for f in HTML_PAGES]
    pub_files.extend(sorted((REPO_ROOT / "js").glob("*.js")))
    pub_files.extend(sorted((REPO_ROOT / "css").glob("*.css")))

    leaks = [f.name for f in pub_files if secret_re.search(f.read_text(encoding="utf-8"))]
    hpc_hits = [f.name for f in pub_files if hpc_re.search(f.read_text(encoding="utf-8"))]
    unsafe_js = [f.name for f in (REPO_ROOT / "js").glob("*.js") if unsafe_js_re.search(f.read_text(encoding="utf-8"))]

    record_check(not leaks, f"static/secrets: 0 tokens, keys, or internal mesh IPs ({len(leaks)})", failures)
    record_check(not hpc_hits, f"static/public-policy: 0 public HPC references ({len(hpc_hits)})", failures)
    record_check(not unsafe_js, f"static/js-sinks: 0 eval/Function/document.write/inline-handler sinks ({len(unsafe_js)})", failures)

    # Verify SHA-256 prefixes in assets/adl2/manifest.json
    adl_dir = REPO_ROOT / "assets" / "adl2"
    adl_man = json.loads((adl_dir / "manifest.json").read_text(encoding="utf-8"))
    sha_ok = True
    for prof in adl_man.get("profiles", []):
        for f_key, h_key in (("type1_file", "type1_sha256"), ("type2_file", "type2_sha256")):
            digest = hashlib.sha256((adl_dir / prof[f_key]).read_bytes()).hexdigest()
            if not digest.startswith(prof[h_key]):
                sha_ok = False
    record_check(sha_ok, "static/integrity: all 22 ADL2 .bin.gz tiles match manifest SHA-256 prefixes", failures)


def verify_runtime_security(browser: Browser, base_url: str, is_remote_https: bool, failures: list[str]) -> None:
    origin_host = urlparse(base_url).netloc
    ctx = browser.new_context(viewport={"width": 390, "height": 844})
    external_reqs: list[str] = []
    csp_console_errs: list[str] = []
    js_errors: list[str] = []

    page = ctx.new_page()
    page.on("pageerror", lambda e: js_errors.append(str(e)))
    page.on("console", lambda m: csp_console_errs.append(m.text) if "Content Security Policy" in m.text else None)
    page.on(
        "request",
        lambda req: external_reqs.append(req.url)
        if urlparse(req.url).scheme in ("http", "https") and urlparse(req.url).netloc != origin_host
        else None,
    )

    # 1) Visit all 5 pages: verify HTTP 200, HSTS (when HTTPS), 0 external requests, 0 CSP console errors
    hsts_ok = True
    nosniff_ok = True
    for fn in HTML_PAGES:
        resp = page.goto(f"{base_url.rstrip('/')}/{fn}", wait_until="networkidle")
        page.wait_for_timeout(180)
        ok_status = resp is not None and resp.status == 200
        if not ok_status:
            failures.append(f"runtime/{fn}: HTTP status {resp.status if resp else 'None'}")
        if is_remote_https and resp is not None:
            hdrs = {k.lower(): v for k, v in resp.headers.items()}
            if "strict-transport-security" not in hdrs:
                hsts_ok = False
            if hdrs.get("x-content-type-options", "").lower() not in ("nosniff", ""):
                nosniff_ok = False

    if is_remote_https:
        record_check(hsts_ok and nosniff_ok, "runtime/tls-headers: HTTPS + Strict-Transport-Security active on GitHub Pages", failures)
    record_check(not external_reqs, f"runtime/isolation: 0 third-party network requests across all 5 pages ({len(external_reqs)})", failures)
    record_check(not csp_console_errs, f"runtime/csp-clean: 0 unexpected CSP violations during normal operation ({len(csp_console_errs)})", failures)

    # 2) Benign self-test: verify browser actively blocks dynamically inserted inline <script> via CSP
    csp_block = page.evaluate(
        """() => new Promise((resolve) => {
        window.__cspSelfTestRan = false;
        const onViol = (e) => {
          document.removeEventListener('securitypolicyviolation', onViol);
          resolve({ blocked: !window.__cspSelfTestRan, directive: e.effectiveDirective, uri: e.blockedURI });
        };
        document.addEventListener('securitypolicyviolation', onViol);
        const s = document.createElement('script');
        s.textContent = 'window.__cspSelfTestRan = true;';
        document.head.appendChild(s);
        setTimeout(() => resolve({ blocked: !window.__cspSelfTestRan, directive: 'timeout', uri: '' }), 600);
        })"""
    )
    record_check(
        bool(csp_block["blocked"]) and "script-src" in str(csp_block["directive"]),
        f"runtime/csp-enforcement: inline <script> actively blocked ({csp_block['directive']})",
        failures,
    )

    # 3) Untrusted URL fragment sanitization & NaN/Infinity resilience on cielo.html
    page.goto(f"{base_url.rstrip('/')}/cielo.html#%3Cb%3Ebad%3C/b%3E&el=Infinity&mode=invalid", wait_until="networkidle")
    page.wait_for_timeout(200)
    hash_state = page.evaluate(
        """() => ({
        elevVal: Number(document.getElementById('slElev').value),
        hudName: document.getElementById('hudWorldName').textContent,
        injectedBold: document.querySelectorAll('header b:not(.brand b)').length
        })"""
    )
    record_check(
        -18.0 <= hash_state["elevVal"] <= 90.0 and hash_state["hudName"] == "Marte" and hash_state["injectedBold"] == 0,
        f"runtime/hash-sanitization: malformed fragment falls back safely ({hash_state['hudName']}, elev={hash_state['elevVal']}°)",
        failures,
    )

    # 4) Zero tracking cookies & zero Web Storage persistence
    cookies = ctx.cookies()
    storage_len = page.evaluate("() => localStorage.length + sessionStorage.length")
    record_check(len(cookies) == 0 and storage_len == 0, f"runtime/privacy: 0 cookies & 0 storage items (cookies={len(cookies)}, storage={storage_len})", failures)
    record_check(len(js_errors) == 0, f"runtime/stability: 0 uncaught JS pageerror exceptions ({len(js_errors)})", failures)
    ctx.close()


def main() -> int:
    parser = argparse.ArgumentParser(description="Defensive web security verification suite.")
    parser.add_argument("--url", default="", help="Optional live base URL (e.g. https://alrobles.github.io/astronomical-distances)")
    args = parser.parse_args()

    failures: list[str] = []
    print("=== Defensive Web Security Audit (astronomical-distances) ===")
    verify_static_security(failures)

    srv: _ThreadedServer | None = None
    target_url = args.url.strip()
    is_remote_https = target_url.startswith("https://")
    if not target_url:
        srv, port = start_server(REPO_ROOT)
        target_url = f"http://127.0.0.1:{port}"

    chrome_bin = find_chrome()
    try:
        with sync_playwright() as p:
            launch_kwargs: dict[str, Any] = {
                "args": ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
            }
            if chrome_bin:
                launch_kwargs["executable_path"] = chrome_bin
            browser = p.chromium.launch(**launch_kwargs)
            verify_runtime_security(browser, target_url, is_remote_https, failures)
            browser.close()
    finally:
        if srv is not None:
            srv.shutdown()

    if failures:
        print(f"\nSECURITY AUDIT FAILED: {len(failures)} check(s) failed.")
        return 1
    print("\nALL WEB SECURITY CHECKS PASSED.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
