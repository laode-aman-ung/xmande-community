"""Text extraction from office/PDF documents, plus spreadsheet read/write.

Used by the Assistant's read_document tool and by the Spreadsheet app's
open/save endpoints. Legacy binary formats (.doc/.xls/.ppt) aren't supported.
"""

from __future__ import annotations

import base64
import csv
import html
import io
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Any

TEXT_SUFFIXES = {
    ".txt", ".md", ".markdown", ".csv", ".tsv", ".json", ".xml", ".html", ".htm", ".log",
    ".py", ".js", ".ts", ".tsx", ".jsx", ".java", ".c", ".cpp", ".h", ".cs", ".go", ".rs",
    ".php", ".rb", ".sql", ".yaml", ".yml", ".ini", ".toml", ".env", ".bat", ".ps1", ".sh",
}
SHEET_SUFFIXES = {".xlsx", ".xlsm", ".csv", ".tsv"}
_MAX_SHEET_ROWS = 2000


class UnsupportedDocument(ValueError):
    pass


def parse_page_range(spec: str | None, total: int) -> list[int]:
    """'3', '2-5', '1,3,7-9' → zero-based page indexes within [0, total)."""
    if not spec:
        return list(range(total))
    pages: set[int] = set()
    for part in spec.replace(" ", "").split(","):
        if not part:
            continue
        if "-" in part:
            start, end = part.split("-", 1)
            lo, hi = int(start or 1), int(end or total)
            pages.update(range(max(lo, 1), min(hi, total) + 1))
        else:
            pages.add(int(part))
    return sorted(p - 1 for p in pages if 1 <= p <= total)


def _pdf_text(path: Path, pages: str | None) -> str:
    from pypdf import PdfReader

    reader = PdfReader(str(path))
    total = len(reader.pages)
    chunks = [f"(PDF, {total} pages)"]
    for i in parse_page_range(pages, total):
        text = (reader.pages[i].extract_text() or "").strip()
        chunks.append(f"--- Page {i + 1} ---\n{text or '(no extractable text — may be a scanned image; try ocr_image)'}")
    return "\n".join(chunks)


def _docx_text(path: Path) -> str:
    import docx

    document = docx.Document(str(path))
    parts = [p.text for p in document.paragraphs if p.text.strip()]
    for t_index, table in enumerate(document.tables, start=1):
        parts.append(f"--- Table {t_index} ---")
        for row in table.rows:
            parts.append("\t".join(cell.text.strip() for cell in row.cells))
    return "\n".join(parts)


def _pptx_text(path: Path) -> str:
    from pptx import Presentation

    deck = Presentation(str(path))
    parts = []
    for i, slide in enumerate(deck.slides, start=1):
        texts = [shape.text_frame.text for shape in slide.shapes if shape.has_text_frame and shape.text_frame.text.strip()]
        parts.append(f"--- Slide {i} ---\n" + "\n".join(texts))
    return "\n".join(parts)


def read_sheets(path: Path) -> list[dict[str, Any]]:
    """[{"name": ..., "rows": [[cell, ...], ...]}] with cell values as strings/numbers."""
    suffix = path.suffix.lower()
    if suffix in {".csv", ".tsv"}:
        raw = path.read_bytes()
        text = raw.decode("utf-8-sig", errors="replace")
        delimiter = "\t" if suffix == ".tsv" else (csv.Sniffer().sniff(text[:4096], ",;\t").delimiter if text.strip() else ",")
        rows = list(csv.reader(io.StringIO(text), delimiter=delimiter))[:_MAX_SHEET_ROWS]
        return [{"name": path.stem, "rows": rows}]
    if suffix in {".xlsx", ".xlsm"}:
        from openpyxl import load_workbook

        wb = load_workbook(str(path), read_only=True, data_only=True)
        sheets = []
        for ws in wb.worksheets:
            rows = []
            for row in ws.iter_rows(values_only=True):
                rows.append(["" if v is None else v for v in row])
                if len(rows) >= _MAX_SHEET_ROWS:
                    break
            while rows and not any(str(v).strip() for v in rows[-1]):
                rows.pop()
            sheets.append({"name": ws.title, "rows": rows})
        wb.close()
        return sheets
    raise UnsupportedDocument(f"Not a spreadsheet: {path.name}")


