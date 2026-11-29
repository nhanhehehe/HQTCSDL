# Hướng dẫn Demo thực tế Web Gateway Simulator (`/simulator`)

Tài liệu này là kịch bản thao tác từng bước để trình diễn **Web Gateway Simulator** trên môi trường test thật (`SQL Server test + FastAPI loopback + Monitoring worker + React/Vite`). Mọi dữ liệu, tài khoản và khóa trong lúc demo chỉ dùng trên DB test riêng; **không ghi API key hoặc mật khẩu thật vào tài liệu, code hoặc ghi chú workspace**.

Tài liệu liên quan:
- [Thiết kế và hợp đồng Web Simulator](design/web-simulator.md)
- [Hướng dẫn chạy lại và kiểm thử](agent/test.md)
- [Báo cáo kiểm chứng web](web-simulator-validation.md)
- [Hướng dẫn kỹ thuật & mẫu SQL guard](development.md)

---

## 1. Chuẩn bị trước giờ demo

### 1.1. Cấu hình `backend/.env`

Đảm bảo `backend/.env` trỏ tới **DB test riêng** (ví dụ `HQTCSDL_simulator_demo` hoặc `HQTCSDL_test_ten`) và bật đầy đủ các cờ sau:

```dotenv
HQ_ENV=test
HQ_WEB_ORIGIN=http://127.0.0.1:5173
HQ_COOKIE_SECURE=false

HQ_SIMULATOR_ENABLED=true
HQ_SIMULATOR_EXPECT_DATABASE=HQTCSDL_simulator_demo
HQ_SIMULATOR_INGESTION_BASE_URL=http://127.0.0.1:8000

HQ_MONITORING_ENABLED=true
HQ_DATASET_GENERATION=1
HQ_NODE_TIME_PROFILES={"NODE-SIM-01":{"sampling_interval_seconds":10,"normal_delivery_budget_seconds":5}}
```

> **Lưu ý:** `HQ_DATABASE_URL` và `HQ_MIGRATION_DATABASE_URL` phải cùng trỏ tới đúng DB ghi trong `HQ_SIMULATOR_EXPECT_DATABASE`. `HQ_NODE_TIME_PROFILES` cấu hình cho `NODE-SIM-01` để kiểm tra độ mới (freshness) và `TIMEOUT` nhanh trong demo; có thể giữ `NODE-SIM-02` không có profile nếu muốn minh họa `PROFILE_MISSING`.

### 1.2. Chuẩn bị DB, seed và tài khoản Admin

Tại thư mục `backend/`:

```powershell
uv sync --locked
uv run alembic upgrade head
uv run alembic current
```

Xác nhận `alembic current` đang ở head `e7c4b6a10d53`. Sau đó:

1. Chạy `database/seed_foundation.sql` trên đúng DB test để có sẵn `FARM-01`, 2 Zone (`INDOOR`, `OUTDOOR`) và 5 `MetricDefinition`.
2. Tạo tài khoản Admin riêng cho DB test (nếu chưa có):

```powershell
uv run python -m app.modules.auth.create_admin SimAdmin --database HQTCSDL_simulator_demo
```

### 1.3. Khởi chạy Backend và Frontend

**Terminal 1 — Backend (bắt buộc chạy `--workers 1`):**

```powershell
cd backend
uv run uvicorn app.main:create_app --factory --host 127.0.0.1 --port 8000 --workers 1
```

**Terminal 2 — Frontend:**

```powershell
cd frontend
npm ci
npm run dev -- --host 127.0.0.1 --port 5173
```

### 1.4. Đăng nhập và kiểm tra trạng thái sẵn sàng

