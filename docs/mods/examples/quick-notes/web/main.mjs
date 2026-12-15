// Quick notes: the web part. A page at /m/quick-notes lists the notes with add and
// delete, /m/quick-notes/new opens it with the add dialog (the target of the search
// command), a menu entry and a search entry open the page, and a button in the chat
// composer's toolbar adds a note without leaving the session. Plain ES module: no JSX,
// React comes from `api`, styles use AgentPier's tokens.

// Every text in both languages; pick one with `text[language]`.
const TEXT = {
  title: { de: "Kurznotizen", en: "Quick notes" },
  newNote: { de: "Neue Kurznotiz", en: "New quick note" },
  note: { de: "Notiz", en: "Note" },
  add: { de: "Hinzufügen", en: "Add" },
  adding: { de: "Wird hinzugefügt …", en: "Adding …" },
  delete: { de: "Löschen", en: "Delete" },
  loading: { de: "Notizen werden geladen …", en: "Loading notes …" },
  empty: { de: "Noch keine Notizen.", en: "No notes yet." },
  tooLong: { de: "Höchstens 1000 Zeichen.", en: "At most 1000 characters." },
};
const MAX_TEXT = 1000;

const fieldStyle = {
  width: "100%",
  boxSizing: "border-box",
  padding: "var(--space-2)",
  border: "1px solid var(--line)",
  borderRadius: "var(--radius-md)",
  background: "var(--surface-input)",
  color: "var(--text)",
  font: "inherit",
  resize: "vertical",
};
const errorStyle = { color: "var(--error-text)", margin: 0 };
const mutedStyle = { color: "var(--muted)", margin: 0 };

