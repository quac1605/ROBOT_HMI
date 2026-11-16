# Frontend Robot HMI

**Cập nhật 13/11/2026:** [Quickstart](../OPERATIONS_QUICKSTART.md), [audit](../CODEBASE_OPTIMIZATION_AUDIT.md), [kết quả đo](../OPTIMIZATION_BASELINE.md).

## Nguồn dữ liệu vận hành

Ở chế độ `remote`, màn hình live Navigation và Mapping lấy lưới từ ROS 2 `/map` qua backend `/api/ros-map`; vị trí robot đến từ `/odom` qua `robot.state`, được đổi frame bằng TF khi cần vẽ trên bản đồ. Nếu `/map` chưa sẵn sàng, màn hình live hiển thị trạng thái chờ/lỗi. Navigation remote liệt kê YAML/PGM thực từ `MAP_CATALOG_ROOT`; chọn tên rồi bấm **Xác nhận chọn bản đồ** để gửi đúng tên đang hiển thị qua `/selected_map` (`std_msgs/msg/String`, ví dụ `{"data":"Phòng_B2"}`). Chỉ hiển thị lưới sau khi map hash khớp và `/odom` mới. Nút **×** trong danh sách mở hộp xác nhận: **Hủy** giữ nguyên map, **Đồng ý** xóa bộ file qua API backend; xóa cần quyền ghi trên `MAP_CATALOG_ROOT`. Snapshot SQL còn phục vụ lịch sử/route/mission; không dùng làm danh sách Navigation remote. Chế độ `mock` dành cho phát triển và kiểm thử; để vận hành với ROS cần cấu hình `ROS_MAP_ENABLED=true`, `ROSBRIDGE_URL` và các topic tương ứng.

Giới hạn hiện tại: backend `finish_mapping` vẫn lưu lưới do mock adapter tạo, nên bản đồ lịch sử mới lưu trong `remote` chưa bảo đảm là snapshot của `/map`. Xem bằng chứng và hướng xử lý trong `../OPTIMIZATION_BASELINE.md`.

MappingPage từ 16/11/2026 giữ PNG đã giải mã gần nhất trong từng phiên khi
`/map` gián đoạn, cảnh báo dưới ảnh sau 3 giây và tự phục hồi khi có dữ liệu
mới. Tuổi dữ liệu dựa trên `receivedAgeMs` từ backend, kể cả khi revision
không đổi. Dừng/đổi phiên/rời trang giải phóng ảnh, request và timer; Navigation
vẫn dùng điều kiện chọn map hiện có. Kiểm thử browser:
`VITE_ROBOT_CLIENT=mock node ../docs/test/scripts/run_browser_tests.mjs mappingRosRetention.spec.js`
(chạy từ `frontend`).

## Chạy mock để phát triển và kiểm thử

Menu ngang có hai trang:

- `/navigation`: điều hướng, trạng thái robot, camera trước/sau, trạng thái cử chỉ và điều khiển manual của `combine`.
- `/mapping`: tạo/lưu bản đồ và xem camera trước/sau. Camera không bị tháo khi phiên bắt đầu hoặc kết thúc.

Các đường dẫn cũ `/teleop`, `/status` và `/gesture` chuyển tới `/navigation`. Trạng thái cử chỉ hiển thị `/gesture` trên NavigationCameraPanel, không phát lệnh lái. Trang GestureDetection cũ không còn được router sử dụng và đã bỏ.
Đăng nhập mock bằng `admin` / `demo-only`.

Từ thư mục gốc repository, cài dependencies của các package dùng chung và frontend:

```powershell
npm.cmd ci --prefix packages/contracts
npm.cmd ci --prefix packages/control-domain
npm.cmd ci --prefix frontend --include=dev
cd frontend
$env:VITE_ROBOT_CLIENT = 'mock'
npm.cmd run dev
```

Trên Ubuntu dùng `npm` thay `npm.cmd`; sau khi cài dependencies, chạy từ `frontend`:

```bash
VITE_ROBOT_CLIENT=mock npm run dev
```

Camera cần hai video trong `docs/public/demo/`; xem cách tạo ở phần tiếp theo.
Điều khiển thủ công và joystick nằm ở Navigation. Khi rời Navigation để sang Mapping, quyền lái được nhả và robot được yêu cầu dừng.

## Camera demo assets (Chặng 8)

Hai video mẫu được lưu tại **`../docs/public/demo/`**, không ở `frontend/public/demo/`.
Trước dev/build trên máy mới, bàn giao thư mục này hoặc cài FFmpeg có `libx264` và chạy từ `frontend`:

