"""End-to-end Playwright mobile verification suite for astronomical-distances."""

from __future__ import annotations

import functools
import http.server
import os
import shutil
import socketserver
import sys
import threading
from pathlib import Path
from typing import Any

from playwright.sync_api import Browser, Page, sync_playwright

REPO_ROOT = Path(__file__).resolve().parent.parent


class _QuietHTTPRequestHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
        return


class _ThreadedTCPServer(socketserver.ThreadingMixIn, socketserver.TCPServer):
    allow_reuse_address = True


def start_local_server(directory: Path) -> tuple[_ThreadedTCPServer, int]:
    handler = functools.partial(_QuietHTTPRequestHandler, directory=str(directory))
    server = _ThreadedTCPServer(("127.0.0.1", 0), handler)
    port = int(server.server_address[1])
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server, port


def resolve_chrome_executable() -> str | None:
    env_bin = os.environ.get("CHROME_BIN")
    if env_bin and Path(env_bin).is_file():
        return env_bin
    for candidate in ("google-chrome", "google-chrome-stable", "chromium", "chromium-browser"):
        found = shutil.which(candidate)
        if found:
            return found
    return None


def assert_check(condition: bool, label: str, failures: list[str]) -> None:
    if condition:
        print(f"  ✓ {label}")
    else:
        print(f"  ✗ FAIL: {label}")
        failures.append(label)


def attach_diagnostics(page: Page, tag: str, page_errors: list[str], bad_responses: list[str]) -> None:
    page.on("pageerror", lambda err: page_errors.append(f"{tag}: {err}"))
    page.on(
        "response",
        lambda res: bad_responses.append(f"{tag}: {res.status} {res.url}") if res.status >= 400 else None,
    )


def open_mobile_page(
    browser: Browser,
    url: str,
    width: int,
    height: int,
    tag: str,
    page_errors: list[str],
    bad_responses: list[str],
) -> tuple[Any, Page]:
    ctx = browser.new_context(
        viewport={"width": width, "height": height},
        device_scale_factor=2,
        is_mobile=True,
        has_touch=True,
    )
    page = ctx.new_page()
    attach_diagnostics(page, tag, page_errors, bad_responses)
    page.goto(url, wait_until="networkidle")
    page.wait_for_timeout(350)
    return ctx, page


def check_no_horizontal_overflow(page: Page, tag: str, failures: list[str]) -> None:
    dims = page.evaluate("() => ({ sw: document.documentElement.scrollWidth, vw: window.innerWidth })")
    assert_check(dims["sw"] <= dims["vw"], f"{tag}: zero horizontal overflow ({dims['sw']} <= {dims['vw']})", failures)


def verify_index_mobile(
    browser: Browser, base_url: str, failures: list[str], errs: list[str], bad_res: list[str]
) -> None:
    for vw, vh in ((320, 568), (375, 667)):
        tag = f"index_{vw}x{vh}"
        ctx, page = open_mobile_page(browser, f"{base_url}/index.html", vw, vh, tag, errs, bad_res)
        check_no_horizontal_overflow(page, tag, failures)
        if vw == 375:
            hero = page.evaluate(
                """() => {
                const cta = document.getElementById('heroPrimaryCta').getBoundingClientRect();
                const hp = document.querySelector('.hook-panel').getBoundingClientRect();
                const sl = document.getElementById('heroSlElev').getBoundingClientRect();
                return { ctaTop: cta.top, ctaRight: cta.right, hpLeft: hp.left, hpRight: hp.right, slH: sl.height };
                }"""
            )
            assert_check(hero["ctaTop"] < vh, f"{tag}: primary CTA visible above fold (top={hero['ctaTop']:.0f}px)", failures)
            assert_check(
                hero["hpLeft"] >= 0 and hero["hpRight"] <= vw and hero["ctaRight"] <= vw,
                f"{tag}: hero panel & CTA fit inside {vw}px viewport without clipping ({hero['hpLeft']:.0f}..{hero['hpRight']:.0f}px)",
                failures,
            )
            assert_check(hero["slH"] >= 34, f"{tag}: hero slider touch height >= 34px ({hero['slH']:.0f}px)", failures)
        ctx.close()


