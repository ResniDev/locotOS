"""Run against an existing npm run build with Python Playwright and Chrome/Chromium.

Usage: python evals/table-camera-browser.py [--browser-path /path/to/chromium]
"""

import argparse
from contextlib import contextmanager
import os
from pathlib import Path
import re
import subprocess
from tempfile import TemporaryDirectory
import time

from playwright.sync_api import Error as PlaywrightError, expect, sync_playwright


REPO = Path(__file__).resolve().parents[1]


def write_video(path):
    width, height = 160, 120
    empty = bytes([146]) * (width * height)
    # Start with just the first seat zone underexposed, then reveal the empty room.
    obscured = bytearray(empty)
    for y in range(8, 56):
        obscured[y * width + 6 : y * width + 74] = bytes([16]) * 68
    occupied = bytearray(empty)
    for y in range(20, 44):
        occupied[y * width + 18 : y * width + 63] = bytes([58]) * 45
    chroma = bytes([128]) * (width * height // 2)
    with path.open("wb") as video:
        video.write(b"YUV4MPEG2 W160 H120 F5:1 Ip A1:1 C420jpeg\n")
        for luminance, frame_count in ((obscured, 40), (empty, 60), (occupied, 620)):
            frame = b"FRAME\n" + luminance + chroma
            for _ in range(frame_count):
                video.write(frame)


@contextmanager
def restaurant(directory):
    # Only pass environment variables needed by the local runtime.
    runtime_keys = {"PATH", "SYSTEMROOT", "WINDIR", "TEMP", "TMP", "TMPDIR", "HOME", "USERPROFILE"}
    environment = {key: value for key, value in os.environ.items() if key.upper() in runtime_keys}
    environment.update(PORT="0", LOCOTOS_DB=str(directory / "restaurant.sqlite"), AI_PROVIDERS="none")
    log_path = directory / "restaurant.log"
    with log_path.open("w+b") as log:
        process = subprocess.Popen(
            ["node", "--import", "tsx", "server/main.ts"],
            cwd=REPO,
            env=environment,
            stdout=log,
            stderr=subprocess.STDOUT,
        )
        try:
            deadline = time.monotonic() + 20
            while time.monotonic() < deadline and process.poll() is None:
                output = log_path.read_text(encoding="utf-8", errors="replace")
                ready = re.search(r"locotOS (http://localhost:\d+)", output)
                if ready:
                    yield ready.group(1)
                    return
                time.sleep(0.1)
            output = log_path.read_text(encoding="utf-8", errors="replace")
            raise RuntimeError(f"The disposable restaurant failed to start.\n{output}")
        finally:
            if process.poll() is None:
                process.terminate()
            try:
                process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()


def launch_browser(playwright, browser_path, video):
    args = [
        "--use-fake-ui-for-media-stream",
        "--use-fake-device-for-media-stream",
        "--disable-background-timer-throttling",
        "--disable-renderer-backgrounding",
        "--disable-background-networking",
        f"--use-file-for-fake-video-capture={video}",
    ]
    chromium = playwright.chromium
    if browser_path:
        return chromium.launch(executable_path=browser_path, args=args)
    try:
        return chromium.launch(channel="chrome", args=args)
    except PlaywrightError:
        return chromium.launch(args=args)


def check_camera(browser, base):
    errors = []
    external_requests = []

    def keep_local(route):
        if route.request.url.startswith(base + "/"):
            route.continue_()
        else:
            external_requests.append(route.request.url)
            route.abort()

    def sign_in(role, pin):
        context = browser.new_context(permissions=["camera"], service_workers="block")
        context.route("**/*", keep_local)
        context.add_init_script("localStorage.setItem('locotos-language', 'en')")
        page = context.new_page()
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.goto(f"{base}/{role}", wait_until="domcontentloaded")
        page.locator("input[type=password]").fill(pin)
        page.locator("button[type=submit], .signin button").first.click()
        return page

    manager = sign_in("manager", "1004")
    manager.get_by_role("link", name="Table monitor").click()
    manager.get_by_role("button", name="Start synthetic demo").click()
    table = manager.locator(".table-monitor-list li").filter(has_text="mesa-1")
    expect(table).to_contain_text("Empty", timeout=12_000)
    occupied = manager.get_by_role("checkbox", name="mesa-1")
    occupied.check()
    expect(table).to_contain_text("Occupied", timeout=10_000)
    expect(table).to_contain_text("Service reminder", timeout=14_000)
    table.get_by_role("button").click()
    expect(table).to_contain_text("Service acknowledged")
    occupied.uncheck()
    expect(table).to_contain_text("Empty", timeout=10_000)
    manager.get_by_role("button", name="Stop monitor").click()
    print("PASS synthetic demo, service acknowledgement, and departure", flush=True)

    cashier = sign_in("cashier", "1001")
    manager.get_by_role("button", name="Start camera").click()
    manager.wait_for_function("document.querySelector('video')?.currentTime > 0.2")
    capture = manager.get_by_role("button", name="Capture empty reference")
    capture.click()
    warning = manager.get_by_role("alert").filter(has_text="mesa-1")
    expect(warning).to_be_visible(timeout=3000)
    expect(warning).not_to_contain_text("mesa-2")
    expect(capture).to_be_enabled()
    manager.wait_for_function("""() => {
      const video = document.querySelector("video");
      const ctx = document.createElement("canvas").getContext("2d");
      ctx.drawImage(video, 0, 0, 160, 120);
      return ctx.getImageData(30, 32, 1, 1).data[0] > 100;
    }""", timeout=15000)
    capture.click()
    expect(warning).to_have_count(0)
    print("PASS underexposed seat identified and recalibrated without restarting the camera", flush=True)
    expect(table).to_contain_text("Empty", timeout=10_000)
    expect(table).to_contain_text("Occupied", timeout=22_000)
    second_table = manager.locator(".table-monitor-list li").filter(has_text="mesa-2")
    expect(second_table).to_contain_text("Empty")
    print("PASS camera calibration and recognition of occupied and empty tables", flush=True)

    alert = cashier.get_by_role("button", name="Mark as attended")
    expect(alert).to_be_visible(timeout=105_000)
    alert.click()
    expect(alert).to_have_count(0, timeout=6_500)
    expect(table).to_contain_text("Service acknowledged", timeout=5_000)
    track = manager.evaluate_handle("document.querySelector('video').srcObject.getVideoTracks()[0]")
    manager.get_by_role("button", name="Stop monitor").click()
    if track.evaluate("track => track.readyState") != "ended":
        raise AssertionError("Stopping the monitor left the video track active.")
    expect(table).to_contain_text("Unknown", timeout=14_000)
    print("PASS 90-second cashier reminder, manager acknowledgement, and camera shutdown", flush=True)

    if external_requests or errors:
        raise AssertionError(f"External requests: {external_requests}\nBrowser exceptions: {errors}")
    print("PASS all page requests stayed local and no browser exceptions occurred", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--browser-path", help="Path to an installed Chrome or Chromium executable")
    args = parser.parse_args()
    if not (REPO / "dist" / "index.html").is_file():
        parser.error("Run npm run build in the repository first.")

    with TemporaryDirectory(prefix="locotos-camera-") as temp:
        directory = Path(temp)
        video = directory / "camera.y4m"
        write_video(video)
        with restaurant(directory) as base, sync_playwright() as playwright:
            browser = launch_browser(playwright, args.browser_path, video)
            try:
                check_camera(browser, base)
            finally:
                browser.close()


if __name__ == "__main__":
    main()
