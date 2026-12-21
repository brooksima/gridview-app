#!/usr/bin/env python3
"""Give the public /demo/ page search-friendly tags; keep the private app pages out of search results."""
import re, pathlib
root = pathlib.Path(__file__).resolve().parent.parent / "dist"
here = pathlib.Path(__file__).resolve().parent

def add_noindex(p):
    s = p.read_text()
    if 'name="robots"' not in s:
        s = s.replace('<meta name="description"', '<meta name="robots" content="noindex, nofollow" />\n    <meta name="description"', 1)
    p.write_text(s)

for name in ["index.html", "404.html"]:
    add_noindex(root / name)

demo = root / "demo" / "index.html"
s = demo.read_text()
block = (here / "demo-seo.html").read_text()
# drop the generic description and title, then insert the demo block before </head>
s = re.sub(r'\s*<meta name="description" content="GridView UAS Services: drone inspections for electric distribution\." />', '', s, count=1)
s = s.replace('<meta name="robots" content="noindex, nofollow" />\n    ', '', 1)
s = re.sub(r'\s*<title>GridView UAS Services</title>', '', s, count=1)
s = s.replace("</head>", block + "  </head>", 1)
# readable fallback for crawlers that don't run JavaScript
s = s.replace('<div id="root"></div>',
    '<div id="root"></div>\n    <noscript><h1>GridView Live Demo: Drone Pole Inspection Map</h1>'
    '<p>This is the public demo of the GridView inspection portal by GridView UAS Services LLC, Temperance, Michigan. '
    'It shows sample drone distribution pole inspections with visual and thermal photos, USDA RUS assembly inventory and flagged defects on a map. '
    'Turn on JavaScript to view the map. Learn more at <a href="https://gridviewuasservices.com/">gridviewuasservices.com</a> or call (734) 770-8830.</p></noscript>', 1)
demo.write_text(s)

(root / "robots.txt").write_text("User-agent: *\nAllow: /\n\nSitemap: https://app.gridviewuasservices.com/sitemap.xml\n")
(root / "sitemap.xml").write_text('<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n  <url><loc>https://app.gridviewuasservices.com/demo/</loc><lastmod>2026-12-21</lastmod></url>\n</urlset>\n')
print("demo SEO applied")