def verify_cielo_portrait_and_gestures(
    browser: Browser, base_url: str, failures: list[str], errs: list[str], bad_res: list[str]
) -> None:
    ctx, page = open_mobile_page(browser, f"{base_url}/cielo.html#mars", 375, 667, "cielo_375", errs, bad_res)
    check_no_horizontal_overflow(page, "cielo_375", failures)

    metrics = page.evaluate(
        """() => {
        const r = (s) => {
          const el = document.querySelector(s);
          if (!el || el.hidden || getComputedStyle(el).display === 'none') return null;
          const b = el.getBoundingClientRect();
          return { x: b.x, y: b.y, w: b.width, h: b.height, b: b.bottom, r: b.right };
        };
        const activeTabBg = getComputedStyle(document.querySelector('.obs-world-strip .wtab.on')).backgroundColor;
        const topF = r('.obs-top-float'), dock = r('.obs-dock'), head = r('header.sim-head');
        const freePct = (Math.max(0, dock.y - topF.b) / window.innerHeight) * 100;
        return { activeTabBg, freePct, headH: head.h, dockH: dock.h };
        }"""
    )
    assert_check(
        metrics["activeTabBg"] == "rgb(240, 192, 0)",
        f"cielo_375: active world tab has high-contrast solar gold bg ({metrics['activeTabBg']})",
        failures,
    )
    assert_check(
        metrics["freePct"] >= 50.0,
        f"cielo_375: unobstructed middle sky >= 50% of viewport ({metrics['freePct']:.1f}%)",
        failures,
    )

    # Tap sky center -> probeToast appears above dock with zero overlap
    page.tap("#skyCanvas", position={"x": 188, "y": 250})
    page.wait_for_timeout(180)
    toast_state = page.evaluate(
        """() => {
        const t = document.getElementById('probeToast');
        const tr = t.getBoundingClientRect();
        const dr = document.querySelector('.obs-dock').getBoundingClientRect();
        const overlap = !(tr.right <= dr.left + 1 || tr.left >= dr.right - 1 || tr.bottom <= dr.top + 1 || tr.top >= dr.bottom - 1);
        return { hasProbe: t.classList.contains('has-probe'), visible: tr.height > 0, overlap, gapPx: dr.top - tr.bottom };
        }"""
    )
    assert_check(toast_state["hasProbe"] and toast_state["visible"], "cielo_375: tap sky reveals photometric toast", failures)
    assert_check(not toast_state["overlap"], f"cielo_375: probeToast sits cleanly above dock (gap={toast_state['gapPx']:.1f}px)", failures)

    # Multi-touch 2-finger pinch-to-zoom on #skyCanvas (spread fingers 80px -> 200px => zoom in)
    pinch_res = page.evaluate(
        """() => {
        const cv = document.getElementById('skyCanvas');
        const toastBefore = document.getElementById('probeToast').innerHTML;
        const fire = (type, id, x, y) => {
          cv.dispatchEvent(new PointerEvent(type, {
            bubbles: true, pointerId: id, pointerType: 'touch', isPrimary: id === 1, clientX: x, clientY: y
          }));
        };
        const fovBefore = Number(document.getElementById('slFov').value);
        fire('pointerdown', 1, 145, 260);
        fire('pointerdown', 2, 225, 260);
        fire('pointermove', 1, 85, 260);
        fire('pointermove', 2, 285, 260);
        fire('pointerup', 2, 285, 260);
        fire('pointerup', 1, 85, 260);
        const fovAfter = Number(document.getElementById('slFov').value);
        const toastAfter = document.getElementById('probeToast').innerHTML;
        return { fovBefore, fovAfter, ghostTapTriggered: toastBefore !== toastAfter };
        }"""
    )
    assert_check(
        pinch_res["fovAfter"] < pinch_res["fovBefore"] - 12,
        f"cielo_375: 2-finger pinch-spread zooms FOV ({pinch_res['fovBefore']}° -> {pinch_res['fovAfter']}°)",
        failures,
    )
    assert_check(not pinch_res["ghostTapTriggered"], "cielo_375: 2-finger pinch release does not fire ghost tap probe", failures)

    # 3-finger pinch release recalibration + lostpointercapture idempotency
    pinch3_res = page.evaluate(
        """() => {
        const cv = document.getElementById('skyCanvas');
        const fire = (type, id, x, y) => {
          cv.dispatchEvent(new PointerEvent(type, {
            bubbles: true, pointerId: id, pointerType: 'touch', isPrimary: id === 1, clientX: x, clientY: y
          }));
        };
        document.getElementById('slFov').value = '50';
        document.getElementById('slFov').dispatchEvent(new Event('input'));
        fire('pointerdown', 1, 120, 260);
        fire('pointerdown', 2, 160, 260);
        fire('pointerdown', 3, 280, 260);
        fire('pointerup', 1, 120, 260);
        fire('pointermove', 2, 161, 260);
        const fovAfter3 = Number(document.getElementById('slFov').value);
        cv.dispatchEvent(new PointerEvent('lostpointercapture', { bubbles: true, pointerId: 2 }));
        cv.dispatchEvent(new PointerEvent('lostpointercapture', { bubbles: true, pointerId: 3 }));
        return { fovAfter3 };
        }"""
    )
    assert_check(
        abs(pinch3_res["fovAfter3"] - 50) <= 1,
        f"cielo_375: 3-finger release recalibrates pair without FOV jump ({pinch3_res['fovAfter3']}°)",
        failures,
    )

    # Switching planet clears stale probeToast.has-probe
    page.click('.obs-world-strip .wtab[data-wid="earth"]')
    stale_cleared = page.evaluate("() => !document.getElementById('probeToast').classList.contains('has-probe')")
    assert_check(stale_cleared, "cielo_375: switching world clears stale probeToast", failures)

    # Immersive 'Solo cielo' toggle
    page.click("#btnImmersive")
    imm = page.evaluate(
        """() => ({
        immersiveClass: document.body.classList.contains('obs-immersive'),
        dockHidden: getComputedStyle(document.querySelector('.obs-bottom-stack')).display === 'none',
        hudHidden: getComputedStyle(document.getElementById('hudStation')).display === 'none'
        })"""
    )
    assert_check(imm["immersiveClass"] and imm["dockHidden"] and imm["hudHidden"], "cielo_375: Solo cielo hides HUD & dock", failures)
    page.click("#btnImmersive")
    ctx.close()


