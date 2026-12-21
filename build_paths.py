"""Apply privacy maps before PlatformIO clones environments for dependencies."""
from pathlib import Path

Import('env')

maps = []
for source, replacement in [(env.subst('$PROJECT_DIR'), '.'),
                            (env.GetProjectConfig().get('platformio', 'core_dir'), '/platformio')]:
    # Forward slashes survive flag parsing; quotes preserve spaces in checkouts.
    maps.append('"-ffile-prefix-map=' + Path(source).as_posix() + '=' + replacement + '"')
env.Append(BUILD_FLAGS=maps)
