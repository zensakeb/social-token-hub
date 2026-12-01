"use client";

import { useCallback, useEffect, useRef, useState } from "react";

export const IDLE_TIMEOUT_MS = 5 * 60 * 1000; // 300,000 ms (5 minutes)
export const WARNING_THRESHOLD_MS = 4 * 60 * 1000 + 30 * 1000; // 270,000 ms (4m 30s)
const ACTIVITY_THROTTLE_MS = 5 * 1000; // 5 seconds
const PING_INTERVAL_MS = 60 * 1000; // 60 seconds

export const LAST_ACTIVITY_STORAGE_KEY = "sth_last_activity";
export const LOGOUT_BROADCAST_KEY = "sth_idle_logout_at";

export function clearIdleSessionStorage(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(LAST_ACTIVITY_STORAGE_KEY);
  } catch {
    // Ignore storage access restrictions
  }
}

export function shouldTriggerLogoutOnPingStatus(status: number): boolean {
  return status === 401;
}

interface IdleLogoutGuardProps {
  onIdleLogout: () => void | Promise<void>;
}

export function IdleLogoutGuard({ onIdleLogout }: IdleLogoutGuardProps) {
  const [secondsRemaining, setSecondsRemaining] = useState<number | null>(null);
  const [stayingLoggedIn, setStayingLoggedIn] = useState(false);

  const lastActivityRef = useRef<number>(0);
  const lastThrottleRef = useRef<number>(0);
  const lastPingRef = useRef<number>(0);
  const loggingOutRef = useRef<boolean>(false);
  const onIdleLogoutRef = useRef(onIdleLogout);

  useEffect(() => {
    onIdleLogoutRef.current = onIdleLogout;
  }, [onIdleLogout]);

  const readStoredActivity = useCallback((): number => {
    try {
      const raw = window.localStorage.getItem(LAST_ACTIVITY_STORAGE_KEY);
      if (!raw) return 0;
      const parsed = Number(raw);
      return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
    } catch {
      return 0;
    }
  }, []);

  const writeStoredActivity = useCallback((ts: number) => {
    try {
      window.localStorage.setItem(LAST_ACTIVITY_STORAGE_KEY, String(ts));
    } catch {
      // Ignore storage access restrictions
    }
  }, []);

  const triggerLogout = useCallback(async (source: "idle" | "cross_tab") => {
    if (loggingOutRef.current) return;
    loggingOutRef.current = true;
    setSecondsRemaining(null);

    if (source === "idle") {
      try {
        window.localStorage.setItem(LOGOUT_BROADCAST_KEY, String(Date.now()));
        window.localStorage.removeItem(LAST_ACTIVITY_STORAGE_KEY);
      } catch {
        // Ignore storage access restrictions
      }
      await fetch("/api/auth/logout", { method: "POST" }).catch(() => {});
    } else {
      clearIdleSessionStorage();
    }

    await onIdleLogoutRef.current();
  }, []);

  const sendPing = useCallback(
    async (force = false) => {
      if (loggingOutRef.current) return;
      const now = Date.now();
      if (!force && now - lastPingRef.current < PING_INTERVAL_MS) {
        return;
      }
      lastPingRef.current = now;

      try {
        const res = await fetch("/api/auth/ping", {
          method: "POST",
          cache: "no-store",
        });
        if (shouldTriggerLogoutOnPingStatus(res.status)) {
          await triggerLogout("idle");
        }
      } catch {
        // Ignore transient network errors; next check or ping will retry
      }
    },
    [triggerLogout]
  );

  const recordActivity = useCallback(
    (force = false) => {
      if (loggingOutRef.current) return;
      const now = Date.now();
      if (!force && now - lastThrottleRef.current < ACTIVITY_THROTTLE_MS) {
        return;
      }
      lastThrottleRef.current = now;
      lastActivityRef.current = now;
      writeStoredActivity(now);
      setSecondsRemaining(null);
      void sendPing(force);
    },
    [sendPing, writeStoredActivity]
  );

  const evaluateIdleState = useCallback(() => {
    if (loggingOutRef.current) return;
    const now = Date.now();
    const latest = Math.max(lastActivityRef.current, readStoredActivity());
    lastActivityRef.current = latest;

    const elapsed = now - latest;
    if (elapsed >= IDLE_TIMEOUT_MS) {
      void triggerLogout("idle");
      return;
    }

    if (elapsed >= WARNING_THRESHOLD_MS) {
      const remaining = Math.max(
        1,
        Math.ceil((IDLE_TIMEOUT_MS - elapsed) / 1000)
      );
      setSecondsRemaining(remaining);
    } else {
      setSecondsRemaining((prev) => (prev === null ? null : null));
    }
  }, [readStoredActivity, triggerLogout]);

  useEffect(() => {
    const now = Date.now();
    loggingOutRef.current = false;
    lastActivityRef.current = now;
    lastThrottleRef.current = now;
    lastPingRef.current = now;
    writeStoredActivity(now);

    const handleActivityEvent = () => {
      recordActivity(false);
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        evaluateIdleState();
      }
    };

    const handleFocus = () => {
      evaluateIdleState();
    };

    const handleStorage = (event: StorageEvent) => {
      if (event.key === LAST_ACTIVITY_STORAGE_KEY && event.newValue) {
        const parsed = Number(event.newValue);
        if (Number.isFinite(parsed) && parsed > 0) {
          lastActivityRef.current = Math.max(lastActivityRef.current, parsed);
          if (Date.now() - lastActivityRef.current < WARNING_THRESHOLD_MS) {
            setSecondsRemaining(null);
          }
        }
      } else if (event.key === LOGOUT_BROADCAST_KEY && event.newValue) {
        void triggerLogout("cross_tab");
      }
    };

    const activityEvents: Array<keyof WindowEventMap> = [
      "mousemove",
      "mousedown",
      "keydown",
      "scroll",
      "touchstart",
    ];

    for (const evt of activityEvents) {
      window.addEventListener(evt, handleActivityEvent, { passive: true });
    }
    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("focus", handleFocus);
    window.addEventListener("storage", handleStorage);

    const intervalId = window.setInterval(evaluateIdleState, 1000);

    return () => {
      for (const evt of activityEvents) {
        window.removeEventListener(evt, handleActivityEvent);
      }
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("focus", handleFocus);
      window.removeEventListener("storage", handleStorage);
      window.clearInterval(intervalId);
    };
  }, [evaluateIdleState, recordActivity, triggerLogout, writeStoredActivity]);

  async function handleStayLoggedIn() {
    setStayingLoggedIn(true);
    try {
      const now = Date.now();
      lastThrottleRef.current = now;
      lastActivityRef.current = now;
      writeStoredActivity(now);
      setSecondsRemaining(null);
      await sendPing(true);
    } finally {
      setStayingLoggedIn(false);
    }
  }

  if (secondsRemaining === null) {
    return null;
  }

  return (
    <div
      role="alert"
      aria-live="assertive"
      className="fixed inset-x-0 top-4 z-50 mx-auto flex max-w-xl flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-300 bg-amber-50/95 px-5 py-3.5 text-xs font-medium text-amber-950 shadow-lg backdrop-blur-md"
    >
      <div className="flex items-center gap-2.5">
        <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-amber-200 text-xs font-bold text-amber-900">
          !
        </span>
        <span>
          For your security, you will be logged out in{" "}
          <strong className="font-mono font-bold tabular-nums">
            {secondsRemaining}
          </strong>{" "}
          seconds due to inactivity.
        </span>
      </div>
      <button
        type="button"
        disabled={stayingLoggedIn}
        onClick={() => void handleStayLoggedIn()}
        className="shrink-0 rounded-xl bg-amber-900 px-3.5 py-2 text-xs font-semibold text-white shadow-xs transition hover:bg-amber-800 disabled:opacity-50"
      >
        {stayingLoggedIn ? "Extending..." : "Stay Logged In"}
      </button>
    </div>
  );
}
