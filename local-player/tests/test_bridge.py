"""Mock radio tests. These never discover, connect to, or move real hardware."""
import asyncio
import json
from pathlib import Path
import sys
import unittest
from unittest.mock import patch
from types import SimpleNamespace

root = Path(__file__).resolve().parents[1]
sys.dont_write_bytecode = True
sys.path.insert(0, str(root))
from paths import RUNTIME_DIR
sys.path.insert(0, str(RUNTIME_DIR))
from aiohttp import ClientSession, ClientTimeout
from aiohttp.test_utils import TestServer
from bridge import BridgeSession, ReplyFramer
from serve import create_app

VERSION = {'action':'version','api':'2.0','firmware':'2.0.4-bluetooth','endMarginMm':10,
           'bluetoothFraming':1,'bluetoothWriteBytes':244,'rejected':0,'motorFaults':0}


class MockRadio:
    def __init__(self):
        self.commands, self.packets, self.clients = [], [], []
        self.hold = None
        self.payload = 20
        self.tuners = []

    async def discover(self, **kwargs):
        return [SimpleNamespace(address='mock-ossm')]

    def tuner(self):
        class Tuner:
            acquired = False
            closed = False
            async def acquire(self, address):
                assert address == 'mock-ossm'
                self.acquired = True
                return {'available':True, 'profile':'mock_throughput'}
            def close(self):
                self.closed = True
        tuner = Tuner(); self.tuners.append(tuner)
        return tuner

    def client(self, device, **kwargs):
        radio = self
        class Client:
            is_connected = False
            buffer = b''
            async def connect(self):
                self.is_connected = True
            async def start_notify(self, characteristic, callback):
                self.notify = callback
            async def write_gatt_char(self, characteristic, data, response):
                assert response and len(data) <= radio.payload
                radio.packets.append(bytes(data))
                self.buffer += data
                try:
                    commands = json.loads(self.buffer)
                except json.JSONDecodeError:
                    return
                self.buffer = b''
                radio.commands.append(commands)
                if radio.hold and commands[0]['action'] == 'move':
                    await radio.hold.wait()
                if any(c['action'] == 'version' for c in commands):
                    encoded = json.dumps([VERSION]).encode()
                    self.notify(None, encoded[:20]); self.notify(None, encoded[20:])
                    radio.payload = 244
            async def disconnect(self):
                self.is_connected = False
                kwargs['disconnected_callback'](self)
        client = Client(); self.clients.append(client)
        return client


class BridgeTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.radio = MockRadio()
        radio = self.radio
        self.sessions = []
        def session(ws):
            result = BridgeSession(ws, radio, radio.client, radio.tuner)
            self.sessions.append(result)
            return result
        self.patch = patch('bridge.BridgeSession', side_effect=session)
        self.patch.start()
        self.server = TestServer(create_app(), host='127.0.0.1')
        await self.server.start_server()
        self.origin = str(self.server.make_url('/')).rstrip('/')
        self.http = ClientSession(timeout=ClientTimeout(total=5))
        async with self.http.get(self.origin + '/__session') as reply:
            self.token = (await reply.json())['id']

    async def asyncTearDown(self):
        await self.http.close(); await self.server.close(); self.patch.stop()

    async def connect(self):
        ws = await self.http.ws_connect(self.origin + '/__bridge', origin=self.origin, protocols=['ossm-'+self.token])
        while True:
            message = await ws.receive_json(timeout=2)
            if message['type'] in ('ready','error'):
                return ws, message

    async def ack(self, ws, identifier):
        while True:
            message = await ws.receive_json(timeout=2)
            if message['type'] == 'ack' and message['id'] == identifier:
                return message

    async def test_connect_fragments_disable_version_and_disconnect_drops_home(self):
        ws, message = await self.connect()
        self.assertEqual(message['type'], 'ready')
        self.assertEqual(self.radio.commands, [[{'action':'disable'},{'action':'version'}]])
        self.assertGreater(len(self.radio.packets), 1)
        await ws.send_json({'type':'commands','id':1,'commands':[{'action':'version'}]})
        self.assertTrue((await self.ack(ws,1))['ok'])
        await ws.close()
        for _ in range(20):
            if not self.radio.clients[0].is_connected:
                break
            await asyncio.sleep(.01)
        self.assertFalse(self.radio.clients[0].is_connected)
        self.assertTrue(self.radio.tuners[0].acquired)
        self.assertTrue(self.radio.tuners[0].closed)

    async def test_second_tab_is_rejected_without_a_second_radio_connection(self):
        first, ready = await self.connect()
        second, error = await self.connect()
        self.assertEqual(error['type'],'error')
        self.assertEqual(len(self.radio.clients),1)
        await second.close(); await first.close()

    async def test_wrong_origin_token_and_host_cannot_claim_the_radio(self):
        for origin, token in [('http://untrusted.example',self.token), (self.origin,'bad')]:
            with self.assertRaises(Exception):
                await self.http.ws_connect(self.origin+'/__bridge', origin=origin, protocols=['ossm-'+token])
        async with self.http.get(self.origin+'/__session',headers={'Host':'untrusted.example'}) as reply:
            self.assertEqual(reply.status,403)
        self.assertEqual(self.radio.clients,[])

    async def test_runtime_and_python_sources_are_not_served(self):
        for path in ('/.runtime/bleak/__init__.py','/serve.py','/requirements.txt','/tests/test_bridge.py'):
            async with self.http.get(self.origin+path) as reply:
                self.assertEqual(reply.status,404)
        async with self.http.get(self.origin+'/websocket.mjs') as reply:
            self.assertEqual(reply.status,200)
            self.assertIn('text/javascript',reply.headers['Content-Type'])
            self.assertIn('ws://127.0.0.1:',reply.headers['Content-Security-Policy'])

    async def test_installer_assets_are_available_without_exposing_other_local_files(self):
        async with self.http.get(self.origin+'/firmware/manifest.json') as reply:
            self.assertEqual(reply.status,200)
            manifest = await reply.json()
        self.assertEqual(manifest['profile'],'gold-ble-800-16mb')
        for part in manifest['parts']:
            async with self.http.get(self.origin+'/firmware/'+part['path']) as reply:
                self.assertEqual(reply.status,200)
                self.assertEqual(len(await reply.read()),part['size'])
        for path in ('/vendor/esptool-js/bundle.mjs','/vendor/spark-md5/spark-md5.min.js'):
            async with self.http.get(self.origin+path) as reply:
                self.assertEqual(reply.status,200)
                self.assertIn('text/javascript',reply.headers['Content-Type'])
        for path in ('/package-firmware.py','/firmware/unknown.bin','/firmware/secret.json','/vendor/../serve.py','/vendor/../../platformio.ini'):
            async with self.http.get(self.origin+path) as reply:
                self.assertEqual(reply.status,404)
        self.assertEqual(self.radio.clients,[])

    async def test_stop_discards_queued_targets_and_shutdown_disconnects_radio(self):
        ws, _ = await self.connect()
        self.radio.hold = asyncio.Event()
        await ws.send_json({'type':'commands','id':1,'commands':[{'action':'move','position':10,'time':1000}]})
        while not any(c[0]['action']=='move' for c in self.radio.commands):
            await asyncio.sleep(.001)
        await ws.send_json({'type':'commands','id':2,'commands':[{'action':'move','position':99,'time':100}]})
        await ws.send_json({'type':'commands','id':3,'commands':[{'action':'stop'}]})
        self.assertFalse((await self.ack(ws,2))['ok'])
        self.radio.hold.set()
        await self.ack(ws,3)
        self.assertFalse(any(c[0].get('position')==99 for c in self.radio.commands))
        await self.server.close()
        self.assertFalse(self.radio.clients[0].is_connected)
        await ws.close()

    async def test_lost_application_heartbeat_disconnects_without_replaying_motion(self):
        ws, _ = await self.connect()
        # Advance only the session's liveness clock, without a six-second test sleep.
        self.sessions[0].last_seen -= 10
        while True:
            message = await ws.receive_json(timeout=2)
            if message['type']=='error':
                break
        self.assertIn('stopped responding',message['message'])
        await ws.close()

    async def test_frontend_fault_reason_is_logged_without_becoming_a_motor_command(self):
        ws, _ = await self.connect()
        with patch('bridge.log_event') as log:
            await ws.send_json({'type':'clientFault','message':'Bluetooth cannot keep up with this stream.'})
            await ws.send_json({'type':'commands','id':1,'commands':[{'action':'disable'}]})
            await self.ack(ws,1)
            log.assert_any_call('client_fault',message='Bluetooth cannot keep up with this stream.')
        self.assertEqual(self.radio.commands[-1],[{'action':'disable'}])
        await ws.close()


class FramerTests(unittest.TestCase):
    def test_utf8_and_adjacent_fragmented_replies(self):
        replies = []; framer = ReplyFramer(replies.append)
        original = [{'action':'version','firmware':'[é]'}]
        for byte in (json.dumps(original,ensure_ascii=False)+'[]').encode():
            framer.feed(bytes([byte]))
        self.assertEqual(replies,[original,[]])
        with self.assertRaises(ValueError):
            ReplyFramer(lambda _:None).feed(b'['+b' '*4097)


if __name__ == '__main__':
    unittest.main()