def write_sheet(path: Path, rows: list[list[Any]], sheet_name: str = "Sheet1") -> None:
    suffix = path.suffix.lower()
    path.parent.mkdir(parents=True, exist_ok=True)
    if suffix in {".csv", ".tsv"}:
        with path.open("w", newline="", encoding="utf-8-sig") as f:
            csv.writer(f, delimiter="\t" if suffix == ".tsv" else ",").writerows(rows)
        return
    if suffix in {".xlsx", ".xlsm"}:
        from openpyxl import Workbook

        wb = Workbook()
        ws = wb.active
        ws.title = (sheet_name or "Sheet1")[:31]
        for row in rows:
            ws.append(row)
        wb.save(str(path))
        return
    raise UnsupportedDocument(f"Can't save a spreadsheet as {suffix or 'that type'} (use .xlsx or .csv).")


def _sheets_text(path: Path) -> str:
    parts = []
    for sheet in read_sheets(path):
        parts.append(f"--- Sheet: {sheet['name']} ({len(sheet['rows'])} rows) ---")
        parts.extend("\t".join(str(v) for v in row) for row in sheet["rows"])
    return "\n".join(parts)


def extract_text(path: Path, pages: str | None = None) -> str:
    suffix = path.suffix.lower()
    if suffix == ".pdf":
        return _pdf_text(path, pages)
    if suffix == ".docx":
        return _docx_text(path)
    if suffix == ".pptx":
        return _pptx_text(path)
    if suffix in {".xlsx", ".xlsm"}:
        return _sheets_text(path)
    if suffix in TEXT_SUFFIXES or not suffix:
        return path.read_text(encoding="utf-8", errors="replace")
    if suffix in {".doc", ".xls", ".ppt"}:
        raise UnsupportedDocument(
            f"{suffix} is an old binary Office format; ask the user to save it as {suffix}x first."
        )
    raise UnsupportedDocument(f"Can't read {suffix} files as text.")


# --- Rule-based Office (.docx / .pptx) -> Markdown & PDF/HTML conversion ---

def _md_escape_cell(text: str) -> str:
    return " ".join(text.replace("|", "\\|").splitlines()).strip()


def _format_docx_runs_md(paragraph: Any) -> str:
    parts: list[str] = []
    for run in paragraph.runs:
        t = run.text
        if not t:
            continue
        lead = t[: len(t) - len(t.lstrip())]
        trail = t[len(t.rstrip()) :]
        core = t.strip()
        if not core:
            parts.append(t)
            continue
        if run.bold and run.italic:
            core = f"***{core}***"
        elif run.bold:
            core = f"**{core}**"
        elif run.italic:
            core = f"*{core}*"
        parts.append(f"{lead}{core}{trail}")
    return "".join(parts) if parts else paragraph.text


def _docx_to_markdown(path: Path) -> str:
    import docx
    from docx.oxml.table import CT_Tbl
    from docx.oxml.text.paragraph import CT_P
    from docx.table import Table
    from docx.text.paragraph import Paragraph

    document = docx.Document(str(path))
    lines: list[str] = []

    for child in document.element.body.iterchildren():
        if isinstance(child, CT_P):
            p = Paragraph(child, document)
            text = _format_docx_runs_md(p).strip()
            if not text:
                continue
            style_name = (p.style.name or "") if p.style else ""
            lower = style_name.lower()
            if lower == "title":
                lines.append(f"# {text}")
            elif lower == "subtitle":
                lines.append(f"## {text}")
            elif lower.startswith("heading "):
                try:
                    lvl = max(1, min(6, int(lower.split()[-1])))
                except ValueError:
                    lvl = 2
                lines.append(f"{'#' * lvl} {text}")
            elif "list number" in lower:
                lines.append(f"1. {text}")
            elif "list bullet" in lower or (p._p.pPr is not None and p._p.pPr.numPr is not None):
                lines.append(f"- {text}")
            else:
                lines.append(text)
            lines.append("")
        elif isinstance(child, CT_Tbl):
            tbl = Table(child, document)
            rows = [[_md_escape_cell(c.text) for c in row.cells] for row in tbl.rows]
            if not rows:
                continue
            width = max(len(r) for r in rows)
            norm = [r + [""] * (width - len(r)) for r in rows]
            lines.append("| " + " | ".join(norm[0]) + " |")
            lines.append("| " + " | ".join(["---"] * width) + " |")
            for r in norm[1:]:
                lines.append("| " + " | ".join(r) + " |")
            lines.append("")

    return "\n".join(lines).strip() + "\n"


