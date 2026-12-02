from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from xone_agent import documents
from xone_agent.tools.document_tools import OcrImageTool, ReadDocumentTool


def _minimal_pdf(texts: list[str]) -> bytes:
    """A tiny valid PDF with one line of Helvetica text per page."""
    objects = ["<< /Type /Catalog /Pages 2 0 R >>"]
    kids = " ".join(f"{3 + 2 * i} 0 R" for i in range(len(texts)))
    objects.append(f"<< /Type /Pages /Kids [{kids}] /Count {len(texts)} >>")
    font_id = 3 + 2 * len(texts)
    for i, text in enumerate(texts):
        objects.append(
            f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents {4 + 2 * i} 0 R "
            f"/Resources << /Font << /F1 {font_id} 0 R >> >> >>"
        )
        stream = f"BT /F1 18 Tf 20 100 Td ({text}) Tj ET"
        objects.append(f"<< /Length {len(stream)} >>\nstream\n{stream}\nendstream")
    objects.append("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>")
    out, offsets = b"%PDF-1.4\n", []
    for n, obj in enumerate(objects, start=1):
        offsets.append(len(out))
        out += f"{n} 0 obj\n{obj}\nendobj\n".encode()
    xref = len(out)
    out += f"xref\n0 {len(objects) + 1}\n0000000000 65535 f \n".encode()
    out += "".join(f"{o:010d} 00000 n \n" for o in offsets).encode()
    out += f"trailer << /Size {len(objects) + 1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode()
    return out


def test_parse_page_range():
    assert documents.parse_page_range(None, 3) == [0, 1, 2]
    assert documents.parse_page_range("2-3", 5) == [1, 2]
    assert documents.parse_page_range("1,4-9", 5) == [0, 3, 4]


@pytest.mark.asyncio
async def test_read_pdf_with_pages(tmp_path):
    (tmp_path / "laporan.pdf").write_bytes(_minimal_pdf(["Halaman satu", "Halaman dua"]))
    tool = ReadDocumentTool(cwd=str(tmp_path))
    full = await tool.run({"path": "laporan.pdf"})
    assert "(PDF, 2 pages)" in full and "Halaman satu" in full and "Halaman dua" in full
    second = await tool.run({"path": "laporan.pdf", "pages": "2"})
    assert "Halaman dua" in second and "Halaman satu" not in second


@pytest.mark.asyncio
async def test_read_docx_xlsx_pptx(tmp_path):
    import docx
    from openpyxl import Workbook
    from pptx import Presentation

    d = docx.Document()
    d.add_paragraph("Surat permohonan kerjasama")
    table = d.add_table(rows=1, cols=2)
    table.rows[0].cells[0].text, table.rows[0].cells[1].text = "Nama", "Budi"
    d.save(tmp_path / "surat.docx")

    wb = Workbook()
    wb.active.append(["Item", "Harga"])
    wb.active.append(["Beras", 70000])
    wb.save(tmp_path / "belanja.xlsx")

    deck = Presentation()
    slide = deck.slides.add_slide(deck.slide_layouts[1])
    slide.shapes.title.text = "Rencana 2027"
    deck.save(tmp_path / "rencana.pptx")

    tool = ReadDocumentTool(cwd=str(tmp_path))
    assert "Surat permohonan kerjasama" in await tool.run({"path": "surat.docx"})
    assert "Nama\tBudi" in await tool.run({"path": "surat.docx"})
    assert "Beras\t70000" in await tool.run({"path": "belanja.xlsx"})
    assert "Rencana 2027" in await tool.run({"path": "rencana.pptx"})


@pytest.mark.asyncio
async def test_read_document_errors_and_truncation(tmp_path):
    (tmp_path / "old.doc").write_bytes(b"\xd0\xcf\x11\xe0")
    (tmp_path / "long.txt").write_text("a" * 500, encoding="utf-8")
    tool = ReadDocumentTool(cwd=str(tmp_path), max_chars=100)
    assert "NOT FOUND" in await tool.run({"path": "missing.pdf"})
    assert "old binary Office format" in await tool.run({"path": "old.doc"})
    assert "Truncated" in await tool.run({"path": "long.txt"})


def test_sheet_round_trip_and_routes(tmp_path):
    rows = [["Nama", "Jumlah"], ["Ayam", 3]]
    documents.write_sheet(tmp_path / "a.xlsx", rows, "Data")
    assert documents.read_sheets(tmp_path / "a.xlsx") == [{"name": "Data", "rows": rows}]
    documents.write_sheet(tmp_path / "a.csv", rows)
    assert documents.read_sheets(tmp_path / "a.csv")[0]["rows"] == [["Nama", "Jumlah"], ["Ayam", "3"]]

    from xone_agent.server import app

    client = TestClient(app)
    target = str(tmp_path / "b.xlsx")
    assert client.post("/sheet/write", json={"path": target, "rows": rows}).status_code == 200
    assert client.get("/sheet/read", params={"path": target}).json()["sheets"][0]["rows"] == rows
    assert client.post("/sheet/write", json={"path": str(tmp_path / "x.pdf"), "rows": rows}).status_code == 400


@pytest.mark.asyncio
async def test_ocr_tool_uses_engine(tmp_path, monkeypatch):
    from xone_agent import ocr

    (tmp_path / "struk.png").write_bytes(b"fake")
    monkeypatch.setattr(ocr, "image_to_text", lambda image: "TOTAL Rp 45.000")
    tool = OcrImageTool(cwd=str(tmp_path))
    assert await tool.run({"path": "struk.png"}) == "TOTAL Rp 45.000"
    assert "isn't an image" in await tool.run({"path": __file__})
