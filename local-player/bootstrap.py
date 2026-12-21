"""Install isolated player dependencies once, then run in this console process."""
from pathlib import Path
import runpy
import subprocess
import sys

sys.dont_write_bytecode = True
from paths import RUNTIME_DIR

root = Path(__file__).resolve().parent
runtime = RUNTIME_DIR
sys.path.insert(0, str(runtime))
try:
    import aiohttp
    import bleak
except ImportError:
    print('Installing OSSM Flow dependencies (first run only)...', flush=True)
    runtime.mkdir(parents=True, exist_ok=True)
    subprocess.run([sys.executable, '-m', 'pip', 'install', '--target', str(runtime),
                    '-r', str(root / 'requirements.txt')], check=True)
runpy.run_path(str(root / 'serve.py'), run_name='__main__')
