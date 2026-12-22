"""Validate the reviewed local theme manifest and reproduce the CSP-safe theme stylesheet."""
import argparse
import json
import re
from pathlib import Path

from jsonschema import Draft202012Validator

ROOT = Path(__file__).resolve().parents[1]
CONFIG = ROOT / "store-config"
SCHEMA = Draft202012Validator(json.loads((CONFIG / "pack-manifest.schema.json").read_text()))
STRINGS = re.compile(r"<|>|javascript\s*:|@import|url\s*\(|expression\s*\(", re.I)


def validate(manifest):
    raw = json.dumps(manifest, ensure_ascii=False)
    if len(raw.encode()) > 64_000 or STRINGS.search(raw):
        raise ValueError("unsafe or oversized manifest")
    SCHEMA.validate(manifest)
    assets = re.findall(r'"/assets/packs/([^"]+)"', raw)
    for asset in assets:
        if not asset.startswith(manifest["id"] + "/") or not (ROOT / "public/assets/packs" / asset).is_file():
            raise ValueError("unregistered asset")
    for action in manifest.get("feature_pack", {}).get("actions", []):
        keys = [f["key"] for f in action["fields"]]
        if len(keys) != len(set(keys)) or set(re.findall(r"{{(\w+)}}", action["message_template"])) != set(keys):
            raise ValueError("bad form fields")


def luminance(color):
    rgb = [int(color[i:i+2], 16) / 255 for i in (1, 3, 5)]
    linear = [n / 12.92 if n <= .04045 else ((n + .055) / 1.055) ** 2.4 for n in rgb]
    return sum(a*b for a, b in zip(linear, (.2126, .7152, .0722)))


def stylesheet(theme):
    selector = '[data-store-skin="gureumsongi-study"]'
    blocks = {}
    for mode, tokens in theme["tokens"].items():
        for key, color in tokens.items():
            if key.endswith(("-ink", "-muted")):
                bg = tokens.get(key.rsplit("-", 1)[0] + "-bg")
                if bg:
                    lo, hi = sorted((luminance(color), luminance(bg)))
                    if (hi + .05) / (lo + .05) < 4.5:
                        raise ValueError("low contrast: " + key)
        blocks[mode] = "{\n" + "".join(f"  {k}: {v};\n" for k, v in tokens.items()) + "}"
    return (f"{selector} {blocks['light']}\n" +
            f":root:not([data-theme=dark]) {selector}[data-store-version='1.0.1'] {{ --chat-canvas-line: #C8BFA9; }}\n" +
            f":root[data-theme=dark] {selector} {blocks['dark']}\n" +
            f"@media (prefers-color-scheme: dark) {{\n  :root:not([data-theme=light]) {selector}[data-store-version] {blocks['dark']}\n}}\n")


if __name__ == "__main__":
    from copy import deepcopy
    from jsonschema import ValidationError

    parser = argparse.ArgumentParser()
    parser.add_argument("--write", action="store_true")
    args = parser.parse_args()
    theme = json.loads((CONFIG / "theme-gureumsongi-study.json").read_text())
    validate(theme)
    for field, value in (("name", "<script>"), ("extra", "raw"), ("summary", "javascript:x"),
                         ("name", "x" * 100001), ("name", "@import"), ("name", "url(x)")):
        bad = dict(theme, **{field: value})
        try:
            validate(bad)
        except (ValueError, ValidationError):
            continue
        raise AssertionError(field)
    for color in ("rgb(0,0,0)", "url(x)"):
        bad = deepcopy(theme)
        bad["theme"]["tokens"]["dark"]["--chat-canvas-bg"] = color
        try:
            validate(bad)
        except (ValueError, ValidationError):
            continue
        raise AssertionError(color)
    target = ROOT / "public/store/skin.css"
    css = stylesheet(theme["theme"])
    if args.write:
        target.write_text(css)
    elif target.read_text() != css:
        raise SystemExit("store/skin.css differs from the reviewed manifest")
    print("1 manifest, 8 invalid settings, contrast, 4 local assets and stylesheet verified")
