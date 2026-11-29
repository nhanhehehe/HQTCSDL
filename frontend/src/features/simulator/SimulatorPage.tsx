import { useEffect, useMemo, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { ApiError, getJson, mutationHeaders, requestJson } from '../../api/client'
import { ExternalIcon } from '../../components/Icons'
import { StateBanner } from '../../components/StateBanner'
import type { FarmView } from '../areas/types'
import { useAuth } from '../auth/AuthProvider'
import { QueueView } from './QueueView'
import { RecordComposer } from './RecordComposer'
import { ScenarioGuide } from './ScenarioGuide'
import { SendPanel } from './SendPanel'
import { TimingPanel } from './TimingPanel'
import type { SimulatorCapabilities, WorkspaceDetail, WorkspaceSummary } from './types'

type Gateway = {
  id: string
  gateway_id: string
  name: string
  farm: { id: string }
  nodes: { id: string; device_id: string; name: string }[]
}
type Page<T> = { items: T[]; next_cursor: string | null }

async function loadFarms(signal: AbortSignal): Promise<FarmView[]> {
  const result: FarmView[] = []
  let cursor: string | null = null
  do {
    const query = new URLSearchParams({ status: 'ALL', page_size: '100' })
    if (cursor) query.set('cursor', cursor)
    const page: Page<FarmView> = await getJson(`/api/v1/farms?${query}`, signal)
    result.push(...page.items)
    cursor = page.next_cursor
  } while (cursor && !signal.aborted)
  // Workspace đã lưu trữ vẫn cần mở lại để xem queue và ghi nhận ca vòng đời.
  return result
}

async function loadGateways(signal: AbortSignal): Promise<Gateway[]> {
  const result: Gateway[] = []
  let cursor: string | null = null
  do {
    const query = new URLSearchParams({ page_size: '100' })
    if (cursor) query.set('cursor', cursor)
    const page: Page<Gateway> = await getJson(`/api/v1/gateways?${query}`, signal)
    result.push(...page.items)
    cursor = page.next_cursor
  } while (cursor && !signal.aborted)
  return result
}

function errorMessage(error: unknown): string {
  return error instanceof ApiError ? error.message : 'Không tải được Simulator. Hãy thử lại.'
}

const unavailableReason: Record<SimulatorCapabilities['reason'], string> = {
  READY: 'Sẵn sàng',
  FLAG_DISABLED: 'Chưa bật HQ_SIMULATOR_ENABLED trên Backend.',
  WRONG_ENV: 'Backend không chạy với HQ_ENV=test.',
  DB_MISMATCH: 'DB runtime không khớp HQ_SIMULATOR_EXPECT_DATABASE.',
  SCHEMA_MISMATCH: 'Schema DB test chưa đúng revision hỗ trợ.',
}

function workerPillClass(status: SimulatorCapabilities['monitoring']): string {
  if (status === 'running') return 'sim-hero-pill sim-hero-pill-ok'
  if (status === 'starting') return 'sim-hero-pill sim-hero-pill-warn'
  if (status === 'disabled') return 'sim-hero-pill'
  return 'sim-hero-pill sim-hero-pill-err'
}

const quickVerifyLinks = [
  { href: '/dashboard', label: 'Dashboard' },
  { href: '/measurements', label: 'Dữ liệu đo' },
  { href: '/monitoring', label: 'Giám sát' },
  { href: '/alerts', label: 'Cảnh báo' },
  { href: '/reports', label: 'Báo cáo' },
  { href: '/devices', label: 'Thiết bị & Khóa' },
  { href: '/areas', label: 'Farm & Zone' },
]

export function SimulatorPage() {
  const auth = useAuth()
  const csrf = auth.session?.csrf_token
  const [capabilities, setCapabilities] = useState<SimulatorCapabilities | null>(null)
  const [farms, setFarms] = useState<FarmView[]>([])
  const [gateways, setGateways] = useState<Gateway[]>([])
  const [workspaces, setWorkspaces] = useState<WorkspaceSummary[]>([])
  const [farmId, setFarmId] = useState('')
  const [gatewayId, setGatewayId] = useState('')
  const [workspaceId, setWorkspaceId] = useState('')
  const workspaceIdRef = useRef(workspaceId)
  workspaceIdRef.current = workspaceId
  const [workspace, setWorkspace] = useState<WorkspaceDetail | null>(null)
  const [name, setName] = useState('')
  const [showCreateForm, setShowCreateForm] = useState(false)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [presetRequest, setPresetRequest] = useState<{
    id: number; name: string; workspaceId: string
  } | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    async function load() {
      setLoading(true)
      try {
        const caps = await getJson<SimulatorCapabilities>('/api/v1/simulator/capabilities', controller.signal)
        if (controller.signal.aborted) return
        setCapabilities(caps)
        if (!caps.enabled) return
        const [nextFarms, nextGateways, listed] = await Promise.all([
          loadFarms(controller.signal),
          loadGateways(controller.signal),
          getJson<{ items: WorkspaceSummary[] }>('/api/v1/simulator/workspaces', controller.signal),
        ])
        if (controller.signal.aborted) return
        setFarms(nextFarms)
        setGateways(nextGateways)
        setWorkspaces(listed.items)
        const first = listed.items[0]
        if (first) {
          setFarmId(first.farm_id)
          setGatewayId(first.gateway_id)
          setWorkspaceId(first.id)
        } else if (nextFarms[0]) {
          setFarmId(nextFarms[0].id)
        }
      } catch (error) {
        if (!controller.signal.aborted) setMessage(errorMessage(error))
      } finally {
        if (!controller.signal.aborted) setLoading(false)
      }
    }
    void load()
    return () => controller.abort()
  }, [])

  useEffect(() => {
    if (!workspaceId) {
      setWorkspace(null)
      return
    }
    const controller = new AbortController()
    setWorkspace(null)
    void getJson<WorkspaceDetail>(`/api/v1/simulator/workspaces/${workspaceId}`, controller.signal)
      .then(value => { if (!controller.signal.aborted) setWorkspace(value) })
      .catch(error => { if (!controller.signal.aborted) setMessage(errorMessage(error)) })
    return () => controller.abort()
  }, [workspaceId])

  const farmGateways = useMemo(
    () => gateways.filter(item => item.farm.id === farmId),
    [gateways, farmId],
  )
  const matchingWorkspaces = useMemo(
    () => workspaces.filter(item => item.farm_id === farmId && item.gateway_id === gatewayId),
    [workspaces, farmId, gatewayId],
  )
  const selectedGateway = gateways.find(item => item.id === gatewayId)
  const createFormVisible = showCreateForm || !workspace

  async function refreshWorkspace(expectedId: string) {
    const updated = await getJson<WorkspaceDetail>(`/api/v1/simulator/workspaces/${expectedId}`)
    if (workspaceIdRef.current !== expectedId) return
    setWorkspace(updated)
    setWorkspaces(previous => previous.map(item => item.id === updated.id ? updated : item))
  }

  function selectFarm(id: string) {
    // Bộ chọn này chỉ đổi dữ liệu của Simulator, không đụng Farm vận hành trên Topbar.
    setFarmId(id)
    setGatewayId('')
    setWorkspaceId('')
    setMessage('')
  }

  function selectGateway(id: string) {
    setGatewayId(id)
    setWorkspaceId('')
    setMessage('')
  }

  async function createWorkspace(event: FormEvent) {
    event.preventDefault()
    if (!csrf || !auth.canWrite() || !farmId || !gatewayId || !name.trim()) return
    setBusy(true)
    setMessage('')
    try {
      const created = await requestJson<WorkspaceDetail>('/api/v1/simulator/workspaces', {
        method: 'POST', headers: mutationHeaders(csrf),
        body: JSON.stringify({ farm_id: farmId, gateway_id: gatewayId, name: name.trim() }),
      })
      setWorkspaces(previous => [...previous, created])
      setWorkspaceId(created.id)
      setWorkspace(created)
      setName('')
      setShowCreateForm(false)
      setMessage('Đã tạo workspace và lưu trên Backend.')
    } catch (error) {
      setMessage(errorMessage(error))
    } finally {
      setBusy(false)
    }
  }

  const passCount = workspace ? workspace.checks.filter(item => item.status === 'PASS').length : 0
  const failCount = workspace ? workspace.checks.filter(item => item.status === 'FAIL').length : 0

  return (
    <div className="sim-page">
      <header className="sim-hero">
        <div className="sim-hero-text">
          <span className="sim-hero-eyebrow">
            <span className="sim-hero-dot" aria-hidden="true" />
            <span>Môi trường kiểm thử · Real Ingestion &amp; Worker</span>
          </span>
          <h1>Gateway Simulator</h1>
          <p>Chọn Gateway và workspace để chạy từng bước kịch bản qua API ingestion và worker thật.</p>
        </div>
        {capabilities && (
          <div className="sim-cap-strip" aria-label="Trạng thái kết nối">
            <span className={capabilities.enabled ? 'sim-hero-pill sim-hero-pill-ok' : 'sim-hero-pill sim-hero-pill-warn'}>
              DB: {capabilities.database_name ?? 'Chưa xác minh'}
            </span>
            <span className={workerPillClass(capabilities.monitoring)}>
              Worker: {capabilities.monitoring}
            </span>
            <span className="sim-hero-pill">
              Schema: {capabilities.schema_revision ?? '—'} · Gen {capabilities.dataset_generation}
            </span>
          </div>
        )}
      </header>

      {message && <StateBanner tone="info" message={message} />}
      {loading && <StateBanner message="Đang kiểm tra Simulator và danh sách workspace…" />}
      {capabilities && !capabilities.enabled && (
        <StateBanner tone="warn" message={unavailableReason[capabilities.reason]} />
      )}

      {capabilities?.enabled && (
        <section className="card sim-command-card" aria-label="Chọn workspace">
          <div className="sim-command-row">
            <label>
              Farm của Simulator
              <select name="simulator_farm_id" value={farmId} onChange={event => selectFarm(event.target.value)}>
                <option value="">Chọn Farm</option>
                {farms.map(farm => (
                  <option key={farm.id} value={farm.id}>
                    {farm.code} · {farm.name}{farm.archived_at ? ' · đã lưu trữ' : ''}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Gateway
              <select
                name="simulator_gateway_id"
                value={gatewayId}
                onChange={event => selectGateway(event.target.value)}
                disabled={!farmId}
              >
                <option value="">Chọn Gateway</option>
                {farmGateways.map(gateway => (
                  <option key={gateway.id} value={gateway.id}>
                    {gateway.gateway_id} · {gateway.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Workspace đã lưu
              <select
                name="simulator_workspace_id"
                value={workspaceId}
                onChange={event => setWorkspaceId(event.target.value)}
                disabled={!gatewayId}
              >
                <option value="">Chọn workspace</option>
                {matchingWorkspaces.map(item => (
                  <option key={item.id} value={item.id}>
                    {item.name}{item.stale ? ' · generation cũ' : ''}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              className="btn-secondary"
              aria-expanded={createFormVisible}
              onClick={() => setShowCreateForm(previous => !previous)}
            >
              {createFormVisible && workspace ? 'Đóng tạo mới' : '+ Tạo workspace'}
            </button>
          </div>

          {createFormVisible && (
            <form className="sim-create-form" onSubmit={event => void createWorkspace(event)}>
              <label>
                Tên workspace mới
                <input
                  name="workspace_name"
                  value={name}
                  maxLength={80}
                  autoComplete="off"
                  onChange={event => setName(event.target.value)}
                  placeholder="Ví dụ: Kiểm tra ACK2 lần 1…"
                />
              </label>
              <button
                type="submit"
                className="btn-primary"
                disabled={busy || !auth.canWrite() || !farmId || !gatewayId || !name.trim()}
              >
                {busy ? 'Đang tạo…' : 'Tạo workspace'}
              </button>
            </form>
          )}

          {workspace && (
            <div className="sim-workspace-meta">
              <span>
                Đang mở: <strong translate="no">{workspace.name}</strong> · Gateway cố định:{' '}
                <strong className="mono" translate="no">{workspace.gateway_code}</strong> · Đã lưu bền vững trên Backend
              </span>
              <span>
                Bộ chọn này không tự đổi Farm trên Topbar — kiểm tra Farm vận hành khi mở trang đối chiếu.
              </span>
            </div>
          )}

          {workspace?.stale && (
            <StateBanner
              tone="warn"
              message="Generation đã đổi. Workspace này chỉ để xem; hãy tạo workspace mới để gửi."
            />
          )}
        </section>
      )}

      {workspace && selectedGateway && (
        <>
          <section className="card sim-kpi-strip" aria-label="Tóm tắt hàng đợi và liên kết đối chiếu">
            <div className="sim-kpi-tiles">
              <div className="sim-kpi-chip sim-kpi-chip-pending">
                <span className="sim-kpi-chip-label">Pending</span>
                <strong className="sim-kpi-chip-val">{workspace.counts.pending}</strong>
              </div>
              <div className="sim-kpi-chip sim-kpi-chip-quarantine">
                <span className="sim-kpi-chip-label">Cách ly</span>
                <strong className="sim-kpi-chip-val">{workspace.counts.quarantine}</strong>
              </div>
              <div className="sim-kpi-chip sim-kpi-chip-released">
                <span className="sim-kpi-chip-label">Đã release</span>
                <strong className="sim-kpi-chip-val">{workspace.counts.released}</strong>
              </div>
              <div className="sim-kpi-chip sim-kpi-chip-checks">
                <span className="sim-kpi-chip-label">Bước đạt</span>
                <strong className="sim-kpi-chip-val">
                  {passCount}{failCount > 0 ? ` (${failCount} lỗi)` : ''}
                </strong>
              </div>
            </div>
            <nav className="sim-quick-links" aria-label="Màn hình đối chiếu">
              {quickVerifyLinks.map(link => (
                <Link
                  key={link.href}
                  to={link.href}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="sim-link-pill"
                >
                  <span>{link.label}</span>
                  <ExternalIcon size={12} />
                </Link>
              ))}
            </nav>
          </section>

          <div className="sim-cockpit">
            <aside className="sim-rail" aria-label="Hướng dẫn kịch bản và mốc thời gian">
              <ScenarioGuide
                key={`guide-${workspace.id}`}
                workspace={workspace}
                onChanged={() => refreshWorkspace(workspace.id)}
                onPreset={presetName => setPresetRequest(previous => ({
                  id: (previous?.id ?? 0) + 1, name: presetName, workspaceId: workspace.id,
                }))}
              />
              <TimingPanel
                key={`timing-${workspace.id}`}
                workspace={workspace}
                monitoring={capabilities?.monitoring ?? 'disabled'}
                onChanged={() => refreshWorkspace(workspace.id)}
              />
            </aside>

            <div className="sim-workbench">
              <RecordComposer
                key={workspace.id}
                workspace={workspace}
                nodes={selectedGateway.nodes}
                onChanged={() => refreshWorkspace(workspace.id)}
                presetRequest={presetRequest}
              />
              <SendPanel
                key={`send-${workspace.id}`}
                workspace={workspace}
                onChanged={() => refreshWorkspace(workspace.id)}
              />
              <QueueView
                key={`queue-${workspace.id}`}
                workspace={workspace}
                onChanged={() => refreshWorkspace(workspace.id)}
              />
            </div>
          </div>
        </>
      )}
    </div>
  )
}
