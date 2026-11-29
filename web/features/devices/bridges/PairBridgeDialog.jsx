import React, { useEffect, useId, useRef, useState } from "react";
import Checkbox from "../../../components/Checkbox.jsx";
import CodeBlock from "../../../components/CodeBlock.jsx";
import ErrorMessage from "../../../components/ErrorMessage.jsx";
import LearnMore from "../../../components/LearnMore.jsx";
import ListCard from "../../../components/ListCard.jsx";
import { RadioRow } from "../../../components/ListRow.jsx";
import Modal from "../../../components/Modal.jsx";
import { devicesCopy as copy } from "../../../lib/i18n/messages/devices.js";
import {
  addressLabel,
  androidTerms,
  countdown,
  pairCommand,
  pairingState,
  pairSteps,
  plainHttp,
} from "./bridge-view.js";

// The current time, once a second while `running`.
function useNow(running) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return undefined;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [running]);
  return now;
}

/**
 * "Pair a computer": makes a pairing code at once (POST /api/devices/bridges/pairing)
 * and shows the one command that installs, pairs and starts the bridge on the
 * computer with the phone, for the address the owner reached AgentPier on; the
 * other addresses (Tailscale, each LAN address in plain HTTP, this computer) are a
 * choice, and a LAN address says that the token travels unencrypted. Google's
 * terms for the platform tools are accepted here with a checkbox, which adds
 * `--accept-android-terms` to the command: the bridge downloads adb only then. The
 * code's countdown runs, and the dialog follows the topic `devices.bridges`: it
 * says "Paired" when the computer claimed the code and "Connected" once its bridge
 * is online, without a reload. `bridges` is useBridges.
 */
export default function PairBridgeDialog({ bridges, close }) {
  const { pairDialog: text } = copy;
  const [made, setMade] = useState(null);
  const [error, setError] = useState("");
  const [chosen, setChosen] = useState("");
  const [terms, setTerms] = useState(false);
  // Whether the topic listed the code since it was made: a code it no longer lists
  // ran out (or AgentPier restarted), one it did not list yet is just new.
  const listed = useRef(false);
  // The bridge that claimed the code, once seen: followed after the topic prunes it.
  const claimed = useRef(null);
  // Only the latest request's answer applies (a new code, a closed dialog).
  const attempt = useRef(0);
  const name = useId();
  const pair = bridges.pair;
  const make = () => {
    const mine = ++attempt.current;
    setError("");
    setMade(null);
    listed.current = false;
    claimed.current = null;
    pair()
      .then((answer) => {
        if (mine !== attempt.current || !answer?.code) return;
        setMade(answer);
        setChosen(answer.url);
      })
      .catch((failure) => {
        if (mine === attempt.current) setError(failure.message);
      });
  };
  // One code per opening of the dialog; a closed dialog takes no late answer.
  useEffect(() => {
    make();
    return () => {
      attempt.current += 1;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  if (made && bridges.codes.some((code) => code.id === made.id)) listed.current = true;
  const now = useNow(!!made);
  const state = made
    ? pairingState(bridges.codes, made, bridges.bridges, {
        now,
        listed: listed.current,
        claimed: claimed.current,
      })
    : null;
  if (state?.claimedBy) claimed.current = state.claimedBy;
  const addresses = made?.addresses ?? [];
  const address =
    addresses.find((entry) => entry.url === chosen) ??
    addresses[0] ??
    (made ? { url: made.url, command: made.command, via: "local" } : null);
  const { version, licence } = androidTerms();
  const status =
    state &&
    {
      waiting: text.states.waiting,
      paired: text.states.paired(state.bridge?.name ?? ""),
      connected: text.states.connected(state.bridge?.name ?? ""),
      expired: text.states.expired,
    }[state.state];
  const open = state?.state === "waiting";
  return (
    <Modal
      title={text.title}
      close={close}
      wide
      footer={
        <>
          {state?.state === "expired" && (
            <button type="button" className="button secondary" onClick={make}>
              {text.again}
            </button>
          )}
          <button
            type="button"
            className={`button ${state?.state === "connected" ? "primary" : "secondary"}`}
            onClick={close}
          >
            {text.done}
          </button>
        </>
      }
    >
      <p>{text.intro}</p>
      {!made && !error && <p role="status">{text.making}</p>}
      <ErrorMessage error={error} />
      {made && address && (
        <div className="bridge-pairing">
          {addresses.length > 1 && (
            <ListCard label={text.address}>
              {addresses.map((entry) => (
                <RadioRow
                  key={entry.url}
                  name={name}
                  value={entry.url}
                  label={addressLabel(entry)}
                  sub={entry.url}
                  checked={entry.url === address.url}
                  disabled={!open}
                  onChange={setChosen}
                />
              ))}
            </ListCard>
          )}
          {plainHttp(address) && (
            <p className="devices-alert bridge-warning">{text.plainHttp}</p>
          )}
          <Checkbox
            label={
              <>
                {text.terms(version)}{" "}
                {licence && (
                  <a href={licence.url} target="_blank" rel="noopener noreferrer">
                    {licence.name}
                  </a>
                )}
              </>
            }
            checked={terms}
            disabled={!open}
            onChange={setTerms}
          />
          {!terms && <p className="field-description">{text.termsOff(version)}</p>}
          <p>{text.step1}</p>
          {open ? (
            <div role="region" aria-label={text.commandLabel}>
              <CodeBlock
                copyText={pairCommand(address, { terms })}
                copyLabel={text.copied}
              >
                {pairCommand(address, { terms })}
              </CodeBlock>
            </div>
          ) : null}
          <p>{text.step2}</p>
          {open && (
            <LearnMore hint={text.stepsHint} label={text.steps}>
              {pairSteps(address, made.code, { terms }).map((step) => (
                <CodeBlock key={step} copyText={step}>
                  {step}
                </CodeBlock>
              ))}
            </LearnMore>
          )}
          <p
            role="status"
            className={
              state.state === "connected"
                ? "bridge-pairing-state ok"
                : "bridge-pairing-state"
            }
          >
            {status}
          </p>
          {open && (
            <p className="field-description">
              <span role="timer" aria-live="off">
                {text.expires(countdown(made.deadline ?? made.expiresAt, now))}
              </span>
            </p>
          )}
        </div>
      )}
    </Modal>
  );
}