def _pptx_to_markdown(path: Path) -> str:
    from pptx import Presentation

    deck = Presentation(str(path))
    sections: list[str] = []

    for idx, slide in enumerate(deck.slides, start=1):
        title_shape = slide.shapes.title
        title = title_shape.text.strip() if title_shape and title_shape.has_text_frame else ""
        slide_lines = [f"## Slide {idx}: {title}" if title else f"## Slide {idx}", ""]

        for shape in slide.shapes:
            if shape == title_shape:
                continue
            if shape.has_text_frame:
                for p in shape.text_frame.paragraphs:
                    raw = "".join(
                        (
                            f"**{r.text.strip()}**"
                            if r.font.bold and r.text.strip()
                            else (f"*{r.text.strip()}*" if r.font.italic and r.text.strip() else r.text)
                        )
                        for r in p.runs
                    ).strip() or p.text.strip()
                    if not raw:
                        continue
                    indent = "  " * max(0, int(getattr(p, "level", 0) or 0))
                    slide_lines.append(f"{indent}- {raw}")
                slide_lines.append("")
            elif shape.has_table:
                rows = [[_md_escape_cell(c.text) for c in row.cells] for row in shape.table.rows]
                if rows:
                    width = max(len(r) for r in rows)
                    norm = [r + [""] * (width - len(r)) for r in rows]
                    slide_lines.append("| " + " | ".join(norm[0]) + " |")
                    slide_lines.append("| " + " | ".join(["---"] * width) + " |")
                    for r in norm[1:]:
                        slide_lines.append("| " + " | ".join(r) + " |")
                    slide_lines.append("")

        if slide.has_notes_slide and slide.notes_slide.notes_text_frame:
            notes = slide.notes_slide.notes_text_frame.text.strip()
            if notes:
                slide_lines.append(f"> **Notes:** {notes}")
                slide_lines.append("")

        sections.append("\n".join(slide_lines).strip())

    return ("\n\n---\n\n".join(sections)).strip() + "\n"


def office_to_markdown(path: Path) -> str:
    suffix = path.suffix.lower()
    if suffix == ".docx":
        return _docx_to_markdown(path)
    if suffix == ".pptx":
        return _pptx_to_markdown(path)
    raise UnsupportedDocument(f"Only .docx and .pptx can be imported as Markdown (got {suffix or path.name}).")


def _find_soffice() -> str | None:
    found = shutil.which("soffice") or shutil.which("libreoffice")
    if found:
        return found
    for candidate in (
        Path(r"C:\Program Files\LibreOffice\program\soffice.exe"),
        Path(r"C:\Program Files (x86)\LibreOffice\program\soffice.exe"),
    ):
        if candidate.exists():
            return str(candidate)
    return None


def _convert_via_libreoffice(path: Path, out_dir: Path) -> Path | None:
    soffice = _find_soffice()
    if not soffice:
        return None
    proc = subprocess.run(
        [soffice, "--headless", "--convert-to", "pdf", "--outdir", str(out_dir), str(path)],
        capture_output=True,
        timeout=90,
        check=False,
    )
    pdf_path = out_dir / f"{path.stem}.pdf"
    if proc.returncode == 0 and pdf_path.exists():
        return pdf_path
    return None


