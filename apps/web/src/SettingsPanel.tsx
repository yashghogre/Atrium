import { useEffect, useState } from "react";
import { useAtrium } from "./store";

/** Local settings: provider key storage, pack opt-in and checks. */
export function SettingsPanel({ onClose }: { onClose: () => void }) {
  const settings = useAtrium((state) => state.settings);
  const gardenSettings = useAtrium((state) => state.gardenSettings);
  const settingsError = useAtrium((state) => state.settingsError);
  const loadSettings = useAtrium((state) => state.loadSettings);
  const saveGifProviderKey = useAtrium((state) => state.saveGifProviderKey);
  const clearGifProviderKey = useAtrium((state) => state.clearGifProviderKey);
  const setGifPackEnabled = useAtrium((state) => state.setGifPackEnabled);
  const setGardenReadOnly = useAtrium((state) => state.setGardenReadOnly);

  const [keyDraft, setKeyDraft] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void loadSettings();
  }, [loadSettings]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  async function handleReadOnlyToggle(readOnly: boolean): Promise<void> {
    setNotice(null);
    setFormError(null);
    setBusy(true);
    const ok = await setGardenReadOnly(readOnly);
    setBusy(false);
    if (ok) {
      setNotice(
        readOnly
          ? "This Garden is now read-only. Every edit is blocked with forbidden."
          : "This Garden is editable again.",
      );
    }
  }

  async function handlePackToggle(enabled: boolean): Promise<void> {
    setNotice(null);
    setFormError(null);
    setBusy(true);
    const ok = await setGifPackEnabled(enabled);
    setBusy(false);
    if (ok) setNotice(enabled ? "Local GIF pack turned on." : "Local GIF pack turned off.");
  }

  async function handleSaveKey(event: React.FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setNotice(null);
    setFormError(null);
    const trimmed = keyDraft.trim();
    if (!trimmed) {
      setFormError("Enter a Giphy API key first.");
      return;
    }
    setBusy(true);
    const ok = await saveGifProviderKey(trimmed);
    setBusy(false);
    if (ok) {
      setKeyDraft("");
      setNotice("Key saved locally. It will not be shown again.");
    }
  }

  async function handleClearKey(): Promise<void> {
    setNotice(null);
    setFormError(null);
    setBusy(true);
    const ok = await clearGifProviderKey();
    setBusy(false);
    if (ok) setNotice("Key cleared.");
  }

  const configured = settings.gifProvider.configured;
  const error = formError ?? settingsError;

  return (
    <div
      className="settingsScrim"
      role="presentation"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <aside className="settingsPanel" role="dialog" aria-modal="true" aria-label="Settings">
        <header className="settingsHead">
          <div>
            <h2 className="settingsTitle">Settings</h2>
            <span className="settingsSub">Stored locally on this machine</span>
          </div>
          <button
            type="button"
            className="inspectorClose"
            aria-label="Close settings"
            onClick={onClose}
          >
            ×
          </button>
        </header>
        <div className="settingsBody">
          <section className="settingsSection" aria-label="Garden access">
            <h3>Garden access</h3>
            <label className="settingsCheck">
              <input
                type="checkbox"
                checked={gardenSettings.read_only}
                disabled={busy}
                onChange={(event) => void handleReadOnlyToggle(event.target.checked)}
              />
              <span>Read-only Garden</span>
            </label>
            <p className="settingsHint">
              When on, you and agents can read this Garden but every edit is blocked with a
              forbidden error. Turn it off to allow edits again.
            </p>
          </section>

          <section className="settingsSection" aria-label="Local GIF pack">
            <h3>Local GIF and sticker pack</h3>
            <label className="settingsCheck">
              <input
                type="checkbox"
                checked={settings.gifPackEnabled}
                disabled={busy}
                onChange={(event) => void handlePackToggle(event.target.checked)}
              />
              <span>Enable local GIF pack</span>
            </label>
            <p className="settingsHint">
              Off by default. When on, the local pack appears in the GIF picker. Nothing is added to
              boards automatically.
            </p>
          </section>

          <section className="settingsSection" aria-label="Online GIF search">
            <h3>Online GIF search</h3>
            <div className="settingsProviderRow">
              <span>Giphy</span>
              <span className="settingsStatus" data-configured={configured ? "true" : "false"}>
                {configured ? "Configured" : "Not configured"}
              </span>
            </div>
            <p className="settingsHint">
              Add your own Giphy API key. It is saved owner-only under ~/.atrium on this machine, is
              never sent back to the page, and there is no shared key.
            </p>
            <form className="settingsForm" onSubmit={(event) => void handleSaveKey(event)}>
              <label className="settingsField">
                <span>Giphy API key</span>
                <input
                  type="password"
                  aria-label="Giphy API key"
                  autoComplete="off"
                  spellCheck={false}
                  value={keyDraft}
                  onChange={(event) => setKeyDraft(event.target.value)}
                  placeholder={
                    configured ? "Enter a new key to replace it" : "Paste your Giphy API key"
                  }
                />
              </label>
              <div className="settingsActions">
                <button type="submit" className="settingsPrimary" disabled={busy}>
                  Save key
                </button>
                <button
                  type="button"
                  className="settingsSecondary"
                  disabled={busy || !configured}
                  onClick={() => void handleClearKey()}
                >
                  Clear key
                </button>
              </div>
            </form>
          </section>

          {error ? (
            <p className="settingsError" role="alert">
              {error}
            </p>
          ) : null}
          {notice ? (
            <p className="settingsNotice" role="status">
              {notice}
            </p>
          ) : null}
        </div>
      </aside>
    </div>
  );
}
