"""A workbook written by openpyxl, a writer independent of make-sheets.cjs, with invented content.

Run once, and commit what it writes (npm test needs no Python):
    uv run --no-project --with openpyxl==3.1.5 python tests/fixtures/office/write-xlsx.py

Writes stock-openpyxl.xlsx and stock-openpyxl.json, the content this script put in, which the tests take their expected strings
from. The workbook uses the 1904 date system, so its dates are serials openpyxl computed itself; its total is a formula openpyxl
saves without a value; it has a table, a merged title, a hidden row, a hidden column, a hidden sheet, a named range and a note."""
import datetime
import json
import re
from pathlib import Path

from openpyxl import Workbook
from openpyxl.comments import Comment
from openpyxl.utils.datetime import CALENDAR_MAC_1904
from openpyxl.workbook.defined_name import DefinedName
from openpyxl.worksheet.table import Table, TableStyleInfo

from undated import undated

HERE = Path(__file__).resolve().parent
ITEMS = ["Rope coil 40 m", "Fender, large", "Shackle 16 mm", "Mooring line", "Bilge pump", "Deck paint, grey"]
BAYS = ["North", "South", "East"]
COUNT = 620
rows = []
for i in range(COUNT):
    received = datetime.date(2026, 2, 2) + datetime.timedelta(days=i % 240)
    rows.append([f"{ITEMS[i % len(ITEMS)]} #{i + 1}", BAYS[i % 3], received.isoformat(), 5 + (i * 37) % 400, round(3.25 + (i * 13) % 900 / 4, 2)])
CONTENT = {
    "title": "Harbour depot stock 2026",
    "author": "Corin Vale",
    "modified": "2026-10-02",
    "heading": "Harbour depot stock, 2026",
    "header": ["Item", "Bay", "Received", "Units", "Unit cost"],
    "rows": rows,
    "total": "Total",
    "hidden_row": 10,
    "note": {"cell": "D3", "author": "Corin Vale", "text": "counted twice in March"},
    "rates": [["Name", "Value"], ["Handling fee", 0.035], ["Minimum order", 250]],
    "name": ["HandlingFee", "Rates!$B$2"],
}

wb = Workbook()
wb.epoch = CALENDAR_MAC_1904
wb.properties.title = CONTENT["title"]
wb.properties.creator = CONTENT["author"]
ws = wb.active
ws.title = "Stock"
ws.append([CONTENT["heading"]])
ws.merge_cells("A1:E1")
ws.append(CONTENT["header"])
for item, bay, received, units, cost in rows:
    ws.append([item, bay, datetime.date.fromisoformat(received), units, cost])
last = 2 + COUNT
ws.append([CONTENT["total"], None, None, f"=SUM(D3:D{last})", None])
for r in range(3, last + 1):
    ws.cell(r, 3).number_format = "yyyy-mm-dd"
    ws.cell(r, 5).number_format = "#,##0.00"
ws.add_table(Table(displayName="Stock", ref=f"A2:E{last}", tableStyleInfo=TableStyleInfo(name="TableStyleMedium2", showRowStripes=True)))
ws.row_dimensions[CONTENT["hidden_row"]].hidden = True
ws.column_dimensions["B"].hidden = True
ws[CONTENT["note"]["cell"]].comment = Comment(CONTENT["note"]["text"], CONTENT["note"]["author"])

rates = wb.create_sheet("Rates")
rates.sheet_state = "hidden"
for line in CONTENT["rates"]:
    rates.append(line)
rates["B2"].number_format = "0.0%"
rates["B3"].number_format = "#,##0"
wb.defined_names[CONTENT["name"][0]] = DefinedName(CONTENT["name"][0], attr_text=CONTENT["name"][1])

path = HERE / "stock-openpyxl.xlsx"
wb.save(path)
# openpyxl stamps the time of saving as created and modified; the content's own date is written there instead
stamp = CONTENT["modified"].encode() + b"T08:30:00Z"
path.write_bytes(undated(path.read_bytes(), lambda name, data: re.sub(rb"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z", stamp, data) if name == "docProps/core.xml" else data))
(HERE / "stock-openpyxl.json").write_text(json.dumps(CONTENT, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")
