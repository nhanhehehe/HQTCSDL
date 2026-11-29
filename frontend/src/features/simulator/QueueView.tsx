import type { QueueEntry, WorkspaceDetail } from './types'

function RecordRow({ entry }: { entry: QueueEntry }) {
  return (
    <li className="simulator-queue-item">
      <details>
        <summary>
          <strong>{entry.record.device_id}</strong> · boot {entry.record.boot_id} / seq {entry.record.seq}
          {' · '}{entry.priority} · {entry.state}
          {entry.reason ? ` · ${entry.reason}` : ''}
        </summary>
        <pre className="simulator-record-json">{JSON.stringify(entry.record, null, 2)}</pre>
      </details>
    </li>
  )
}

export function QueueView({ workspace }: { workspace: WorkspaceDetail }) {
  return (
    <section className="card stack" aria-label="Hàng đợi bản đo">
      <h2>Hàng đợi</h2>
      <p className="muted">Bản đã lưu giữ nguyên identity và nội dung qua tải lại hoặc khởi động lại Backend.</p>
      <div className="simulator-queue-columns">
        <div>
          <h3>Pending ({workspace.pending.length})</h3>
          {workspace.pending.length === 0 ? <p className="muted">Chưa có bản chờ gửi.</p>
            : <ul>{workspace.pending.map(entry => <RecordRow key={entry.entry_id} entry={entry} />)}</ul>}
        </div>
        <div>
          <h3>Cách ly ({workspace.quarantine.length})</h3>
          {workspace.quarantine.length === 0 ? <p className="muted">Chưa có bản bị cách ly.</p>
            : <ul>{workspace.quarantine.map(entry => <RecordRow key={entry.entry_id} entry={entry} />)}</ul>}
        </div>
      </div>
    </section>
  )
}
