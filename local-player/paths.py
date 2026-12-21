"""Keep machine-specific dependencies and logs outside the source checkout."""
from pathlib import Path

DATA_DIR = Path.home() / '.ossm-flow'

RUNTIME_DIR = DATA_DIR / 'runtime'
LOG_DIR = DATA_DIR / 'logs'
