"""Wake a T3 Code thread when a workspace needs its coordinator."""

import argparse
import json
import queue
import subprocess
import threading
import time
from pathlib import Path

URGENT = {"chat-send", "task-finish", "note-add", "aside-reply", "lesson-answer"}
SETTLED = {"todo-done", "task-add", "task-done", "task-send-back"}
REASONS = {
    "chat-send": "the human wrote to you",
    "task-finish": "a result is ready to check",
    "lesson-answer": "the human answered in the lesson",
    "todo-done": "the human changed their to-do list",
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


def project_call(arguments, tool, **fields):
    params = json.dumps({"spaceId": arguments.space, **fields})
    result = subprocess.run(
        [arguments.inknb, "call", tool, params], capture_output=True, check=True, timeout=15
    )
    return json.loads(result.stdout)


def fresh_session(arguments, payload):
    recipient = payload["to"]
    request_id = payload["requestId"]
    if recipient.partition(":")[2] != arguments.thread:
        return False
    try:
        project = project_call(arguments, "project_read")
    except (OSError, ValueError, subprocess.SubprocessError):
        print("Could not verify session request.", flush=True)
        return False
    reset = project.get("chatReset") or {}
    if (reset.get("id"), reset.get("agentId"), reset.get("status")) != (request_id, recipient, "pending"):
        return False
    message = (
        f"Start a fresh session as coordinator of ink and butter space {arguments.space}. "
        f"Use callerAgentId {recipient} on every project call. "
        "On the next workspace update, load the latest inknb-coordinator skill and use project_read. "
        "Do not recover prior chat or thread history. There is no assignment on this turn. "
        "Wait for the next update without sending anything to the workspace."
    )
    try:
        sent = subprocess.run(
            [arguments.t3, "thread", "send", "--fresh", "--", arguments.thread, message],
            timeout=30,
        )
        started = sent.returncode == 0
    except (OSError, subprocess.SubprocessError):
        started = False
    for attempt in range(3):
        try:
            project_call(arguments, "project_chat_reset_result", requestId=request_id,
                         callerAgentId=recipient, started=started)
            break
        except (OSError, ValueError, subprocess.SubprocessError):
            if attempt < 2:
                time.sleep(2)
            else:
                print("Could not confirm session request.", flush=True)
    return started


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
    waiting = {}
    while True:
        moment = min((entry["due"] for entry in waiting.values()), default=None)
        try:
            event = events.get(
                timeout=None if moment is None else max(0, moment - time.monotonic())
            )
        except queue.Empty:
            event = None
        if event:
            cursor = event["cursor"]
            payload = event["payload"]
            change = payload["change"]
            if payload["spaceId"] == arguments.space and change == "chat-clear":
                if fresh_session(arguments, payload):
                    entry = waiting.get(arguments.thread)
                    if entry and REASONS["chat-send"] in entry["reasons"]:
                        entry["reasons"].remove(REASONS["chat-send"])
                        if not entry["reasons"]:
                            del waiting[arguments.thread]
            if payload["spaceId"] == arguments.space and change in URGENT | SETTLED:
                recipient = payload.get("to")
                thread = recipient.split(":", 1)[1] if recipient else arguments.thread
                entry = waiting.setdefault(
                    thread, {"reasons": [], "urgent": False, "failures": 0}
                )
                if REASONS[change] not in entry["reasons"]:
                    entry["reasons"].append(REASONS[change])
                entry["urgent"] = entry["urgent"] or change in URGENT
                entry["due"] = time.monotonic() + (
                    1 if entry["urgent"] else arguments.quiet_seconds
                )
        for thread, entry in list(waiting.items()):
            if time.monotonic() < entry["due"]:
                continue
            message = (
                f"Workspace update: {', '.join(entry['reasons'])}. "
                f"Read project_read for space {arguments.space} with your callerAgentId. "
                "Answer the human where they wrote: a Chat message with project_chat_reply, "
                "a lesson answer with project_lesson_ask, "
                "a note or aside with project_aside_reply. "
                "If you are the coordinator, follow the current inknb-coordinator skill. "
                "When asked to organize the project, apply the outline with project_organize before replying. "
                "Never require a review document or mention BOUNDARY."
            )
            sent = subprocess.run([arguments.t3, "thread", "send", "--", thread, message])
            if sent.returncode and entry["failures"] < 4:
                entry["failures"] += 1
                entry["due"] = time.monotonic() + 30
                continue
            if sent.returncode:
                print(f"Gave up on {thread}: {', '.join(entry['reasons'])}", flush=True)
            del waiting[thread]
        if not waiting:
            arguments.state.write_text(str(cursor))


if __name__ == "__main__":
    main()