def _convert_via_msoffice(path: Path, out_pdf: Path) -> bool:
    if sys.platform != "win32":
        return False
    try:
        import pythoncom  # type: ignore[import-not-found]
        import win32com.client  # type: ignore[import-not-found]
    except Exception:
        return False

    suffix = path.suffix.lower()
    pythoncom.CoInitialize()
    try:
        if suffix == ".docx":
            app = win32com.client.DispatchEx("Word.Application")
            app.Visible = False
            try:
                doc = app.Documents.Open(str(path), ReadOnly=True)
                try:
                    doc.SaveAs(str(out_pdf), FileFormat=17)  # wdFormatPDF = 17
                finally:
                    doc.Close(False)
            finally:
                app.Quit()
            return out_pdf.exists()
        if suffix == ".pptx":
            app = win32com.client.DispatchEx("PowerPoint.Application")
            try:
                pres = app.Presentations.Open(str(path), ReadOnly=True, WithWindow=False)
                try:
                    pres.SaveAs(str(out_pdf), 32)  # ppSaveAsPDF = 32
                finally:
                    pres.Close()
            finally:
                app.Quit()
            return out_pdf.exists()
    except Exception:
        return False
    finally:
        pythoncom.CoUninitialize()
    return False


def _docx_to_html(path: Path) -> str:
    import docx
    from docx.oxml.table import CT_Tbl
    from docx.oxml.text.paragraph import CT_P
    from docx.table import Table
    from docx.text.paragraph import Paragraph

    document = docx.Document(str(path))
    blocks: list[str] = []

    def render_runs(p: Paragraph) -> str:
        out: list[str] = []
        for run in p.runs:
            txt = html.escape(run.text)
            if not txt:
                continue
            if run.bold:
                txt = f"<strong>{txt}</strong>"
            if run.italic:
                txt = f"<em>{txt}</em>"
            if run.underline:
                txt = f"<u>{txt}</u>"
            out.append(txt)
        return "".join(out) or html.escape(p.text)

    for child in document.element.body.iterchildren():
        if isinstance(child, CT_P):
            p = Paragraph(child, document)
            # Embedded images inside this paragraph
            for blip in child.xpath(".//*[local-name()='blip']"):
                rid = blip.get("{http://schemas.openxmlformats.org/officeDocument/2006/relationships}embed")
                if rid and rid in document.part.related_parts:
                    part = document.part.related_parts[rid]
                    b64 = base64.b64encode(part.blob).decode("ascii")
                    blocks.append(f'<p><img src="data:{part.content_type};base64,{b64}" style="max-width:100%;height:auto;" /></p>')
            inner = render_runs(p).strip()
            if not inner:
                continue
            style_name = (p.style.name or "") if p.style else ""
            lower = style_name.lower()
            if lower == "title":
                blocks.append(f"<h1>{inner}</h1>")
            elif lower == "subtitle":
                blocks.append(f"<h2>{inner}</h2>")
            elif lower.startswith("heading "):
                try:
                    lvl = max(1, min(6, int(lower.split()[-1])))
                except ValueError:
                    lvl = 2
                blocks.append(f"<h{lvl}>{inner}</h{lvl}>")
            elif "list" in lower or (p._p.pPr is not None and p._p.pPr.numPr is not None):
                blocks.append(f"<ul><li>{inner}</li></ul>")
            else:
                blocks.append(f"<p>{inner}</p>")
        elif isinstance(child, CT_Tbl):
            tbl = Table(child, document)
            rows_html = []
            for r_idx, row in enumerate(tbl.rows):
                tag = "th" if r_idx == 0 else "td"
                cells = "".join(f"<{tag}>{html.escape(c.text.strip())}</{tag}>" for c in row.cells)
                rows_html.append(f"<tr>{cells}</tr>")
            blocks.append(f"<table>{''.join(rows_html)}</table>")

    return f"""<!doctype html>
<html><head><meta charset="utf-8" /><title>{html.escape(path.stem)}</title>
<style>
  @page {{ size: A4; margin: 18mm; }}
  body {{ font-family: 'Segoe UI', system-ui, sans-serif; color: #1a1a1a; line-height: 1.55; font-size: 11pt; margin: 0; }}
  h1, h2, h3, h4 {{ margin: 14px 0 6px; color: #111; }}
  p {{ margin: 0 0 8px; }}
  ul {{ margin: 0 0 8px 18px; padding: 0; }}
  table {{ border-collapse: collapse; width: 100%; margin: 10px 0; font-size: 10pt; }}
  th, td {{ border: 1px solid #cbd5e1; padding: 6px 8px; text-align: left; vertical-align: top; }}
  th {{ background: #f1f5f9; font-weight: 600; }}
</style></head><body>{''.join(blocks)}</body></html>"""


