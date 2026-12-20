"""Integration test for Low's real TCP, relay and localhost APIs. No Internet required."""
from contextlib import contextmanager
from http.client import HTTPConnection
from pathlib import Path
from queue import Queue, Empty
from threading import Thread
import os
import re
import socket
import subprocess
import sys
import time

ROOT = Path(__file__).resolve().parents[1]
BINARY = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else (
    ROOT / 'target' / 'debug' / ('low.exe' if os.name == 'nt' else 'low')
)


@contextmanager
def process(*args):
    p = subprocess.Popen([str(BINARY), *args], env=dict(os.environ, LOW_UI='0'),
                         stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                         encoding='utf-8', errors='replace')
    lines = Queue()

    def read_output():
        for line in p.stdout:
            lines.put(line.strip())
        lines.put(None)

    def match(pattern):
        deadline = time.monotonic() + 8
        while time.monotonic() < deadline:
            try:
                line = lines.get(timeout=max(0.01, deadline - time.monotonic()))
            except Empty:
                break
            if line is None:
                raise RuntimeError('Low stopped before startup completed')
            if line.startswith('Low / ') and not line.startswith('Low / Internet.'):
                raise RuntimeError(line)
            found = re.search(pattern, line)
            if found:
                return found.groups()
        raise TimeoutError('No matching startup output')

    reader = Thread(target=read_output, daemon=True)
    reader.start()
    try:
        yield match
    finally:
        if p.poll() is None:
            p.terminate()
        try:
            p.wait(timeout=5)
        except subprocess.TimeoutExpired:
            p.kill()
            p.wait()
        reader.join(timeout=2)
        p.stdout.close()


def ui(match):
    return int(match(r'Open http://127\.0\.0\.1:(\d+) ')[0])


def request(port, path, data=None, link='0'):
    connection = HTTPConnection('127.0.0.1', port, timeout=15)
    try:
        connection.request('GET' if data is None else 'POST', path, data,
                           {'X-Low': '1', 'X-Link': link})
        r = connection.getresponse()
        return r.status, r.read(), r.getheader('X-Kind'), r.getheader('X-Link')
    finally:
        connection.close()


def wait(port, connected=True, cursor=None):
    deadline = time.monotonic() + 12
    while time.monotonic() < deadline:
        path = '/mode' if cursor is None else '/next/' + str(cursor)
        result = request(port, path)
        if result[0] == 200 and bool(int(result[3]) % 2) == connected:
            return result
        time.sleep(0.04)
    raise TimeoutError('Pair did not reach expected state')


def exchange(a, b):
    la = wait(a)[3]
    lb = wait(b)[3]
    for i, (src, dst, link, kind, size) in enumerate([
        (a, b, la, 'packet', 64),
        (b, a, lb, 'packet', 32 * 1024 * 1024 + 29),
        (a, b, la, 'signal', 4096)
    ]):
        data = os.urandom(size)
        assert request(src, '/send/' + kind, data, link)[0] == 204
        assert wait(dst, cursor=i)[1:3] == (data, kind)
        if kind == 'packet':
            assert wait(src, cursor=i)[1:3] == (data, 'mine-packet')
    assert request(b, '/next/2')[1:3] == (b'', 'spent')
    assert request(a, '/send/signal', os.urandom(64), '0')[0] == 503
    return la


def main():
    with process() as app:
        local = ui(app)
        assert request(local, '/mode')[1] == b'internet'
        assert request(local, '/next/0')[0] == 404
        for path in ['/', '/app.js', '/transport.js', '/storage.js', '/requests.js', '/home.js', '/relay-media.js', '/calls.js', '/low.css']:
            assert request(local, path)[0] == 200
        print('Internet UI and API isolation passed')

    with process('lan', '127.0.0.1:0') as host:
        host(r'^[a-f0-9]{64}$')
        address, code = host(r'Friend runs low (\S+) ([a-f0-9]{16})$')
        a = ui(host)
        with process(address, code) as guest:
            b = ui(guest)
            assert request(b, '/mode')[1] == b'lan-guest'
            exchange(a, b)
        wait(a, connected=False)
        print('LAN pair passed')

    with process('relay', '127.0.0.1:0') as server:
        address, = server(r'listening on (\S+)')
        room, = server(r'^Room ([a-f0-9]{32})$')
        with socket.create_connection(('127.0.0.1', int(address.split(':')[1])), timeout=3) as sock:
            sock.sendall(b'LOW1H' + b'x' * 32)
            assert sock.makefile('rb').read(2) == b'NO'
        with process('join', address, room) as guest:
            b = ui(guest)
            wait(b, connected=False)
            with process('host', address, room) as host:
                host(r'^[a-f0-9]{64}$')
                a = ui(host)
                assert request(a, '/mode')[1] == b'relay-host'
                assert request(b, '/mode')[1] == b'relay-guest'
                exchange(a, b)
                previous = wait(b)[3]
                with socket.create_connection(('127.0.0.1', int(address.split(':')[1])), timeout=3) as sock:
                    sock.sendall(b'LOW1G' + room.encode())
                    assert sock.makefile('rb').read(2) == b'IN'
            wait(b, connected=False)
            # A dropped host must release the room. Any stale post from the
            # old TCP connection must fail even after the guest reconnects.
            with process('host', address, room) as host:
                a = ui(host)
                new = wait(b)[3]
                assert new != previous
                data = os.urandom(256)
                assert request(b, '/send/packet', data, previous)[0] == 503
                assert request(b, '/send/packet', data, new)[0] == 204
                assert wait(a, cursor=0)[1] == data
        print('Outbound relay, wrong and busy rooms, reconnect and stale requests passed')


if __name__ == '__main__':
    main()