1. Mở trình duyệt tại `http://127.0.0.1:5173/login`, xác nhận hộp trạng thái hiển thị `Backend đang phản hồi` và `Worker G4: Đang chạy (running)`.
2. Đăng nhập bằng tài khoản Admin test, sau đó truy cập `http://127.0.0.1:5173/simulator`.
3. Kiểm tra khối **Kết nối**:
   - `DB runtime`: đúng tên DB test (ví dụ `HQTCSDL_simulator_demo`)
   - `Schema`: `e7c4b6a10d53`
   - `Worker`: `running`
   - `Generation`: `1`

---

## 2. Thiết lập thiết bị, API key và workspace

1. Mở **Thiết bị & Khóa** (`/devices`), tab **Gateways & API Keys**:
   - Chọn Farm `FARM-01` và tạo Gateway chính `GW-SIM-01` (tên gợi ý: `Gateway Demo 01`).
   - Mở chi tiết `GW-SIM-01` → bấm **Cấp khóa mới** → sao chép chuỗi API key (`hqgw_v1_...`) ra bộ nhớ tạm trong phiên demo (chỉ hiện một lần).
   - Tạo thêm Gateway phụ `GW-SIM-02` và cấp 1 API key riêng để dùng thử lỗi sai Gateway ở Ca 1.
2. Chuyển sang tab **Nodes**:
   - Tạo `NODE-SIM-01` thuộc Zone `INDOOR`.
   - Tạo `NODE-SIM-02` thuộc Zone `OUTDOOR`.
   - **Chưa ghép Node–Gateway vội** để trình diễn ca `INVALID_SOURCE` ngay bước đầu.
3. Quay lại `/simulator`:
   - Ở khối **Workspace kiểm thử**, chọn `Farm của Simulator` = `FARM-01`, `Gateway` = `GW-SIM-01`.
   - Nhập tên workspace (ví dụ `Demo Web Simulator`) và bấm **Tạo workspace**.
   - Khối **Kịch bản từng bước**, **Bản đo mới**, **Hàng đợi**, **Gửi một batch** và **Mốc replay và đồng hồ TIMEOUT** sẽ xuất hiện.

> **Lưu ý khi demo:** Bộ chọn Farm trên `/simulator` **độc lập** với bộ chọn `Farm` vận hành trên Topbar. Khi bấm liên kết sang `/dashboard`, `/measurements`, `/monitoring`, `/alerts` hoặc `/reports`, kiểm tra lại Topbar đã chọn đúng `FARM-01`.

---

## 3. Kịch bản demo trực tiếp theo từng bước

### Ca 1 — Kết nối, nguồn dữ liệu và ghép SQL có guard (`source`)

**Mục tiêu:** Chứng minh cơ chế xác thực API key (`401/403`), từ chối Node chưa ghép (`INVALID_SOURCE` dù HTTP `200`), và cách ghép kỹ thuật `Node.gateway_id`.

1. **Thêm bản thử khi chưa ghép Node:**
   - Trong **Bản đo mới**, bật **Chế độ nâng cao** (vì danh sách Node đã ghép đang trống).
   - Bấm **Mẫu bình thường**, nhập mã Node `NODE-SIM-01`, giữ `seq = 1`, bấm **Thêm vào queue** → `Pending (1)`.
2. **Thử key sai & key Gateway khác (`source.invalid_key`):**
   - Nhập key giả (ví dụ `hqgw_v1_invalid_demo_key`) vào ô **Gateway API key** → bấm **Gửi một batch**.
   - **Quan sát:** HTTP `401` (`AUTHENTICATION_FAILED`), `Pending (1)` giữ nguyên, không có ACK2 item.
   - Nhập API key của `GW-SIM-02` → bấm **Gửi một batch**.
   - **Quan sát:** HTTP `403` (`GATEWAY_FORBIDDEN`), `Pending (1)` vẫn giữ nguyên.
   - *(Tùy chọn)* Có thể cấp thêm 1 key rồi **Thu hồi (Revoke)** trên `/devices` và thử gửi để kiểm tra key đã revoke cũng bị chặn.
