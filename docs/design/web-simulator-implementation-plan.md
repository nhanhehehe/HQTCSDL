# Web Gateway Simulator — kế hoạch triển khai theo lát chức năng

## 1. Mục tiêu và điểm xuất phát

Issue [#34](https://github.com/nhanhehehe/HQTCSDL/issues/34) triển khai trang `/simulator` trong ứng dụng hiện tại. Admin chọn Gateway và workspace, tạo bản đo, gửi một batch, xem ACK2 từng item, chạy lại bản cũ và đối chiếu kết quả trên các trang vận hành. Ingestion API, SQL Server và monitoring worker hiện có là nguồn kết quả thật; trang web không tự chấm ca đạt chỉ từ HTTP 200.

Nhánh local `feat/34-web-simulator` hiện ở HEAD `7f808ad` của `test/33-simulator-e2e`, kế thừa đúng ba commit sau `develop@3ed710d`: `db98280` (mẫu nghiệm thu CLI), `9a1f1b7` (smoke HTTP/SQL và worker), `7f808ad` (hướng dẫn và bằng chứng). Đã xác minh fast-forward, không có commit riêng trên nhánh task. File kế hoạch này chưa commit; Slice 0 sẽ đưa nó vào Git cùng tài liệu thiết kế sau khi hoàn tất.

Baseline đã có CLI nhận mốc giờ và override từng metric, `sync --json` trả action/status/reason từng item, test SQL opt-in `test_sql_simulator_e2e.py`, hướng dẫn `tools/README.md` và bằng chứng `docs/simulator-e2e-validation.md`. Các slice bên dưới tái sử dụng những phần này, bổ sung web workspace và UI; không viết lại ca nghiệm thu CLI/SQL đã có nếu hành vi không đổi.

Không triển khai phần cứng, ACK1/LoRa, backup/restore định kỳ hoặc migration SQL. Profile chạy một Backend process; chỉ bật Simulator nếu `HQ_SIMULATOR_ENABLED=true`, `HQ_ENV=test` và DB runtime trùng `HQ_SIMULATOR_EXPECT_DATABASE`.

## 2. Cách làm cho mỗi lát

Một lát hoàn thành một hành vi có thể quan sát từ UI đến API và dữ liệu/kết quả. Trong chính lát đó cập nhật DTO/OpenAPI, trạng thái lỗi, test và tài liệu liên quan. Sau khi kiểm chứng và đọc diff, tạo **một commit local riêng** theo mẫu `<type>(<scope>): <description>` của repo. Không tạo commit rỗng, không để endpoint hoặc nút giả, và commit sau phải chạy được trên commit trước. Chỉ chuyển lát khi tiêu chí đạt của lát trước đã được xác minh hoặc blocker được ghi rõ.

Phân biệt bằng chứng offline/giả lập, HTTP/SQL thật và Edge thật. Ghi `PASS`, `FAIL`, `BLOCKED` hoặc `NOT RUN`, kèm môi trường và lệnh đã chạy. Không ghi API key, `.env`, URL có credential hoặc dữ liệu đo thật vào Git/log/evidence.

## 3. Các lát và commit dự kiến

### Slice 0 — Chốt thiết kế và hợp đồng (Phase 1)

**Luồng cần mô tả:** Admin vào Simulator → chọn workspace/Gateway → tạo bản đo → gửi/retry → xem ACK2 → đối chiếu ca. Viết `docs/design/web-simulator.md` với wireframe, DTO/error/status của `/api/v1/simulator`, vòng đời workspace/key/queue/operation, cách khóa một writer và cơ chế phục hồi khi HTTP response không rõ. Lập ma trận từng kịch bản: chuẩn bị, thao tác, kỳ vọng và trang đối chiếu. Chốt đường dẫn file runtime được Git ignore, giới hạn kích thước/lịch sử và cách kiểm tra DB runtime thực tế. Đối chiếu CLI `sync --json`, smoke SQL và bằng chứng của issue #33 để tránh trùng việc.

**Gate:** Contract đủ để triển khai Slice 1; không có giả định về ACK2, ownership hay dataset generation chưa được giải quyết. **Commit:** `docs(simulator): define web simulator workflow and contracts`.

### Slice 1 — Vào Simulator và mở lại workspace (Phase 2)

**Luồng:** Admin đăng nhập → mở `/simulator` → GET capabilities → chọn Farm/Gateway → tạo hoặc mở workspace của chính mình → thấy DB test và trạng thái worker. Workspace cố định Gateway, owner và dataset generation; đổi Gateway tạo workspace mới. Bộ chọn Simulator không đổi Farm vận hành trên Topbar.

**Kiểm:** flag/môi trường/DB sai; chưa đăng nhập; Origin/CSRF cho thao tác ghi; không đọc workspace Admin khác; generation cũ; reload và đăng nhập lại. **Commit:** `feat(simulator): add gated workspaces and connection view`.

### Slice 2 — Tạo bản đo và khôi phục queue (Phase 2)

**Luồng:** chọn Node → nhập năm đại lượng, trạng thái cảm biến, thời gian, boot/seq → xác nhận thêm 1 bản vào queue → xem pending/quarantine và nội dung nguyên bản sau reload/restart. Chế độ nâng cao cho mã Node chưa ghép hoặc sai nguồn. Mẫu chọn nhanh chỉ điền draft cho đến khi người dùng xác nhận. Backend ingestion vẫn là nơi quyết định tính hợp lệ.

**Kiểm:** đủ 5 đại lượng đúng thứ tự; `VALID`/`UNKNOWN`; giá trị 0 và lỗi cảm biến; identity/giờ/nội dung không đổi sau reload; workspace ownership; ghi file nguyên tử, không lưu key. **Commit:** `feat(simulator): enqueue and restore measurement records`.

### Slice 3 — Gửi một batch và xem ACK2 (Phase 2)

**Luồng:** Admin nhập key dạng che → bấm gửi tối đa 1–50 pending → Backend gọi ingestion qua HTTP loopback cấu hình server → hiển thị HTTP status, số gửi/release/pending/quarantine và ACK2 từng item → mở Dashboard/lịch sử để đối chiếu bản `STORED`. API key chỉ sống trong bộ nhớ trang và request gửi, xóa khi logout/rời route.

**Kiểm:** key sai/khác Gateway/revoked; response sai hoặc thiếu ACK2; `413`, `429`, network error; một writer cho mỗi workspace; không giữ SQL transaction/session lock khi chờ HTTP; CLI vẫn hoạt động với queue cũ và `sync --json` hiện có. Chuyển `httpx` sang runtime dependency nếu Backend dùng client hiện có. **Commit:** `feat(simulator): send batches and display item ACK2`.

### Slice 4 — Mất phản hồi, retry và batch hỗn hợp (Phase 2)

**Luồng:** bấm mô phỏng mất ACK2 → operation và pending được lưu → UI tải lại operation/queue trước khi cho gửi tiếp → gửi lại đúng bản nhận `ALREADY_EXISTS`; tạo bản sao nguyên bản hoặc bản xung đột cùng identity → gửi cùng bản mới Node khác → xem quarantine/release từng item. Không tự retry khi kết quả web chưa rõ.

**Kiểm:** duplicate giữ nguyên payload gốc; conflict không làm mất item mới; response web timeout/reload/restart; hai tab hoặc hai request cùng workspace; key vắng trong file, lịch sử response và log. **Commit:** `feat(simulator): guide retry and mixed batch outcomes`.

### Slice 5 — Nguồn và quyền tiếp nhận (Phase 2)

**Luồng:** hướng dẫn tạo Farm/Zone/Gateway/Node/key qua màn hình hiện có và ghép SQL bằng mẫu đã có; sau đó chạy key sai, key khác Gateway, key revoke, Node chưa ghép, Node đã ghép. Liên kết sang trang thiết bị để tắt Node/Gateway, gửi bản mới nhận `RETRY_LATER`, bật lại rồi retry. Người dùng đánh dấu Đạt/Lỗi/Chưa chạy và ghi chú.

**Kiểm:** mã lỗi auth/nguồn/quyền đúng thực tế; không lẫn lỗi ở cấp HTTP với ACK2 item; ghi chú/tiến độ thuộc đúng workspace; link vận hành không tự đổi Farm. **Commit:** `feat(simulator): guide source and receiving checks`.

### Slice 6 — Dữ liệu biên và ngưỡng (Phase 2)

**Luồng:** mẫu 0, READ_ERROR/INVALID_VALUE, UNKNOWN, đến trễ, trùng giờ đo khác identity; hướng dẫn cấu hình nhiệt độ 18–30 °C rồi gửi lần lượt 18, 30, 17, 35, 25 °C. Mỗi bước có kỳ vọng và link tới dữ liệu/cảnh báo; người dùng tự đối chiếu và đánh dấu kết quả.

**Kiểm:** `t_node`/`recv_time` và nội dung gốc giữ nguyên khi retry; mẫu biên hiển thị chính xác; LOW/HIGH/phục hồi do worker thật quyết định. **Commit:** `feat(simulator): guide boundary and threshold checks`.

### Slice 7 — Replay và TIMEOUT (Phase 2)

**Luồng:** tạo chuỗi mẫu có mốc giờ được lưu trong workspace, thêm bản muộn vào khoảng ngưỡng có hiệu lực rồi đối chiếu replay. Ngừng gửi đủ `T`, dùng đồng hồ UI để quan sát, thử duplicate rồi bản mới và đối chiếu cảnh báo TIMEOUT từ Backend.

**Kiểm:** mốc thời gian ổn định qua reload; duplicate không giả lập bản mới; UI không tự tuyên bố worker đã tạo/đóng cảnh báo; worker disabled/dead có trạng thái rõ. **Commit:** `feat(simulator): guide replay and timeout checks`.

### Slice 8 — CSV, vòng đời và hướng dẫn chạy lại (Phase 2)

**Luồng:** tạo report snapshot, gửi thêm dữ liệu rồi xuất lại CSV để kiểm snapshot; tắt nhận, archive/restore và kiểm lịch sử. Cập nhật README và `docs/agent/test.md` với profile, key, SQL pairing, luồng web và cách chạy lại từng ca. Cần sửa quy tắc ignore hoặc force add có chủ đích vì `docs/agent/*.md` đang bị ignore.

**Kiểm:** CSV snapshot không đổi vì bản gửi sau; lịch sử và trạng thái archive/restore đúng; link và hướng dẫn chạy được. **Commit:** `feat(simulator): guide report and lifecycle checks`.

### Slice 9 — Nghiệm thu xuyên suốt (Phase 3)

**Luồng:** chạy từ `/simulator` qua các ca bắt buộc tới Dashboard, lịch sử, giám sát, cảnh báo và CSV; reload, logout/login, restart Backend để kiểm workspace/queue và nhập lại key. Sửa lỗi được tái hiện, thêm test hồi quy và chạy lại luồng liên quan.

**Kiểm:** Ruff, pytest offline, CLI regression, frontend test/typecheck/build; chạy lại smoke SQL hiện có và bổ sung ca web workspace/API còn thiếu trên `HQTCSDL_test_nhan` sau khi xác minh DB/schema thực tế và dọn đúng fixture; Edge dùng entrypoint `/simulator`. Báo cáo mới phân biệt bằng chứng issue #33 với kết quả web mới, ghi riêng Edge, HTTP/SQL và phản hồi giả lập, kèm ca còn mở. **Commit:** `test(simulator): verify guided web end-to-end scenarios`.

## 4. Điều kiện hoàn tất mỗi lát

- Hành vi đi được từ UI tới kết quả thật của phần đã triển khai; lỗi và trạng thái tải lại được xử lý rõ.
- Auth, Origin, CSRF, feature flag, DB guard, ownership và dataset generation được kiểm theo nơi áp dụng.
- Test liên quan chạy đạt; CLI và nghiệp vụ cũ không hồi quy. Diff được đọc trước khi commit.
- Key không vào file, response lịch sử, log hoặc bằng chứng. Queue và operation bền vững ở nơi cần bền vững.
- Ghi kết quả kiểm thực tế và commit hash; không đánh dấu ca nghiệm thu đạt chỉ vì HTTP 200.

## 5. Các việc cần xác minh trước Slice 0

1. Đã hoàn tất: đặt `feat/34-web-simulator` tại HEAD `7f808ad` và xác nhận đúng ba commit từ issue #33.
2. Đối chiếu sâu các fixture và contract của `test_sql_simulator_e2e.py` trong Slice 0; chỉ bổ sung kiểm web còn thiếu.
3. Chốt path file runtime, giới hạn lịch sử và trạng thái operation khi process dừng giữa HTTP và ghi kết quả.
4. Xác định cách xác minh tên DB đang dùng trên connection runtime, thay vì chỉ tin `HQ_ENV` hoặc chuỗi URL.

Kế hoạch này là dự kiến triển khai. Bản ghi PASS/FAIL và commit hash chỉ được thêm sau khi từng lát chạy thật.