export function activate(api) {
  const { h, React, ui } = api;

  // The add form, on the page and in the dialog. `onAdded` runs after the save. No
  // <form>: in the composer toolbar this sits inside the chat input's own form, so it
  // adds on the button's click and on Ctrl+Enter / Cmd+Enter in the text field.
  function AddNoteForm({ onAdded, autoFocus = false }) {
    const language = api.useLanguage();
    const [text, setText] = React.useState("");
    const [busy, setBusy] = React.useState(false);
    const [error, setError] = React.useState("");
    const trimmed = text.trim();
    const tooLong = trimmed.length > MAX_TEXT;
    async function submit() {
      if (!trimmed || tooLong || busy) return;
      setBusy(true);
      setError("");
      try {
        await api.request("notes", { method: "POST", body: { text: trimmed } });
        setText("");
        onAdded?.();
      } catch (failure) {
        setError(failure.message);
      } finally {
        setBusy(false);
      }
    }
    return h(
      "div",
      { style: { display: "grid", gap: "var(--space-2)" } },
      h("textarea", {
        value: text,
        rows: 3,
        autoFocus,
        "aria-label": TEXT.note[language],
        style: fieldStyle,
        onChange: (event) => setText(event.target.value),
        onKeyDown: (event) => {
          // Escape closes the dialog; other keys stay with this field, never with the
          // app around it (the chat input sends on Enter).
          if (event.key === "Escape") return;
          event.stopPropagation();
          if (event.key !== "Enter" || !(event.ctrlKey || event.metaKey)) return;
          event.preventDefault();
          submit();
        },
      }),
      tooLong
        ? h("p", { role: "alert", style: errorStyle }, TEXT.tooLong[language])
        : null,
      error ? h("p", { role: "alert", style: errorStyle }, error) : null,
      h(
        "div",
        null,
        h(
          ui.Button,
          { variant: "primary", disabled: !trimmed || tooLong || busy, onClick: submit },
          busy ? TEXT.adding[language] : TEXT.add[language],
        ),
      ),
    );
  }

  function AddNoteDialog({ close }) {
    const language = api.useLanguage();
    return h(
      ui.Modal,
      { title: TEXT.newNote[language], close },
      h(AddNoteForm, { onAdded: close, autoFocus: true }),
    );
  }

  function NoteRow({ note }) {
    const language = api.useLanguage();
    const [busy, setBusy] = React.useState(false);
    const [error, setError] = React.useState("");
    async function remove() {
      setBusy(true);
      setError("");
      try {
        // The row disappears when the live topic brings the new list.
        await api.request(`notes/${note.id}`, { method: "DELETE" });
      } catch (failure) {
        setError(failure.message);
        setBusy(false);
      }
    }
    const created = new Date(note.createdAt).toLocaleString(language);
    return h(
      "li",
      {
        style: {
          display: "flex",
          gap: "var(--space-3)",
          alignItems: "flex-start",
          padding: "var(--space-3) 0",
          borderBottom: "1px solid var(--divider)",
        },
      },
      h(
        "div",
        { style: { flex: 1, minWidth: 0 } },
        h("p", { style: { margin: 0, whiteSpace: "pre-wrap" } }, note.text),
        h("p", { style: { ...mutedStyle, fontSize: "var(--font-size-sm)" } }, created),
        error ? h("p", { role: "alert", style: errorStyle }, error) : null,
      ),
      h(
        ui.Button,
        { compact: true, variant: "danger", disabled: busy, onClick: remove },
        TEXT.delete[language],
      ),
    );
  }

  function NotesList() {
    const language = api.useLanguage();
    const { data, error, loading } = api.live.useTopic("notes");
    const notes = data?.notes ?? [];
    return h(
      React.Fragment,
      null,
      error ? h("p", { role: "alert", style: errorStyle }, error) : null,
      loading
        ? h("p", { style: mutedStyle }, TEXT.loading[language])
        : notes.length === 0
          ? h("p", { style: mutedStyle }, TEXT.empty[language])
          : h(
              "ul",
              { style: { listStyle: "none", margin: 0, padding: 0 } },
              notes.map((note) => h(NoteRow, { key: note.id, note })),
            ),
    );
  }

  function NotesPage() {
    return h(
      "div",
      {
        style: {
          display: "grid",
          gap: "var(--space-4)",
          maxWidth: "720px",
          padding: "var(--space-4)",
        },
      },
      h(AddNoteForm),
      h(NotesList),
    );
  }

  // /m/quick-notes/new: the page with the add dialog open; closing it goes back.
  function NewNotePage({ navigate }) {
    return h(
      React.Fragment,
      null,
      h(NotesPage),
      h(AddNoteDialog, { close: () => navigate("") }),
    );
  }

  // Next to the chat input of every session: a compact button that opens the dialog.
  function ComposerButton({ session }) {
    const language = api.useLanguage();
    const [open, setOpen] = React.useState(false);
    if (!session) return null;
    return h(
      React.Fragment,
      null,
      h(
        ui.Button,
        {
          compact: true,
          "aria-label": TEXT.newNote[language],
          title: TEXT.newNote[language],
          onClick: () => setOpen(true),
        },
        h(ui.Icon, { name: "edit", size: 16 }),
      ),
      open ? h(AddNoteDialog, { close: () => setOpen(false) }) : null,
    );
  }

  api.routes.add({ path: "", component: NotesPage, title: TEXT.title });
  api.routes.add({ path: "new", component: NewNotePage, title: TEXT.newNote });
  api.sidebar.add({ id: "notes", label: TEXT.title, icon: "edit", path: "" });
  api.search.add({
    id: "notes",
    label: TEXT.title,
    aliases: { de: ["Notizen"], en: ["notes", "memo"] },
    path: "",
  });
  api.commands.add({
    id: "new-note",
    label: TEXT.newNote,
    aliases: { de: ["Notiz hinzufügen"], en: ["add note"] },
    run: () => api.navigate("new"),
  });
  api.parts.add("composer.toolbar", ComposerButton);
  // A demonstration of a text override, harmless on purpose: the hint of the Mods page
  // when no mod is selected (found with mod_guide { topic: "texts", query: "choose" }).
  api.messages.override({
    de: {
      "modsCopy.choose":
        "Wähle einen Mod, um seine Details zu sehen. (Text von Kurznotizen geändert.)",
    },
    en: {
      "modsCopy.choose":
        "Choose a mod to see its details. (Text changed by Quick notes.)",
    },
  });
}