3. **Thử Node chưa ghép với key đúng (`source.unpaired`):**
   - Nhập API key hợp lệ của `GW-SIM-01` → bấm **Gửi một batch**.
   - **Quan sát:** HTTP `200`, nhưng bảng ACK2 báo `REJECTED / QUARANTINE / INVALID_SOURCE`; bản đo bị đưa vào **Cách ly (1)** và `Pending (0)`.
   - *Thông điệp nhấn mạnh:* HTTP `200` chỉ là kết quả giao tiếp batch, **không đồng nghĩa bản đo hợp lệ**.
4. **Ghép `NODE-SIM-01` và `NODE-SIM-02` bằng mẫu SQL có guard:**
   - Mở SSMS (hoặc tool SQL trỏ đúng DB test), thay `REPLACE_TEST_DB` bằng tên DB test thật (ví dụ `HQTCSDL_simulator_demo`) rồi chạy cho từng mã Node (`NODE-SIM-01`, `NODE-SIM-02`):

```sql
IF DB_NAME() <> N'REPLACE_TEST_DB'
BEGIN
    THROW 50001, N'Sai database đích; dừng thao tác provisioning.', 1;
END;

DECLARE @device_code VARCHAR(128) = 'NODE-SIM-01'; -- lặp lại với 'NODE-SIM-02'
DECLARE @gateway_code VARCHAR(128) = 'GW-SIM-01';

SET XACT_ABORT ON;
BEGIN TRANSACTION;

DECLARE @node_id BIGINT, @zone_id BIGINT, @zone_farm_id BIGINT, @gateway_id BIGINT, @gw_farm_id BIGINT;

SELECT @node_id = n.node_id, @zone_id = n.zone_id, @zone_farm_id = z.farm_id
FROM dbo.Node n
JOIN dbo.Zone z ON z.zone_id = n.zone_id
JOIN dbo.Farm f ON f.farm_id = z.farm_id
WHERE n.device_code = @device_code
  AND DATALENGTH(n.device_code) = DATALENGTH(CAST(@device_code AS VARCHAR(128)))
  AND z.archived_at IS NULL
  AND f.archived_at IS NULL;

SELECT @gateway_id = g.gateway_id, @gw_farm_id = g.farm_id
FROM dbo.Gateway g
JOIN dbo.Farm f ON f.farm_id = g.farm_id
WHERE g.gateway_code = @gateway_code
  AND DATALENGTH(g.gateway_code) = DATALENGTH(CAST(@gateway_code AS VARCHAR(128)))
  AND f.archived_at IS NULL;

IF @node_id IS NULL OR @gateway_id IS NULL OR @zone_farm_id <> @gw_farm_id
BEGIN
    ROLLBACK TRANSACTION;
    THROW 50002, N'Node/Gateway không tồn tại, đã lưu trữ hoặc không cùng Farm.', 1;
END;

UPDATE dbo.Node SET gateway_id = @gateway_id
WHERE node_id = @node_id AND (gateway_id IS NULL OR gateway_id = @gateway_id);
IF @@ROWCOUNT <> 1
BEGIN
    ROLLBACK TRANSACTION;
    THROW 50003, N'Node đã ghép Gateway khác hoặc hồ sơ đã thay đổi.', 1;
END;
COMMIT TRANSACTION;

SELECT n.device_code, g.gateway_code
FROM dbo.Node n
JOIN dbo.Gateway g ON g.gateway_id = n.gateway_id
WHERE n.node_id = @node_id;
```

5. **Gửi bản hợp lệ sau khi ghép (`source.paired`):**
   - Tải lại trang `/simulator` (`F5`) để làm mới danh sách Node đã ghép; tắt **Chế độ nâng cao**.
   - Chọn `NODE-SIM-01` từ dropdown, bấm **Mẫu bình thường**, đặt `seq = 2`, bấm **Thêm vào queue**.
   - Nhập lại key `GW-SIM-01` và bấm **Gửi một batch**.
   - **Quan sát:** HTTP `200`, ACK2 `STORED / RELEASE`, `Đã release (1)`.
   - Đánh dấu **Đạt** các bước của ca `Kết nối và nguồn` kèm ghi chú (không chứa key).

