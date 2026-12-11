import React, { useState } from "react";
import PendingRestartNotice from "./PendingRestartNotice.jsx";
import ErrorMessage from "../../components/ErrorMessage.jsx";
import GroupLabel from "../../components/GroupLabel.jsx";
import StorageMark from "../../components/StorageMark.jsx";
import { telegramSendersCopy } from "../../lib/i18n/messages/telegram-senders.js";
import { assistantApi } from "./assistant-api.js";
import RestartConfirmation from "./RestartConfirmation.jsx";
import useLiveTopic from "../../lib/live/useLiveTopic.js";
import { restartRequired } from "../provider-connections/restart-confirmation.js";
import { serviceKeyStorageLine } from "../provider-connections/service-key-storage.js";
import { telegramTokenStorage } from "../connections/storage-marks.js";
import { runtimeNameOf } from "./runtime-list.js";
import { traitOf } from "./runtime-traits.js";

const telegramUserId = /^[1-9]\d{0,19}$/;
// A runtime that runs the bot in the agent's own processes (Hermes) reads the people
// at its start: a change restarts that agent, where OpenClaw applies it live.
const restartsOnPeople = (runtime) =>
  traitOf(runtime, "channelBots", "peopleApply") === "restart";

/**
 * The agent's own Telegram bot for other people: its token (written here, never
 * shown again), the people it admits and its state. Changed people apply live on
 * OpenClaw and restart the agent on Hermes (`runtime`: its runtimeInfo); any other change the running agent service was not started with (a bot, a token)
 * restarts it once the owner confirms.
 */
