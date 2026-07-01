#!/usr/bin/env python3
"""
Splits the monolithic 518KB HTML template into:
  static/css/dashboard.css    (CSS)
  static/js/app-core.js       (main application logic)
  static/js/monte-carlo.js    (Monte Carlo bridge)
  static/js/tyres.js          (tyre strategy section)

Run from the project root:  python tools/split_template.py
"""
import os
from pathlib import Path

ROOT = Path(__file__).parent.parent
TEMPLATE = ROOT / 'templates' / 'indexsp_python_backend.html'

# Block boundaries (1-indexed line numbers from grep analysis)
CSS_START  = 22    # <style>
CSS_END    = 3453  # </style>
JS1_START  = 4455  # <script>  (main app — 4365 lines)
JS1_END    = 8820  # </script>
JS2_START  = 8823  # <script>  (Monte Carlo bridge — 178 lines)
JS2_END    = 9001  # </script>
JS3_START  = 9003  # <script>  (tyres — 1727 lines)
JS3_END    = 10730 # </script>

with open(TEMPLATE, 'r', encoding='utf-8') as f:
    lines = f.readlines()

total_original = len(lines)

# ── 1. Create output directories ─────────────────────────────────────────────
(ROOT / 'static' / 'css').mkdir(parents=True, exist_ok=True)
(ROOT / 'static' / 'js').mkdir(parents=True, exist_ok=True)

# ── 2. Extract CSS (content between <style> and </style>) ────────────────────
css_content = lines[CSS_START : CSS_END - 1]          # 0-indexed slice
with open(ROOT / 'static' / 'css' / 'dashboard.css', 'w', encoding='utf-8') as f:
    f.writelines(css_content)
print(f"✓ CSS extracted: {len(css_content)} lines → static/css/dashboard.css")

# ── 3. Extract JS blocks ─────────────────────────────────────────────────────
js_blocks = [
    ('app-core.js',    JS1_START, JS1_END),
    ('monte-carlo.js', JS2_START, JS2_END),
    ('tyres.js',       JS3_START, JS3_END),
]
for filename, start, end in js_blocks:
    content = lines[start : end - 1]                  # 0-indexed slice
    out = ROOT / 'static' / 'js' / filename
    with open(out, 'w', encoding='utf-8') as f:
        f.writelines(content)
    print(f"✓ JS  extracted: {len(content)} lines → static/js/{filename}")

# ── 4. Rebuild template ───────────────────────────────────────────────────────
# Map each 1-indexed start line → replacement text, skip until end line.
replacements = {
    CSS_START:  ('    <link rel="stylesheet" href="/static/css/dashboard.css">\n', CSS_END),
    JS1_START:  ('    <script src="/static/js/app-core.js"></script>\n',          JS1_END),
    JS2_START:  ('    <script src="/static/js/monte-carlo.js"></script>\n',        JS2_END),
    JS3_START:  ('    <script src="/static/js/tyres.js"></script>\n',              JS3_END),
}

new_lines = []
i = 0                          # 0-indexed current position
while i < len(lines):
    ln = i + 1                 # 1-indexed line number
    if ln in replacements:
        replacement_text, skip_to_ln = replacements[ln]
        new_lines.append(replacement_text)
        i = skip_to_ln         # jump past the closing tag line
    else:
        new_lines.append(lines[i])
        i += 1

with open(TEMPLATE, 'w', encoding='utf-8') as f:
    f.writelines(new_lines)

print(f"\n✓ Template rebuilt: {total_original} lines → {len(new_lines)} lines "
      f"({round((1 - len(new_lines)/total_original)*100)}% smaller)")