def verify_cielo_cine_and_a11y(
    browser: Browser, base_url: str, failures: list[str], errs: list[str], bad_res: list[str]
) -> None:
    ctx, page = open_mobile_page(browser, f"{base_url}/cielo.html#mars", 375, 667, "cielo_cine_a11y", errs, bad_res)
    page.click("#btnToggleLab")
    focused_open = page.evaluate("() => document.activeElement && document.activeElement.id")
    assert_check(focused_open == "btnCloseLab", f"cielo_a11y: opening bottom sheet focuses #btnCloseLab ({focused_open})", failures)
    page.click("#btnCloseLab")
    focused_close = page.evaluate("() => document.activeElement && document.activeElement.id")
    assert_check(focused_close == "btnToggleLab", f"cielo_a11y: closing bottom sheet restores focus ({focused_close})", failures)

    page.click("#modeCine")
    page.wait_for_timeout(180)
    cine = page.evaluate(
        """() => {
        const cw = document.getElementById('cineWrap').getBoundingClientRect();
        const bs = document.querySelector('.obs-bottom-stack').getBoundingClientRect();
        return { cwBottom: cw.bottom, bsTop: bs.top, cwH: cw.height };
        }"""
    )
    assert_check(
        cine["cwH"] >= 260 and cine["cwBottom"] <= cine["bsTop"] + 1.5,
        f"cielo_cine: #cineWrap sits cleanly above dock so native video controls stay uncovered ({cine['cwBottom']:.1f} <= {cine['bsTop']:.1f})",
        failures,
    )
    ctx.close()


def verify_cielo_bottom_sheet_and_landscape(
    browser: Browser, base_url: str, failures: list[str], errs: list[str], bad_res: list[str]
) -> None:
    ctx, page = open_mobile_page(browser, f"{base_url}/cielo.html#mars", 390, 844, "cielo_390_sheet", errs, bad_res)
    page.click("#btnToggleLab")
    page.wait_for_timeout(320)
    sheet = page.evaluate(
        """() => {
        const dr = document.getElementById('labDrawer').getBoundingClientRect();
        const hd = document.querySelector('header.sim-head').getBoundingClientRect();
        return { drTop: dr.top, drW: dr.width, drB: dr.bottom, visibleSkyAbovePx: dr.top - hd.bottom };
        }"""
    )
    assert_check(
        sheet["visibleSkyAbovePx"] >= 220 and abs(sheet["drW"] - 390) <= 2,
        f"cielo_390_sheet: bottom sheet leaves {sheet['visibleSkyAbovePx']:.0f}px live sky visible above instruments",
        failures,
    )
    ctx.close()

    ctx_l, page_l = open_mobile_page(browser, f"{base_url}/cielo.html#saturn", 844, 390, "cielo_landscape", errs, bad_res)
    check_no_horizontal_overflow(page_l, "cielo_landscape", failures)
    land = page_l.evaluate(
        """() => {
        const topF = document.querySelector('.obs-top-float').getBoundingClientRect();
        const dock = document.querySelector('.obs-dock').getBoundingClientRect();
        return { freePct: (Math.max(0, dock.top - topF.bottom) / window.innerHeight) * 100 };
        }"""
    )
    assert_check(
        land["freePct"] >= 45.0,
        f"cielo_landscape: unobstructed sky >= 45% in 844x390 landscape ({land['freePct']:.1f}%)",
        failures,
    )
    ctx_l.close()


