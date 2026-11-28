"""Create a long, multi-chapter EPUB with recognizable boundary markers."""
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED, ZIP_STORED
from html import escape
import sys

output = Path(sys.argv[1] if len(sys.argv) > 1 else '/private/tmp/marginalia-ui-check/long-voyage.epub')
output.parent.mkdir(parents=True, exist_ok=True)
count = 24
with ZipFile(output, 'w', compression=ZIP_DEFLATED) as book:
    book.writestr('mimetype', 'application/epub+zip', compress_type=ZIP_STORED)
    book.writestr('META-INF/container.xml', '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>')
    manifest = '<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>'
    spine = ''
    links = ''
    for chapter in range(1, count + 1):
        title = f'Chapter {chapter:02d}: The Long Voyage'
        paragraphs = []
        for paragraph in range(1, 121):
            text = f'Chapter {chapter}, passage {paragraph}. ' + ('The travelers followed the river through the quiet valley. Each morning brought another path, a distant village, and a story to remember. They studied the maps, recorded the weather, and listened carefully to the people they met along the road. ' * 2)
            paragraphs.append(f'<p id="p{paragraph}">{escape(text)}</p>')
        body = f'<h1>{title}</h1><p>START OF CHAPTER {chapter:02d}</p>' + ''.join(paragraphs) + f'<p id="chapter-end"><strong>END OF CHAPTER {chapter:02d}. The next page belongs to Chapter {chapter + 1:02d}.</strong></p>'
        book.writestr(f'OEBPS/ch{chapter:02d}.xhtml', f'<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>{title}</title><style>body {{ font-family: serif; }} p {{ line-height: 1.5; }}</style></head><body>{body}</body></html>')
        manifest += f'<item id="ch{chapter}" href="ch{chapter:02d}.xhtml" media-type="application/xhtml+xml"/>'
        spine += f'<itemref idref="ch{chapter}"/>'
        links += f'<li><a href="ch{chapter:02d}.xhtml">{title}</a></li>'
    book.writestr('OEBPS/nav.xhtml', f'<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Contents</title></head><body><nav epub:type="toc"><h1>Contents</h1><ol>{links}</ol></nav></body></html>')
    book.writestr('OEBPS/content.opf', f'<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">urn:uuid:long-voyage-navigation-24-chapters</dc:identifier><dc:title>The Long Voyage — Navigation Test</dc:title><dc:creator>Marginalia Test Fixture</dc:creator><dc:language>en</dc:language><meta property="dcterms:modified">2026-11-22T00:00:00Z</meta></metadata><manifest>{manifest}</manifest><spine>{spine}</spine></package>')
print(output)
print(f'{count} chapters, approximately {count * 120 * 80:,} words')
