"""Open the rendered sheet in headless Chrome and screenshot each page."""

from __future__ import annotations

import base64
import json
import os
import signal
import socket
import struct
import subprocess
import tempfile
import time
import urllib.parse
import urllib.request
from pathlib import Path

CHROME_CANDIDATES = (
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    "/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary",
)

READY_JS = r"""
(async () => {
  const deadline = Date.now() + 12000;
  while (Date.now() < deadline) {
    const pages = document.querySelectorAll(".sheet-page");
    const images = [...document.querySelectorAll(".sheet-page img")];
    const pendingBrand = [...document.querySelectorAll(".nav-brand")].some((node) => {
      return node.style.backgroundImage && !node.style.getPropertyValue("--brand-logo");
    });
    if (pages.length && images.every((img) => img.complete) && !pendingBrand && document.fonts.status === "loaded") break;
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  await document.fonts.ready;
  const urls = new Set();
  document.querySelectorAll(".sheet-page img").forEach((img) => { if (img.src) urls.add(img.src); });
  document.querySelectorAll(".nav-brand").forEach((node) => {
    const match = (node.style.backgroundImage || "").match(/url\(["']?([^"')]+)/);
    if (match) urls.add(new URL(match[1], location.href).href);
  });
  await Promise.all([...urls].map((src) => new Promise((resolve) => {
    const image = new Image();
    image.onload = image.onerror = () => resolve();
    image.src = src;
  })));
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  return document.querySelectorAll(".sheet-page").length;
})()
"""

SHEET_JS = r"""
(async () => {
  const node = document.querySelectorAll(".sheet-page")[__INDEX__];
  if (!node) return null;
  node.scrollIntoView({ block: "start", inline: "start" });
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  const rect = node.getBoundingClientRect();
  const links = [...node.querySelectorAll("a[href]")].flatMap((anchor) => {
    const href = anchor.href || "";
    if (!/^(https?:|mailto:[^#]|tel:[^#])/i.test(href)) return [];
    if (/^(mailto:|tel:)$/i.test(href)) return [];
    const box = anchor.getBoundingClientRect();
    if (box.width < 1 || box.height < 1) return [];
    return [{
      href,
      x: box.left - rect.left,
      y: box.top - rect.top,
      w: box.width,
      h: box.height,
    }];
  });
  return {
    x: rect.left,
    y: rect.top,
    cssWidth: rect.width,
    cssHeight: rect.height,
    width: parseFloat(node.style.width) || node.offsetWidth,
    height: parseFloat(node.style.height) || node.offsetHeight,
    links,
  };
})()
"""


def capture_sheets(page_url: str) -> list[dict]:
    chrome = _chrome_path()
    if chrome is None:
        raise RuntimeError("Не найден Google Chrome, чтобы собрать PDF из листов.")
    with tempfile.TemporaryDirectory(prefix="sheet-export-") as profile:
        port = _free_port()
        proc = subprocess.Popen(
            [
                chrome,
                "--headless=new",
                "--disable-gpu",
                "--hide-scrollbars",
                "--no-first-run",
                "--no-default-browser-check",
                "--disable-extensions",
                "--allow-insecure-localhost",
                "--remote-allow-origins=*",
                f"--remote-debugging-port={port}",
                f"--user-data-dir={profile}",
                "--window-size=1400,2200",
                "about:blank",
            ],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            start_new_session=True,
        )
        try:
            _wait_browser(port, proc)
            page = _open_page(port)
            cdp = Cdp(page["webSocketDebuggerUrl"])
            try:
                cdp.call("Page.enable")
                cdp.call("Emulation.setDeviceMetricsOverride", {
                    "width": 1400,
                    "height": 2200,
                    "deviceScaleFactor": 1,
                    "mobile": False,
                })
                cdp.call("Page.navigate", {"url": page_url})
                count = _value(cdp.call("Runtime.evaluate", {
                    "expression": READY_JS,
                    "awaitPromise": True,
                    "returnByValue": True,
                }, timeout=20))
                if not count:
                    raise RuntimeError("Лист не собрался.")
                shots = []
                for index in range(int(count)):
                    box = _value(cdp.call("Runtime.evaluate", {
                        "expression": SHEET_JS.replace("__INDEX__", str(index)),
                        "awaitPromise": True,
                        "returnByValue": True,
                    }, timeout=15))
                    if not box or float(box["cssWidth"]) < 2 or float(box["cssHeight"]) < 2:
                        raise RuntimeError("Лист не собрался.")
                    image = cdp.call("Page.captureScreenshot", {
                        "format": "png",
                        "captureBeyondViewport": False,
                        "clip": {
                            "x": max(0, float(box["x"])),
                            "y": max(0, float(box["y"])),
                            "width": float(box["cssWidth"]),
                            "height": float(box["cssHeight"]),
                            "scale": 4,
                        },
                    }, timeout=60)
                    shots.append({
                        "png": base64.b64decode(image["data"]),
                        "width": float(box["width"]),
                        "height": float(box["height"]),
                        "cssWidth": float(box["cssWidth"]),
                        "cssHeight": float(box["cssHeight"]),
                        "links": box.get("links") or [],
                    })
                return shots
            finally:
                cdp.close()
        finally:
            _stop(proc)


def _chrome_path() -> str | None:
    env = os.environ.get("CHROME_PATH")
    if env and Path(env).is_file():
        return env
    for path in CHROME_CANDIDATES:
        if Path(path).is_file():
            return path
    return None


def _free_port() -> int:
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return probe.getsockname()[1]