---

### Ca 2 — Mất ACK2, tải lại trang và gửi lại nguyên bản (`ack.lost`)

**Mục tiêu:** Minh họa tính bền vững của queue/operation và cơ chế chống trùng idempotent theo `(device_id, boot_id, seq)`.

1. Chọn `NODE-SIM-01`, **Mẫu bình thường**, đặt `seq = 3`, bấm **Thêm vào queue** → `Pending (1)`.
2. Tick chọn **Mô phỏng mất ACK2**, nhập key `GW-SIM-01` và bấm **Gửi một batch**.
   - **Quan sát:** Operation chuyển sang trạng thái `UNCERTAIN` (`LOST_RESPONSE`), `Pending (1)` **vẫn được giữ lại** (Simulator không tự động retry ngầm).
3. Nhấn `F5` **tải lại trang** `/simulator`:
   - **Quan sát:** Workspace `Demo Web Simulator` tự khôi phục `Pending (1)` và trạng thái `Operation gần nhất · UNCERTAIN`, trong khi ô `Gateway API key` bị xóa sạch khỏi bộ nhớ trang (nút gửi bị khóa).
4. Bỏ tick **Mô phỏng mất ACK2**, nhập lại key `GW-SIM-01` và bấm **Gửi một batch** (gửi lại **đúng nguyên bản `seq = 3`**):
   - **Quan sát:** HTTP `200`, ACK2 trả `ALREADY_EXISTS / RELEASE`, không tạo thêm bản đo trùng trong DB, `Pending (0)`, `Đã release (2)`.

---

### Ca 3 — Batch hỗn hợp: Xung đột + Bản mới (`ack.mixed`)

**Mục tiêu:** Chứng minh xử lý từng bản độc lập trong cùng một batch (`1` bản vào quarantine, `1` bản release).

1. Trong danh sách **Đã release**, tìm bản `NODE-SIM-01 seq = 3`, bấm **Chuẩn bị bản sao**:
   - Chọn chế độ **Xung đột cùng identity** (giữ nguyên `device_id`, `boot_id`, `seq`).
   - Đổi `Nhiệt độ` sang `31.50` rồi bấm **Xác nhận thêm bản sao** → `Pending (1)`.
2. Tạo thêm bản mới cho `NODE-SIM-02`: chọn `NODE-SIM-02`, **Mẫu bình thường**, `seq = 1`, bấm **Thêm vào queue** → `Pending (2)`.
3. Nhập key `GW-SIM-01` và bấm **Gửi một batch**.
   - **Quan sát:** HTTP `200`, `Đã gửi: 2`, `Release: 1`, `Quarantine: 1`:
     - Item 0 (`NODE-SIM-01` xung đột) → `REJECTED / QUARANTINE / RECORD_CONFLICT` (`Cách ly (2)`).
     - Item 1 (`NODE-SIM-02 seq=1`) → `STORED / RELEASE` (`Đã release (3)`).
4. Mở `/dashboard` (chọn `FARM-01` trên Topbar):
   - **Quan sát:** Cả `NODE-SIM-01` và `NODE-SIM-02` cùng hiển thị 5 đại lượng; nhiệt độ của `NODE-SIM-01` vẫn giữ `28.5 °C` (bản xung đột `31.5 °C` không ghi đè dữ liệu gốc).

---

### Ca 4 — Quyền tiếp nhận Node/Gateway (`receiving`)

**Mục tiêu:** Phân biệt `RETRY_LATER / RECEIVING_DISABLED` cho bản mới với `ALREADY_EXISTS` cho bản đã lưu trước đó.