def verify_subpages_mobile(
    browser: Browser, base_url: str, failures: list[str], errs: list[str], bad_res: list[str]
) -> None:
    # Escala
    ctx_e, page_e = open_mobile_page(browser, f"{base_url}/escala.html", 375, 667, "escala_375", errs, bad_res)
    check_no_horizontal_overflow(page_e, "escala_375", failures)
    small_cnt = page_e.evaluate(
        """() => {
        let n = 0;
        for (const el of document.querySelectorAll('button, input[type="range"]')) {
          const r = el.getBoundingClientRect();
          if (r.width > 0 && r.height > 0 && r.height < 34) n++;
        }
        return n;
        }"""
    )
    assert_check(small_cnt == 0, f"escala_375: all interactive controls >= 34px tall (small={small_cnt})", failures)
    ctx_e.close()

    # Mercurio (retrograde badge check)
    ctx_m, page_m = open_mobile_page(browser, f"{base_url}/mercurio.html", 375, 667, "mercurio_375", errs, bad_res)
    check_no_horizontal_overflow(page_m, "mercurio_375", failures)
    merc = page_m.evaluate(
        """() => {
        const s = document.getElementById('slTime');
        s.value = '0';
        s.dispatchEvent(new Event('input'));
        const a = document.querySelector('#horizonCv + .sub-tag').getBoundingClientRect();
        const b = document.getElementById('retroBadge').getBoundingClientRect();
        const overlap = !(a.right <= b.left + 1 || a.left >= b.right - 1 || a.bottom <= b.top + 1 || a.top >= b.bottom - 1);
        return { retroVisible: b.height > 0, overlap, gapY: b.top - a.bottom };
        }"""
    )
    assert_check(
        merc["retroVisible"] and not merc["overlap"],
        f"mercurio_375: retrograde badge visible without colliding with sub-tag (gapY={merc['gapY']:.1f}px)",
        failures,
    )
    ctx_m.close()

    # Renders
    ctx_r, page_r = open_mobile_page(browser, f"{base_url}/renders.html", 375, 667, "renders_375", errs, bad_res)
    check_no_horizontal_overflow(page_r, "renders_375", failures)
    stacked = page_r.evaluate(
        """() => {
        const boxes = document.querySelectorAll('.compare-grid .media-box');
        return boxes.length === 2 && boxes[1].getBoundingClientRect().top > boxes[0].getBoundingClientRect().bottom;
        }"""
    )
    assert_check(stacked, "renders_375: Cycles vs WebGL2 compare boxes stack cleanly in 1 column", failures)
    ctx_r.close()


def main() -> int:
    chrome_bin = resolve_chrome_executable()
    server, port = start_local_server(REPO_ROOT)
    base_url = f"http://127.0.0.1:{port}"
    failures: list[str] = []
    page_errors: list[str] = []
    bad_responses: list[str] = []

    print("=== Playwright Mobile Verification Suite (astronomical-distances) ===")
    try:
        with sync_playwright() as p:
            launch_kwargs: dict[str, Any] = {
                "args": ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
            }
            if chrome_bin:
                launch_kwargs["executable_path"] = chrome_bin
            browser = p.chromium.launch(**launch_kwargs)

            verify_index_mobile(browser, base_url, failures, page_errors, bad_responses)
            verify_cielo_portrait_and_gestures(browser, base_url, failures, page_errors, bad_responses)
            verify_cielo_cine_and_a11y(browser, base_url, failures, page_errors, bad_responses)
            verify_cielo_bottom_sheet_and_landscape(browser, base_url, failures, page_errors, bad_responses)
            verify_subpages_mobile(browser, base_url, failures, page_errors, bad_responses)

            browser.close()
    finally:
        server.shutdown()

    assert_check(len(page_errors) == 0, f"zero JS pageerror exceptions ({len(page_errors)})", failures)
    assert_check(len(bad_responses) == 0, f"zero HTTP >=400 asset/favicon responses ({len(bad_responses)})", failures)
    if bad_responses:
        for item in bad_responses[:10]:
            print(f"    HTTP error: {item}")

    if failures:
        print(f"\nFAILED: {len(failures)} mobile check(s) failed.")
        return 1
    print("\nALL PLAYWRIGHT MOBILE CHECKS PASSED.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
