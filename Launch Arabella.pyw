import contextlib
import ctypes
from pathlib import Path
import traceback

from drill_server import main


if __name__ == "__main__":
    log_path = Path(__file__).with_name("data") / "launcher.log"
    try:
        log_path.parent.mkdir(exist_ok=True)
        with log_path.open("a", encoding="utf-8") as log:
            with contextlib.redirect_stdout(log), contextlib.redirect_stderr(log):
                try:
                    if main(["--open"]):
                        raise RuntimeError("Arabella did not start.")
                except Exception:
                    traceback.print_exc()
                    raise
    except Exception as error:
        ctypes.windll.user32.MessageBoxW(
            None, f"{error}\n\nDetails: {log_path}", "Arabella", 0x10
        )
