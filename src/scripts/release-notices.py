"""Collect license declarations and notice text from the resolved Apple build dependencies."""
import json
from pathlib import Path
import subprocess

ROOT = Path(__file__).resolve().parents[1]
APP = ROOT / "app"
components = {}


def command_json(args):
    return json.loads(subprocess.check_output(args, cwd=ROOT))


def add(name, version, license_name, directory):
    key = (name, version)
    if key in components:
        return
    parts = [f"{name} {version}", str(license_name or "See package source")]
    for file in sorted(directory.iterdir()):
        if file.is_file() and file.name.upper().startswith(("LICENSE", "LICENCE", "COPYING", "NOTICE", "COPYRIGHT")):
            parts.append(file.read_text(errors="replace"))
    components[key] = "\n".join(parts)


def javascript(node):
    optional = json.loads((Path(node["path"]) / "package.json").read_text()).get("optionalDependencies", {})
    for name, dep in node.get("dependencies", {}).items():
        directory = Path(dep["path"])
        if not directory.is_dir() and name in optional:
            continue
        package = json.loads((directory / "package.json").read_text())
        add(package["name"], package["version"], package.get("license"), directory)
        javascript(dep)


for project in command_json(["pnpm", "--filter", "@scholiloquy/app", "list", "--prod", "--depth", "Infinity", "--json"]):
    javascript(project)
for target in ["aarch64-apple-ios", "aarch64-apple-darwin"]:
    graph = command_json(["cargo", "metadata", "--locked", "--format-version=1", "--filter-platform", target,
                          "--manifest-path", str(APP / "src-tauri/Cargo.toml")])
    for package in graph["packages"]:
        if package["source"]:
            add(package["name"], package["version"], package["license"], Path(package["manifest_path"]).parent)

destination = APP / "public/notices/locked-dependencies.txt"
destination.parent.mkdir(exist_ok=True, parents=True)
destination.write_text("\n\n".join(components[key] for key in sorted(components)) + "\n")
print(f"Collected notices for {len(components)} resolved packages.")
