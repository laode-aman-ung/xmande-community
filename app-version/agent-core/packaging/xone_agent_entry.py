"""Entry point for the bundled agent-core executable (built by desktop's build:backends)."""

import faulthandler
import os
import sys
from pathlib import Path

os.environ.setdefault("KMP_DUPLICATE_LIB_OK", "TRUE")

# Native libraries (ONNX Runtime, CTranslate2, OpenCV) can crash the process without a
# Python traceback; this prints the stack of the crashing call to stderr (the app's log).
faulthandler.enable()

if len(sys.argv) >= 5 and sys.argv[1] == "--tts-worker":
    from xone_agent import tts

    _, _, text, lang, out_path = sys.argv[:5]
    wav = tts.synthesize(text, lang or None)
    Path(out_path).write_bytes(wav)
    sys.exit(0)

from xone_agent.server import main  # noqa: E402

if __name__ == "__main__":
    main()
