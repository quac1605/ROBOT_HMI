# Camera ROS 2: nguồn 15 FPS và H.264 bằng GPU Intel

Hướng dẫn cập nhật 23/11/2026 theo thay đổi ngày 18/11/2026 — phương án **C + D**. Gateway chỉ đọc dữ liệu camera thật.
Hướng dẫn chạy đầy đủ web, DB, rosbridge và HTTPS:
[khởi động LAN](../../HUONG_DAN_KHOI_DONG_WEB_APPLICATION_CHO_NGUOI_MOI.md).
Kết quả đã đo và giới hạn nghiệm thu: [VALIDATION.md](VALIDATION.md).

## 1. Luồng dữ liệu và cấu hình hiện hành

```text
Hai RealSense capture 640×360 BGR8 @ 15 FPS
  → /image_front, /image_rear (sensor_msgs/msg/Image)
  → ros_camera_gateway.py → hai encoder Intel VA-API H.264
  → RTP loopback 5004/5006 → MediaMTX → WHEP/WebRTC → UI
```

| Thành phần | Cấu hình |
| --- | --- |
| Topic ROS | `/image_front`, `/image_rear`; vẫn là ảnh thô BGR8, không đổi tên hoặc kiểu |
| Ảnh | `encoding=bgr8`, 640×360, `step=1920` |
| Frame ID | `camera_front_link`, `camera_rear_link` |
| Subscription gateway | `BEST_EFFORT`, `VOLATILE`, `depth=1`; chỉ giữ frame mới nhất mỗi camera |
| FPS | Nguồn RealSense **15 FPS**, gateway tối đa **15 FPS** mỗi camera |
| Encoder | `vah264enc`, **700 kbit/s mỗi camera**, CBR, constrained-baseline, không B-frame |
| Keyframe/RTP | IDR mỗi 15 frame, SPS/PPS cùng IDR; `h264parse` → `rtph264pay`, PT 96, MTU 1200 |
| MediaMTX | SDP `H264/90000`, `packetization-mode=1`; front UDP 5004, rear UDP 5006 |
| UI | WebRTC tự thương lượng H.264; đường WHEP và camera grant giữ nguyên |

FPS giảm ngay tại capture RealSense. Hai topic và cả hai encoder vẫn hoạt động
khi chưa có người xem. CPU còn xử lý ROS, copy ảnh và đổi BGR sang NV12; mã hóa
H.264 được chuyển sang GPU. Không có encoder CPU dự phòng: thiếu GPU/plugin
làm khởi động thất bại; encoder chết làm gateway thoát báo lỗi và dọn child.
Gateway không publish ROS hoặc gửi lệnh robot.

## 2. Build và khởi động nguồn camera

Source camera nằm ở workspace **riêng**:
`/home/vistar/projects/ros2_ws/src/camera`. Khi bàn giao máy mới, phải mang cả
thay đổi workspace này; cập nhật riêng repository HMI không đổi FPS nguồn.

`config/camera_params.yaml` và mặc định C++/header đều đặt `fps=15`; profile
RealSense nhận giá trị này. Kiểm serial thật, vị trí trước/sau và profile hỗ trợ.
Dừng node cũ ở terminal sở hữu trước khi chạy lại, không mở driver thứ hai.

```bash
source /opt/ros/jazzy/setup.bash
cd /home/vistar/projects/ros2_ws
colcon build --packages-select camera --symlink-install --executor sequential \
  --cmake-args -DCMAKE_BUILD_TYPE=Release
source install/setup.bash
ros2 launch camera camera.launch.py
```

Sau sửa YAML cần restart node; sau sửa mặc định C++ cần build rồi restart,
kể cả khi dùng `ros2 run camera intel_camera_node`. Hai topic phải có frame
mới đúng metadata, không chỉ có publisher đăng ký trong ROS graph.

## 3. Cài GPU/plugin và kiểm tra trước khi chạy