def _pptx_to_html(path: Path) -> str:
    from pptx import Presentation
    from pptx.enum.shapes import MSO_SHAPE_TYPE

    deck = Presentation(str(path))
    slides_html: list[str] = []

    for idx, slide in enumerate(deck.slides, start=1):
        title_shape = slide.shapes.title
        title = title_shape.text.strip() if title_shape and title_shape.has_text_frame else f"Slide {idx}"
        body_parts: list[str] = [f"<h2>{html.escape(title)}</h2>"]

        for shape in slide.shapes:
            if shape == title_shape:
                continue
            if shape.shape_type == MSO_SHAPE_TYPE.PICTURE:
                try:
                    img = shape.image
                    b64 = base64.b64encode(img.blob).decode("ascii")
                    body_parts.append(f'<div class="img"><img src="data:{img.content_type};base64,{b64}" /></div>')
                except Exception:
                    pass
            elif shape.has_text_frame:
                items = []
                for p in shape.text_frame.paragraphs:
                    txt = html.escape(p.text.strip())
                    if txt:
                        lvl = max(0, int(getattr(p, "level", 0) or 0))
                        items.append(f'<li style="margin-left:{lvl * 18}px">{txt}</li>')
                if items:
                    body_parts.append(f"<ul>{''.join(items)}</ul>")
            elif shape.has_table:
                rows_html = []
                for r_idx, row in enumerate(shape.table.rows):
                    tag = "th" if r_idx == 0 else "td"
                    cells = "".join(f"<{tag}>{html.escape(c.text.strip())}</{tag}>" for c in row.cells)
                    rows_html.append(f"<tr>{cells}</tr>")
                body_parts.append(f"<table>{''.join(rows_html)}</table>")

        slides_html.append(f'<section class="slide">{"".join(body_parts)}<div class="num">{idx} / {len(deck.slides)}</div></section>')

    return f"""<!doctype html>
<html><head><meta charset="utf-8" /><title>{html.escape(path.stem)}</title>
<style>
  @page {{ size: 13.333in 7.5in; margin: 0; }}
  body {{ margin: 0; font-family: 'Segoe UI', system-ui, sans-serif; color: #111827; background: #fff; }}
  .slide {{ position: relative; box-sizing: border-box; width: 100vw; height: 100vh; padding: 48px 60px; page-break-after: always; overflow: hidden; display: flex; flex-direction: column; gap: 14px; border-bottom: 1px solid #e5e7eb; }}
  .slide:last-child {{ page-break-after: auto; }}
  h2 {{ margin: 0 0 8px; font-size: 28px; color: #0f172a; border-bottom: 2px solid #e2e8f0; padding-bottom: 8px; }}
  ul {{ margin: 0; padding-left: 20px; font-size: 18px; line-height: 1.5; }}
  li {{ margin-bottom: 6px; }}
  .img img {{ max-width: 100%; max-height: 360px; object-fit: contain; }}
  table {{ border-collapse: collapse; width: 100%; font-size: 14px; }}
  th, td {{ border: 1px solid #cbd5e1; padding: 6px 10px; text-align: left; }}
  th {{ background: #f1f5f9; }}
  .num {{ position: absolute; right: 28px; bottom: 18px; font-size: 12px; color: #64748b; }}
</style></head><body>{''.join(slides_html)}</body></html>"""


def office_to_pdf_or_html(path: Path) -> dict[str, str]:
    """Rule-based conversion of .docx/.pptx to PDF (LibreOffice) or HTML fallback for Electron printToPDF."""
    suffix = path.suffix.lower()
    if suffix not in {".docx", ".pptx"}:
        raise UnsupportedDocument(f"Only .docx and .pptx can be imported as PDF (got {suffix or path.name}).")

    with tempfile.TemporaryDirectory() as tmp:
        tmp_dir = Path(tmp)
        lo_pdf = _convert_via_libreoffice(path, tmp_dir)
        if lo_pdf is not None:
            return {"pdf_base64": base64.b64encode(lo_pdf.read_bytes()).decode("ascii"), "engine": "libreoffice"}

    rendered = _docx_to_html(path) if suffix == ".docx" else _pptx_to_html(path)
    return {"html": rendered, "engine": "html"}
