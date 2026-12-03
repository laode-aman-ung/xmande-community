"""Short, contextual titles for Assistant threads.

The model is asked for the conversation's topic as a 2-5 word phrase in the user's own
language, and the answer is cleaned up (no "Title:", quotes, markdown, thinking blocks,
CamelCase or trailing punctuation). When there is no topic yet (a greeting, small talk) the
model answers NONE and the title stays as it is, so XMANDE can try again on a later turn.
"""

from __future__ import annotations

import re

MAX_WORDS = 6
MAX_CHARS = 42

PROMPT = """You name chat threads in an assistant app.
Write a short title (2 to 5 words) for the TOPIC of the conversation below.

Rules:
- Use the same language as the user's messages (Indonesian stays Indonesian, English stays English).
- A topic phrase, like a document name a person would pick. Not a sentence, not a question.
- No greeting, no "Title:", no quotes, no colon, no emoji, no trailing punctuation.
- Capitalize only the first word and proper names.
- If there is no real topic yet (only a greeting, thanks or small talk), answer exactly: NONE

Examples:
User: tolong cek kenapa laptop saya lambat sekali hari ini → Laptop lambat
User: buat presentasi 15 menit tentang bahaya narkoba lalu tampilkan di TV → Presentasi bahaya narkoba
User: Write a python script that renames my jpg files by EXIF date → Rename photos by EXIF date
User: kirim email ke Budi soal rapat besok jam 9 → Email rapat ke Budi
User: hi → NONE
User: makasih ya → NONE

Conversation:
{conversation}

Title:"""

_THINK = re.compile(r"<think>.*?</think>", re.DOTALL | re.IGNORECASE)
_PREFIX = re.compile(r"^(?:title|judul|thread title|topic|topik)\s*[:：\-–]\s*", re.IGNORECASE)
_TRAILING = re.compile(r"[\s.!?:;,…\-–—]+$")
_EMOJI = re.compile("[\U0001F300-\U0001FAFF☀-➿]")
_CAMEL = re.compile(r"(?<=[a-z0-9])(?=[A-Z])")


def build_prompt(user_message: str, assistant_message: str = "") -> str:
    user = " ".join(user_message.split())[:600]
    lines = [f"User: {user}"]
    if assistant_message.strip():
        lines.append(f"Assistant: {' '.join(assistant_message.split())[:400]}")
    return PROMPT.format(conversation="\n".join(lines))


def clean(raw: str) -> str:
    """The model's answer as a title, or "" when there's no usable topic."""
    text = _THINK.sub("", raw or "")
    line = next((ln.strip() for ln in text.splitlines() if ln.strip()), "")
    line = line.replace("**", "").replace("__", "").replace("#", "").strip()
    line = _PREFIX.sub("", line)
    line = line.strip(" \"'`“”‘’«»*")
    line = _EMOJI.sub("", line)
    line = _TRAILING.sub("", line).strip()
    if not line or line.upper().startswith("NONE"):
        return ""
    # "RenameJPGsByExifDate" -> "Rename JPGs By Exif Date"
    if " " not in line and len(re.findall(r"[A-Z]", line)) >= 3:
        line = _CAMEL.sub(" ", line)
    if ":" in line:  # "Script: rename photos" -> "Script rename photos" reads oddly; keep the part after
        head, _, tail = line.partition(":")
        line = tail.strip() if len(tail.split()) >= 2 else head.strip()
    words = line.split()
    if len(words) > 9:  # a sentence, not a title
        return ""
    line = " ".join(words[:MAX_WORDS])
    if len(line) > MAX_CHARS:
        line = line[:MAX_CHARS].rsplit(" ", 1)[0]
    line = _TRAILING.sub("", line).strip()
    return line[:1].upper() + line[1:] if line else ""
