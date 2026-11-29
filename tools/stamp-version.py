#!/usr/bin/env python3
"""Stamp a version onto every local JS/CSS reference so browsers never mix old and new files.

GitHub Pages lets browsers cache files for ~10 minutes. Without a version in each URL, a visitor
right after a deploy can get a new main.js with an old module, which breaks the app.

Run before each commit that changes the app:
    python tools/stamp-version.py
"""
import re
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
version = sys.argv[1] if len(sys.argv) > 1 else time.strftime('%Y%m%d%H%M')

# from './x.js' / import('./x.js') with an optional existing ?v=...
JS_IMPORT = re.compile(r"""((?:from|import)\s*\(?\s*)(['"])(\.{1,2}/[^'"?]+?\.js)(?:\?v=[\w.-]+)?\2""")
# index.html: local css/js references
HTML_REF = re.compile(r"""((?:href|src)=")((?:css|js)/[^"?]+?\.(?:css|js))(?:\?v=[\w.-]+)?(")""")

changed = 0
for path in sorted((ROOT / 'js').rglob('*.js')):
    text = path.read_text(encoding='utf-8')
    new = JS_IMPORT.sub(lambda m: f"{m.group(1)}{m.group(2)}{m.group(3)}?v={version}{m.group(2)}", text)
    if new != text:
        path.write_text(new, encoding='utf-8')
        changed += 1

index = ROOT / 'index.html'
text = index.read_text(encoding='utf-8')
new = HTML_REF.sub(lambda m: f"{m.group(1)}{m.group(2)}?v={version}{m.group(3)}", text)
if new != text:
    index.write_text(new, encoding='utf-8')
    changed += 1

print(f'Stamped version {version} into {changed} file(s).')