export default function TelegramSendersSettings({ assistantId, runtime = null }) {
  const copy = telegramSendersCopy;
  const [token, setToken] = useState(""),
    [draft, setDraft] = useState([]),
    [personId, setPersonId] = useState(""),
    [personName, setPersonName] = useState(""),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [restart, setRestart] = useState(null);
  // The live `agent.senders:<id>` topic: every save is pushed, the bot's state in the
  // Gateway is sampled by the server while this tab is visible.
  const topic = useLiveTopic(assistantId ? `agent.senders:${assistantId}` : null);
  const { data, refresh } = topic;
  const pollError = topic.error;
  const bot = data?.bot || null;
  const people = bot ? bot.people : draft;
  // Where the bot's token is kept; read with the page (no live topic of its own).
  const tokenStorage = serviceKeyStorageLine(
    bot?.keyStorage,
    bot?.keyFileReason,
    copy.tokenStorage,
  );
  // The same as a mark beside the bot, as Connections lists show it.
  const storage = telegramTokenStorage(bot);
  // Runs `operation(confirmRestart)`, then `done()`; asks the owner first when the
  // server needs a restart, then repeats the same request with the confirmation.
  async function run(operation, confirmRestart = false, done = () => {}) {
    setBusy(true);
    setError("");
    try {
      await operation(confirmRestart);
      // Read again rather than show the answer: a push that arrived meanwhile is newer.
      await refresh();
      setRestart(null);
      done();
    } catch (e) {
      if (restartRequired(e)) setRestart({ affected: e.affected || {}, operation, done });
      else setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  const save = (input, done) =>
    run(
      (confirmRestart) =>
        assistantApi.saveTelegramSenders(assistantId, {
          ...input,
          revision: bot ? bot.revision : null,
          ...(confirmRestart ? { confirmRestart: true } : {}),
        }),
      false,
      done,
    );
  const clearPerson = () => {
    setPersonId("");
    setPersonName("");
  };
  function addPerson(event) {
    event.preventDefault();
    const id = personId.trim();
    const name = personName.trim();
    if (!telegramUserId.test(id)) return setError(copy.invalidId);
    if (people.some((p) => p.id === id)) return setError(copy.duplicate);
    setError("");
    const next = [...people, { id, name }];
    if (bot) return save({ people: next }, clearPerson);
    setDraft(next);
    clearPerson();
  }
  function removePerson(id) {
    const next = people.filter((p) => p.id !== id);
    if (!bot) setDraft(next);
    else save({ people: next });
  }
  function connect(event) {
    event.preventDefault();
    save(bot ? { token } : { token, people: draft }, () => {
      setToken("");
      setDraft([]);
    });
  }
  const disconnect = () =>
    run((confirmRestart) =>
      assistantApi.removeTelegramSenders(assistantId, {
        revision: bot.revision,
        ...(confirmRestart ? { confirmRestart: true } : {}),
      }),
    );
  const apply = () =>
    run((confirmRestart) =>
      assistantApi.applyTelegramSenders(confirmRestart ? { confirmRestart: true } : {}),
    );
  const state = bot && data.status?.state;
  // An agent with shell, a stdio MCP server or SSH grants cannot get a bot (server
  // enforced).
  const blocked =
    data && !bot
      ? data.shell && data.shell !== "off"
        ? copy.shellBlocked
        : data.stdio
          ? copy.stdioBlocked
          : data.ssh
            ? copy.sshBlocked
            : ""
      : "";
  // Saved, but the agent service still runs something else; also after a removal.
  const pending =
    !!data && (data.pending || data.revocationFailed || state === "pending");
  // The pending change is only allowed people: "Apply now" needs no restart.
  const live = !!data?.pendingLive && !data.revocationFailed;
  return (
    <section className="assistant-accounts" aria-label={copy.title}>
      <GroupLabel hint={copy.description}>{copy.title}</GroupLabel>
      <p className="assistant-note">{copy.boundary}</p>
      <ErrorMessage error={error || pollError} />
      <PendingRestartNotice />
      {pending && (
        <div className="assistant-actions">
          {data.revocationFailed ? (
            <p className="assistant-notice" role="alert">
              {copy.revocationFailed}
            </p>
          ) : (
            <p className="assistant-note" role="status">
              {live ? copy.pendingLive : bot ? copy.pending : copy.removedPending}
            </p>
          )}
          <button
            type="button"
            className="button secondary"
            disabled={busy}
            onClick={apply}
          >
            {copy.apply}
          </button>
        </div>
      )}
      {blocked && (
        <p className="assistant-note" role="note">
          {blocked}
        </p>
      )}
      {data && !blocked && (
        <div className="assistant-form">
          {bot && (
            <>
              <strong>
                {copy.bot(bot.username)}
                {storage && <StorageMark {...storage} />}
              </strong>
              <p className="assistant-note" role="status">
                {copy.status(
                  (state === "pending" && live
                    ? copy.states.pendingLive
                    : copy.states[state]) || copy.states.inactive,
                )}
              </p>
            </>
          )}
          <h3>{copy.people}</h3>
          <p className="assistant-note">
            {restartsOnPeople(runtime)
              ? copy.peopleHintRestart(runtimeNameOf(runtime))
              : copy.peopleHint}
          </p>
          {people.length ? (
            <ul className="assistant-telegram-people">
              {people.map((person) => (
                <li key={person.id}>
                  <span>
                    <strong>{person.name}</strong> <code>{person.id}</code>
                  </span>
                  <button
                    type="button"
                    className="button secondary"
                    disabled={busy}
                    aria-label={copy.removePerson(person.name)}
                    onClick={() => removePerson(person.id)}
                  >
                    {copy.remove}
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="assistant-note" role="status">
              {copy.noPeople}
            </p>
          )}
          <form className="assistant-telegram-person" onSubmit={addPerson}>
            <label>
              {copy.personName}
              <input
                required
                maxLength={100}
                value={personName}
                onChange={(e) => setPersonName(e.target.value)}
              />
            </label>
            <label>
              {copy.personId}
              <input
                required
                inputMode="numeric"
                maxLength={20}
                value={personId}
                onChange={(e) => setPersonId(e.target.value)}
              />
            </label>
            <button className="button secondary" disabled={busy}>
              {copy.addPerson}
            </button>
          </form>
          <p className="assistant-note">{data.voice ? copy.voiceOn : copy.voiceOff}</p>
          <form onSubmit={connect}>
            <label>
              {bot ? copy.replaceToken : copy.token}
              <input
                required
                type="password"
                autoComplete="new-password"
                value={token}
                maxLength={256}
                onChange={(e) => setToken(e.target.value)}
              />
            </label>
            <p className="assistant-note">{copy.tokenHint}</p>
            {tokenStorage && <p className="assistant-note">{tokenStorage}</p>}
            <div className="assistant-actions">
              <button className="button primary" disabled={busy}>
                {bot ? copy.saveToken : copy.connect}
              </button>
              {bot && (
                <button
                  type="button"
                  className="button secondary"
                  disabled={busy}
                  onClick={disconnect}
                >
                  {copy.disconnect}
                </button>
              )}
            </div>
          </form>
          {restart && (
            <RestartConfirmation
              affected={restart.affected}
              busy={busy}
              onConfirm={() => run(restart.operation, true, restart.done)}
              onCancel={() => setRestart(null)}
            />
          )}
        </div>
      )}
    </section>
  );
}