```bash
npm run assets:demo
npm run dev
```

Nếu FFmpeg không trong PATH, đặt `FFMPEG_PATH` tới executable. Script không ghi đè assets đã có.
Trên Windows có thể dùng `npm.cmd` thay `npm`. Các file trong `docs/public/` vẫn bị ignore theo chính sách tài liệu nội bộ hiện hữu; chỉ clone Git không tự mang theo video. Hướng dẫn nguồn/tái tạo/hash nằm trong `docs/public/demo/README.md` và `manifest.json` ở repository root.

Plugin `tooling/demoAssetsPlugin.mjs` giữ URL `/demo/front.mp4` và `/demo/rear.mp4`, hỗ trợ byte ranges khi dev và đóng gói vào `dist/demo/` khi build. Không đổi `publicDir` sang toàn bộ `docs`; các logo/icon hiện hữu vẫn hoạt động.

## Kiểm tra mã nguồn và build

Chạy từ `frontend`. Build yêu cầu `VITE_ROBOT_CLIENT=mock` hoặc `remote`; giá trị thiếu hoặc không hợp lệ làm build thất bại ngay tại bước cấu hình Vite. Chọn cùng chế độ khi chạy dev và bộ test trình duyệt.

Build production tải Login và Mapping trước; khung vận hành cùng Navigation được tải sau khi xác thực/mở màn tương ứng. Mapping được giữ sẵn để thao tác rời Navigation không chờ mạng trước khi dừng lái. Client được chọn bằng nhánh build tĩnh để bundler có thể bỏ các phần không dùng của mode còn lại. Có thể thêm `-- --manifest` vào lệnh build để kiểm các chunk và quan hệ import; số đo trước/sau tối ưu nằm trong `../OPTIMIZATION_BASELINE.md`. Hai video `/demo/*.mp4` vẫn được đóng gói vì backend `CAMERA_MEDIA_MODE=demo` có thể phục vụ chúng ngay cả khi frontend dùng `remote`.

```bash
npm run lint -- --max-warnings=0
node --test test/*.mjs
VITE_ROBOT_CLIENT=mock npm run build
VITE_ROBOT_CLIENT=remote npm run build
VITE_ROBOT_CLIENT=mock node ../docs/test/scripts/run_browser_tests.mjs
```

Selection status poll 1 s khi `sent`, 5 s khi `observed`; hidden tab dừng, focus kiểm ngay. MappingPage vẫn eager để rời Navigation nhả joystick ngay.

Các test Node của frontend nằm trong `test/`. Bộ Playwright dùng `playwright.config.js` và các kịch bản trong `../docs/test/browser/`; lệnh trên cần Chromium và quyền mở cổng loopback `127.0.0.1:4173`. Các test tích hợp Node khác nằm trong `../docs/test/`. Kết quả baseline, phép đo sau tối ưu và giới hạn kiểm chứng được ghi trong `../OPTIMIZATION_BASELINE.md`.

Ghi nhận lịch sử ngày 2026-10-29 trên môi trường cho phép bind loopback: Playwright **69/69** test (gồm hai kịch bản route tải chậm), backend unit **36/36** test và Node trong `docs/test/` **206/206** test đạt.

Test riêng số lời gọi catalog/grid và polling ROS cần Vite mock với test controls. Chạy hai lệnh sau ở hai terminal trong `frontend`:

```bash
VITE_ROBOT_CLIENT=mock VITE_ENABLE_STAGE6_TEST_CONTROLS=true npm run dev -- --host 127.0.0.1 --port 4173 --strictPort
node --test test/navigationDataLoading.browser.js
```

## Môi trường Ubuntu

Từ repository root, `.nvmrc` pin Node 22.23.3. Cài dependencies trên Ubuntu, không chép `node_modules` Windows. Bàn giao riêng video/manifest trong `docs/public/demo/` vì chúng không được Git quản lý.

```bash
nvm install
nvm use
npm ci --prefix packages/contracts
npm ci --prefix packages/control-domain
npm ci --prefix frontend --include=dev
cd frontend
VITE_ROBOT_CLIENT=mock npm run dev
```


Kiểm chứng 12/11/2026: backend74, frontend10, docs Node216, Python3 và probe data-loading3 đạt. Chromium84 kịch bản đã có kết quả đạt (full run83 pass/1 cache504, suite lỗi chạy lại4/4). Chi tiết môi trường, giới hạn, số đo trước/sau ở OPTIMIZATION_BASELINE.md; không phải nghiệm thu robot thật.
