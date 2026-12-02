from pathlib import Path

import docx
from pptx import Presentation

from xone_agent.documents import office_to_markdown, office_to_pdf_or_html


def _make_sample_docx(path: Path) -> None:
    doc = docx.Document()
    doc.add_heading("Project Report", level=1)
    p = doc.add_paragraph()
    r1 = p.add_run("Bold")
    r1.bold = True
    p.add_run(" and ")
    r2 = p.add_run("italic")
    r2.italic = True
    tbl = doc.add_table(rows=2, cols=2)
    tbl.cell(0, 0).text = "Col A"
    tbl.cell(0, 1).text = "Col B"
    tbl.cell(1, 0).text = "1"
    tbl.cell(1, 1).text = "2"
    doc.save(str(path))


def _make_sample_pptx(path: Path) -> None:
    prs = Presentation()
    slide = prs.slides.add_slide(prs.slide_layouts[1])
    slide.shapes.title.text = "Quarterly Update"
    tf = slide.placeholders[1].text_frame
    tf.text = "Revenue up 20%"
    p2 = tf.add_paragraph()
    p2.text = "New region launched"
    p2.level = 1
    prs.save(str(path))


def test_docx_to_markdown(tmp_path: Path) -> None:
    src = tmp_path / "sample.docx"
    _make_sample_docx(src)
    md = office_to_markdown(src)
    assert "# Project Report" in md
    assert "**Bold** and *italic*" in md
    assert "| Col A | Col B |" in md
    assert "| 1 | 2 |" in md


def test_pptx_to_markdown(tmp_path: Path) -> None:
    src = tmp_path / "deck.pptx"
    _make_sample_pptx(src)
    md = office_to_markdown(src)
    assert "## Slide 1: Quarterly Update" in md
    assert "- Revenue up 20%" in md
    assert "  - New region launched" in md


def test_office_to_pdf_or_html_produces_output(tmp_path: Path) -> None:
    src_docx = tmp_path / "sample.docx"
    src_pptx = tmp_path / "deck.pptx"
    _make_sample_docx(src_docx)
    _make_sample_pptx(src_pptx)

    res_docx = office_to_pdf_or_html(src_docx)
    assert res_docx.get("pdf_base64") or "Project Report" in res_docx.get("html", "")

    res_pptx = office_to_pdf_or_html(src_pptx)
    assert res_pptx.get("pdf_base64") or "Quarterly Update" in res_pptx.get("html", "")
