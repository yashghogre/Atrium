export function ConflictBanner({
  onShowAgent,
  onKeepMine,
}: {
  onShowAgent: () => void;
  onKeepMine: () => void;
}) {
  return (
    <div className="conflictBanner" role="alert" aria-label="Card changed in another session">
      <p className="conflictText">This card changed in another session while you were editing.</p>
      <div className="conflictActions">
        <button type="button" className="conflictBtn conflictBtnPrimary" onClick={onShowAgent}>
          Show agent's version
        </button>
        <button type="button" className="conflictBtn" onClick={onKeepMine}>
          Keep mine
        </button>
      </div>
    </div>
  );
}
