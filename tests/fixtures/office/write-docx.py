"""A Word document written by python-docx, a writer independent of make-office.cjs, with invented content.

Run once, and commit what it writes (npm test needs no Python):
    uv run --no-project --with python-docx==1.2.0 python tests/fixtures/office/write-docx.py

Writes letter-python-docx.docx and letter-python-docx.json, the content this script put in, which the tests take their expected
strings from."""
import datetime
import json
import struct
import zlib
from pathlib import Path

from docx import Document

from undated import undated

HERE = Path(__file__).resolve().parent
CONTENT = {
    "title": "Orchard Row allotments: annual letter",
    "author": "Wren Halloway",
    "modified": "2026-10-14",
    "headings": [[1, "Plots and waiting list"], [2, "Water and tools"], [1, "Fees"]],
    "paragraphs": ["Forty plots were let this season and eleven people are waiting.", "The east tap was replaced in May."],
    "bullets": ["Return shared tools to the shed", "Lock the north gate after dusk"],
    "numbered": ["Pay the fee by 31 March", "Renew the plot agreement"],
    "table": [["Plot size", "Fee", "Discount"], ["Half plot", "38 pounds", "10 percent"], ["Full plot", "64 pounds", "10 percent"]],
    "merged": "Fees rise with the water rate",
    "comment": {"anchor": "eleven people", "text": "Check the waiting list before printing.", "author": "Pell Arkwright", "date": "2026-10-13"},
    "image": "Sketch of the allotment layout",
}


def png():
    """A 1x1 white PNG, so the document holds a picture without any outside file"""
    chunk = lambda kind, data: struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", 1, 1, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(b"\x00\xff\xff\xff")) + chunk(b"IEND", b"")


doc = Document()
c = CONTENT
doc.core_properties.title = c["title"]
doc.core_properties.author = c["author"]
doc.core_properties.modified = datetime.datetime.fromisoformat(c["modified"] + "T12:00:00")
doc.add_heading(c["title"], level=0)
doc.add_heading(c["headings"][0][1], level=c["headings"][0][0])
first = doc.add_paragraph()
before, after = c["paragraphs"][0].split(c["comment"]["anchor"])
first.add_run(before)
anchor = first.add_run(c["comment"]["anchor"])
first.add_run(after)
comment = doc.add_comment(anchor, text=c["comment"]["text"], author=c["comment"]["author"])
comment._comment_elm.date = datetime.datetime.fromisoformat(c["comment"]["date"] + "T09:00:00+00:00")  # python-docx stamps the time of the run otherwise
doc.add_heading(c["headings"][1][1], level=c["headings"][1][0])
doc.add_paragraph(c["paragraphs"][1])
for item in c["bullets"]:
    doc.add_paragraph(item, style="List Bullet")
for item in c["numbered"]:
    doc.add_paragraph(item, style="List Number")
doc.add_heading(c["headings"][2][1], level=c["headings"][2][0])
table = doc.add_table(rows=len(c["table"]) + 1, cols=3)
for r, row in enumerate(c["table"]):
    for k, text in enumerate(row):
        table.cell(r, k).text = text
merged = table.cell(len(c["table"]), 0).merge(table.cell(len(c["table"]), 2))
merged.text = c["merged"]
# a 1x1 white PNG, so the document holds a picture without any outside file
chunk = lambda kind, data: struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))
image = HERE / "pixel.png"
image.write_bytes(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", 1, 1, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(b"\x00\xff\xff\xff")) + chunk(b"IEND", b""))
shape = doc.add_paragraph().add_run().add_picture(str(image))
image.unlink()
shape._inline.docPr.set("descr", c["image"])
path = HERE / "letter-python-docx.docx"
doc.save(path)
path.write_bytes(undated(path.read_bytes()))
(HERE / "letter-python-docx.json").write_text(json.dumps(CONTENT, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")
print("letter-python-docx.docx and .json written")
