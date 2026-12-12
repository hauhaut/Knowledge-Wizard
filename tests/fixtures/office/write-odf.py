"""An OpenDocument text, spreadsheet and presentation written by odfpy, a writer independent of make-odf.cjs, with invented content.

Run once, and commit what it writes (npm test needs no Python):
    uv run --no-project --with odfpy==1.4.1 python tests/fixtures/office/write-odf.py

Writes quay-odfpy.odt, tides-odfpy.ods, moorings-odfpy.odp and odfpy.json, the content this script put in, which the tests take their
expected strings from."""
import json
from pathlib import Path

from odf import dc, meta
from odf.draw import Frame, Page, TextBox
from odf.namespaces import PRESENTATIONNS
from odf.office import Annotation
from odf.opendocument import OpenDocumentPresentation, OpenDocumentSpreadsheet, OpenDocumentText
from odf.presentation import Notes
from odf.style import DrawingPageProperties, MasterPage, PageLayout, PageLayoutProperties, Style, TableProperties
from odf.table import CoveredTableCell, Table, TableColumn, TableRow, TableCell
from odf.text import A, H, List, ListItem, ListLevelStyleBullet, ListLevelStyleNumber, ListStyle, Note, NoteBody, NoteCitation, P

from undated import undated

HERE = Path(__file__).resolve().parent
CONTENT = {
    "text": {
        "title": "Quarry Bay quay repairs", "author": "Selby Marrin", "modified": "2026-10-20",
        "headings": [[1, "Survey"], [2, "Findings"], [1, "Plan"]],
        "paragraphs": ["The quay wall was surveyed at low water on 3 October.", "Three courses of granite have moved outward by up to 40 mm."],
        "footnote": "Survey by Garr and Pell, engineers.",
        "bullets": ["Rebuild the north return", "Repoint the steps"], "numbered": ["Close the quay head", "Lift the loose stones"],
        "table": [["Item", "Cost"], ["North return", "86,000"], ["Steps", "12,500"]],
        "comment": {"author": "Edwin Garr", "date": "2026-10-18", "text": "Check the tide tables first."},
        "link": ["tide tables", "https://tides.example/quarry-bay"],
    },
    "sheet": {
        "title": "Quarry Bay tides", "author": "Selby Marrin", "modified": "2026-10-21",
        "header": ["Date", "High water", "Height"],
        "rows": [["2026-10-01", "06:12", 4.8], ["2026-10-02", "06:55", 5.0], ["2026-10-03", "07:40", 5.2], ["2026-10-04", "08:31", 5.1]],
        "formula": ["D2", "of:=[.C2]*100", "SUM", 480],
        "note": ["C4", "Selby Marrin", "Spring tide"],
        "hidden": {"name": "Notes", "cell": "Tables from the harbour office"},
    },
    "deck": {
        "title": "Quarry Bay moorings 2027", "author": "Selby Marrin", "modified": "2026-10-22",
        "slides": [
            {"title": "Moorings 2027", "bullets": [["Forty moorings", 0], ["Twelve for visitors", 1]], "notes": "Fees rise by 3%."},
            {"title": "Waiting list", "bullets": [["Eighteen names", 0]]},
            {"title": "Backup: fee table", "bullets": [["Visitors: 14 a night", 0]], "notes": "Only if asked.", "hidden": True},
        ],
    },
}


def described(doc, c):
    doc.meta.addElement(dc.Title(text=c["title"]))
    doc.meta.addElement(meta.InitialCreator(text=c["author"]))
    doc.meta.addElement(dc.Date(text=c["modified"] + "T12:00:00"))


# ---------- the text ----------
c = CONTENT["text"]
doc = OpenDocumentText()
described(doc, c)
bullets, numbers = ListStyle(name="Bullets"), ListStyle(name="Numbers")
bullets.addElement(ListLevelStyleBullet(level=1, bulletchar="•"))
numbers.addElement(ListLevelStyleNumber(level=1, numformat="1", numsuffix="."))
doc.automaticstyles.addElement(bullets)
doc.automaticstyles.addElement(numbers)
body = doc.text
body.addElement(H(outlinelevel=c["headings"][0][0], text=c["headings"][0][1]))
first = P(text=c["paragraphs"][0])
note = Note(id="ftn1", noteclass="footnote")
note.addElement(NoteCitation(text="1"))
noteBody = NoteBody()
noteBody.addElement(P(text=c["footnote"]))
note.addElement(noteBody)
first.addElement(note)
body.addElement(first)
body.addElement(H(outlinelevel=c["headings"][1][0], text=c["headings"][1][1]))
second = P(text=c["paragraphs"][1] + " See the ")
second.addElement(A(type="simple", href=c["link"][1], text=c["link"][0]))
second.addText(".")
comment = Annotation()
comment.addElement(dc.Creator(text=c["comment"]["author"]))
comment.addElement(dc.Date(text=c["comment"]["date"] + "T09:00:00"))
comment.addElement(P(text=c["comment"]["text"]))
second.addElement(comment)
body.addElement(second)
body.addElement(H(outlinelevel=c["headings"][2][0], text=c["headings"][2][1]))
for items, style in ((c["bullets"], "Bullets"), (c["numbered"], "Numbers")):
    lst = List(stylename=style)
    for item in items:
        li = ListItem()
        li.addElement(P(text=item))
        lst.addElement(li)
    body.addElement(lst)