Đã kiểm trên Ubuntu 24.04 **amd64**, ROS Jazzy và Intel GPU với driver iHD/i915.
Tài khoản chạy gateway cần đọc/ghi được `/dev/dri/renderD*`; driver phải hỗ trợ
H.264 constrained-baseline. Pipeline này chưa hỗ trợ NVIDIA/Jetson hoặc máy
không có GPU Intel phù hợp.

GStreamer cơ bản cần `gstreamer1.0-tools`, `gstreamer1.0-plugins-base`,
`gstreamer1.0-plugins-good`. Nếu chưa có, cài bằng APT. Các plugin VA/H.264
còn thiếu có thể cài riêng trong project:

```bash
cd /home/vistar/projects/ROBOT_HMI
bash tools/ros-camera/install_h264_runtime.sh
python3 tools/ros-camera/hardware_h264.py
```

Installer không cần sudo, tải gói từ APT Ubuntu đã cấu hình, giải nén vào
`tools/ros-camera/.local/h264-runtime`, ghi phiên bản/hash và chỉ đăng ký
plugin VA/H.264 cần dùng. Nó dùng driver hệ thống đã có, không cài driver hoặc
đổi quyền GPU. Runtime không có sau clone và không bị ghi đè nếu đã tồn tại.
Gateway tự dùng runtime này cho tiến trình GStreamer con; nếu không có thì
dùng plugin hệ thống. Không cần export thư viện local vào toàn bộ shell ROS.
Sau nâng cấp OS/GStreamer, kiểm lại tương thích runtime với hệ thống.

`hardware_h264.py` kiểm GPU/plugin và tự nạp runtime local. Chỉ dùng
`gst-inspect-1.0 vah264enc` ở shell thường có thể bỏ sót plugin local.
Preflight không chạy frame; phải dùng ảnh thật để nghiệm thu mã hóa.

## 4. Chạy gateway và MediaMTX cùng web LAN

Chuẩn bị một lần: MediaMTX bằng `bash tools/ros-camera/install_mediamtx.sh`,
chứng chỉ đúng IP bằng `create_lan_dev_cert.sh` theo hướng dẫn LAN. Installer
ghim MediaMTX v1.21.2 và kiểm SHA-256. Binary, runtime GPU và TLS key ở ngoài Git.

Backend cần `.env` riêng, DB và tài khoản thật đã tạo. Các giá trị bắt buộc:

```dotenv
ROBOT_ADAPTER=ros
CAMERA_MEDIA_MODE=ros
ROSBRIDGE_URL=ws://127.0.0.1:9090
ROS_MAP_ENABLED=true
ROS_MAP_SETUP=/opt/ros/jazzy/setup.bash
```