def _wait_browser(port: int, proc: subprocess.Popen) -> None:
    deadline = time.time() + 15
    while time.time() < deadline:
        if proc.poll() is not None:
            raise RuntimeError("Chrome закрылся до сборки PDF.")
        try:
            with urllib.request.urlopen(f"http://127.0.0.1:{port}/json/version", timeout=1) as resp:
                json.load(resp)
                return
        except (OSError, json.JSONDecodeError, TimeoutError):
            time.sleep(0.1)
    raise RuntimeError("Chrome не открылся.")


def _open_page(port: int) -> dict:
    target = urllib.parse.quote("about:blank", safe="")
    for method in ("PUT", "GET"):
        try:
            request = urllib.request.Request(
                f"http://127.0.0.1:{port}/json/new?{target}",
                method=method,
            )
            with urllib.request.urlopen(request, timeout=5) as resp:
                page = json.load(resp)
            if page.get("webSocketDebuggerUrl"):
                return page
        except (OSError, json.JSONDecodeError, TimeoutError):
            continue
    raise RuntimeError("Chrome не открыл лист.")


def _value(result: dict):
    payload = result.get("result") or {}
    if payload.get("subtype") == "error":
        raise RuntimeError("Лист не собрался.")
    return payload.get("value")


def _stop(proc: subprocess.Popen) -> None:
    if proc.poll() is not None:
        return
    try:
        os.killpg(proc.pid, signal.SIGTERM)
    except OSError:
        proc.terminate()
    try:
        proc.wait(timeout=5)
    except subprocess.TimeoutExpired:
        try:
            os.killpg(proc.pid, signal.SIGKILL)
        except OSError:
            proc.kill()


class Cdp:
    def __init__(self, ws_url: str):
        parsed = urllib.parse.urlparse(ws_url)
        self.sock, self.buf = _handshake(parsed.hostname or "127.0.0.1", parsed.port or 80, parsed.path)
        self.sock.settimeout(30)
        self.msg_id = 0

    def call(self, method: str, params: dict | None = None, timeout: float = 30) -> dict:
        self.msg_id += 1
        ident = self.msg_id
        payload = {"id": ident, "method": method}
        if params:
            payload["params"] = params
        _send(self.sock, json.dumps(payload))
        deadline = time.time() + timeout
        while time.time() < deadline:
            self.sock.settimeout(max(0.2, deadline - time.time()))
            message, self.buf = _recv(self.sock, self.buf)
            data = json.loads(message)
            if data.get("id") != ident:
                continue
            if data.get("error"):
                raise RuntimeError(data["error"].get("message") or "Ошибка Chrome.")
            details = data.get("exceptionDetails") or {}
            if details:
                raise RuntimeError(details.get("text") or "Скрипт листа не выполнился.")
            return data.get("result") or {}
        raise TimeoutError("Chrome не успел собрать лист.")

    def close(self) -> None:
        try:
            self.sock.close()
        except OSError:
            pass


def _handshake(host: str, port: int, path: str):
    sock = socket.create_connection((host, port), timeout=10)
    key = base64.b64encode(os.urandom(16)).decode()
    request = (
        f"GET {path} HTTP/1.1\r\n"
        f"Host: {host}:{port}\r\n"
        "Upgrade: websocket\r\n"
        "Connection: Upgrade\r\n"
        f"Sec-WebSocket-Key: {key}\r\n"
        "Sec-WebSocket-Version: 13\r\n"
        "\r\n"
    )
    sock.sendall(request.encode())
    buf = b""
    while b"\r\n\r\n" not in buf:
        chunk = sock.recv(4096)
        if not chunk:
            raise RuntimeError("Chrome закрыл отладчик.")
        buf += chunk
    header, rest = buf.split(b"\r\n\r\n", 1)
    status = header.split(b"\r\n", 1)[0]
    if b" 101 " not in status:
        raise RuntimeError("Не удалось подключиться к Chrome.")
    return sock, rest


def _send(sock: socket.socket, text: str) -> None:
    data = text.encode()
    size = len(data)
    mask = os.urandom(4)
    if size < 126:
        header = bytes([0x81, 0x80 | size])
    elif size < 65536:
        header = bytes([0x81, 0xFE]) + struct.pack("!H", size)
    else:
        header = bytes([0x81, 0xFF]) + struct.pack("!Q", size)
    masked = bytes(byte ^ mask[index % 4] for index, byte in enumerate(data))
    sock.sendall(header + mask + masked)


def _recv(sock: socket.socket, buf: bytes):
    def take(count: int) -> bytes:
        nonlocal buf
        while len(buf) < count:
            chunk = sock.recv(1 << 20)
            if not chunk:
                raise RuntimeError("Chrome оборвал соединение.")
            buf += chunk
        piece, buf = buf[:count], buf[count:]
        return piece

    message = b""
    while True:
        head = take(2)
        opcode = head[0] & 0x0F
        length = head[1] & 0x7F
        if length == 126:
            length = struct.unpack("!H", take(2))[0]
        elif length == 127:
            length = struct.unpack("!Q", take(8))[0]
        if head[1] & 0x80:
            mask = take(4)
            payload = bytes(byte ^ mask[index % 4] for index, byte in enumerate(take(length)))
        else:
            payload = take(length)
        if opcode == 0x8:
            raise RuntimeError("Chrome закрыл отладчик.")
        if opcode == 0x9:
            _send_pong(sock, payload)
            continue
        if opcode in (0x1, 0x0):
            message += payload
        if head[0] & 0x80:
            return message.decode(), buf


def _send_pong(sock: socket.socket, payload: bytes) -> None:
    size = len(payload)
    mask = os.urandom(4)
    header = bytes([0x8A, 0x80 | size]) if size < 126 else bytes([0x8A, 0xFE]) + struct.pack("!H", size)
    masked = bytes(byte ^ mask[index % 4] for index, byte in enumerate(payload))
    sock.sendall(header + mask + masked)
