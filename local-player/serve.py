"""Loopback assets and WebSocket/Bluetooth bridge; media stays in browser."""
import argparse
import asyncio
import contextlib
import mimetypes
import logging
from logging.handlers import RotatingFileHandler
from pathlib import Path
import secrets
import socket
import sys
import webbrowser

sys.dont_write_bytecode = True
from paths import RUNTIME_DIR, LOG_DIR

root = Path(__file__).resolve().parent
sys.path.insert(0, str(RUNTIME_DIR))
try:
    from aiohttp import web
    from bridge import Bridge, SESSION_KEY
except ImportError as error:
    raise SystemExit('Run Start Player.bat to install the local dependencies first.') from error


def create_app():
    @web.middleware
    async def loopback_only(request, handler):
        port = request.transport.get_extra_info('sockname')[1]
        if request.host != f'127.0.0.1:{port}':
            raise web.HTTPForbidden()
        return await handler(request)

    app = web.Application(middlewares=[loopback_only], client_max_size=8192)
    app[SESSION_KEY] = secrets.token_hex(16)
    bridge = Bridge()

    async def headers(request, response):
        port = request.transport.get_extra_info('sockname')[1]
        response.headers.update({'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
            'Referrer-Policy': 'no-referrer', 'X-OSSM-Local-Player': '1',
            'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; media-src 'self' blob:; "
                f"connect-src 'self' ws://127.0.0.1:{port}; object-src 'none'; base-uri 'none'; frame-ancestors 'none'"})

    async def session(request):
        return web.json_response({'id': app[SESSION_KEY]})

    async def asset(request):
        name = request.match_info['name'] or 'index.html'
        path = (root / name).resolve()
        bundled = path.is_relative_to(root / 'vendor') and path.suffix in ('.mjs', '.js')
        firmware = path.parent == root / 'firmware' and (path.name == 'manifest.json'
            or (path.name.startswith('gold-ble-800-16mb-') and path.suffix == '.bin'))
        ordinary = path.parent == root and path.suffix in ('.html', '.mjs', '.css', '.svg', '.ico')
        if not (bundled or firmware or ordinary) or not path.is_file():
            raise web.HTTPNotFound()
        content_type = 'text/javascript' if path.suffix in ('.mjs', '.js') else mimetypes.guess_type(str(path))[0]
        return web.Response(body=path.read_bytes(), content_type=content_type or 'application/octet-stream')

    app.on_response_prepare.append(headers)
    app.on_shutdown.append(bridge.shutdown)
    app.router.add_get('/__session', session)
    app.router.add_get('/__bridge', bridge.handle)
    app.router.add_get('/{name:.*}', asset)
    return app


async def run(args):
    listener = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    if hasattr(socket, 'SO_EXCLUSIVEADDRUSE'):
        listener.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
    try:
        listener.bind(('127.0.0.1', args.port))
        listener.listen(128)
        listener.setblocking(False)
    except OSError as error:
        listener.close()
        raise SystemExit(f'Could not start local player: {error}. Close the other server window before starting another copy.')
    runner = web.AppRunner(create_app(), access_log=None, shutdown_timeout=6)
    log_directory = LOG_DIR
    log_directory.mkdir(exist_ok=True)
    handler = RotatingFileHandler(log_directory / 'bridge.jsonl', maxBytes=1000000, backupCount=1, encoding='utf-8')
    logger = logging.getLogger('ossm.bridge')
    logger.setLevel(logging.INFO)
    logger.addHandler(handler)
    try:
        await runner.setup()
        await web.SockSite(runner, listener).start()
        url = f'http://127.0.0.1:{listener.getsockname()[1]}/'
        print(f'OSSM Flow: {url}\nClose this window or press Ctrl+C to stop the server and player.', flush=True)
        if not args.no_open:
            asyncio.get_running_loop().call_later(0.4, webbrowser.open, url)
        await asyncio.Event().wait()
    finally:
        await runner.cleanup()
        listener.close()
        logger.removeHandler(handler)
        handler.close()


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--port', type=int, default=8765)
    parser.add_argument('--no-open', action='store_true')
    with contextlib.suppress(KeyboardInterrupt):
        asyncio.run(run(parser.parse_args()))
