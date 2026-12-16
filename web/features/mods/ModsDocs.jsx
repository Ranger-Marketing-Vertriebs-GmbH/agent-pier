import React, { useEffect, useMemo, useRef, useState } from "react";
import ChatMarkdown from "../../components/ChatMarkdown.jsx";
import CopyButton from "../../components/CopyButton.jsx";
import ErrorMessage from "../../components/ErrorMessage.jsx";
import ListDetail from "../../components/ListDetail.jsx";
import { isPlainClick } from "../../components/link-click.js";
import api from "../../lib/api.js";
import { chatMessageCopy } from "../../lib/i18n/messages/chat.js";
import { modsCopy } from "../../lib/i18n/messages/mods.js";
import {
  OWNER,
  anchorId,
  chosenDoc,
  docImage,
  docLink,
  docsView,
  headingAnchors,
  headingSlug,
  shownLevel,
  textOf,
} from "./mods-docs-model.js";
import "./mods-docs.css";

/** The route of a document of Mods › Documentation; no topic: the owner's guide. */
export const docsRoute = (topic) => ({
  view: "mods",
  docs: true,
  ...(topic ? { docsTopic: topic } : {}),
});

// One level below the page's h1; the anchor comes from the heading's line, so a
// repeated heading gets its own (-2, -3 …).
const heading =
  (level, anchors) =>
  ({ node, children, ...props }) => {
    const Tag = `h${shownLevel(level)}`;
    const slug =
      anchors.get(node?.position?.start?.line) ?? headingSlug(textOf(children));
    return (
      <Tag {...props} id={anchorId(slug)}>
        {children}
      </Tag>
    );
  };

// Headings carry anchors; a link to one scrolls there, links to other repository
// documents are plain text, web links open in a new tab, and only the screenshots
// the owner's guide lists load (other images keep ChatMarkdown's placeholder).
function docComponents(images, markdown) {
  const anchors = headingAnchors(markdown);
  return {
    ...Object.fromEntries(
      [1, 2, 3, 4, 5, 6].map((level) => [`h${level}`, heading(level, anchors)]),
    ),
    a: ({ node: _node, href, children }) => {
      const link = docLink(href);
      if (link.kind === "text") return <span>{children}</span>;
      if (link.kind === "external")
        return (
          <a href={href} target="_blank" rel="noreferrer noopener">
            {children}
          </a>
        );
      const id = anchorId(link.id);
      return (
        <a
          href={`#${id}`}
          onClick={(event) => {
            if (!isPlainClick(event)) return;
            event.preventDefault();
            document.getElementById(id)?.scrollIntoView({ block: "start" });
          }}
        >
          {children}
        </a>
      );
    },
    img: ({ src, alt }) => {
      const address = docImage(src, images);
      return address ? (
        <img className="mods-doc-image" src={address} alt={alt ?? ""} loading="lazy" />
      ) : (
        <span className="subtle">
          {chatMessageCopy.subtle}
          {alt ? `: ${alt}` : ""}]
        </span>
      );
    },
  };
}

function DocItems({ docs, selected, open }) {
  return (
    <div className="list-detail-items">
      {docs.map((doc) => (
        <button
          key={doc.id}
          type="button"
          className={doc.id === selected ? "selected" : ""}
          aria-current={doc.id === selected ? "true" : undefined}
          onClick={() => open(doc.id)}
        >
          <span className="mods-item">
            <strong>{doc.title}</strong>
          </span>
        </button>
      ))}
    </div>
  );
}

/**
 * Mods › Documentation (/mods/docs, /mods/docs/<topic>): the owner's guide (docs/mods.md)
 * and the author guide's start page and chapters exactly as sessions read them with
 * `mod_guide`, both from GET /api/mods/docs. The documents stay English; each author
 * chapter can be copied as Markdown. They change only with an update of AgentPier, so
 * the page reads them once.
 */
export default function ModsDocs({ topic = "", navigate }) {
  const copy = modsCopy.docs;
  const [state, setState] = useState({ view: null, error: "", loading: true });
  const body = useRef(null);
  useEffect(() => {
    let current = true;
    api("/mods/docs")
      .then((answer) => {
        if (current) setState({ view: docsView(answer), error: "", loading: false });
      })
      .catch((failure) => {
        if (current) setState({ view: null, error: failure.message, loading: false });
      });
    return () => {
      current = false;
    };
  }, []);
  const { view } = state;
  const doc = chosenDoc(view, topic, copy.ownerTitle);
  const components = useMemo(
    () => docComponents(doc?.images ?? [], doc?.markdown ?? ""),
    [doc?.images, doc?.markdown],
  );
  // A chosen chapter takes the focus, so the narrow layout (list, then chapter) keeps it.
  const shownTopic = useRef(topic);
  useEffect(() => {
    if (shownTopic.current === topic || !view) return;
    shownTopic.current = topic;
    body.current?.focus({ preventScroll: true });
    body.current?.scrollIntoView?.({ block: "nearest" });
  }, [topic, view]);
  const open = (id) => navigate(docsRoute(id));
  const selected = topic || OWNER;
  if (!view)
    return state.loading ? (
      <p className="mods-muted" role="status">
        {copy.loading}
      </p>
    ) : (
      <ErrorMessage error={state.error || copy.notFound} />
    );
  return (
    <ListDetail
      className="mods-list-detail mods-docs"
      listLabel={copy.title}
      selectedId={topic}
      onSelect={open}
      mobileBackLabel={copy.backToList}
      list={
        <>
          <p className="list-detail-caps">{copy.forYou}</p>
          <DocItems
            docs={[{ id: OWNER, title: copy.ownerTitle }]}
            selected={selected}
            open={open}
          />
          <p className="list-detail-caps">{copy.forAuthors}</p>
          <DocItems docs={view.author} selected={selected} open={open} />
        </>
      }
      detail={
        doc?.missing ? (
          <p className="mods-muted" role="status">
            {copy.unavailable}
          </p>
        ) : doc ? (
          <article className="mods-doc" aria-label={doc.title} ref={body} tabIndex={-1}>
            {doc.author && (
              <div className="mods-doc-actions">
                <CopyButton text={doc.markdown} label={copy.copy} />
              </div>
            )}
            <div className="message-content mods-doc-body">
              <ChatMarkdown components={components}>{doc.markdown}</ChatMarkdown>
            </div>
          </article>
        ) : (
          <p className="mods-muted" role="status">
            {copy.notFound}
          </p>
        )
      }
    />
  );
}
