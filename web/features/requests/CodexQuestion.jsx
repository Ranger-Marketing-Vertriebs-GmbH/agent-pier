import React, { useState } from "react";
import Button from "../../components/Button.jsx";
import { requestCopy as copy } from "../../lib/i18n/messages/requests.js";
import QuestionDialog from "./QuestionDialog.jsx";
import "./requests.css";

/** One question with choices: a click on a choice sends it, free text has its own button. */
function ChoiceQuestion({ title, options, disabled, answer }) {
  const [own, setOwn] = useState({ open: false, text: "" });
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (own.text.trim()) answer(own.text);
      }}
    >
      <fieldset className="native-question" disabled={disabled}>
        <legend dir="auto">{title}</legend>
        <div className="native-request-actions">
          {options.map((option) => (
            <Button dir="auto" key={option} onClick={() => answer(option)}>
              {option}
            </Button>
          ))}
          <Button
            aria-expanded={own.open}
            // Closing the field would leave its text behind without a word.
            disabled={own.open && Boolean(own.text.trim())}
            onClick={() => setOwn({ ...own, open: !own.open })}
          >
            {copy.other}
          </Button>
          {own.open && (
            <div className="native-request-note">
              <textarea
                dir="auto"
                autoComplete="off"
                aria-label={copy.otherLabel(title)}
                value={own.text}
                onChange={(event) => setOwn({ open: true, text: event.target.value })}
              />
              <Button variant="primary" type="submit" disabled={!own.text.trim()}>
                {copy.answer}
              </Button>
            </div>
          )}
        </div>
      </fieldset>
    </form>
  );
}

/**
 * Questions Codex asked without waiting for the answers (`[{ id, title, options }]`). The
 * card can be folded away or ignored: the chat goes on beside it. `answer(values)` gets
 * one answer per question.
 */
export default function CodexQuestion({ questions, disabled, answer }) {
  const [first] = questions;
  return (
    <details className="native-request codex-question" open>
      <summary>{copy.codexQuestion}</summary>
      {questions.length === 1 && first.options.length > 0 ? (
        <ChoiceQuestion
          title={first.title}
          options={[...new Set(first.options)]}
          disabled={disabled}
          answer={(value) => answer([value])}
        />
      ) : (
        <QuestionDialog
          questions={questions.map(({ id, title, options }) => ({
            id,
            prompt: title,
            // As for the other CLIs the label is the value: free text cannot be mistaken.
            options: [...new Set(options)].map((label) => ({ id: label, label })),
            allowOther: true,
          }))}
          busy={disabled}
          answer={({ answers }) => answer(questions.map(({ id }) => answers[id][0]))}
        />
      )}
      <p>{copy.codexQuestionHint}</p>
    </details>
  );
}
