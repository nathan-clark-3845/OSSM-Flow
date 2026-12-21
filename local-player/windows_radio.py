"""Request Windows' throughput profile for this connection, then release it."""
import asyncio
import contextlib
import sys


class WindowsConnectionTuning:
    def __init__(self):
        self.device = None
        self.request = None

    async def acquire(self, address):
        if sys.platform != 'win32':
            return {'available': False, 'reason': 'Not Windows'}
        try:
            from winrt.windows.devices.bluetooth import BluetoothLEDevice, BluetoothLEPreferredConnectionParameters
            self.device = await asyncio.wait_for(BluetoothLEDevice.from_bluetooth_address_async(int(address.replace(':', ''), 16)), 5)
            if self.device is None:
                raise RuntimeError('Windows device handle unavailable')
            self.request = self.device.request_preferred_connection_parameters(BluetoothLEPreferredConnectionParameters.throughput_optimized)
            if int(self.request.status) != 1:
                raise RuntimeError(f'Windows throughput request status {self.request.status}')
            return {'available': True, 'profile': 'throughput_optimized'}
        except Exception as error:
            self.close()
            # Older Windows versions lack this API. Queue/backlog limits still
            # apply; an unavailable preference must not silently remove them.
            return {'available': False, 'reason': str(error)}

    def close(self):
        with contextlib.suppress(Exception):
            if self.request:
                self.request.close()
        with contextlib.suppress(Exception):
            if self.device:
                self.device.close()
        self.request = self.device = None
