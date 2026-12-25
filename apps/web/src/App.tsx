import { useEffect, useState } from "react";
import { type Board, type ChangeEvent, getClientOrigin, type PresenceEvent } from "./api";
import { BoardCanvas } from "./BoardCanvas";
import { startContextPublisher } from "./contextPublisher";
import { ExportMenu } from "./ExportMenu";
import { Inspector } from "./Inspector";
import { PresencePills } from "./PresencePills";
import { SaveTemplateButton } from "./SaveTemplateButton";
import { SearchPalette } from "./SearchPalette";
import { SettingsPanel } from "./SettingsPanel";
import { useAtrium } from "./store";

const SPACES = [
  { space: "map", label: "Map", empty: "" },
  { space: "brain", label: "Brain", empty: "No boards yet" },
  { space: "work", label: "Work", empty: "No boards yet" },
  { space: "inbox", label: "Inbox", empty: "" },
  { space: "archive", label: "Archive", empty: "Nothing archived" },
] as const;

const SPACE_LABELS: Record<string, string> = {
  map: "Map",
  brain: "Brain",
  work: "Work",
  inbox: "Inbox",
  archive: "Archive",
};

function NewBoardMenu({ space, label }: { space: "brain" | "work"; label: string }) {
  const templates = useAtrium((state) => state.templates);
  const createBoard = useAtrium((state) => state.createBoard);
  const [open, setOpen] = useState(false);
  const choices = templates.filter((template) => template.creatable);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open]);

  return (
    <div className="newBoardWrap">
      <button
        type="button"
        className="newBoardBtn"
        aria-label={`New board in ${label}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        ＋ New board
      </button>
      {open ? (
        <div className="tplMenu" role="menu" aria-label={`New board templates for ${label}`}>
          <div className="tplHead">New board · pick a template</div>
          {choices.map((template) => {
            const dotClass =
              template.source === "user"
                ? (template.type ?? "plan")
                : template.id === "temporary"
                  ? "temporary"
                  : template.id;
            return (
              <button
                key={template.id}
                type="button"
                role="menuitem"
                className="tplItem"
                onClick={() => {
                  setOpen(false);
                  void createBoard({ template: template.id, space });
                }}
              >
                <i className={`dot ${dotClass}`} aria-hidden="true" />
                <span className="tplText">
                  <b>{template.id === "temporary" ? "Temporary board" : template.name}</b>
                  <span>{template.description}</span>
                </span>
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

function Sidebar({ hidden }: { hidden: boolean }) {
  const gardens = useAtrium((state) => state.gardens);
  const gardenId = useAtrium((state) => state.gardenId);
  const boards = useAtrium((state) => state.boards);
  const activeBoard = useAtrium((state) => state.activeBoard);
  const selectGarden = useAtrium((state) => state.selectGarden);
  const selectBoard = useAtrium((state) => state.selectBoard);
  const [menuOpen, setMenuOpen] = useState(false);
  const currentGarden = gardens.find((garden) => garden.id === gardenId) ?? null;

  useEffect(() => {
    if (!menuOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMenuOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [menuOpen]);

  return (
    <aside className="sidebar" hidden={hidden}>
      <div className="gardenSwitchWrap">
        <button
          type="button"
          className="gardenSwitch"
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          onClick={() => setMenuOpen((open) => !open)}
        >
          <span className="logo" aria-hidden="true">
            <img src="/logo.svg" alt="" />
          </span>
          <span className="gardenMeta">
            <b>{currentGarden?.name ?? "Atrium"}</b>
            <span className="sub">local garden · your machine</span>
          </span>
          <span className="chev" aria-hidden="true">
            ▾
          </span>
        </button>
        {menuOpen && (
          <div className="gardenMenu" role="menu" aria-label="Switch garden">
            {gardens.map((garden) => (
              <button
                key={garden.id}
                type="button"
                role="menuitem"
                className={`gardenOption ${garden.id === gardenId ? "on" : ""}`}
                onClick={() => {
                  setMenuOpen(false);
                  void selectGarden(garden.id);
                }}
              >
                <b>{garden.name}</b>
                <span>{garden.path}</span>
              </button>
            ))}
          </div>
        )}
      </div>

      <nav id="nav" aria-label="Spaces">
        {SPACES.map((definition) => {
          const spaceBoards = boards.filter((board) => board.space === definition.space);
          const spaceLabel = definition.label;
          return (
            <section key={definition.space} className="spaceGroup" aria-label={spaceLabel}>
              <h2 className="navLabel">
                {definition.label}
                {spaceBoards.length > 0 ? (
                  <span aria-hidden="true">{spaceBoards.length}</span>
                ) : null}
              </h2>
              {spaceBoards.map((board) => {
                const active = activeBoard?.id === board.id;
                const dot = board.space === "archive" ? "archive" : board.type;
                return (
                  <button
                    key={board.id}
                    type="button"
                    className={`navItem ${active ? "on" : ""}`}
                    aria-current={active ? "page" : undefined}
                    onClick={() => void selectBoard(board.id)}
                  >
                    <i className={`dot ${dot}`} aria-hidden="true" />
                    <span className="navTitle">{board.title}</span>
                    {board.temporary ? <span className="navTemp">Temporary</span> : null}
                    {board.card_count > 0 ? (
                      <span className="badge muted">{board.card_count}</span>
                    ) : null}
                  </button>
                );
              })}
              {spaceBoards.length === 0 && definition.empty ? (
                <p className="spaceEmpty">{definition.empty}</p>
              ) : null}
              {definition.space === "brain" || definition.space === "work" ? (
                <NewBoardMenu space={definition.space} label={definition.label} />
              ) : null}
            </section>
          );
        })}
      </nav>
    </aside>
  );
}

function BoardActions({ board }: { board: Board }) {
  const boards = useAtrium((state) => state.boards);
  const updateBoard = useAtrium((state) => state.updateBoard);
  const fixed = board.type === "map" || board.type === "inbox";

  if (fixed) return null;
  if (board.status === "archived") {
    return (
      <fieldset className="boardActions" aria-label="Board actions">
        <span className="archivedState">Archived</span>
      </fieldset>
    );
  }

  const spaceBoards = boards
    .filter((item) => item.space === board.space)
    .sort(
      (a, b) =>
        a.sort_order - b.sort_order ||
        a.created_at.localeCompare(b.created_at) ||
        a.id.localeCompare(b.id),
    );
  const index = spaceBoards.findIndex((item) => item.id === board.id);
  const canMoveUp = index > 0;
  const canMoveDown = index >= 0 && index < spaceBoards.length - 1;
  const targetSpace = board.space === "brain" ? "work" : "brain";
  const targetLabel = targetSpace === "brain" ? "Brain" : "Work";
  const daysLeft = board.temp_until
    ? Math.max(0, Math.ceil((Date.parse(board.temp_until) - Date.now()) / 86_400_000))
    : 0;

  return (
    <fieldset className="boardActions" aria-label="Board actions">
      <button
        type="button"
        onClick={() => void updateBoard(board.id, { order: index - 1 })}
        disabled={!canMoveUp}
      >
        Move up
      </button>
      <button
        type="button"
        onClick={() => void updateBoard(board.id, { order: index + 1 })}
        disabled={!canMoveDown}
      >
        Move down
      </button>
      <button type="button" onClick={() => void updateBoard(board.id, { space: targetSpace })}>
        Move to {targetLabel}
      </button>
      {board.temporary ? (
        <>
          <span className="tempState" title={board.temp_until ?? undefined}>
            Temporary · {daysLeft} {daysLeft === 1 ? "day" : "days"} left
          </span>
          <button type="button" onClick={() => void updateBoard(board.id, { keep: true })}>
            Keep
          </button>
        </>
      ) : (
        <button type="button" onClick={() => void updateBoard(board.id, { temporary: true })}>
          Make temporary
        </button>
      )}
      <button type="button" onClick={() => void updateBoard(board.id, { archive: true })}>
        Archive
      </button>
      <SaveTemplateButton boardId={board.id} />
    </fieldset>
  );
}

function ActionAlert() {
  const actionError = useAtrium((state) => state.actionError);
  const clearActionError = useAtrium((state) => state.clearActionError);
  if (!actionError) return null;
  return (
    <div className="actionAlert" role="alert">
      <span>{actionError}</span>
      <button type="button" className="alertDismiss" onClick={clearActionError}>
        Dismiss
      </button>
    </div>
  );
}

function Stage({
  sidebarHidden,
  onToggleSidebar,
  onOpenSearch,
}: {
  sidebarHidden: boolean;
  onToggleSidebar: () => void;
  onOpenSearch: () => void;
}) {
  const ready = useAtrium((state) => state.ready);
  const loading = useAtrium((state) => state.loading);
  const error = useAtrium((state) => state.error);
  const gardens = useAtrium((state) => state.gardens);
  const activeBoard = useAtrium((state) => state.activeBoard);
  const [settingsOpen, setSettingsOpen] = useState(false);

  if (!ready || (loading && !activeBoard && gardens.length > 0)) {
    return (
      <main className="stage">
        <div className="centeredMessage">Loading…</div>
      </main>
    );
  }
  if (error) {
    return (
      <main className="stage">
        <div className="centeredMessage" role="alert">
          <h1>Atrium could not load this Garden</h1>
          <p>{error}</p>
        </div>
      </main>
    );
  }
  if (gardens.length === 0) {
    return (
      <main className="stage">
        <div className="centeredMessage">
          <h1>No Gardens yet</h1>
          <p>Run `atrium init` in a project folder, then reload this page.</p>
        </div>
      </main>
    );
  }
  if (!activeBoard) {
    return (
      <main className="stage">
        <div className="centeredMessage">
          <h1>This Garden has no Boards</h1>
        </div>
      </main>
    );
  }

  return (
    <main className="stage">
      <div className="board">
        <div className="grid" aria-hidden="true" />
        <header className="topbar">
          <div className="topbarLeft">
            <button
              type="button"
              className="iconBtn"
              aria-label={sidebarHidden ? "Show sidebar" : "Hide sidebar"}
              title={sidebarHidden ? "Show sidebar" : "Hide sidebar"}
              onClick={onToggleSidebar}
            >
              ☰
            </button>
            <div className="crumb">
              <span className="crumbSpace">
                {SPACE_LABELS[activeBoard.space] ?? activeBoard.space}
              </span>
              <span className="sep" aria-hidden="true">
                /
              </span>
              <h1 className="crumbTitle">{activeBoard.title}</h1>
            </div>
            <PresencePills />
          </div>
          <div className="topbarRight">
            <button
              type="button"
              className="searchTrigger"
              aria-label="Search this Garden"
              title="Search this Garden (⌘K)"
              onClick={onOpenSearch}
            >
              <span aria-hidden="true">⌕</span> Search <kbd>⌘K</kbd>
            </button>
            <span className="chip">{activeBoard.type}</span>
            <ExportMenu />
            <button
              type="button"
              className="iconBtn"
              aria-label="Settings"
              title="Settings"
              onClick={() => setSettingsOpen(true)}
            >
              ⚙
            </button>
          </div>
        </header>
        <BoardActions board={activeBoard} />
        <BoardCanvas />
        <Inspector />
        {settingsOpen ? <SettingsPanel onClose={() => setSettingsOpen(false)} /> : null}
      </div>
    </main>
  );
}

export function App() {
  const init = useAtrium((state) => state.init);
  const token = useAtrium((state) => state.token);
  const [sidebarHidden, setSidebarHidden] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);

  useEffect(() => {
    void init();
  }, [init]);

  useEffect(() => {
    if (!token) return;
    let socket: WebSocket | null = null;
    let retry: ReturnType<typeof setTimeout> | null = null;
    let closed = false;
    const connect = () => {
      const protocol = window.location.protocol === "https:" ? "wss" : "ws";
      socket = new WebSocket(
        `${protocol}://${window.location.host}/ws?token=${encodeURIComponent(token)}&client=web&origin=${encodeURIComponent(getClientOrigin())}`,
      );
      socket.addEventListener("message", (event) => {
        try {
          const data = JSON.parse(String(event.data)) as { type?: string };
          if (data.type === "change") {
            void useAtrium.getState().handleChangeEvent(data as ChangeEvent);
          } else if (data.type === "presence") {
            useAtrium.getState().setPresenceSessions((data as PresenceEvent).sessions ?? []);
          }
        } catch {
          // Ignore malformed frames; the socket stays open for later events.
        }
      });
      socket.addEventListener("close", () => {
        if (!closed) retry = setTimeout(connect, 1000);
      });
    };
    connect();
    return () => {
      closed = true;
      if (retry) clearTimeout(retry);
      socket?.close();
    };
  }, [token]);

  // Publish active Board, selection, diagram selection and camera to daemon memory for get_context.
  useEffect(() => {
    if (!token) return;
    return startContextPublisher(token);
  }, [token]);

  // ⌘Z / Ctrl+Z outside text inputs undoes only the person's latest edit.
  // Inside inputs and editors the browser's native text undo stays in charge.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey) return;
      if (event.key.toLowerCase() !== "z") return;
      const target = event.target as HTMLElement | null;
      const typing =
        target !== null &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable);
      if (typing) return;
      event.preventDefault();
      void useAtrium.getState().undoLastChange();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  return (
    <div className="app">
      <Sidebar hidden={sidebarHidden} />
      <ActionAlert />
      <Stage
        sidebarHidden={sidebarHidden}
        onToggleSidebar={() => setSidebarHidden((hidden) => !hidden)}
        onOpenSearch={() => setSearchOpen(true)}
      />
      <SearchPalette open={searchOpen} onOpenChange={setSearchOpen} />
    </div>
  );
}