table = Table(name="Costs")
table.addElement(TableColumn(numbercolumnsrepeated=2))
for row in c["table"]:
    tr = TableRow()
    for value in row:
        cell = TableCell(valuetype="string")
        cell.addElement(P(text=value))
        tr.addElement(cell)
    table.addElement(tr)
body.addElement(table)
doc.save(str(HERE / "quay-odfpy.odt"))

# ---------- the spreadsheet ----------
c = CONTENT["sheet"]
doc = OpenDocumentSpreadsheet()
described(doc, c)
hiddenStyle = Style(name="HiddenSheet", family="table")
hiddenStyle.addElement(TableProperties(display=False))
doc.automaticstyles.addElement(hiddenStyle)
sheet = Table(name="Tides")
sheet.addElement(TableColumn(numbercolumnsrepeated=4))
tr = TableRow()
for value in c["header"] + ["Centimetres"]:
    cell = TableCell(valuetype="string")
    cell.addElement(P(text=value))
    tr.addElement(cell)
sheet.addElement(tr)
for i, (day, time, height) in enumerate(c["rows"]):
    tr = TableRow()
    cell = TableCell(valuetype="date", datevalue=day)
    cell.addElement(P(text=day))
    tr.addElement(cell)
    cell = TableCell(valuetype="string")
    cell.addElement(P(text=time))
    tr.addElement(cell)
    cell = TableCell(valuetype="float", value=height)
    cell.addElement(P(text=f"{height:.1f}"))
    if f"C{i + 2}" == c["note"][0]:
        note = Annotation()
        note.addElement(dc.Creator(text=c["note"][1]))
        note.addElement(P(text=c["note"][2]))
        cell.addElement(note)
    tr.addElement(cell)
    cell = TableCell(valuetype="float", value=round(height * 100), formula=f"of:=[.C{i + 2}]*100")
    cell.addElement(P(text=str(round(height * 100))))
    tr.addElement(cell)
    sheet.addElement(tr)
doc.spreadsheet.addElement(sheet)
hidden = Table(name=c["hidden"]["name"], stylename=hiddenStyle)
tr = TableRow()
cell = TableCell(valuetype="string", numbercolumnsspanned=2)
cell.addElement(P(text=c["hidden"]["cell"]))
tr.addElement(cell)
tr.addElement(CoveredTableCell())
hidden.addElement(tr)
doc.spreadsheet.addElement(hidden)
doc.save(str(HERE / "tides-odfpy.ods"))

# ---------- the presentation ----------
def framed(cls, **size):
    frame = Frame(**size)
    frame.setAttrNS(PRESENTATIONNS, "class", cls)
    return frame


c = CONTENT["deck"]
doc = OpenDocumentPresentation()
described(doc, c)
layout = PageLayout(name="Layout")
layout.addElement(PageLayoutProperties(pagewidth="28cm", pageheight="21cm", printorientation="landscape"))
doc.automaticstyles.addElement(layout)
master = MasterPage(name="Default", pagelayoutname=layout)
doc.masterstyles.addElement(master)
shown, hiddenPage = Style(name="Shown", family="drawing-page"), Style(name="HiddenPage", family="drawing-page")
hiddenPage.addElement(DrawingPageProperties(qattributes={(PRESENTATIONNS, "visibility"): "hidden"}))
doc.automaticstyles.addElement(shown)
doc.automaticstyles.addElement(hiddenPage)
deckBullets = ListStyle(name="DeckBullets")
for level in (1, 2):
    deckBullets.addElement(ListLevelStyleBullet(level=level, bulletchar="•"))
doc.automaticstyles.addElement(deckBullets)
for i, s in enumerate(c["slides"]):
    page = Page(name=f"page{i + 1}", masterpagename=master, stylename=hiddenPage if s.get("hidden") else shown)
    frame = framed("title", width="25cm", height="3cm", x="1.5cm", y="1cm")
    box = TextBox()
    box.addElement(P(text=s["title"]))
    frame.addElement(box)
    page.addElement(frame)
    frame = framed("outline", width="25cm", height="13cm", x="1.5cm", y="5cm")
    box = TextBox()
    top = List(stylename=deckBullets)
    last = None
    for text, level in s["bullets"]:
        li = ListItem()
        li.addElement(P(text=text))
        if level == 0:
            top.addElement(li)
            last = li
        else:
            inner = List()
            inner.addElement(li)
            last.addElement(inner)
    box.addElement(top)
    frame.addElement(box)
    page.addElement(frame)
    if s.get("notes"):
        notes = Notes()
        frame = framed("notes", width="16cm", height="12cm", x="2cm", y="14cm")
        box = TextBox()
        box.addElement(P(text=s["notes"]))
        frame.addElement(box)
        notes.addElement(frame)
        page.addElement(notes)
    doc.presentation.addElement(page)
doc.save(str(HERE / "moorings-odfpy.odp"))

for path in (HERE / name for name in ("quay-odfpy.odt", "tides-odfpy.ods", "moorings-odfpy.odp")):
    path.write_bytes(undated(path.read_bytes()))
(HERE / "odfpy.json").write_text(json.dumps(CONTENT, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")
print("quay-odfpy.odt, tides-odfpy.ods, moorings-odfpy.odp, odfpy.json written")
