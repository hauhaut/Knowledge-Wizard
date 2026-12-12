"""A slide deck written by python-pptx, a writer independent of make-slides.cjs, with the invented content of orchard.pptx.

Run once, and commit what it writes (npm test needs no Python):
    uv run --no-project --with python-pptx==1.0.2 python tests/fixtures/office/write-pptx.py

Writes orchard-python-pptx.pptx and orchard-python-pptx.json, the content this script put in, which the tests take their expected
strings from. The template's last author and application are left blank, and the chart's workbook is dated as the deck."""
import datetime
import json
import re
from pathlib import Path

from pptx import Presentation
from pptx.chart.data import CategoryChartData
from pptx.enum.chart import XL_CHART_TYPE
from pptx.util import Inches

from undated import undated

HERE = Path(__file__).resolve().parent
CONTENT = {
    "title": "Brannock Valley Orchards: 2026 harvest review",
    "author": "Esme Varrick",
    "modified": "2026-12-02",
    "slides": [
        {"title": "Brannock Valley Orchards: 2026 harvest review", "subtitle": "Prepared for the growers' meeting, 4 December 2026", "notes": "Thank the picking crews first."},
        {"title": "Harvest by variety", "bullets": [["Apples: 1,840 tonnes", 0], ["Cox: 620 tonnes", 1], ["Hail damage on the east slope", 2], ["Bramley: 1,220 tonnes", 1], ["Pears: 410 tonnes", 0]],
         "notes": "The Bramley figure includes the late pick."},
        {"title": "Prices by grade", "table": [["Grade", "2025", "2026"], ["Extra class", "1.10", "1.25"], ["Class I", "0.85", "0.92"]], "merged": "Juice apples, all varieties"},
        {"title": "Tonnes per month", "chart": {"title": "Tonnes per month", "categories": ["Aug", "Sep", "Oct", "Nov"],
                                                "series": [["2025", [310, 520, 940, 210]], ["2026", [280, 575, 1062, 333]]]}, "notes": "October was the peak month."},
        {"title": "Backup: cold store costs", "bullets": [["Cold store power: 48,000 a year", 0], ["A second store would add 31,000", 0]], "hidden": True,
         "notes": "Only if asked about storage."},
    ],
}

prs = Presentation()
prs.core_properties.title = CONTENT["title"]
prs.core_properties.author = CONTENT["author"]
prs.core_properties.modified = datetime.datetime.fromisoformat(CONTENT["modified"] + "T12:00:00")
prs.core_properties.last_modified_by = ""  # the template names python-pptx's author there
TITLE, BULLETS, TITLE_ONLY = prs.slide_layouts[0], prs.slide_layouts[1], prs.slide_layouts[5]
for s in CONTENT["slides"]:
    if "subtitle" in s:
        slide = prs.slides.add_slide(TITLE)
        slide.placeholders[1].text = s["subtitle"]
    elif "bullets" in s:
        slide = prs.slides.add_slide(BULLETS)
        frame = slide.placeholders[1].text_frame
        for i, (text, level) in enumerate(s["bullets"]):
            p = frame.paragraphs[0] if i == 0 else frame.add_paragraph()
            p.text, p.level = text, level
    else:
        slide = prs.slides.add_slide(TITLE_ONLY)
    slide.shapes.title.text = s["title"]
    if "table" in s:
        rows = s["table"]
        table = slide.shapes.add_table(len(rows) + 1, 3, Inches(1), Inches(2), Inches(8), Inches(2)).table
        for r, row in enumerate(rows):
            for k, text in enumerate(row):
                table.cell(r, k).text = text
        merged = table.cell(len(rows), 0)
        merged.merge(table.cell(len(rows), 2))
        merged.text = s["merged"]
    if "chart" in s:
        data = CategoryChartData()
        data.categories = s["chart"]["categories"]
        for name, values in s["chart"]["series"]:
            data.add_series(name, values)
        chart = slide.shapes.add_chart(XL_CHART_TYPE.COLUMN_CLUSTERED, Inches(1), Inches(2), Inches(8), Inches(4), data).chart
        chart.has_title = True
        chart.chart_title.text_frame.text = s["chart"]["title"]
    if "notes" in s:
        slide.notes_slide.notes_text_frame.text = s["notes"]
    if s.get("hidden"):
        slide._element.set("show", "0")  # python-pptx has no setting for a hidden slide
path = HERE / "orchard-python-pptx.pptx"
prs.save(path)


def kept(name, data):
    """app.xml without the template's application, and the chart's workbook dated as the deck where XlsxWriter stamps the time it wrote"""
    if name == "docProps/app.xml":
        return re.sub(rb"<Application>[^<]*</Application>", b"<Application/>", data)
    if name.startswith("ppt/embeddings/"):
        stamp = CONTENT["modified"].encode() + b"T12:00:00Z"
        return undated(data, lambda part, xml: re.sub(rb"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z", stamp, xml) if part == "docProps/core.xml" else xml)
    return data


path.write_bytes(undated(path.read_bytes(), kept))
(HERE / "orchard-python-pptx.json").write_text(json.dumps(CONTENT, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")
print("orchard-python-pptx.pptx and .json written")
