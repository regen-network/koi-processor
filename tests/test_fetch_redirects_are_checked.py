"""aiohttp follows a redirect only after checking where it goes (offline).

Before this fix the aiohttp tier followed up to 5 redirects on its own, so a public
page that redirected to an internal address was fetched without a check. Here a
loopback fixture stands in for the public page (``stable.test``, allowed for these
tests only) and redirects to ``metadata.google.internal``, which the fake resolver
also points at the fixture. URLValidator refuses that name, so the hop must stop.

NEGATIVE CONTROL: on the commit before the fix the refused hop is followed and the
fixture serves /secret, so test_a_redirect_to_a_refused_host_is_not_followed fails.
"""
from __future__ import annotations

import asyncio
import http.server
import socket
import threading

import pytest

from api import public_net, web_fetcher

INTERNAL = "internal-page-7a3f"
PAGE = "redirect-target-page-2b9c"
_real_getaddrinfo = socket.getaddrinfo


class _Fixture(http.server.BaseHTTPRequestHandler):
    hits: list = []
    port = 0

    def do_GET(self):  # noqa: N802
        type(self).hits.append(self.path)
        if self.path == "/to-internal":
            self._redirect(f"http://metadata.google.internal:{self.port}/secret")
        elif self.path == "/to-page":
            self._redirect("/page")
        elif self.path == "/loop":
            self._redirect("/loop")
        else:
            text = INTERNAL if self.path == "/secret" else PAGE
            body = f"<html><body><p>{text}</p></body></html>".encode()
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

    def _redirect(self, location):
        self.send_response(302)
        self.send_header("Location", location)
        self.send_header("Content-Length", "0")
        self.end_headers()

    def log_message(self, *args):
        pass


@pytest.fixture
def site(monkeypatch):
    _Fixture.hits = []
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), _Fixture)
    _Fixture.port = server.server_address[1]
    threading.Thread(target=server.serve_forever, daemon=True).start()

    def fake(host, port, *args, **kwargs):
        if host in ("stable.test", "metadata.google.internal"):
            return [(socket.AF_INET, socket.SOCK_STREAM, socket.IPPROTO_TCP, "", ("127.0.0.1", port or 0))]
        return _real_getaddrinfo(host, port, *args, **kwargs)
    monkeypatch.setattr(socket, "getaddrinfo", fake)

    # Treat 127.0.0.1 as public so the first hop can reach the fixture.
    real = public_net.is_public_address

    def lenient(addr):
        return addr == "127.0.0.1" or real(addr)
    monkeypatch.setattr(public_net, "is_public_address", lenient)
    monkeypatch.setattr(web_fetcher, "is_public_address", lenient)
    try:
        yield _Fixture.port
    finally:
        server.shutdown()
        server.server_close()


def test_a_redirect_to_a_refused_host_is_not_followed(site):
    html, status = asyncio.run(web_fetcher._fetch_html_aiohttp(f"http://stable.test:{site}/to-internal"))
    assert html is None and status == 302
    assert _Fixture.hits == ["/to-internal"]


def test_a_redirect_to_a_checked_host_is_followed(site):
    # Positive control: the same path follows a redirect that passes the check.
    html, status = asyncio.run(web_fetcher._fetch_html_aiohttp(f"http://stable.test:{site}/to-page"))
    assert status == 200 and PAGE in html
    assert _Fixture.hits == ["/to-page", "/page"]


def test_redirects_stop_after_the_limit(site):
    html, status = asyncio.run(web_fetcher._fetch_html_aiohttp(f"http://stable.test:{site}/loop"))
    assert html is None
    assert len(_Fixture.hits) == web_fetcher.MAX_REDIRECT_HOPS + 1
