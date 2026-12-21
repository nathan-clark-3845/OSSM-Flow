"""Loopback WebSocket to BLE bridge; the ESP32 uses Bluetooth only."""
import asyncio
import codecs
import contextlib
import json
import logging
import time

from aiohttp import web, WSMsgType
from bleak import BleakClient, BleakScanner
from windows_radio import WindowsConnectionTuning

SERVICE = 'e5560000-6a2d-436f-a43d-82eab88dcefd'
CONTROL = 'e5560001-6a2d-436f-a43d-82eab88dcefd'
SESSION_KEY = web.AppKey('session_id', str)
logger = logging.getLogger('ossm.bridge')


def log_event(event, **fields):
    logger.info(json.dumps({'time': time.time(), 'event': event, **fields}, ensure_ascii=True))


class ReplyFramer:
    def __init__(self, receive):
        self.receive = receive
        self.text = ''
        self.decoder = codecs.getincrementaldecoder('utf-8')()

    def feed(self, data):
        self.text += self.decoder.decode(data)
        if len(self.text) > 4096:
            raise ValueError('OSSM reply is too large.')
        decoder = json.JSONDecoder()
        while self.text.strip():
            self.text = self.text.lstrip()
            if not self.text.startswith('['):
                raise ValueError('Unexpected OSSM reply.')
            try:
                reply, end = decoder.raw_decode(self.text)
            except json.JSONDecodeError:
                return
            self.text = self.text[end:]
            self.receive(reply)