Đặt cùng `ROS_DOMAIN_ID`/RMW/DDS với robot trong terminal gọi script. Sau khi
cài DB, tài khoản và chứng chỉ theo [hướng dẫn khởi động](../../HUONG_DAN_KHOI_DONG_WEB_APPLICATION_CHO_NGUOI_MOI.md#5-khởi-động-toàn-bộ-web-bằng-một-terminal),
chạy `HMI_LAN_IP=<IP_LAN> bash tools/run_hmi_stack.sh` từ root repository.
Script mở theo thứ tự **nguồn camera → rosbridge → backend/frontend → MediaMTX
→ gateway**; camera publisher đang chạy sẽ được dùng lại. Không mở thêm
instance đã có. Các lệnh terminal riêng dưới đây chỉ dùng khi cần chạy từng
phần; không chạy song song với script tổng.

Terminal MediaMTX:

```bash
cd /home/vistar/projects/ROBOT_HMI
export HMI_LAN_IP=10.1.10.32  # thay bằng IP LAN thực tế đã gán trên máy
bash tools/ros-camera/run_mediamtx.sh
```

Terminal gateway:

```bash
cd /home/vistar/projects/ROBOT_HMI
source /opt/ros/jazzy/setup.bash
source /home/vistar/projects/ros2_ws/install/setup.bash
python3 -u tools/ros-camera/ros_camera_gateway.py
```

Gateway báo Intel VA-API H.264 và bộ đếm `sent frames` tăng mỗi 10 giây.
MediaMTX phải báo cả front/rear `stream is available and online, 1 track (H264)`.
Browser LAN vào `https://<IP>:5173/login`, đăng nhập tài khoản HMI thật;
WHEP qua Vite cùng origin 5173, video qua UDP 8189. Kiểm Cam trước/Cam sau
trên Navigation và Mapping, frame chuyển động, WHEP POST trả 201 và ICE có
candidate pair hoạt động. Không chia sẻ cookie, grant hoặc SDP chứa credential.

**Nâng cấp từ VP8:** build/restart node nguồn 15 FPS; dừng rồi chạy lại **cả
gateway và MediaMTX** bằng source/config H.264, sau đó tải lại browser.
Nếu backend/config ROS-only cũng đổi, restart backend/frontend. Không cần
migration DB mới chỉ để áp dụng C + D.

## 5. Kiểm chứng với hai camera thật

Giữ node camera chạy; **dừng gateway và MediaMTX** để trống UDP 5004/5006.
Chạy từ repo HMI, cùng ROS domain:

```bash
cd /home/vistar/projects/ROBOT_HMI
source /opt/ros/jazzy/setup.bash
python3 tools/ros-camera/verify_camera_live.py --seconds 15
```

Test tự mở gateway production, đo ROS/RTP FPS, kiểm SPS/PPS/IDR và sequence
RTP, rồi giải mã bằng `vah264dec`. Yêu cầu 15 FPS ±20%, không mất sequence RTP,
ít nhất 45 frame giải mã mỗi camera và ít nhất 95% frame RTP giải mã được.
Không có nguồn thật thì test lỗi; không tạo ảnh thay thế. File video tạm và
các tiến trình do test mở được dọn khi kết thúc. Sau test chạy lại MediaMTX
và gateway theo mục 4.

Test này chưa đo WebRTC/browser, tuổi ảnh từ cảm biến hoặc `/odom` khi chạy
SLAM. Để đánh giá vấn đề robot bị lượn, cần chạy toàn stack, so CPU từng tiến
trình và nhịp/độ trễ `/odom` tại motion planner khi tắt/bật camera UI trong cùng
điều kiện. Ghi ROS domain, cấu hình, tải SLAM, số browser và thời gian đo để
so sánh. Không suy ra phần trăm CPU tiết kiệm từ một mẫu đo H.264 đơn lẻ.

## 6. Khoanh vùng lỗi

| Hiện tượng | Kiểm tra/cách xử lý |
| --- | --- |
| Không truy cập GPU | Driver Intel, `/dev/dri/renderD*`, quyền tài khoản/container; chạy preflight bằng tài khoản vận hành |
| Thiếu `vah264enc` hoặc `h264parse` | Cài runtime đúng Ubuntu 24.04 amd64, chạy `hardware_h264.py` để nạp đúng plugin local |
| Có publisher nhưng counter đứng | Kiểm frame mới, serial/USB, ROS domain và metadata BGR8/640×360/frame ID |
| Nguồn vẫn 30 FPS | Kiểm overlay/launch và YAML; build/restart đúng node đã sửa 15 FPS |
| MediaMTX còn báo VP8 | Đang dùng config/process cũ; restart gateway và MediaMTX, tải lại trang |
| Gateway thoát khi encode | Đọc stderr GStreamer, kiểm GPU/plugin; xử lý nguyên nhân rồi chạy lại, không tự fallback CPU |
| Test báo cổng bận | Dừng gateway/MediaMTX hiện có trước test; không dừng node nguồn camera |
| WHEP 401 | Phiên đăng nhập, camera grant và backend auth callback |
| WHEP 404 hoặc RTP timeout | Nguồn camera, bộ đếm gateway, chỉ một MediaMTX nhận UDP 5004/5006 |
| WHEP 201 nhưng ICE failed | IP LAN/cert, candidate MediaMTX và kết nối UDP 8189 từ máy xem |
