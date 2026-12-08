const rows = [
  ["001", "ada", "ada@local", "pro"],
  ["002", "linus", "linus@local", "team"],
  ["003", "grace", "grace@local", "pro"],
  ["004", "edsger", "e.w@local", "free"],
  ["005", "barbara", "bl@local", "team"],
]

export function TerminalPreview() {
  return (
    <div className="hero-preview">
      <div className="preview" aria-hidden="true">
        <div className="preview-bar">
          <span className="preview-dots">
            <i />
            <i />
            <i />
          </span>
          <span className="preview-title">dient — explorer</span>
          <span className="preview-size">120×34</span>
        </div>

        <div className="preview-body">
          <div className="preview-tree">
            <div className="tree-head">projects</div>
            <div className="tree-row open">
              <span className="caret">▾</span> production
            </div>
            <div className="tree-row db selected">
              <span className="branch">├─</span>
              <span className="dot" /> shop
            </div>
            <div className="tree-row db">
              <span className="branch">├─</span>
              <span className="dot dim" /> cache
            </div>
            <div className="tree-row db">
              <span className="branch">└─</span>
              <span className="dot dim" /> events
            </div>
            <div className="tree-row open">
              <span className="caret">▾</span> local
            </div>
            <div className="tree-row db">
              <span className="branch">└─</span>
              <span className="dot dim" /> notes.db
            </div>
          </div>

          <div className="preview-table">
            <div className="table-head">
              <span>id</span>
              <span>name</span>
              <span>email</span>
              <span>plan</span>
            </div>
            {rows.map(([id, name, email, plan], index) => (
              <div className={`table-row${index === 1 ? " active" : ""}`} key={id}>
                <span>{id}</span>
                <span>{name}</span>
                <span>{email}</span>
                <span>{plan}</span>
              </div>
            ))}
            <div className="table-more">… 1,243 more rows</div>
          </div>
        </div>

        <div className="preview-foot">
          <span className="mode">NORMAL</span>
          <span>postgres://shop</span>
          <span className="spacer" />
          <span>1,248 rows</span>
        </div>
      </div>

      <div className="preview-caption" aria-hidden="true">
        <span>fig. 01 — the explorer</span>
        <span>space · Q · ?</span>
      </div>
    </div>
  )
}
