#!/usr/bin/env python3
"""Local server for the app that tells the browser never to cache, so a code change shows up
on the next reload (plain `python3 -m http.server` lets Chrome keep old JavaScript modules).
Run from app/:  python3 serve.py   ->  http://localhost:8765
"""
import http.server, os, socket, sys

PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8765
os.chdir(os.path.dirname(os.path.abspath(__file__)))


class NoCache(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')
        super().end_headers()


class DualStack(http.server.ThreadingHTTPServer):
    # listen on IPv6 and IPv4, so http://localhost works whichever one the browser picks
    address_family = socket.AF_INET6

    def server_bind(self):
        self.socket.setsockopt(socket.IPPROTO_IPV6, socket.IPV6_V6ONLY, 0)
        super().server_bind()


print(f'SwiftRoute on http://localhost:{PORT}', flush=True)
DualStack(('::', PORT), NoCache).serve_forever()