class BridgeSession:
    def __init__(self, ws, scanner=BleakScanner, client_factory=BleakClient, tuner_factory=WindowsConnectionTuning):
        self.ws, self.scanner, self.client_factory = ws, scanner, client_factory
        self.client = None
        self.tuning = tuner_factory()
        self.closed = False
        self.payload = 20
        self.last_seen = time.monotonic()
        self.commands = asyncio.Queue(maxsize=4)
        self.outbox = asyncio.Queue(maxsize=32)
        self.tasks = []
        self.cleanup_task = None
        self.write_count = 0
        self.write_total_ms = 0
        self.write_max_ms = 0
        self.framer = ReplyFramer(self.receive)
        self.version = asyncio.get_running_loop().create_future()
        self.version.add_done_callback(lambda future: None if future.cancelled() else future.exception())

    def receive(self, replies):
        if self.closed:
            return
        for reply in replies:
            if isinstance(reply, dict) and reply.get('action') == 'version':
                payload = reply.get('bluetoothWriteBytes', 20)
                if type(payload) is int and 20 <= payload <= 512:
                    self.payload = payload
                if not self.version.done():
                    self.version.set_result(reply)
        self.outbox.put_nowait({'type': 'reply', 'replies': replies})

    def notification(self, _, data):
        try:
            self.framer.feed(data)
        except (ValueError, asyncio.QueueFull) as error:
            self.fault(str(error))

    def fault(self, message):
        if not self.closed:
            log_event('fault', message=message)
            self.closed = True
            self.tasks.append(asyncio.create_task(self.end_with_error(message)))

    async def end_with_error(self, message):
        with contextlib.suppress(Exception):
            await self.ws.send_json({'type': 'error', 'message': message})
        await self.ws.close()

    async def write(self, commands):
        encoded = json.dumps(commands, separators=(',', ':'), allow_nan=False).encode()
        if not isinstance(commands, list) or not 1 <= len(commands) <= 32 or len(encoded) > 2048:
            raise ValueError('Invalid OSSM command batch.')
        if any(not isinstance(c, dict) or not isinstance(c.get('action'), str) for c in commands):
            raise ValueError('Invalid OSSM command.')
        payload = self.payload
        began = time.perf_counter()
        for offset in range(0, len(encoded), payload):
            if not self.client or not self.client.is_connected:
                raise ConnectionError('Bluetooth disconnected. Reconnect and home again.')
            await asyncio.wait_for(self.client.write_gatt_char(CONTROL, encoded[offset:offset+payload], response=True), 2.5)
        milliseconds = (time.perf_counter() - began) * 1000
        self.write_count += 1
        self.write_total_ms += milliseconds
        self.write_max_ms = max(self.write_max_ms, milliseconds)
        if milliseconds > 80 and (self.write_count <= 5 or self.write_count % 50 == 0):
            log_event('slow_write', milliseconds=round(milliseconds, 2), pending=self.commands.qsize())

    async def sender(self):
        try:
            while True:
                await self.ws.send_json(await self.outbox.get())
        except Exception as error:
            self.fault(str(error))

    async def worker(self):
        try:
            while not self.closed:
                item = await self.commands.get()
                await self.write(item['commands'])
                await self.ws.send_json({'type': 'ack', 'id': item['id'], 'ok': True})
        except Exception as error:
            self.fault(f'Bluetooth write failed: {error}')

    async def watchdog(self):
        while not self.closed:
            await asyncio.sleep(1)
            if time.monotonic() - self.last_seen > 6:
                self.fault('Player stopped responding. Reconnect and home again.')

    async def run(self):
        try:
            await self.ws.send_json({'type': 'status', 'message': 'Looking for OSSM over Bluetooth…'})
            devices = await self.scanner.discover(timeout=8, service_uuids=[SERVICE])
            if len(devices) != 1:
                raise ValueError('No OSSM found. Check USB power and Bluetooth, and disconnect other players.' if not devices
                                 else 'Multiple OSSM controllers found. Power only the controller being tested.')
            if self.closed or self.ws.closed:
                return
            self.client = self.client_factory(devices[0], timeout=20,
                disconnected_callback=lambda _: self.fault('Bluetooth disconnected. Reconnect and home again.'))
            await asyncio.wait_for(self.client.connect(), 22)
            if self.closed or self.ws.closed:
                return
            tuning = await self.tuning.acquire(devices[0].address)
            log_event('connection_tuning', **tuning)
            await asyncio.wait_for(self.client.start_notify(CONTROL, self.notification), 5)
            await self.write([{'action': 'disable'}, {'action': 'version'}])
            version = await asyncio.wait_for(self.version, 7)
            if version.get('api') != '2.0' or version.get('bluetoothFraming') != 1:
                raise ValueError('Install the updated Bluetooth firmware before using wireless control.')
            self.last_seen = time.monotonic()
            log_event('connected', firmware=version.get('firmware'), payload=self.payload)
            await self.ws.send_json({'type': 'ready', 'version': version})
            self.tasks.extend(asyncio.create_task(job) for job in (self.sender(), self.worker(), self.watchdog()))
            async for message in self.ws:
                if message.type != WSMsgType.TEXT:
                    break
                self.last_seen = time.monotonic()
                item = json.loads(message.data)
                if not isinstance(item, dict):
                    raise ValueError('Invalid bridge message.')
                if item.get('type') == 'ping':
                    await self.ws.send_json({'type': 'pong'})
                    continue
                if item.get('type') == 'clientFault':
                    log_event('client_fault', message=str(item.get('message',''))[:300])
                    continue
                if item.get('type') != 'commands' or type(item.get('id')) is not int or not isinstance(item.get('commands'), list):
                    raise ValueError('Invalid bridge command.')
                if any(isinstance(c, dict) and c.get('action') in ('stop', 'disable') for c in item['commands']):
                    while not self.commands.empty():
                        discarded = self.commands.get_nowait()
                        await self.ws.send_json({'type': 'ack', 'id': discarded['id'], 'ok': False})
                self.commands.put_nowait(item)
        except Exception as error:
            log_event('session_error', message=str(error))
            await self.end_with_error(str(error) or 'Wireless connection failed.')
        finally:
            await self.close()

    async def close(self):
        self.closed = True
        if self.cleanup_task is None:
            self.cleanup_task = asyncio.create_task(self.cleanup())
        # aiohttp may cancel the request as soon as its peer vanishes. Keep
        # radio cleanup alive even when the request awaiting it is cancelled.
        await asyncio.shield(self.cleanup_task)

    async def cleanup(self):
        # Cancel stale work first. Firmware disconnect abandons any partial ATT
        # batch and disables the motor; never replay it on reconnection.
        current = asyncio.current_task()
        for task in self.tasks:
            if task is not current:
                task.cancel()
        await asyncio.gather(*(task for task in self.tasks if task is not current), return_exceptions=True)
        if not self.version.done():
            self.version.cancel()
        self.tuning.close()
        if self.client:
            with contextlib.suppress(Exception):
                await asyncio.wait_for(self.client.disconnect(), 5)
        log_event('disconnected', writes=self.write_count,
                  mean_write_ms=round(self.write_total_ms / max(1, self.write_count), 2),
                  max_write_ms=round(self.write_max_ms, 2))
        await self.ws.close()


class Bridge:
    def __init__(self):
        self.active = None

    async def handle(self, request):
        expected = f'http://127.0.0.1:{request.transport.get_extra_info("sockname")[1]}'
        token = request.app[SESSION_KEY]
        if request.headers.get('Origin') != expected or request.headers.get('Sec-WebSocket-Protocol') != 'ossm-' + token:
            raise web.HTTPForbidden(text='Open the player on its own loopback address.')
        ws = web.WebSocketResponse(protocols=('ossm-' + token,), max_msg_size=8192)
        await ws.prepare(request)
        if self.active:
            await ws.send_json({'type': 'error', 'message': 'OSSM is already connected to another player tab.'})
            await ws.close()
            return ws
        session = BridgeSession(ws)
        self.active = session
        try:
            await session.run()
        finally:
            await asyncio.shield(self.release(session))
        return ws

    async def release(self, session):
        await session.close()
        if self.active is session:
            self.active = None

    async def shutdown(self, app):
        if self.active:
            await self.active.close()
