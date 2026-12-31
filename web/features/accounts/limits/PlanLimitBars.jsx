import React from "react";
import { formatNumber } from "../../../lib/i18n/index.js";
import { planLimitsCopy as copy } from "../../../lib/i18n/messages/plan-limits.js";
import {
  accountLimitRows,
  accountNotice,
  limitAccountName,
  readAgo,
} from "./plan-limits-view.js";
import "./plan-limits.css";

const percentText = (percent) => formatNumber(percent / 100, { style: "percent" });

/**
 * One account's plan limits (an entry of GET /api/accounts/limits) as a bar each, and
 * below them why values are missing or how old they are. `showAge` names the age of
 * current values too, for a place that does not show it otherwise.
 */
export default function PlanLimitBars({ account, now, showAge = false }) {
  const rows = accountLimitRows(account, now);
  const notice = accountNotice(account, now);
  const line = notice || (showAge ? readAgo(account.checkedAt, now) : "");
  const attention = account.state === "stale" || account.state === "unreadable";
  return (
    <ul className="plan-limit-rows">
      {rows.map(({ id, label, percent, tone, note }) => (
        <li key={id} className={`plan-limit-row is-${tone}`}>
          <span className="plan-limit-label">{label}</span>
          <span
            className="plan-limit-bar"
            role="meter"
            aria-label={copy.meter(limitAccountName(account), label)}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={percent}
            aria-valuetext={[percentText(percent), note].filter(Boolean).join(", ")}
          >
            <i style={{ width: `${percent}%` }} />
          </span>
          <strong>{percentText(percent)}</strong>
          <span className="plan-limit-note">{note}</span>
        </li>
      ))}
      {line && (
        <li className={`plan-limit-notice ${attention ? "is-warn" : ""}`}>{line}</li>
      )}
    </ul>
  );
}
