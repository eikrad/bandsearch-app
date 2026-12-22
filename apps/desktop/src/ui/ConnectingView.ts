import type { ConnectingHandlers, ConnectingViewProps } from "./viewTypes.js";
import { createRoot } from "react-dom/client";
import * as React from "react";
import { t } from "../i18n/i18n.js";

const palette = {
  pageBg: "#0d0f14",
  textPrimary: "#f0f4f8",
  textSecondary: "#8896a8",
};

/** After this many attempts the wait is long enough to deserve acknowledging. */
const LONG_WAIT_AFTER_ATTEMPTS = 4;

/**
 * Shown while the API is being polled at startup, and when polling gave up.
 *
 * Exists because an unreachable API used to be indistinguishable from "auth is
 * switched off" (#155), which dropped the user into a chat where every request
 * then failed. A hosted instance that has spun down can take over a minute to answer, so
 * the honest thing is to say so and keep trying.
 */
export function ConnectingView({
  viewProps,
  handlers,
}: {
  viewProps: ConnectingViewProps;
  handlers: ConnectingHandlers;
}) {
  const configError = viewProps.state === "config-error";
  const waiting = viewProps.state === "waiting";
  const longWait = waiting && (viewProps.attempt ?? 1) >= LONG_WAIT_AFTER_ATTEMPTS;

  return React.createElement(
    "main",
    {
      className: "connection-page",
      role: waiting ? "status" : "alert",
      style: {
        backgroundColor: palette.pageBg,
        color: palette.textPrimary,
        minHeight: "100vh",
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        gap: "12px",
        textAlign: "center",
      },
    },
    React.createElement(
      "h1",
      { style: { fontSize: "15px", fontWeight: 700, letterSpacing: "-0.01em" } },
      configError ? t("connecting.configTitle") : waiting ? (longWait ? t("connecting.longWaitTitle") : t("connecting.waitingTitle")) : t("connecting.failedTitle"),
    ),
    React.createElement(
      "p",
      { style: { fontSize: "13px", color: palette.textSecondary, maxWidth: "36ch", lineHeight: 1.5 } },
      configError ? t("connecting.configBody") : waiting
        ? longWait
          ? t("connecting.longWaitBody")
          : t("connecting.waitingBody")
        : t("connecting.failedBody"),
    ),
    !waiting && React.createElement("button", {
      type: "button", className: "action-btn connection-choice", onClick: handlers.onRetry,
    }, t("connecting.retry")),
    (viewProps.state === "failed" || longWait) && handlers.onNavigateSettings && React.createElement("button", {
      type: "button", className: "action-btn connection-choice", onClick: handlers.onNavigateSettings,
    }, t("settings.title")),
  );
}

/** Native config failed before we had a safe base URL for an app or its clients. */
export function showConfigError(onRetry: () => void): void {
  const container = document.getElementById("root");
  if (!container) throw new Error("missing root container");
  createRoot(container).render(React.createElement(ConnectingView, {
    viewProps: { state: "config-error" },
    handlers: { onRetry },
  }));
}
