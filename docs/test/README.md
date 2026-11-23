# Kiểm thử bằng dữ liệu robot thật

Hướng dẫn cập nhật 23/11/2026. Từ 18/11/2026, nghiệm thu chỉ dùng dữ liệu ROS 2
thật. Không chạy lại bộ fixture/mock cũ để thay thế kiểm chứng trên robot.
Các lệnh dưới chạy từ repository root với Node theo `.nvmrc`.

## 1. Kiểm mã nguồn

```bash
npm run lint --prefix frontend -- --max-warnings=0
npm run build --prefix frontend
```

Hai lệnh này không cần robot và không chứng minh ROS/camera đang hoạt động.
Không còn script `test:unit`, `assets:demo` hoặc browser runner mô phỏng cũ.

## 2. Backend và ROS

Cần rosbridge đang chạy, nguồn `/odom` và `/map` thật, cùng ROS domain/RMW/DDS
với robot. `/odom` phải có pose, `twist.twist` và header stamp dương/tăng.

```bash
source /opt/ros/jazzy/setup.bash
ROSBRIDGE_URL=ws://127.0.0.1:9090 npm run test:ros-live --prefix backend
```

Bài test đọc `backend/.env` nếu có; biến shell được ưu tiên. Có thể đặt
`ROS_LIVE_TIMEOUT_MS` từ 1000–120000 ms (mặc định 30000). Test chỉ subscribe
`/odom`, TF, `/gesture` và `/map`, kiểm vận tốc đo mới và PNG với vùng trống
#FFFFCC. Không mở full runtime, tạo topic thử hay gửi `/cmd_in`.
Thiếu dữ liệu/cấu hình là lỗi, không skip hoặc thay bằng dữ liệu giả.

## 3. API của HMI đang chạy

Dùng phiên đăng nhập thật còn hiệu lực và URL đúng origin của HMI:

```bash
export HMI_LIVE_URL=https://10.1.10.32:5173  # thay bằng URL thật
export HMI_LIVE_STORAGE_STATE=/duong/dan/rieng/hmi-session.json
npm run test:ros-live --prefix frontend
```

`HMI_LIVE_STORAGE_STATE` là file storage state Playwright của phiên đã đăng
nhập, chứa cookie. Test không tạo tài khoản/phiên hoặc tự khởi động web.
Giữ file ngoài Git, quyền riêng; không đưa cookie vào log/tài liệu. Môi trường
chạy test phải tin cậy chứng chỉ HTTPS của HMI.

Bài `frontend/test/ros-live/robotData.spec.js` chỉ GET trạng thái và PNG thật,
không thao tác UI hoặc điều khiển robot. Không coi test API là bằng chứng
video đã phát trong browser.

## 4. Camera C + D

Preflight GPU/plugin (không cần ảnh):

```bash
python3 tools/ros-camera/hardware_h264.py
```

Giữ node hai camera thật đang phát `/image_front` và `/image_rear`, dừng
**gateway và MediaMTX** để trống UDP 5004/5006 trước khi chạy:

```bash
source /opt/ros/jazzy/setup.bash
python3 tools/ros-camera/verify_camera_live.py --seconds 15
```

Test tự mở gateway production, kiểm metadata/ROS FPS/RTP FPS, H.264
SPS/PPS/IDR, sequence RTP và giải mã trên GPU. Không phát ROS, tạo ảnh hoặc
lưu video lâu dài. File tạm và các tiến trình do test mở được dọn khi kết
thúc; chạy lại MediaMTX/gateway để dùng UI. Điều kiện và kết quả cụ thể:
[camera README](../../tools/ros-camera/README.md),
[VALIDATION.md](../../tools/ros-camera/VALIDATION.md).

## 5. Nghiệm thu hiệu năng toàn robot

Kết quả camera ngày 18/11 chưa có SLAM, `/odom` hoặc browser. Cần ghi tải CPU
từng tiến trình, tần số/độ trễ `/odom` tại motion planner và camera front/rear
trên UI khi toàn bộ stack chạy. So sánh cùng cấu hình và thời gian đo; không
suy ra phần trăm CPU giảm từ một phép đo H.264 đơn lẻ. Các bài chỉ đọc ở trên
không xác nhận robot đã dừng, lưu bản đồ hoặc hoàn thành đích.
