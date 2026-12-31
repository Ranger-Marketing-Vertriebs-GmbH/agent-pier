import React, { useRef } from "react";
import Button from "../../components/Button.jsx";
import ErrorMessage from "../../components/ErrorMessage.jsx";
import Skeleton, { SkeletonLabel } from "../../components/Skeleton.jsx";
import { isPlainClick } from "../../components/link-click.js";
import { usePageAction } from "../../app/page-action.js";
import { routePath } from "../../app/routes.js";
import { mediaQueries } from "../../lib/breakpoints.js";
import { planLimitsCopy as copy } from "../../lib/i18n/messages/plan-limits.js";
import useMediaQuery from "../../lib/useMediaQuery.js";
import PlanLimitBars from "../accounts/limits/PlanLimitBars.jsx";
import {
  limitAccountName,
  oldestCurrentRead,
  readAgo,
} from "../accounts/limits/plan-limits-view.js";
import { cliAccountRoute } from "../coding/accounts/cli-accounts.js";

function AccountName({ account, navigate }) {
  const route = cliAccountRoute(account.id);
  const name = limitAccountName(account);
  return (
    <a
      className="plan-limits-name"
      href={routePath(route)}
      title={name}
      onClick={(event) => {
        if (!isPlainClick(event)) return;
        event.preventDefault();
        navigate(route);
      }}
    >
      <span>{name}</span>
    </a>
  );
}

// One account with as many lines as the card had last time; stacked, its name is one.
function SkeletonLines({ lines, stacked }) {
  const rows = Math.max(1, stacked ? lines - 1 : lines);
  return (
    <div className="plan-limits-account">
      <span className="plan-limits-name">
        <span>
          <Skeleton width="10em" />
        </span>
      </span>
      <ul className="plan-limit-rows">
        {Array.from({ length: rows }, (_, index) => (
          <li key={index} className="plan-limit-row">
            <span className="plan-limit-label">
              <Skeleton width="5em" />
            </span>
            <span className="plan-limit-bar" />
            <strong>
              <Skeleton width="2.4em" />
            </strong>
            <span className="plan-limit-note">
              <Skeleton width="8em" />
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * The start page's plan limits of the signed-in Claude Code and Codex accounts:
 * `limits` from usePlanLimits, `shape` the number of lines the card had last time. It
 * shows only with an account to show; while loading, or when the limits cannot be read,
 * only where it was last time.
 */
export default function PlanLimitsCard({ limits, shape, navigate }) {
  const { accounts, loading, refreshing, error, now, refresh } = limits;
  const stacked = useMediaQuery(mediaQueries.tablet);
  const card = useRef(null);
  const shown = accounts ? accounts.length > 0 : shape > 0;
  // ⌘K "Overview › Plan limits"
  usePageAction(
    "plan-limits",
    () => {
      card.current?.scrollIntoView({ block: "center" });
      card.current?.focus({ preventScroll: true });
    },
    Boolean(accounts?.length),
  );
  if (!shown) return null;
  const readAt = accounts && oldestCurrentRead(accounts, now);
  return (
    <section
      ref={card}
      tabIndex={-1}
      className="start-card plan-limits-card"
      aria-labelledby="start-plan-limits-title"
      aria-busy={loading || undefined}
    >
      <div className="start-card-head">
        <div className="plan-limits-heading">
          <h2 id="start-plan-limits-title">{copy.title}</h2>
          {(loading || readAt) && (
            <span className="start-card-note">
              {loading ? <Skeleton width="8em" /> : readAgo(readAt, now)}
            </span>
          )}
        </div>
        <Button compact disabled={loading || refreshing} onClick={refresh}>
          {refreshing ? copy.refreshing : copy.refresh}
        </Button>
      </div>
      <ErrorMessage error={error} />
      {accounts ? (
        <ul className="plan-limits-accounts">
          {accounts.map((account) => (
            <li key={account.id} className="plan-limits-account">
              <AccountName account={account} navigate={navigate} />
              <PlanLimitBars account={account} now={now} />
            </li>
          ))}
        </ul>
      ) : loading ? (
        <>
          <SkeletonLabel />
          <SkeletonLines lines={shape} stacked={stacked} />
        </>
      ) : (
        <p className="start-empty">{copy.unavailable}</p>
      )}
    </section>
  );
}
