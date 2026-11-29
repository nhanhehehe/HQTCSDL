# Web Gateway Simulator — giao diện và hợp đồng triển khai

Tài liệu này chốt Phase 1 của [issue #34](https://github.com/nhanhehehe/HQTCSDL/issues/34). Trang `/simulator` dùng HTTP ingestion, SQL Server và monitoring worker đang chạy; kết quả trên UI phải phân biệt ACK2 của ingestion với kết quả đối chiếu do Admin tự xác nhận. [Kế hoạch theo lát](web-simulator-implementation-plan.md) là thứ tự thực hiện. Hợp đồng dưới đây là đích cuối của Phase 2; một slice chỉ công bố endpoint khi luồng tương ứng hoạt động.

## 1. Luồng màn hình

```text
┌──────────────────────── Simulator (chỉ Admin, profile test) ──────────────────────┐
│ Kết nối   DB: HQTCSDL_test_nhan · Worker: running · Farm [▼] · Gateway [▼]       │
│           Workspace [▼] [Tạo workspace] · Key [••••••••] (chỉ trong trang)       │
├───────────────────────────┬───────────────────────────────────────────────────────┤
│ Kịch bản                  │ Bản đo                                                │
│ [Kết nối và nguồn ▼]      │ Node [▼] / nhập mã nâng cao · boot_id · seq           │
│ Chuẩn bị → Bước 1/4       │ t_node / recv_time · VALID / UNKNOWN · RSSI            │
│ Thao tác · Kỳ vọng        │ nhiệt độ · ẩm không khí · áp suất · ánh sáng · ẩm đất  │
│ [Đạt] [Lỗi] [Chưa chạy]   │ status/value từng đại lượng · [Thêm vào queue]       │
│ Ghi chú [____________]   │ [Mẫu nhanh] chỉ điền nháp, cần xác nhận thêm          │
├───────────────────────────┴───────────────────────────────────────────────────────┤
│ Queue: pending / quarantine · mở nguyên bản · nhân bản / tạo xung đột             │
│ [Gửi một batch 1–50] [Mô phỏng mất ACK2] · KHÔNG tự gửi lại                       │
│ Kết quả: HTTP · số gửi/release/giữ pending/quarantine · ACK2/action từng item     │
│ Đối chiếu: Dashboard · Dữ liệu đo · Giám sát · Cảnh báo · Báo cáo                  │
└───────────────────────────────────────────────────────────────────────────────────┘
```

Các vùng kết nối, bản đo, queue và kết quả có trạng thái tải/lỗi riêng. Chọn workspace khác hoặc reload phải tải lại queue, operation cuối và tiến độ trước khi mở nút gửi. Chọn Gateway khác **không** sửa workspace cũ: chọn hoặc tạo workspace gắn Gateway đó. Bộ chọn Farm này độc lập với `OperationalFarmContext`; link vận hành không tự đổi Farm trên Topbar. Vì thế UI nhắc người dùng kiểm đúng Farm ở trang đích.

## 2. Quyền, bật tính năng và ranh giới dữ liệu

1. Mọi endpoint `/api/v1/simulator` yêu cầu phiên Admin hiện còn hiệu lực. GET dùng cookie phiên; POST/PATCH dùng `Origin` đúng `HQ_WEB_ORIGIN`, `X-HQ-Client: web`, `X-CSRF-Token` và JSON đúng như [`require_json_mutation`](../../backend/app/core/web.py). Không đưa API key vào query, URL, localStorage, sessionStorage hoặc cookie. Trang giữ key trong state bộ nhớ, xóa khi rời route, logout hoặc đổi Gateway/workspace.
2. `GET /capabilities` trả `enabled: false` nếu thiếu flag `HQ_SIMULATOR_ENABLED=true`, `HQ_ENV=test`, DB chưa kết nối hoặc tên DB không đúng `HQ_SIMULATOR_EXPECT_DATABASE`. Khi false, endpoint workspace/gửi từ chối `503 SIMULATOR_UNAVAILABLE` hoặc `409 SIMULATOR_CONTEXT_CHANGED`; không có ghi file hay HTTP ingestion. Không chỉ so tên trong URL: trên **chính SQLAlchemy engine runtime** chạy `SELECT DB_NAME()` và so khớp chính xác với tên DB được cấu hình. Lấy `alembic_version.version_num` trên cùng DB để hiển thị revision và từ chối schema không đúng head đã hỗ trợ. Không trả URL, user SQL, mật khẩu hoặc host trong DTO/log. Probe lại trước mỗi mutation; không cache một lần khi khởi động.
3. `HQ_SIMULATOR_INGESTION_BASE_URL` là URL server cấu hình, mặc định `http://127.0.0.1:8000` cho profile local. Chỉ chấp nhận HTTP loopback (`127.0.0.1` hoặc `[::1]`), không có userinfo/path/query/fragment; validate khi tải config. Không nhận URL từ browser. Cùng Backend process ở cổng này nhận `/api/v1/ingestion/measurements`; chạy một worker uvicorn để file lock chỉ cần bảo vệ trong một process. Khi đổi cổng Backend phải đổi biến này cùng lúc.
4. Admin chỉ thấy workspace của `admin.id` từ phiên, không nhận owner từ client. `workspace_id` là UUID ngẫu nhiên; đọc ID không thuộc owner trả `404 WORKSPACE_NOT_FOUND`. Workspace giữ `gateway_id`, `gateway_code`, `farm_id` cố định sau tạo. Trước gửi, xác minh Gateway còn tồn tại và vẫn thuộc Farm gốc. `dataset_generation` từ `HQ_DATASET_GENERATION` được ghim lúc tạo; generation khác làm workspace chỉ đọc và trả `409 DATASET_GENERATION_CHANGED` cho mutation. Không tự biến queue cũ thành dữ liệu của thế hệ mới.
5. File runtime ở `backend/.simulator/workspaces/<workspace_id>.json` (đã ignore); CLI tiếp tục dùng `--state` riêng. Mỗi workspace là **một** JSON document gồm metadata, queue, lịch sử bản và operations. Ghi qua file tạm cùng thư mục, flush/fsync, `os.replace`; từ chối path không phải UUID và không theo symlink. Không ghi key, header, response thô hoặc exception HTTP vào document. Chỉ lưu status/error code được allowlist. Tạo thư mục với quyền hạn chế trên host hỗ trợ; máy local test vẫn cần kiểm quyền thư mục.
6. Giới hạn mỗi workspace: 500 pending + quarantine, 100 operations gần nhất, 2 MiB JSON, ghi chú tối đa 500 ký tự mỗi bước. Không xóa pending/quarantine để nhường chỗ; báo `409 WORKSPACE_LIMIT_REACHED`. Lịch sử đã release cần giữ tối đa 500 bản gần nhất để tạo lại, trim bản cũ khi không còn operation đang tham chiếu. Giới hạn 20 workspace mỗi Admin; không tự xóa dữ liệu cũ. Operation đã trim không dùng để kết luận kết quả; UI nói rõ lịch sử giới hạn.

## 3. DTO và endpoint

Web API trả lỗi theo envelope hiện có: `{ "error": { "code", "message", "retryable", "details"? }, "request_id" }`, và `Cache-Control: no-store`. Số ID SQL ở dạng string như API hiện có. Mọi thời điểm API là ISO UTC `Z`; số giây Unix trong bản đo là integer như ingestion. Danh sách có thứ tự ổn định theo `created_at`, rồi ID. Không có endpoint nhập key tách khỏi gửi.

| Endpoint | Request | Response / ý nghĩa |
| --- | --- | --- |
| `GET /capabilities` | Không query | `SimulatorCapabilities` bên dưới; kể cả disabled vẫn yêu cầu Admin. |
| `GET /workspaces` | Không query | `{items: WorkspaceSummary[]}` chỉ của owner; workspace generation cũ có nhãn `stale`, vẫn đọc được. |
| `POST /workspaces` | `{farm_id, gateway_id, name}` | `201 WorkspaceDetail`; xác minh Gateway thuộc Farm, tên 1–80 ký tự, không nhận key. |
| `GET /workspaces/{id}` | Không query | `WorkspaceDetail` gồm queue và operation gần nhất; `404` nếu không thuộc owner. |
| `POST /workspaces/{id}/records` | `{record, priority: "online" \| "backlog"}` | `201 QueueEntry`; record giữ nguyên các trường đã nhập. Xác thực schema hình dạng, không chấm nguồn/quyền/giá trị nghiệp vụ thay ingestion. |
| `POST /workspaces/{id}/records/{entry_id}/copies` | `{mode: "identical" \| "conflict", patch?: {measurements: {temperature?: Metric, ...}}}` | `201 QueueEntry`; bản identical là deep copy nguyên record, conflict thay đúng một metric và giữ `device_id/boot_id/seq`. Có thể copy từ pending/released/quarantine. |
| `POST /workspaces/{id}/send` | `{api_key, max_batch_size: 1..50, simulate_lost_response: boolean}` | `202 SendOperation`; tạo operation trước HTTP, kết quả có thể `UNCERTAIN`. Không echo key. |
| `GET /workspaces/{id}/operations/{operation_id}` | Không query | `SendOperation`; tải lại khi POST send timeout/mất phản hồi. |
| `PATCH /workspaces/{id}/checks/{scenario_id}/{step_id}` | `{status: "PASS" \| "FAIL" \| "NOT_RUN", note}` | `ScenarioCheck`; nhận định của Admin, không tự suy ra từ HTTP 200. |
| `POST /workspaces/{id}/timeline/replay` | `{}` | Lưu mốc Unix UTC vào workspace để ba mẫu replay cùng dùng sau reload. |
| `POST /workspaces/{id}/timeline/timeout` | `{wait_seconds: 60..86400}` | Lưu thời điểm bắt đầu và T; đồng hồ UI không thay trạng thái worker. |

```ts
type SimulatorCapabilities = {
  enabled: boolean
  reason: 'READY' | 'FLAG_DISABLED' | 'WRONG_ENV' | 'DB_UNAVAILABLE' |
          'DB_MISMATCH' | 'SCHEMA_MISMATCH'
  database_name: string | null       // chỉ tên DB đã xác minh, không chứa URL
  schema_revision: string | null
  dataset_generation: string
  monitoring: 'disabled' | 'starting' | 'running' | 'lock_unavailable' |
              'schema_missing' | 'dead'
}

type MeasurementRecord = {
  device_id: string; boot_id: number; seq: number
  t_node: number | null; time_status: 'VALID' | 'UNKNOWN'; recv_time: number
  rssi?: number | null
  measurements: {
    temperature: Metric; airHumidity: Metric; pressure: Metric
    light: Metric; soilMoisture: Metric
  }
}
type Metric = {value: number | null; status: 'OK' | 'READ_ERROR' | 'INVALID_VALUE'}

type QueueEntry = {
  entry_id: string; priority: 'online' | 'backlog'; record: MeasurementRecord
  attempts: number; state: 'pending' | 'quarantine' | 'released'
  reason?: string; created_at: string
}
type WorkspaceSummary = {
  id: string; name: string; farm_id: string; gateway_id: string
  gateway_code: string; owner_admin_id: string; dataset_generation: string
  stale: boolean; created_at: string; updated_at: string
  counts: {pending: number; quarantine: number; released: number}
}
type WorkspaceDetail = WorkspaceSummary & {
  pending: QueueEntry[]; quarantine: QueueEntry[]; released: QueueEntry[]
  latest_operation: SendOperation | null; checks: ScenarioCheck[]
  timeline: {replay_anchor_epoch: number | null; timeout_started_at: string | null
             timeout_wait_seconds: number | null}
}
type SendOperation = {
  id: string; workspace_id: string; state: 'IN_FLIGHT' | 'COMPLETED' | 'UNCERTAIN'
  created_at: string; finished_at: string | null
  sent_entry_ids: string[]; http_status: number | null
  sent_count: number; released: number; kept_pending: number; quarantined: number
  error_code: string | null; retry_after_seconds: number | null
  records: {entry_id: string; index: number; status: string | null
            action: 'RELEASE' | 'RETRY' | 'QUARANTINE'; reason: string | null}[]
}
type ScenarioCheck = {
  scenario_id: string; step_id: string; status: 'PASS' | 'FAIL' | 'NOT_RUN'
  note: string; updated_at: string
}
```

**Lưu ý chính xác số:** JSON number của JS an toàn tối đa `2^53 - 1`, còn ingestion cho boot/seq đến int64. Form web chỉ nhận số an toàn; nếu cần toàn miền int64 phải dùng input string và chuyển thành JSON integer chính xác bằng serializer riêng, không `Number()` rồi làm tròn. Giá trị metric giữ precision của ingestion (temperature/airHumidity/pressure 2 số lẻ; light/soilMoisture 1); `0` khác `null`. `UNKNOWN` bắt buộc `t_node=null`; `READ_ERROR`/`INVALID_VALUE` bắt buộc `value=null`. Bộ mẫu điền đủ năm đại lượng theo thứ tự canonical. Backend xác thực cấu trúc để tránh file độc hại, ingestion vẫn quyết định ACK2 thực.

## 4. Vòng đời và phục hồi

```text
Tạo workspace → chọn Gateway cố định → thêm queue pending
                 ├─ copy identical/conflict → pending mới, entry_id mới
                 └─ gửi: lưu operation IN_FLIGHT + snapshot entry_id → HTTP ingestion
                         ├─ response 200 hợp lệ → ACK validator → atomic persist
                         │    RELEASE → released; QUARANTINE → quarantine;
                         │    RETRY → pending; operation COMPLETED
                         ├─ HTTP 4xx/5xx → pending giữ nguyên; operation COMPLETED
                         └─ timeout / mất ACK2 / process chết → pending giữ nguyên;
                              operation UNCERTAIN khi tải lại
```

Một `threading.Lock` theo workspace trong process bảo vệ **cả đọc-sửa-ghi file lẫn toàn bộ send**. Request ghi thứ hai nhận `409 WORKSPACE_BUSY` nhanh, không chờ lâu; nút UI disable cùng workspace. Không giữ SQL transaction, session lock hay DB connection qua HTTP. Trước khi gọi HTTP, persist `IN_FLIGHT` và danh sách entry ID. Sau response, tính outcome bằng ACK validator CLI, chuyển queue + operation trong **cùng lần ghi nguyên tử**. Nếu dừng sau ingestion commit nhưng trước ghi file, operation vẫn `IN_FLIGHT` và queue vẫn pending; lần tải kế tiếp hiển thị `UNCERTAIN` (ghi chuẩn hóa an toàn). Đây là tình huống cần Admin kiểm lịch sử rồi tự gửi lại nguyên bản; ingestion trả `ALREADY_EXISTS` nếu đã lưu. `simulate_lost_response` bỏ response **sau** HTTP, giữ pending và ghi `UNCERTAIN/LOST_RESPONSE`. Không tự retry, kể cả sau reload. Nếu response web POST bị mất sau khi file đã ghi hoàn tất, GET operation cho thấy trạng thái thật.

ACK validator hiện tại của CLI chỉ release `STORED`/`ALREADY_EXISTS` khi `ack=true` và identity khớp; `REJECTED` hợp lệ vào quarantine, `RETRY_LATER` và ACK thiếu/trùng/sai giữ pending. Lỗi HTTP cấp request (`401/403/413/429/503`) không phải ACK2 từng item. Với `413`, UI đề xuất giảm batch; `429` hiện `retry_after_seconds` nếu có. Kết quả operation chỉ chứa trường an toàn như `SyncStepResult`; không persist raw body/error message vì có thể lộ key hoặc dữ liệu nhạy cảm. Không log `api_key`, request body, URL chứa credential hay exception của HTTP client. CLI queue format cũ không đổi; logic chia sẻ phải bọc giao diện store hoặc tách validator, không ép CLI đọc workspace JSON.

## 5. Ma trận kịch bản dẫn đường

Mỗi bước có ID ổn định (`source.invalid_key`, `ack.lost`, …) để lưu `ScenarioCheck`. Cột **Kỳ vọng** mô tả dữ liệu cần quan sát, còn trạng thái PASS/FAIL do Admin ghi sau đối chiếu. Link sử dụng route hiện có; tham số lọc chỉ điền khi route hỗ trợ và không đổi Farm trên Topbar.

| Ca / ID | Chuẩn bị | Thao tác trên Simulator | Kỳ vọng | Đối chiếu |
| --- | --- | --- | --- | --- |
| Kết nối `source.invalid_key` | Tạo Farm/Gateway/Node/key bằng UI; chưa ghép Node | Gửi với key sai, key Gateway khác, key đã revoke từng lượt | HTTP `401` hoặc `403`, pending còn nguyên; lỗi cấp request, không có ACK2 item | Thiết bị & Khóa `/devices` |
| Nguồn `source.unpaired` | Node chưa ghép, rồi dùng mẫu SQL guard để ghép đúng Gateway | Gửi bản trước/sau ghép | Trước: `REJECTED/INVALID_SOURCE` vào quarantine; sau: `STORED` | `/devices`, `/measurements` |
| Bản mới `ack.stored` | Node đã ghép, key hợp lệ | Thêm đủ 5 metric, gửi một batch | `STORED`, release đúng item; lịch sử có một bản và năm giá trị | `/dashboard`, `/measurements` |
| Mất ACK2 `ack.lost` | Một bản mới, identity ghi nhớ | Bật mất phản hồi, gửi rồi tải lại; gửi lại **chính bản** | Operation UNCERTAIN và pending giữ nguyên; lần sau `ALREADY_EXISTS`, không tăng số bản | `/measurements` |
| Batch hỗn hợp `ack.mixed` | Có bản đã lưu và Node thứ hai | Copy identity, sửa nội dung để xung đột; thêm bản mới Node 2; gửi cùng batch | Xung đột `REJECTED/RECORD_CONFLICT` vào quarantine; bản tốt `STORED` release | Queue, `/measurements` |
| Quyền nhận `receiving.retry` | Node/Gateway bật; có quyền thao tác `/devices` | Tắt Node hoặc Gateway ở `/devices`, gửi bản mới; bật lại và retry | `RETRY_LATER/RECEIVING_DISABLED` giữ pending, sau bật lại `STORED`; duplicate cũ vẫn `ALREADY_EXISTS` | `/devices`, `/measurements` |
| Dữ liệu biên `values.boundary` | Node đã ghép | Gửi 0, READ_ERROR, INVALID_VALUE, UNKNOWN, bản đến trễ, cùng `t_node` khác seq | 0 giữ là 0; lỗi có null; UNKNOWN không có `t_node`; thứ tự lịch sử đúng; nội dung gốc không đổi | `/measurements` bảng và biểu đồ |
| Ngưỡng `threshold.edges` | Cấu hình nhiệt độ 18–30 °C, worker `running` | Lần lượt 18, 30, 17, 35, 25 °C; quan sát sau mỗi lượt | Hai biên bình thường, 17 LOW, 35 HIGH, 25 phục hồi; chỉ worker xác nhận episode | `/monitoring`, `/alerts`, `/dashboard` |
| Replay `threshold.replay` | Lưu mốc giờ chuỗi mẫu và khoảng hiệu lực ngưỡng | Gửi bản muộn nằm trong khoảng rồi đợi worker | Audit/episode được replay đúng mốc; ACK2 chỉ nói bản được lưu | `/alerts`, `/measurements` |
| TIMEOUT `timeout.wait` | Cấu hình `T`, worker `running` | Dừng gửi đủ `T`; retry duplicate; gửi bản mới | Worker mở TIMEOUT; duplicate không đóng; bản mới đóng; đồng hồ UI chỉ hỗ trợ chờ | `/alerts`, `/dashboard` |
| CSV `report.snapshot` | Có dữ liệu Node và report snapshot | Tạo report, xuất CSV, gửi thêm rồi xuất lại snapshot cũ | CSV cũ giữ nguyên; snapshot mới có thêm bản | `/reports` |
| Vòng đời `lifecycle.archive` | Tắt nhận thiết bị trước khi archive | Archive/restore Zone/Farm qua UI, xem lại queue và history | Lịch sử không mất; quyền tiếp nhận giữ trạng thái thực; retry bản mới theo trạng thái hiện tại | `/areas`, `/devices`, `/measurements` |

## 6. Bằng chứng và giới hạn của Phase 1

[`sync --json`](../../tools/README.md) đã có `http_status`, `sent_count`, `released`, `kept_pending`, `quarantined`, `retry_after_seconds`, `records[index/status/action/reason]`. [`test_sql_simulator_e2e.py`](../../backend/tests/test_sql_simulator_e2e.py) đã dùng loopback HTTP, SQL thật và worker để kiểm credential, lost ACK2, duplicate/conflict, quyền nhận, dữ liệu biên, ngưỡng, replay, TIMEOUT và CSV. [Bằng chứng #33](../simulator-e2e-validation.md) ghi rõ ca Edge và phản hồi giả lập. Phase 3 của issue #34 phải bổ sung bằng chứng **đi qua `/simulator`**, ownership/file persistence/operation và reload/login/restart, không ghi lại ca CLI cũ thành ca web đạt.

| Kiểm Phase 1 | Môi trường | Trạng thái |
| --- | --- | --- |
| Đối chiếu CLI, ACK validator, ingestion validator, guard phiên, worker và smoke #33 | Đọc source tại HEAD `7f808ad` | PASS — hợp đồng ở trên dựa trên hành vi hiện có |
| Endpoint web, UI, SQL/Edge mới | Chưa triển khai trong Phase 1 | NOT RUN — theo các slice tiếp theo |

Không có giả định rằng HTTP 200 chứng minh cả kịch bản đạt. Không mở rộng sang phần cứng, ACK1/LoRa hoặc backup định kỳ.
