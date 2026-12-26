import { useEffect, useState, useSyncExternalStore } from "react";
import { Button } from "react-aria-components";
import { pomodoroMinutes } from "./project";
import { workspace } from "./window-workspace";

export default function Pomodoro() {
  const state = useSyncExternalStore(
    workspace.subscribe,
    workspace.getSnapshot,
  );
  const endsAt = state.spaceRegistry?.pomodoro?.endsAt ?? null;
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!endsAt) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, [endsAt]);
  const seconds = endsAt
    ? Math.min(
        pomodoroMinutes * 60,
        Math.max(0, Math.ceil((Date.parse(endsAt) - now) / 1000)),
      )
    : pomodoroMinutes * 60;
  const running = endsAt !== null && seconds > 0;
  return (
    <div className="pomodoro">
      <span
        role="timer"
        aria-label="Pomodoro"
        data-finished={seconds === 0 || undefined}
      >
        {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}
      </span>
      <Button
        className="text-button"
        data-inknb-control="pomodoro.toggle"
        onPress={() =>
          void workspace
            .request({ kind: "pomodoro", running: !running })
            .catch((error) => workspace.fail(error))
        }
      >
        {running ? "Stop timer" : "Start timer"}
      </Button>
    </div>
  );
}
