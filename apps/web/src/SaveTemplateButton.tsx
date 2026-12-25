import { type FormEvent, useEffect, useRef, useState } from "react";
import { useAtrium } from "./store";

/** Board action that opens a small dialog and saves a snapshot Template of the Board. */
export function SaveTemplateButton({ boardId }: { boardId: string }) {
  const saveBoardAsTemplate = useAtrium((state) => state.saveBoardAsTemplate);
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  function close(): void {
    setOpen(false);
    setName("");
    setError(null);
    setSaving(false);
  }

  useEffect(() => {
    if (!open) return;
    inputRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(false);
      setName("");
      setError(null);
      setSaving(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open]);

  async function onSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    setError(null);
    const result = await saveBoardAsTemplate(boardId, name);
    if (result.ok) {
      close();
      return;
    }
    setSaving(false);
    setError(result.error);
  }

  return (
    <>
      <button
        type="button"
        onClick={() => {
          setName("");
          setError(null);
          setOpen(true);
        }}
      >
        Save as template
      </button>
      {open ? (
        <div className="templateDialogBackdrop">
          <div
            className="templateDialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="save-template-title"
          >
            <h2 id="save-template-title">Save as template</h2>
            <p className="templateDialogHint">
              Copies this Board's Cards, Frames and edges into a saved Template. Later edits to the
              Board do not change the Template.
            </p>
            <form onSubmit={(event) => void onSubmit(event)}>
              <label htmlFor="save-template-name">Template name</label>
              <input
                id="save-template-name"
                ref={inputRef}
                value={name}
                maxLength={80}
                autoComplete="off"
                onChange={(event) => setName(event.target.value)}
              />
              {error ? (
                <p className="templateDialogError" role="alert">
                  {error}
                </p>
              ) : null}
              <div className="templateDialogActions">
                <button type="button" onClick={close}>
                  Cancel
                </button>
                <button type="submit" disabled={saving}>
                  {saving ? "Saving…" : "Save template"}
                </button>
              </div>
            </form>
          </div>
        </div>
      ) : null}
    </>
  );
}
