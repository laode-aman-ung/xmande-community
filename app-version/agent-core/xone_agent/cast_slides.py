"""Turn a presentation file into slides a TV can show.

- Markdown decks (``.md``): slides separated by a line ``---``; a line starting ``Note:``
  begins that slide's speaker notes (shown in XMANDE, never on the TV). This is the format the
  Assistant writes when it makes a presentation.
- PDF: each page rendered to a PNG (pypdfium2).
- PowerPoint (``.pptx``): exported to PNGs by PowerPoint itself when it's installed, else
  via LibreOffice → PDF, else a plain text version of each slide (titles and bullets).
  Speaker notes come from the file in every case.

A slide is HTML (Markdown/text) or a PNG file in the cast's own folder.
"""

from __future__ import annotations

import html
import re
import shutil
import subprocess
import sys
from dataclasses import dataclass
from pathlib import Path

MAX_SLIDES = 200
SUFFIXES = (".md", ".markdown", ".pdf", ".pptx")


@dataclass
class Slide:
    html: str = ""
    image: str = ""  # file name inside the cast folder
    notes: str = ""


class SlideError(RuntimeError):
    """The file couldn't be turned into slides."""


# --- Markdown ---

def _inline(text: str) -> str:
    out = html.escape(text, quote=True)
    out = re.sub(r"!\[([^\]]*)\]\((https?://[^)\s]+)\)", r'<img alt="\1" src="\2">', out)
    out = re.sub(r"\*\*(.+?)\*\*", r"<strong>\1</strong>", out)
    out = re.sub(r"(?<!\*)\*(?!\s)(.+?)(?<!\s)\*(?!\*)", r"<em>\1</em>", out)
    out = re.sub(r"`([^`]+)`", r"<code>\1</code>", out)
    return out


def markdown_slide(body: str) -> str:
    """A small, safe Markdown subset: headings, bullets, numbered lists, quotes, paragraphs,
    bold/italic/code and http(s) images. Everything else is escaped text."""
    parts: list[str] = []
    list_tag: str | None = None
    para: list[str] = []

    def flush_para() -> None:
        if para:
            parts.append(f"<p>{_inline(' '.join(para))}</p>")
            para.clear()

    def close_list() -> None:
        nonlocal list_tag
        if list_tag:
            parts.append(f"</{list_tag}>")
            list_tag = None

    for raw in body.splitlines():
        line = raw.rstrip()
        stripped = line.strip()
        bullet = re.match(r"^\s*[-*+]\s+(.*)$", line)
        number = re.match(r"^\s*\d+[.)]\s+(.*)$", line)
        heading = re.match(r"^(#{1,3})\s+(.*)$", stripped)
        if not stripped:
            flush_para()
            close_list()
        elif heading:
            flush_para()
            close_list()
            level = len(heading.group(1))
            parts.append(f"<h{level}>{_inline(heading.group(2))}</h{level}>")
        elif bullet or number:
            flush_para()
            tag = "ul" if bullet else "ol"
            if list_tag != tag:
                close_list()
                parts.append(f"<{tag}>")
                list_tag = tag
            parts.append(f"<li>{_inline((bullet or number).group(1))}</li>")  # type: ignore[union-attr]
        elif stripped.startswith(">"):
            flush_para()
            close_list()
            parts.append(f"<blockquote>{_inline(stripped.lstrip('> '))}</blockquote>")
        else:
            close_list()
            para.append(stripped)
    flush_para()
    close_list()
    return "\n".join(parts)


def from_markdown(text: str) -> list[Slide]:
    chunks = re.split(r"^\s*---+\s*$", text.replace("\r\n", "\n"), flags=re.MULTILINE)
    slides: list[Slide] = []
    for chunk in chunks:
        if not chunk.strip():
            continue
        body, notes = chunk, ""
        m = re.search(r"^\s*notes?:\s*", chunk, flags=re.IGNORECASE | re.MULTILINE)
        if m:
            body, notes = chunk[: m.start()], chunk[m.end():].strip()
        slides.append(Slide(html=markdown_slide(body), notes=notes))
    return slides


# --- PDF ---

def from_pdf(path: Path, out_dir: Path, prefix: str = "slide") -> list[Slide]:
    import pypdfium2 as pdfium

    try:
        pdf = pdfium.PdfDocument(str(path))
    except Exception as exc:  # noqa: BLE001 - pdfium raises its own error types
        raise SlideError(f"Can't open {path.name} as a PDF: {exc}") from exc
    slides: list[Slide] = []
    try:
        for i in range(min(len(pdf), MAX_SLIDES)):
            page = pdf[i]
            width = page.get_width() or 1
            image = page.render(scale=1920 / width).to_pil()
            name = f"{prefix}{i + 1:03d}.png"
            image.save(out_dir / name)
            slides.append(Slide(image=name))
    finally:
        pdf.close()
    return slides


# --- PowerPoint ---

