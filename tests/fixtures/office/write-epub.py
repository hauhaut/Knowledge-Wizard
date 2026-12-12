"""An EPUB 3 book written by ebooklib, a writer independent of make-books.cjs, with invented content.

Run once, and commit what it writes (npm test needs no Python):
    uv run --no-project --with ebooklib==0.21 python tests/fixtures/office/write-epub.py

Writes harbour-ebooklib.epub and harbour-ebooklib.json, the content this script put in, which the tests take their expected strings
from. The book's modified date is the content's date at noon UTC, where ebooklib would stamp the time it writes."""
import datetime
import json
from pathlib import Path

from ebooklib import epub

from undated import undated

HERE = Path(__file__).resolve().parent
CONTENT = {
    "title": "Harbour Records of Quarry Bay",
    "author": "Selby Marrin",
    "date": "2026-10-15",
    "chapters": [
        {"title": "The old quay", "file": "quay.xhtml", "heading": "Chapter one",
         "paragraphs": ["The old quay was built of granite from the Fell quarry.", "Ships of up to 300 tonnes could berth at high water."]},
        {"title": "Tides and moorings", "file": "tides.xhtml", "heading": "Chapter two",
         "paragraphs": ["Spring tides rise 5.2 metres at the quay head.", "Moorings were let by the year, at 12 shillings each."]},
        {"title": "The harbour master", "file": "master.xhtml", "heading": "Chapter three",
         "paragraphs": ["Edwin Garr kept the harbour from 1888 to 1921."]},
    ],
}

book = epub.EpubBook()
book.set_identifier("quarry-bay-harbour-records")
book.set_title(CONTENT["title"])
book.set_language("en")
book.add_author(CONTENT["author"])
book.add_metadata("DC", "date", CONTENT["date"])
chapters = []
for c in CONTENT["chapters"]:
    item = epub.EpubHtml(title=c["title"], file_name=c["file"], lang="en")
    item.content = f"<h1>{c['heading']}</h1>" + "".join(f"<p>{p}</p>" for p in c["paragraphs"])
    book.add_item(item)
    chapters.append(item)
# the table of contents names each chapter by its title, not by the heading inside it
book.toc = [epub.Link(c["file"], c["title"], c["file"].split(".")[0]) for c in CONTENT["chapters"]]
book.add_item(epub.EpubNcx())
book.add_item(epub.EpubNav())
book.spine = chapters
path = HERE / "harbour-ebooklib.epub"
epub.write_epub(str(path), book, {"mtime": datetime.datetime.fromisoformat(CONTENT["date"] + "T12:00:00+00:00")})
path.write_bytes(undated(path.read_bytes()))
(HERE / "harbour-ebooklib.json").write_text(json.dumps(CONTENT, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")
print("harbour-ebooklib.epub, harbour-ebooklib.json written")
