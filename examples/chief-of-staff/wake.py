"""Wake a T3 Code thread when a workspace needs its chief of staff."""

import argparse
import json
import queue
import subprocess
import threading
import time
from pathlib import Path

URGENT = {"chat-send", "task-finish"}
SETTLED = {"task-add", "task-done", "task-send-back", "note-add", "aside-reply"}
REASONS = {
    "chat-send": "the human wrote to you",
    "task-finish": "a result is ready to check",
    "task-add": "the human added a task",
    "task-done": "the human marked a task done",
    "task-send-back": "the human sent a result back",
    "note-add": "the human left a note on an item",
    "aside-reply": "the human answered an aside",
}


def follow(arguments, cursor, events):
    while True:
        watch = subprocess.Popen(
            [arguments.inknb, "watch", "--after", str(cursor), "--kinds", "project.changed"],
            stdout=subprocess.PIPE,
            text=True,
        )
        for line in watch.stdout:
            event = json.loads(line)
            cursor = event["cursor"]
            events.put(event)
        watch.wait()
        time.sleep(5)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--space", required=True)
    parser.add_argument("--thread", required=True)
    parser.add_argument("--state", required=True, type=Path)
    parser.add_argument("--inknb", default="/Applications/ink and butter.app/Contents/MacOS/inknb")
    parser.add_argument("--t3", default="t3")
    parser.add_argument("--quiet-seconds", type=float, default=90)
    arguments = parser.parse_args()

    cursor = int(arguments.state.read_text()) if arguments.state.exists() else 0
    events = queue.Queue()
    threading.Thread(target=follow, args=(arguments, cursor, events), daemon=True).start()
    pending = []
    due = None
    urgent = False
    while True:
        try:
            event = events.get(timeout=None if due is None else max(0, due - time.monotonic()))
        except queue.Empty:
            event = None
        if event:
            cursor = event["cursor"]
            payload = event["payload"]
            change = payload["change"]
            if payload["spaceId"] == arguments.space and change in URGENT | SETTLED:
                if REASONS[change] not in pending:
                    pending.append(REASONS[change])
                urgent = urgent or change in URGENT
                due = time.monotonic() + (1 if urgent else arguments.quiet_seconds)
        if pending and time.monotonic() >= due:
            message = f"Workspace update: {', '.join(pending)}. Follow your brief."
            sent = subprocess.run([arguments.t3, "thread", "send", arguments.thread, message])
            if sent.returncode:
                due = time.monotonic() + 30
                continue
            pending = []
            due = None
            urgent = False
        if not pending:
            arguments.state.write_text(str(cursor))


if __name__ == "__main__":
    main()
