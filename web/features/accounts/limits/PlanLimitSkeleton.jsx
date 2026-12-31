import React from "react";
import Skeleton from "../../../components/Skeleton.jsx";
import "./plan-limits.css";

/** `lines` placeholder rows, each as high as a limit or a notice of PlanLimitBars. */
export default function PlanLimitSkeleton({ lines }) {
  return (
    <ul className="plan-limit-rows">
      {Array.from({ length: lines }, (_, index) => (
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
  );
}
