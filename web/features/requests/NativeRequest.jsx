import React, { useState } from "react";
import api from "../../lib/api.js";
import useAsyncAction from "../../lib/useAsyncAction.js";
import Button from "../../components/Button.jsx";
import ErrorMessage from "../../components/ErrorMessage.jsx";
import { requestCopy as copy } from "../../lib/i18n/messages/requests.js";
import QuestionDialog from "./QuestionDialog.jsx";
import ClaudePlan from "./ClaudePlan.jsx";
import RejectNote from "./RejectNote.jsx";
import { touchRequest, settleNotice } from "./request-interaction.js";
import { isCodingCli, cliDefinition } from "../../../server/features/clis/catalog.js";
import "./requests.css";

const handoffSource = (source) =>
  isCodingCli(source) && cliDefinition(source).capabilities.requestHandoff;
export default function NativeRequest({ request, updated, openTerminal }) {
  const [note, setNote] = useState({ open: false, text: "" });
  const action = useAsyncAction(),
    pending = request.status === "pending",
    // After an uncertain delivery the answer may not have arrived; the
    // terminal is the only safe way on, so keep the handoff reachable.
    releasable =
      pending || (request.status === "unknown" && handoffSource(request.source)),
    hookTrust = request.presentation === "codexHookTrust",
    folderTrust = request.presentation === "claudeFolderTrust",
    legacyQuestion = request.presentation === "claudeLegacyQuestion",
    startup = ["claudeStartupPrompt", "codexStartupPrompt"].includes(
      request.presentation,
    ),
    // A plain Claude tool approval; its option labels follow the UI language.
    claudeApproval =
      request.source === "claude" &&
      request.kind === "permission" &&
      !request.presentation,
    plan = claudeApproval ? request.subject?.plan : undefined,
    alwaysRules = claudeApproval
      ? request.options?.find((option) => option.id === "always")?.description
      : undefined,
    noteOption = request.options?.find((option) => option.note),
    // An open note field brings its own button: a rejection beside it would drop the text.
    options = (request.options ?? []).filter(
      (option) => !note.open || option !== noteOption,
    ),
    startupCopy = startup
      ? copy.startup[request.subject?.dialog] || copy.startup.unknown
      : null,
    // A remembered approval names the programs (`git push`) or the tool it covers.
    optionLabel = (option) =>
      option.remember && copy.remember[option.scope]
        ? copy.remember[option.scope](
            option.remember.programs?.join(", ") ||
              copy.rememberTools[option.remember.tool] ||
              option.remember.tool,
          )
        : folderTrust
          ? option.id === "trust"
            ? copy.folderTrustAllow
            : copy.folderTrustExit
          : hookTrust
            ? option.id === "trust"
              ? copy.hookTrustAllow
              : copy.hookTrustSkip
            : (startup && copy.startupOptions[request.subject?.dialog]?.[option.id]) ||
              (claudeApproval &&
                (plan ? copy.planOptions : copy.claudeOptions)[option.id]) ||
              (option.labelKey && copy.optionLabels[option.labelKey]) ||
              option.label,
    base = `/sessions/${encodeURIComponent(request.sessionId)}/requests/${encodeURIComponent(request.id)}`;
  const answer = (body) =>
    action.run(async () => {
      const result = await api(base + "/answer", "POST", {
        expectedRevision: request.revision,
        ...body,
      });
      updated(result);
    });
  return (
    <article className="native-request">
      <header>
        <strong>
          {folderTrust
            ? copy.folderTrustTitle
            : hookTrust
              ? copy.hookTrustTitle
              : startup
                ? startupCopy.title
                : plan
                  ? copy.planTitle
                  : request.kind === "permission" && !legacyQuestion
                    ? copy.permission
                    : copy.question}
        </strong>
        <small>{request.source}</small>
      </header>
      {hookTrust && <p>{copy.hookTrustDescription}</p>}
      {folderTrust && <p>{copy.folderTrustDescription}</p>}
      {startup && <p>{startupCopy.description}</p>}
      {/* What Codex itself says about the newer model. */}
      {startup && request.subject?.description && (
        <blockquote className="native-request-quote">
          {request.subject.description}
        </blockquote>
      )}
      {/* The folder of Claude's --add-dir trust dialog. */}
      {startup && request.subject?.path && (
        <pre aria-label={copy.details}>{request.subject.path}</pre>
      )}
      {plan && <ClaudePlan plan={plan} />}
      {plan && pending && <p>{copy.planHint}</p>}
      {request.subject && !startup && !plan && (
        <div>
          {request.subject.agent && (
            <small>{copy.fromAgent(request.subject.agent)}</small>
          )}
          {request.subject.description && <p>{request.subject.description}</p>}
          {(request.subject.command ||
            request.subject.path ||
            request.subject.name ||
            request.subject.tool) && (
            <pre aria-label={copy.details}>
              {request.subject.command ||
                // A path or name is shown with its tool (EnterWorktree, Workflow, …).
                [request.subject.tool, request.subject.path || request.subject.name]
                  .filter(Boolean)
                  .join(": ")}
            </pre>
          )}
          {request.subject.cwd && (
            <small>
              {copy.cwd}: {request.subject.cwd}
            </small>
          )}
        </div>
      )}
      {request.status === "unknown" ? (
        <p role="status">{copy.unknown}</p>
      ) : request.status === "responding" ? (
        <p role="status">{copy.responding}</p>
      ) : legacyQuestion ? (
        <p role="status">{copy.legacyQuestion}</p>
      ) : request.kind === "permission" && request.options?.length ? (
        <div className="native-request-actions">
          {alwaysRules && (
            <div className="native-request-rules">
              <p>{copy.alwaysRules}</p>
              <pre>{alwaysRules}</pre>
            </div>
          )}
          {/* A form no remembered program covers (risky-forms.js on the server). */}
          {request.exactOnly?.programs?.length > 0 && (
            <div className="native-request-rules">
              <p>{copy.exactOnly(request.exactOnly.programs.join(", "))}</p>
            </div>
          )}
          {options.map((option) => (
            <button
              type="button"
              className="button secondary"
              key={option.id}
              aria-label={optionLabel(option)}
              disabled={action.busy}
              onClick={() => answer({ choice: option.id })}
            >
              {optionLabel(option)}
              {option.scope && <small>{copy.scopes[option.scope] || option.scope}</small>}
            </button>
          ))}
          {/* Only where the CLI passes the note on to the model. */}
          {noteOption && (
            <Button
              aria-expanded={note.open}
              // Closing the field would leave its text behind without a word.
              disabled={action.busy || (note.open && Boolean(note.text.trim()))}
              onClick={() => setNote({ ...note, open: !note.open })}
            >
              {(plan ? copy.planNote : copy.rejectNote).open}
            </Button>
          )}
          {noteOption && note.open && (
            <RejectNote
              plan={Boolean(plan)}
              busy={action.busy}
              text={note.text}
              onChange={(text) => setNote({ ...note, text })}
              reject={optionLabel(noteOption)}
              send={(message) => answer({ choice: noteOption.id, message })}
              onInteract={() => touchRequest(request)}
            />
          )}
        </div>
      ) : null}
      {request.kind === "question" && (
        <div hidden={!pending}>
          <QuestionDialog
            questions={request.questions || []}
            busy={action.busy || !pending}
            answer={answer}
            declinable={request.declinable === true}
            onInteract={() => pending && touchRequest(request)}
          />
        </div>
      )}
      <ErrorMessage error={action.error} />
      <div className="native-request-actions">
        {releasable && !startup && (
          <button
            type="button"
            className="button secondary compact"
            disabled={action.busy}
            onClick={() =>
              action.run(async () => {
                // This tab opens the terminal itself; no notice needed here.
                settleNotice(request.id);
                try {
                  updated(
                    await api(base + "/handoff", "POST", {
                      expectedRevision: request.revision,
                    }),
                  );
                } catch (error) {
                  // An uncertain delivery is usually already settled natively
                  // (stale); either way the terminal is where it continues.
                  if (request.status !== "unknown") throw error;
                }
                openTerminal();
              })
            }
          >
            {copy.handoff}
          </button>
        )}
        <button type="button" className="button secondary compact" onClick={openTerminal}>
          {copy.terminal}
        </button>
      </div>
    </article>
  );
}
