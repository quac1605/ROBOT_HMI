# Frontend Robot HMI

Hướng dẫn cập nhật 23/11/2026 theo thay đổi ngày 18/11/2026. Frontend chỉ dùng `remote` (mặc định), nhận dữ liệu ROS 2
thật qua backend. Không còn client mô phỏng, tài khoản demo, MP4 mẫu hoặc
script `assets:demo`. Thiếu nguồn sẽ hiển thị chờ/lỗi; không sinh dữ liệu thay thế.

## Chạy ứng dụng

Dùng Node theo [`.nvmrc`](../.nvmrc), cài dependencies từ repository root:

```bash
nvm use
npm ci --prefix packages/contracts
npm ci --prefix packages/control-domain
npm ci --prefix backend
npm ci --prefix frontend
```

Backend cần PostgreSQL, tài khoản HMI thật và `.env` riêng:
`ROBOT_ADAPTER=ros`, `CAMERA_MEDIA_MODE=ros`, `ROS_MAP_ENABLED=true`,
`ROSBRIDGE_URL=ws://127.0.0.1:9090`. Giữ cấu hình bí mật hiện có.

Với camera LAN, chuẩn bị TLS/ROS/MediaMTX theo
[hướng dẫn khởi động](../HUONG_DAN_KHOI_DONG_WEB_APPLICATION_CHO_NGUOI_MOI.md),
rồi từ repo root:

```bash
export HMI_LAN_IP=10.1.10.32  # thay bằng IP thật của máy chạy HMI
bash tools/run_hmi_lan.sh
```

Script chạy cả backend và frontend HTTPS; mở `https://<IP>:5173/login` bằng
tài khoản đã tạo. Đặt cùng ROS domain/DDS với robot trước khi chạy. Gateway,
MediaMTX, rosbridge và node nguồn là các terminal riêng. Không mở thêm backend
hoặc Vite trùng cổng. Dev server không cần build trước mỗi lần chạy; thay đổi
backend cần restart script, thay đổi frontend có hot reload.

## Nguồn dữ liệu trên UI

- **Navigation/Mapping:** lưới ROS `/map` qua `/api/ros-map`. Ô trống (`0`)
  màu **#FFFFCC**, ô chưa biết (`-1`) màu **#B0BEC5**, ô chiếm dụng (`100`) đen.
  Màu được đặt ở [worker PNG](../backend/src/ros/occupancy_map_worker.py) và
  [hàm chuyển occupancy](src/utils/occupancyToRgba.js).
- **Mapping:** giữ ảnh gần nhất trong cùng phiên khi `/map` gián đoạn và
  cảnh báo sau 3 giây; chưa có ảnh thì chờ nguồn. Dừng đóng phiên HMI và gửi
  STOP, không xác nhận robot đã đứng yên/lưu file.
- **Navigation:** danh sách YAML/PGM thật trong `MAP_CATALOG_ROOT`. Xác nhận
  bản đồ gửi tên qua `/selected_map`; chờ `/map` khớp và `/odom` mới để vẽ.
  Snapshot/grid SQL, route và mission legacy chưa tích hợp ROS trả `501
  ROS_OPERATION_NOT_SUPPORTED`.
- **Robot:** pose và vận tốc đo từ `/odom`, đổi frame bản đồ qua TF khi cần.
  Thiếu vận tốc hợp lệ trả `null`; không coi lệnh joystick 0 là robot đã dừng.
  Cử chỉ từ `/gesture`, không có dữ liệu mới thì báo mất tín hiệu.
- **Camera:** `/image_front`, `/image_rear` BGR8/640×360/15 FPS → gateway
  Intel GPU H.264 → MediaMTX/WHEP. Hai nguồn/encoder vẫn chạy khi chưa có
  người xem. Khi nâng cấp codec phải restart gateway/MediaMTX và tải lại
  browser. Chi tiết [camera gateway](../tools/ros-camera/README.md).

## Kiểm tra

Kiểm mã nguồn từ repo root, không cần robot:

```bash
npm run lint --prefix frontend -- --max-warnings=0
npm run build --prefix frontend
```

`remote` là mode duy nhất; có thể đặt `VITE_ROBOT_CLIENT=remote` tường minh.
Build tạo `frontend/dist`, không tự mở server.

Kiểm API với HMI đang chạy và phiên đăng nhập thật:

```bash
# Điền URL thật và đường dẫn storage state của phiên đã đăng nhập.
export HMI_LIVE_URL=https://10.1.10.32:5173
export HMI_LIVE_STORAGE_STATE=/duong/dan/rieng/hmi-session.json
npm run test:ros-live --prefix frontend
```

Bài Playwright hiện chỉ đọc trạng thái và PNG qua API; cần `/odom`, `/map`
thật, không tự tạo session, chạy server hoặc phát lệnh. File storage state
chứa cookie: giữ ngoài Git, dùng quyền riêng và không chia sẻ. HTTPS phải
được môi trường test tin cậy. Test API không thay việc xem video và kiểm UI
trên browser. Xem [hướng dẫn test](../docs/test/README.md) và
[kết quả camera đã đo](../tools/ros-camera/VALIDATION.md).
