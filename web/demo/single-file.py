# Turns the demo build (dist-demo) into one self-contained HTML file: scripts, styles and fonts inlined.
import base64, pathlib, re, sys
dist = pathlib.Path(sys.argv[1]); out = pathlib.Path(sys.argv[2])
html = (dist / 'index.html').read_text()
def css_inline(css):
    css = re.sub(r",\s*url\(([^)]+\.woff)\)\s*format\(['\"]woff['\"]\)", '', css)   # woff2 is enough for every current browser
    def font(m):
        f = dist / m.group(1).lstrip('/')
        return 'url(data:font/woff2;base64,' + base64.b64encode(f.read_bytes()).decode() + ')'
    return re.sub(r"url\((/assets/[^)]+\.woff2)\)", font, css)
for m in re.findall(r'<link rel="stylesheet"[^>]*href="([^"]+)"[^>]*>', html):
    css = css_inline((dist / m.lstrip('/')).read_text())
    html = re.sub(r'<link rel="stylesheet"[^>]*href="' + re.escape(m) + '"[^>]*>', lambda _: '<style>' + css + '</style>', html)
for m in re.findall(r'<script type="module" crossorigin src="([^"]+)"></script>', html):
    js = (dist / m.lstrip('/')).read_text().replace('</script', '<\\/script')
    html = html.replace(f'<script type="module" crossorigin src="{m}"></script>', '')
    html = html.replace('</body>', '<script type="module">' + js + '</script>\n</body>')
fav = dist / 'favicon.svg'
html = html.replace('href="/favicon.svg"', 'href="data:image/svg+xml;base64,' + base64.b64encode(fav.read_bytes()).decode() + '"')
html = html.replace('<title>Axis</title>', '<title>Axis · demo</title>')
out.write_text(html)
print(out, round(len(html) / 1024), 'KB')
