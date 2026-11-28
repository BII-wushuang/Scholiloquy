"""Check the contents of an assembled Apple release candidate before packaging."""
import hashlib
import json
import mmap
from pathlib import Path
import platform as host
import plistlib
import re
import subprocess
import sys

platform, app_path, *report_path = sys.argv[1:]
app = Path(app_path)
ios = platform == "ios"
info_dir = app if ios else app / "Contents"
info = plistlib.loads((info_dir / "Info.plist").read_bytes())
exe = (info_dir if ios else info_dir / "MacOS") / info["CFBundleExecutable"]
models = (app / "assets" if ios else info_dir / "Resources") / "KokoroModels"
manifest = Path(__file__).parent / "kokoro/model-v1.0.sha256"
expected = {}
for line in manifest.read_text().splitlines():
    digest, name = line.split("  ", 1)
    expected[name] = digest
found = {p.relative_to(models).as_posix() for p in models.rglob("*") if p.is_file()}
if found != expected.keys():
    sys.exit(f"Unexpected or missing Kokoro files: {sorted(found ^ expected.keys())}")
for name, digest in expected.items():
    with (models / name).open("rb") as f:
        if hashlib.file_digest(f, "sha256").hexdigest() != digest:
            sys.exit(f"Model checksum mismatch: {name}")

if ios and not (app / "PrivacyInfo.xcprivacy").is_file():
    sys.exit("The iOS privacy manifest is missing.")
home = bytes(Path.home()) + b"/"
mac_binaries = []
for path in app.rglob("*"):
    if path.is_symlink() and not path.resolve().is_relative_to(app.resolve()):
        sys.exit(f"External link in app: {path.relative_to(app)}")
    if not path.is_file():
        continue
    if path.suffix.lower() in {".mobileprovision", ".provisionprofile", ".p12", ".p8", ".pfx", ".key"}:
        sys.exit(f"Private signing material: {path.relative_to(app)}")
    if path.stat().st_size:
        with path.open("rb") as f, mmap.mmap(f.fileno(), 0, access=mmap.ACCESS_READ) as data:
            if not ios and not path.is_symlink() and data[:4].hex() in {
                "cffaedfe", "feedfacf", "cafebabe", "cafebabf", "bebafeca", "bfbafeca"
            }:
                mac_binaries.append(str(path))
            if data.find(home) >= 0:
                sys.exit(f"Personal build path: {path.relative_to(app)}")
if not ios:
    def version_tuple(version):
        return tuple((list(map(int, version.split("."))) + [0, 0])[:3])

    config = Path(__file__).resolve().parents[1] / "app/src-tauri/tauri.macos.conf.json"
    target = json.loads(config.read_text())["bundle"]["macOS"]["minimumSystemVersion"]
    if version_tuple(info["LSMinimumSystemVersion"]) != version_tuple(target):
        sys.exit(f"The application minimum differs from the configured macOS {target} target.")
    tools = subprocess.check_output(["otool", "-arch", host.machine(), "-l", *mac_binaries], text=True)
    # otool emits one section per Mach-O. Reject foreign platforms and missing architecture slices.
    minima = {}
    current = None
    command = None
    for line in tools.splitlines():
        if line and not line[0].isspace() and line.endswith(":"):
            current = re.sub(r" \(architecture [^)]+\)$", "", line[:-1])
            command = None
            continue
        fields = line.split()
        if len(fields) != 2:
            continue
        key, value = fields
        if key == "cmd":
            command = value
        if key == "platform" and command == "LC_BUILD_VERSION" and value not in {"1", "MACOS", "macos"}:
            sys.exit(f"Non-macOS binary: {current}")
        if (key, command) in {("minos", "LC_BUILD_VERSION"), ("version", "LC_VERSION_MIN_MACOSX")}:
            minima[current] = value
    if set(minima) != set(mac_binaries):
        sys.exit(f"Missing macOS architecture or deployment metadata: {set(mac_binaries) - set(minima)}")
    for path, minimum in minima.items():
        if version_tuple(minimum) > version_tuple(target):
            sys.exit(f"{path} requires macOS {minimum}, above the app minimum.")
    helper = info_dir / "Resources/kokoro-runtime"
    for binary in [exe, helper / "MarginaliaKokoro", helper / "_internal/liblzma.5.dylib"]:
        if version_tuple(minima[str(binary)]) != version_tuple(target):
            sys.exit(f"{binary} was not built for macOS {target}.")
    print(f"Checked {len(minima)} {host.machine()} native files for macOS {target}.")
    if report_path:
        lines = ["Minimum macOS\tBundle path"]
        lines.extend(f"{minima[path]}\t{Path(path).relative_to(app)}" for path in sorted(minima))
        Path(report_path[0]).write_text("\n".join(lines) + "\n")
if not exe.is_file():
    sys.exit("The app executable is missing.")
print(f"Verified {info['CFBundleIdentifier']} {info['CFBundleShortVersionString']} and {len(expected)} Kokoro files.")
