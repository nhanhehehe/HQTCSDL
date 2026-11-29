# Nghiệm thu với Gateway Simulator

Phạm vi là Gateway Simulator → HTTP/ACK2 → SQL Server → web. Hàng đợi cục bộ giữ bản pending và bản cách ly qua các lần chạy CLI. Dùng một tiến trình CLI trên mỗi file queue. LoRa, Flash/SD, ACK1, RTC và thử offline 24 giờ thuộc đợt tích hợp thiết bị.

## 1. Chuẩn bị

1. Chạy Backend trên loopback với SQL Server test riêng theo [README](../README.md#chạy-local-trên-windows-powershell). Kiểm đúng DB và Alembic head. Bật worker G4 và đợi `monitoring: "running"` tại `/health/ready`.
2. Trên web, tạo Farm, hai Zone, hai Node và một Gateway. Dùng mã mới cho mỗi lượt. Có thể tạo thêm Gateway phụ để thử sai key. Cấp key từ **Thiết bị & Khóa**. Kiểm key chỉ hiện lúc cấp, key thứ ba bị chặn nếu hai key còn hiệu lực và key bị thu hồi hết hiệu lực.
3. Đưa Node 1 vào `HQ_NODE_TIME_PROFILES` theo [hướng dẫn G3/G4](../docs/development.md), dùng chu kỳ 10 giây và ngân sách 5 giây. Khởi động lại Backend. Giữ Node 2 thiếu profile để kiểm `PROFILE_MISSING`.
4. Trước khi ghép, gửi một bản hợp lệ bằng key và trông đợi `REJECTED/INVALID_SOURCE`. Sau đó ghép từng Node bằng [mẫu SQL có guard](../docs/development.md#mẫu-sql-có-guard-cho-provisioning-kỹ-thuật-nodegateway_id-g2-d04) trên DB test trong khi Simulator không gửi. Xác nhận hai Node đều thuộc đúng Gateway trước khi tiếp tục.

Từ gốc repo, mở PowerShell 7. Thay các mã fixture và cổng Backend nếu cần.

```powershell
$gw = 'GW-SIM-01'
$n1 = 'NODE-SIM-01'
$n2 = 'NODE-SIM-02'
$url = 'http://127.0.0.1:8000'
$queue = Join-Path $env:TEMP ("hqtcsdl-" + [guid]::NewGuid() + ".json")
$boot = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
$env:HQ_SIM_API_KEY = Read-Host -MaskInput 'Gateway API key'

function Invoke-Sim {
    uv --project backend run python -m tools.gateway_simulator.cli --state $queue @args
}
function UnixNow { [DateTimeOffset]::UtcNow.ToUnixTimeSeconds() }
```

`--t-node` và `--recv-time` nhận Unix giây. Khi bỏ qua, giờ nhận là giờ hiện tại và giờ đo sớm hơn hai giây. `UNKNOWN` tự gửi `t_node=null`. Lặp `--metric CODE=VALUE` cho nhiều đại lượng, dùng dấu chấm cho phần thập phân. `READ_ERROR` và `INVALID_VALUE` gửi giá trị null. Backend kiểm miền và độ chính xác.

## 2. Gateway → ACK2 → SQL

### Bản mới, mất ACK2 và gửi lại

Trước khi ghép, chạy `enqueue --device-id $n1 --boot-id $boot --seq 1` và `sync --base-url $url --gateway-id $gw --json` qua `Invoke-Sim` để kiểm lỗi nguồn. Sau khi ghép, chạy:

```powershell
Invoke-Sim enqueue --device-id $n1 --boot-id $boot --seq 2
Invoke-Sim sync --base-url $url --gateway-id $gw --simulate-lost-response --json
Invoke-Sim status
Invoke-Sim sync --base-url $url --gateway-id $gw --json
Invoke-Sim status
```

Lần đầu trả `LOST_RESPONSE`, exit code 1, bản còn pending. Kiểm trên **Dữ liệu đo** rằng Backend đã lưu. Lần sau đọc lại cùng file queue, nhận `ALREADY_EXISTS` và pending về 0. Trên DB test, đối chiếu cùng Node/boot/seq có một `Measurement` và năm `MeasurementValue`, đồng thời `NodeRuntime.last_new_persisted_at` không đổi sau duplicate. Có thể tắt nhận giữa hai lần `sync` để kiểm bản đã lưu vẫn được ACK2.

### Batch hỗn hợp, xung đột và quyền nhận

```powershell
Invoke-Sim enqueue --device-id $n1 --boot-id $boot --seq 2 --metric temperature=35
Invoke-Sim enqueue --device-id $n2 --boot-id $boot --seq 1
Invoke-Sim sync --base-url $url --gateway-id $gw --json

# Tắt tiếp nhận Node 1 trên web trước khi gửi bản mới này.
Invoke-Sim enqueue --device-id $n1 --boot-id $boot --seq 3
Invoke-Sim sync --base-url $url --gateway-id $gw --json
# Bật lại Node 1 rồi gửi lại cùng queue.
Invoke-Sim sync --base-url $url --gateway-id $gw --json
```

Batch đầu: bản `RECORD_CONFLICT` đi vào quarantine, bản `STORED` được release. Khi tắt nhận, bản mới giữ pending với `RETRY_LATER/RECEIVING_DISABLED`. Lặp với cả hai Node khi Gateway tắt, rồi bật lại và xử lý hết pending.

Dùng key sai, key của Gateway phụ và key đã thu hồi để kiểm `401/403` và bản chưa ACK vẫn trong queue. Khôi phục key hợp lệ trước khi retry. Tắt cả Node và Gateway fixture trước khi lưu trữ Zone rồi Farm. Khôi phục Farm trước Zone, kiểm dữ liệu cũ còn đọc được và thiết bị vẫn tắt, sau đó bật lại thủ công.

### Đọc đầu ra

`sync --json` trả `http_status`, `sent_count`, `released`, `kept_pending`, `quarantined`, `retry_after_seconds` và `records` theo index của batch. Mỗi item có `status`, `action` và `reason`. Dựa vào `action` để biết hàng đợi đã thay đổi ra sao. Với lỗi cấp request hoặc mất phản hồi, xem `error_code` rồi chạy `status`. HTTP 200 và exit code 0 vẫn có thể chứa bản bị từ chối hoặc còn pending.

`sync` gửi một batch. Gặp `413`, giảm `--max-batch-size` ở lượt CLI tiếp theo. Gặp `429`, đợi số giây trong `retry_after_seconds` rồi thử lại cùng queue. Thử 3 lượt online rồi 1 lượt backlog bằng `--priority backlog` và `--max-batch-size 1`. Các ca ACK thiếu/trùng/sai identity, `413` và `429` có kiểm thử phản hồi giả lập.

## 3. Dashboard, biểu đồ, cảnh báo và CSV

1. Trong **Giám sát**, đặt nhiệt độ 18–30 °C và `T=1` phút cho Node 1. Gửi lần lượt 18, 30, 17, 35 và 25 °C. Tăng `seq` và chọn giờ đo khác giữa các lần gửi. Hai biên nằm trong dải, 17 mở LOW, 35 mở HIGH, 25 đóng cảnh báo. Kiểm xác nhận giữ episode đang mở và tắt ngưỡng đóng episode đúng lý do. Thử Node 2 thiếu profile và giá trị ngưỡng có hơn hai chữ số thập phân.

   ```powershell
   $stamp = UnixNow
   Invoke-Sim enqueue --device-id $n1 --boot-id $boot --seq 10 --t-node $stamp --recv-time $stamp --metric temperature=35
   Invoke-Sim sync --base-url $url --gateway-id $gw --json
   ```

2. Gửi các bản dưới đây để kiểm giờ đo đến trễ, giờ trùng, zero, lỗi và `UNKNOWN`.

   ```powershell
   $stamp = UnixNow
   Invoke-Sim enqueue --device-id $n1 --boot-id $boot --seq 20 --t-node $stamp --recv-time $stamp --metric temperature=26
   Invoke-Sim enqueue --device-id $n1 --boot-id $boot --seq 21 --t-node ($stamp - 30) --recv-time $stamp --metric temperature=0 --metric light=READ_ERROR --metric soilMoisture=INVALID_VALUE
   Invoke-Sim enqueue --device-id $n1 --boot-id $boot --seq 22 --t-node $stamp --recv-time $stamp --metric temperature=27
   Invoke-Sim enqueue --device-id $n1 --boot-id $boot --seq 23 --time-status UNKNOWN
   Invoke-Sim sync --base-url $url --gateway-id $gw --json
   ```

   Kiểm `seq 21` trong lịch sử, `seq 22` là hiện tại nếu đây là giờ đo mới nhất, và `seq 23` ở tab không có giờ đo. Số 0 còn nguyên, lỗi có nhãn và tạo khoảng trống trên biểu đồ. So cùng bộ lọc khi chuyển bảng ↔ biểu đồ. Với replay, chọn giờ đo trong thời gian ngưỡng có hiệu lực và đối chiếu audit sau khi worker xử lý.

3. Ngừng gửi đủ `T` và đợi nhịp worker. Dashboard giữ bản cuối và hiện TIMEOUT. Chọn sang Node 2, cảnh báo vẫn thuộc toàn Farm. Gửi lại bản đã lưu nguyên trạng vẫn giữ TIMEOUT. Gửi bản mới với `seq 24` và giờ hiện tại, kiểm TIMEOUT đóng, Dashboard cập nhật và Lịch sử giữ episode.
4. Tạo báo cáo Node 1 và xuất CSV, kiểm 16 cột và 5 dòng tổng hợp, một dòng mỗi đại lượng. Đối chiếu `total_records` và các giá trị thống kê với web, gồm số 0 hợp lệ và loại `UNKNOWN`. Gửi thêm bản rồi xuất lại cùng snapshot, kiểm hai file giống nhau. Tạo báo cáo mới để thấy bản vừa gửi.
5. Trên Edge, kiểm đăng xuất, đổi Farm/Node lúc đang tải, offline rồi kết nối lại. Ca `503` và mất phản hồi lúc xác nhận cảnh báo cần phản hồi được điều khiển trong môi trường test. Ghi ca nào chạy thật và ca nào giả lập.

## 4. Chạy tự động và dọn fixture

Smoke opt-in dùng `HQ_AUTH_TEST_DATABASE_URL` từ cấu hình test hiện có. Test kiểm tên DB, login và revision `e7c4b6a10d53` trước khi ghi, mở HTTP loopback, dùng worker thật, đợi khoảng một phút cho TIMEOUT và dọn fixture. Dừng Backend/worker của lượt Edge trước khi chạy test trên cùng DB vì worker dùng khóa độc quyền. Kiểm UI Edge riêng theo các bước trên.

Xem [báo cáo kiểm chứng](../docs/simulator-e2e-validation.md) để biết các ca đã chạy trên từng môi trường.

```powershell
$env:HQ_RUN_SQL_TESTS = '1'
$env:HQ_EXPECT_TEST_DATABASE = 'HQTCSDL_test_ten'
try {
    uv --directory backend run pytest tests/test_sql_simulator_e2e.py -q
} finally {
    Remove-Item Env:HQ_RUN_SQL_TESTS,Env:HQ_EXPECT_TEST_DATABASE
}
```

Với lượt thao tác tay, thu hồi key fixture, dừng Backend test rồi dọn đúng queue của lượt chạy sau khi đối chiếu pending/quarantine. Dùng dữ liệu và tài khoản dành riêng cho test.

```powershell
Remove-Item -LiteralPath $queue -ErrorAction SilentlyContinue
Remove-Item Env:HQ_SIM_API_KEY -ErrorAction SilentlyContinue
```
