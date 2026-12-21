# Create a combined image for distribution; never uploads to the controller.
import subprocess

Import("env")

APP_BIN = "$BUILD_DIR/${PROGNAME}.bin"
MERGED_BIN = "$BUILD_DIR/${PROGNAME}_merged.bin"
BOARD_CONFIG = env.BoardConfig()

# GCC splits -Wl arguments at commas even inside a quoted Windows path.
# Forward the map-file argument directly to ld so moved folders work too.
link_flags = []
for flag in env.get("LINKFLAGS", []):
    if str(flag).startswith("-Wl,-Map="):
        link_flags.extend(["-Xlinker", str(flag)[len("-Wl,"):]])
    else:
        link_flags.append(flag)
env.Replace(LINKFLAGS=link_flags)


def merge_bin(source, target, env):
    flash_images = env.Flatten(env.get("FLASH_EXTRA_IMAGES", [])) + ["$ESP32_APP_OFFSET", APP_BIN]
    arguments = [
        "$PYTHONEXE", "$OBJCOPY", "--chip", BOARD_CONFIG.get("build.mcu", "esp32"),
        "merge_bin", "--fill-flash-size", BOARD_CONFIG.get("upload.flash_size", "4MB"),
        "-o", MERGED_BIN,
    ] + flash_images
    # An argument list preserves spaces/commas and propagates merge failures.
    subprocess.check_call([env.subst(str(argument)) for argument in arguments])


env.AddPostAction(APP_BIN, merge_bin)