1. Mở `/devices` → tab **Nodes** → tắt tiếp nhận (`Tắt tiếp nhận`) của `NODE-SIM-01`.
2. Quay lại `/simulator`:
   - Thêm bản mới cho `NODE-SIM-01` (`seq = 4`, **Mẫu bình thường**) → `Pending (1)`.
   - Từ **Đã release**, bấm **Chuẩn bị bản sao** trên `NODE-SIM-01 seq = 2` → chọn **Tạo lại nguyên bản** → `Pending (2)`.
3. Gửi cả 2 bản trong một batch:
   - **Quan sát:** `seq = 4` (bản mới) trả `RETRY_LATER / RETRY / RECEIVING_DISABLED` và **ở lại `Pending (1)`**; `seq = 2` (đã lưu) trả `ALREADY_EXISTS / RELEASE`.
4. Quay lại `/devices` bật lại tiếp nhận cho `NODE-SIM-01`, trở về `/simulator` và bấm **Gửi một batch** cho `Pending (1)` còn lại:
   - **Quan sát:** `seq = 4` nhận `STORED / RELEASE`, `Pending (0)`.
   - *(Có thể lặp lại tương tự khi tắt tiếp nhận ở cấp Gateway `GW-SIM-01`.)*

---

### Ca 5 — Dữ liệu biên và thời gian đo (`values`)

**Mục tiêu:** Kiểm tra giá trị `0` không bị coi là `null`, các trạng thái lỗi cảm biến, `UNKNOWN`, bản đến trễ và trùng giờ đo khác `seq`.

1. Lần lượt thêm vào queue cho `NODE-SIM-01`:
   - `seq = 5`: bấm **Mẫu 0 và lỗi cảm biến** (`temperature = 0`, `light = READ_ERROR`, `soilMoisture = INVALID_VALUE`).
   - `seq = 6`: bấm **Mẫu UNKNOWN** (`time_status = UNKNOWN`, `t_node = null`).
   - `seq = 7`: chọn kịch bản **Dữ liệu biên và thời gian đo** → bước **Bản đến trễ** (`t_node` sớm hơn `recv_time` 30 giây).
   - `seq = 8`: giữ nguyên `t_node` của `seq = 7`, tăng `seq = 8`.
2. Gửi batch → kiểm tất cả đều `STORED / RELEASE`.
3. Mở **Dữ liệu đo** (`/measurements`) chọn `FARM-01` và `NODE-SIM-01`:
   - **Bảng lịch sử & hiện tại:** `0 °C` giữ nguyên `0`; `light` hiện nhãn `READ_ERROR`; `soilMoisture` hiện nhãn `INVALID_VALUE`; hai bản `seq = 7` và `seq = 8` tách biệt; `t_node` và `recv_time` gốc không bị sửa khi retry.
   - **Biểu đồ chuỗi thời gian:** đường biểu đồ không nối qua các giá trị lỗi.
   - **Tab `Chưa xác định giờ đo (UNKNOWN)`:** hiển thị bản `seq = 6` kèm giờ Gateway nhận gốc.

---

### Ca 6 — Ngưỡng nhiệt độ 18–30 °C và Worker (`threshold`)

**Mục tiêu:** Chứng minh `ACK2` chỉ xác nhận việc lưu bản đo, còn mở/đóng cảnh báo do Monitoring worker nền quyết định.

1. Mở **Giám sát & Ngưỡng** (`/monitoring`), chọn `FARM-01` và `NODE-SIM-01`:
   - Đặt ngưỡng Nhiệt độ: `Thấp (LOW) = 18.00`, `Cao (HIGH) = 30.00`, `Timeout = 1` phút → bấm **Lưu tất cả nguyên tử**.