def _pptx_notes_and_text(path: Path) -> list[tuple[str, str, list[str]]]:
    """(title, notes, other text lines) per slide."""
    from pptx import Presentation

    out = []
    for slide in Presentation(str(path)).slides:
        title = ""
        lines: list[str] = []
        for shape in slide.shapes:
            if not getattr(shape, "has_text_frame", False) or not shape.text_frame.text.strip():
                continue
            if shape == getattr(slide.shapes, "title", None):
                title = shape.text_frame.text.strip()
            else:
                lines += [p.text.strip() for p in shape.text_frame.paragraphs if p.text.strip()]
        notes = slide.notes_slide.notes_text_frame.text.strip() if slide.has_notes_slide and slide.notes_slide.notes_text_frame else ""
        out.append((title, notes, lines))
    return out


def _export_with_powerpoint(path: Path, out_dir: Path) -> list[str]:
    """PNG per slide via PowerPoint (Windows, if installed). Empty when it isn't available."""
    if sys.platform != "win32":
        return []
    target = out_dir / "pp"
    target.mkdir(exist_ok=True)
    src = str(path.resolve()).replace("'", "''")
    dst = str(target.resolve()).replace("'", "''")
    ps = (
        "$ErrorActionPreference='Stop'; $pp = New-Object -ComObject PowerPoint.Application; "
        f"try {{ $p = $pp.Presentations.Open('{src}', $true, $true, $false); $p.Export('{dst}', 'PNG', 1920, 1080); $p.Close() }} "
        "finally { $pp.Quit() }"
    )
    try:
        subprocess.run(["powershell", "-NoProfile", "-NonInteractive", "-Command", ps], capture_output=True, timeout=180, check=True)
    except (subprocess.SubprocessError, OSError):
        return []
    files = sorted(target.glob("*.PNG"), key=lambda p: int(re.sub(r"\D", "", p.stem) or 0)) or sorted(target.glob("*.png"))
    return [f"pp/{f.name}" for f in files]


def _export_with_libreoffice(path: Path, out_dir: Path) -> Path | None:
    soffice = shutil.which("soffice") or shutil.which("soffice.exe")
    for guess in (r"C:\Program Files\LibreOffice\program\soffice.exe", r"C:\Program Files (x86)\LibreOffice\program\soffice.exe"):
        if not soffice and Path(guess).is_file():
            soffice = guess
    if not soffice:
        return None
    try:
        subprocess.run([soffice, "--headless", "--convert-to", "pdf", "--outdir", str(out_dir), str(path)], capture_output=True, timeout=180, check=True)
    except (subprocess.SubprocessError, OSError):
        return None
    pdf = out_dir / (path.stem + ".pdf")
    return pdf if pdf.is_file() else None


def pptx_to_pdf(path: Path, out_dir: Path) -> Path | None:
    """A PDF of a PowerPoint file (PowerPoint, else LibreOffice), so XMANDE's PDF viewer can show it."""
    out_dir.mkdir(parents=True, exist_ok=True)
    target = out_dir / (path.stem + ".pdf")
    if sys.platform == "win32":
        src = str(path.resolve()).replace("'", "''")
        dst = str(target.resolve()).replace("'", "''")
        ps = (
            "$ErrorActionPreference='Stop'; $pp = New-Object -ComObject PowerPoint.Application; "
            f"try {{ $p = $pp.Presentations.Open('{src}', $true, $true, $false); $p.SaveAs('{dst}', 32); $p.Close() }} "
            "finally { $pp.Quit() }"
        )
        try:
            subprocess.run(["powershell", "-NoProfile", "-NonInteractive", "-Command", ps], capture_output=True, timeout=180, check=True)
        except (subprocess.SubprocessError, OSError):
            pass
        if target.is_file():
            return target
    return _export_with_libreoffice(path, out_dir)


def from_pptx(path: Path, out_dir: Path) -> tuple[list[Slide], str]:
    """Slides and how they were made: "powerpoint", "libreoffice" or "text"."""
    info = _pptx_notes_and_text(path)
    images = _export_with_powerpoint(path, out_dir)
    how = "powerpoint"
    if not images:
        pdf = _export_with_libreoffice(path, out_dir)
        if pdf:
            images = [s.image for s in from_pdf(pdf, out_dir)]
            how = "libreoffice"
    if images:
        slides = [Slide(image=img, notes=info[i][1] if i < len(info) else "") for i, img in enumerate(images[:MAX_SLIDES])]
        return slides, how
    slides = []
    for title, notes, lines in info[:MAX_SLIDES]:
        body = (f"# {title}\n\n" if title else "") + "\n".join(f"- {line}" for line in lines)
        slides.append(Slide(html=markdown_slide(body), notes=notes))
    return slides, "text"


def load(path: Path, out_dir: Path) -> tuple[list[Slide], str]:
    """Slides for any supported file, and how they were made."""
    suffix = path.suffix.lower()
    if suffix not in SUFFIXES:
        raise SlideError(f"XMANDE can show {', '.join(SUFFIXES)} files as slides, not {suffix or 'this file'}.")
    if not path.is_file():
        raise SlideError(f"{path} doesn't exist.")
    out_dir.mkdir(parents=True, exist_ok=True)
    if suffix in (".md", ".markdown"):
        slides, how = from_markdown(path.read_text(encoding="utf-8", errors="replace")), "markdown"
    elif suffix == ".pdf":
        slides, how = from_pdf(path, out_dir), "pdf"
    else:
        slides, how = from_pptx(path, out_dir)
    if not slides:
        raise SlideError(f"{path.name} has no slides.")
    return slides[:MAX_SLIDES], how
