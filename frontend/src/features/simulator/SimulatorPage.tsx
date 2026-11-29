import { useEffect, useMemo, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { ApiError, getJson, mutationHeaders, requestJson } from '../../api/client'
import { PageHeader } from '../../components/PageHeader'
import { StateBanner } from '../../components/StateBanner'
import type { FarmView } from '../areas/types'
import { useAuth } from '../auth/AuthProvider'
import { QueueView } from './QueueView'
import { RecordComposer } from './RecordComposer'
import { SendPanel } from './SendPanel'
import { ScenarioGuide } from './ScenarioGuide'
import { TimingPanel } from './TimingPanel'
import type { SimulatorCapabilities, WorkspaceDetail, WorkspaceSummary } from './types'

type Gateway = { id: string; gateway_id: string; name: string; farm: { id: string }; nodes: { id: string; device_id: string; name: string }[] }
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
      setMessage('Đã tạo workspace và lưu trên Backend.')
    } catch (error) {
      setMessage(errorMessage(error))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="stack">
      <PageHeader eyebrow="Môi trường kiểm thử" title="Gateway Simulator"
        description="Chọn Gateway và workspace để chạy từng kịch bản đo qua Backend thật." />

      {message && <StateBanner tone="info" message={message} />}
      {loading && <StateBanner message="Đang kiểm tra Simulator và các workspace…" />}
      {capabilities && !capabilities.enabled && (
        <StateBanner tone="warn" message={unavailableReason[capabilities.reason]} />
      )}

      {capabilities && (
        <section className="card stack-sm" aria-label="Trạng thái kết nối">
          <h2>Kết nối</h2>
          <p>DB runtime: <strong>{capabilities.database_name ?? 'Chưa xác minh'}</strong>
            {' · '}Schema: {capabilities.schema_revision ?? 'Chưa xác minh'}
            {' · '}Worker: <strong>{capabilities.monitoring}</strong></p>
          <p className="muted">Generation: {capabilities.dataset_generation}. Cảnh báo và ngưỡng chỉ được xác nhận sau khi worker xử lý.</p>
        </section>
      )}

      {capabilities?.enabled && (
        <section className="card stack" aria-label="Chọn workspace">
          <h2>Workspace kiểm thử</h2>
          <div className="row">
            <label>Farm của Simulator
              <select value={farmId} onChange={event => selectFarm(event.target.value)}>
                <option value="">Chọn Farm</option>
                {farms.map(farm => <option key={farm.id} value={farm.id}>
                  {farm.code} · {farm.name}{farm.archived_at ? ' · đã lưu trữ' : ''}
                </option>)}
              </select>
            </label>
            <label>Gateway
              <select value={gatewayId} onChange={event => selectGateway(event.target.value)} disabled={!farmId}>
                <option value="">Chọn Gateway</option>
                {farmGateways.map(gateway => <option key={gateway.id} value={gateway.id}>{gateway.gateway_id} · {gateway.name}</option>)}
              </select>
            </label>
            <label>Workspace đã lưu
              <select value={workspaceId} onChange={event => setWorkspaceId(event.target.value)} disabled={!gatewayId}>
                <option value="">Chọn workspace</option>
                {matchingWorkspaces.map(item => <option key={item.id} value={item.id}>{item.name}{item.stale ? ' · generation cũ' : ''}</option>)}
              </select>
            </label>
          </div>
          <form className="row" onSubmit={event => void createWorkspace(event)}>
            <label>Tên workspace mới
              <input value={name} maxLength={80} onChange={event => setName(event.target.value)} placeholder="Ví dụ: Kiểm tra ACK2 lần 1" />
            </label>
            <button type="submit" className="btn-primary" disabled={busy || !auth.canWrite() || !farmId || !gatewayId || !name.trim()}>
              {busy ? 'Đang tạo…' : 'Tạo workspace'}
            </button>
          </form>
          {workspace && (
            <div className="stack-sm">
              <h3>{workspace.name}</h3>
              <p>Gateway cố định: <strong>{workspace.gateway_code}</strong>. Pending: {workspace.counts.pending}, cách ly: {workspace.counts.quarantine}, đã release: {workspace.counts.released}.</p>
              {workspace.stale && <StateBanner tone="warn" message="Generation đã đổi. Workspace này chỉ để xem; hãy tạo workspace mới để gửi." />}
              <p className="muted">Workspace và queue được lưu trên Backend. Sau khi tải lại hoặc đăng nhập, chọn lại workspace để tiếp tục.</p>
            </div>
          )}
          <p><Link to="/devices">Mở Thiết bị & Khóa</Link> để chuẩn bị Gateway/Node; <Link to="/areas">mở Farm & Zone</Link> để kiểm tra nguồn.</p>
        </section>
      )}
      {workspace && selectedGateway && (
        <>
          <TimingPanel key={`timing-${workspace.id}`} workspace={workspace}
            monitoring={capabilities?.monitoring ?? 'disabled'}
            onChanged={() => refreshWorkspace(workspace.id)} />
          <ScenarioGuide key={`guide-${workspace.id}`} workspace={workspace}
            onChanged={() => refreshWorkspace(workspace.id)}
            onPreset={name => setPresetRequest(previous => ({
              id: (previous?.id ?? 0) + 1, name, workspaceId: workspace.id,
            }))} />
          <RecordComposer key={workspace.id} workspace={workspace} nodes={selectedGateway.nodes}
            onChanged={() => refreshWorkspace(workspace.id)} presetRequest={presetRequest} />
          <QueueView key={`queue-${workspace.id}`} workspace={workspace}
            onChanged={() => refreshWorkspace(workspace.id)} />
          <SendPanel key={`send-${workspace.id}`} workspace={workspace}
            onChanged={() => refreshWorkspace(workspace.id)} />
        </>
      )}
    </div>
  )
}