2. Quay lại `/simulator`, chọn kịch bản **Ngưỡng nhiệt độ 18–30 °C**, gửi tuần tự từng bản đơn cho `NODE-SIM-01` với `seq` tăng dần và **giờ đo mới tăng tiến** (dùng nút điền mẫu ở từng bước):
   - **Bước 1 (`18 °C`):** `STORED` → đợi 1 nhịp worker (~5–7s) → `/alerts` **không** mở `LOW`.
   - **Bước 2 (`30 °C`):** `STORED` → đợi 1 nhịp worker → `/alerts` **không** mở `HIGH`.
   - **Bước 3 (`17 °C`):** `STORED` → đợi 1 nhịp worker → `/alerts` mở episode `LOW` (`OPEN`).
   - **Bước 4 (`35 °C`):** `STORED` → đợi 1 nhịp worker → `/alerts` mở episode `HIGH` (`OPEN`, thay thế episode `LOW`).
   - **Bước 5 (`25 °C`):** `STORED` → đợi 1 nhịp worker → `/alerts` đóng cảnh báo (trở về bình thường).

---

### Ca 7 — Replay bản đến trễ (`replay`)

**Mục tiêu:** Kiểm tra worker đối soát episode theo **thứ tự giờ đo (`t_node`)** chứ không theo thứ tự nhận (`recv_time`).

1. Trên `/simulator`, chọn kịch bản **Replay bản đến trễ**.
2. Trong khối **Mốc replay và đồng hồ TIMEOUT**, bấm **Lưu mốc replay mới** (mốc được lưu bền vững trong workspace).
3. Lần lượt bấm nút điền mẫu ở 3 bước, tăng `seq` cho mỗi bước và gửi:
   - Bước 1 (`first` — mốc gốc, `25 °C`) → `STORED`.
   - Bước 2 (`later` — mốc `+2s`, `35 °C`) → `STORED`.
   - Bước 3 (`late` — bản đến muộn ở mốc `+1s`, `17 °C`) → `STORED`.
4. Đợi ~7–10 giây cho worker chạy xong, mở **Cảnh báo** (`/alerts`) xem lịch sử/chi tiết episode:
   - **Quan sát:** Worker replay theo thứ tự `mốc → mốc +1s → mốc +2s`: mở episode `LOW` tại `+1s` (`17 °C`), rồi đóng (`DIRECTION_CHANGED`) và chuyển sang `HIGH` tại `+2s` (`35 °C`).

---

### Ca 8 — TIMEOUT và phục hồi (`timeout`)

**Mục tiêu:** Chứng minh đồng hồ trên UI chỉ hỗ trợ quan sát; bản duplicate không đóng `TIMEOUT`, chỉ bản đo mới hợp lệ mới đóng.

1. Đảm bảo `NODE-SIM-01` đã cấu hình `T = 1` phút trên `/monitoring` và đã có ít nhất 1 bản `STORED`.
2. Trên `/simulator`, bấm **Bắt đầu đồng hồ** trong khối **Mốc replay và đồng hồ TIMEOUT**, sau đó **ngừng gửi** đủ `1 phút` + 1 nhịp quét worker (~65–70 giây).
3. Mở `/alerts` (và `/dashboard`):
   - **Quan sát:** Worker mở cảnh báo `TIMEOUT` cho `NODE-SIM-01`; chuyển sang `NODE-SIM-02` trên Dashboard vẫn thấy farm đang có cảnh báo hiệu lực.
4. Quay lại `/simulator`, dùng **Tạo lại nguyên bản** gửi lại một bản đã `STORED` cũ:
   - **Quan sát:** Nhận `ALREADY_EXISTS`, cảnh báo `TIMEOUT` trên `/alerts` **vẫn mở**.
5. Tạo bản **mới hoàn toàn** (tăng `seq`, giờ hiện tại) và gửi:
   - **Quan sát:** Nhận `STORED`; sau 1 nhịp worker, `TIMEOUT` tự động đóng và Dashboard cập nhật số đo mới.

---

### Ca 9 — Báo cáo & CSV theo snapshot (`report`)

**Mục tiêu:** Chứng minh tính bất biến của snapshot báo cáo và đối chiếu thống kê 16 cột / 5 đại lượng.

