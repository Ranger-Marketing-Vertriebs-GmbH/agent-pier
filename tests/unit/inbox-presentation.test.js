import test from "node:test";
import assert from "node:assert/strict";
import { setLanguage } from "../../web/lib/i18n/index.js";
import {
  itemContext,
  itemIcon,
  itemTitle,
  kindLabel,
} from "../../web/features/inbox/inbox-presentation.js";

const mailItem = (mail) => ({
  type: "action",
  kind: "mail_send",
  title: "Private · Offer",
  source: { name: "Helper" },
  ...(mail && { mail }),
});

test("an email's kind names a forward, its attachments and the original's HTML", () => {
  setLanguage("en");
  try {
    assert.equal(kindLabel(mailItem()), "Email to send");
    assert.equal(
      kindLabel(mailItem({ attachments: 0, forward: false, html: null })),
      "Email to send",
    );
    assert.equal(
      kindLabel(mailItem({ attachments: 2, forward: false, html: null })),
      "Email to send · 2 attachments",
    );
    assert.equal(
      kindLabel(mailItem({ attachments: 1, forward: true, html: "kept" })),
      "Email to forward · 1 attachment · with the original's HTML version",
    );
    assert.equal(
      itemContext(mailItem({ attachments: 0, forward: true, html: "omitted" })),
      "Email to forward · without the original's HTML version · Helper",
    );
    assert.equal(
      kindLabel(mailItem({ attachments: 0, forward: false, html: "draft" })),
      "Email to send · with an HTML version",
    );
    setLanguage("de");
    assert.equal(
      kindLabel(mailItem({ attachments: 2, forward: true, html: null })),
      "E-Mail zum Weiterleiten · 2 Anhänge",
    );
  } finally {
    setLanguage("de");
  }
});

test("a gate's context names the pipeline, the project and the task", () => {
  setLanguage("en");
  try {
    const context = itemContext({
      type: "gate",
      kind: "gate",
      title: "Review",
      source: { name: "W5 tiny", project: "shop" },
      task: "Add a vegetarian filter",
    });
    assert.match(context, /W5 tiny · shop · Add a vegetarian filter$/);
  } finally {
    setLanguage("de");
  }
});

test("an agent's question is told from a CLI's by its kind and its agent", () => {
  setLanguage("en");
  try {
    const item = {
      type: "question",
      kind: "agent-question",
      title: "Which environment should I deploy to?",
      source: { kind: "agent", id: "nova", name: "Nova" },
    };
    assert.equal(kindLabel(item), "Question from an agent");
    assert.equal(itemContext(item), "Question from an agent · Nova");
  } finally {
    setLanguage("de");
  }
});

test("a wait in the terminal is titled as such, with what waits and the session", () => {
  const wait = (kind) => ({
    type: "terminal",
    kind,
    title: "",
    source: { kind: "session", id: "s1", name: "Fix login" },
  });
  setLanguage("en");
  try {
    assert.equal(itemTitle(wait("approval")), "Waiting in the terminal");
    assert.equal(kindLabel(wait("approval")), "Approval");
    assert.equal(itemContext(wait("approval")), "Approval · Fix login");
    assert.equal(itemContext(wait("question")), "Question · Fix login");
    assert.equal(itemIcon(wait("approval")), "terminal");
    setLanguage("de");
    assert.equal(itemTitle(wait("question")), "Wartet im Terminal");
    assert.equal(itemContext(wait("approval")), "Freigabe · Fix login");
  } finally {
    setLanguage("en");
  }
});