1. Mở **Báo cáo** (`/reports`) trong **một tab trình duyệt riêng** (chọn `FARM-01`, `NODE-SIM-01`, khoảng thời gian chứa các bản vừa gửi).
2. Bấm **Tạo báo cáo** → ghi nhận `Tổng số bản ghi (N_total)` và giá trị thống kê của 5 đại lượng → bấm **Xuất CSV** (file #1).
3. **Giữ nguyên tab Báo cáo không reload**, chuyển sang tab `/simulator` gửi thêm 1 bản `STORED` mới cho `NODE-SIM-01` (`26 °C`, giờ đo nằm trong khoảng lọc).
4. Quay lại tab **Báo cáo** (vẫn **không** bấm `Tạo báo cáo` lại), bấm **Xuất CSV** (file #2):
   - **Quan sát:** File CSV #2 giống hệt file #1 (cùng `as_of`, cùng `N_total`).
5. Bấm **Tạo báo cáo** lại với cùng bộ lọc → bấm **Xuất CSV** (file #3):
   - **Quan sát:** `N_total` tăng thêm `1` và thống kê/CSV cập nhật theo bản mới; mở CSV kiểm đủ 16 cột và 5 dòng đại lượng.

---

### Ca 10 — Vòng đời Archive/Restore & Phục hồi phiên (`lifecycle`)

1. **Archive / Restore:**
   - Thử lưu trữ Zone trên `/areas` khi `NODE-SIM-01` đang bật → UI báo lỗi `AREA_IN_USE`.
   - Mở `/devices` tắt tiếp nhận toàn bộ Node và Gateway (`NODE-SIM-01`, `NODE-SIM-02`, `GW-SIM-01`).
   - Mở `/areas` lưu trữ các Zone trước, sau đó lưu trữ `FARM-01`. Kiểm `/measurements` và `/simulator` thấy dữ liệu lịch sử & queue không bị xóa.
   - Khôi phục `FARM-01` trước rồi các Zone; xác nhận trên `/devices` thiết bị vẫn ở trạng thái tắt (không tự bật lại). Bật thủ công lại và thử retry một bản mới để xác nhận hoạt động bình thường.
2. **Đăng xuất / Đăng nhập lại / Restart Backend:**
   - Bấm **Đăng xuất** trên header của `/simulator`, đăng nhập lại bằng `SimAdmin`, quay lại `/simulator` và chọn `Demo Web Simulator`: toàn bộ queue, operation cuối, mốc replay và bảng đánh giá `Đạt/Lỗi/Ghi chú` được khôi phục; API key bắt buộc nhập lại.

---

## 4. Dọn dẹp sau demo & Kiểm thử tự động

### 4.1. Dọn dẹp sau khi trình diễn xong

1. Trên `/devices`, **thu hồi (Revoke)** toàn bộ API key đã cấp trong buổi demo.
2. Dừng Backend và Frontend (`Ctrl+C` ở hai terminal).
3. Chỉ xóa file workspace runtime tại `backend/.simulator/workspaces/` hoặc dọn dữ liệu DB test khi đã hoàn tất kiểm tra.

### 4.2. Chạy lại bộ kiểm thử tự động

Từ thư mục gốc repo:

```powershell
# Backend lint & offline unit/API tests
cd backend
uv run ruff check .
uv run pytest -q

# Frontend unit tests, typecheck & production build
cd ..\frontend
npm test
npm run typecheck
npm run build
```

Để chạy smoke SQL/HTTP thật (dừng Backend/worker đang chạy trước khi chạy để tránh xung đột khóa worker):

```powershell
$env:HQ_RUN_SQL_TESTS = '1'
$env:HQ_EXPECT_TEST_DATABASE = 'HQTCSDL_simulator_demo'
try {
    uv --directory backend run pytest tests/test_sql_simulator_e2e.py -q
} finally {
    Remove-Item Env:HQ_RUN_SQL_TESTS,Env:HQ_EXPECT_TEST_DATABASE
}
```
