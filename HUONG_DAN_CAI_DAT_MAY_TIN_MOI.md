# Cài ROBOT_HMI trên máy Ubuntu 24.04 mới gắn trên robot

**Cập nhật 13/11/2026:** xem [luồng chạy hiện tại](OPERATIONS_QUICKSTART.md), [audit code](CODEBASE_OPTIMIZATION_AUDIT.md) và [dependency](DEPENDENCY_AUDIT.md). Navigation remote chọn YAML/PGM từ filesystem, gửi đúng tên UI qua `/selected_map` và có nút xóa map; SQL lịch sử vẫn được giữ. Đợt này không thêm migration.

**Khảo sát cài máy:** 03-11-2026; luồng vận hành cập nhật 13-11-2026. Tài liệu này dùng cho HMI web hiện tại, trạng thái ROS 2, bản đồ ROS và, khi có phần cứng, video hai camera. Adapter workflow vẫn là <code>ROBOT_ADAPTER=mock</code>, nhưng đường <code>/cmd_in</code>, <code>/map_name</code>, <code>/selected_map</code> phát lệnh thật nếu nối rosbridge. Kiểm chứng mock không xác nhận hoạt động trên robot. Mọi kiểm tra topic bên dưới là quan sát thụ động hoặc kiểm thử phần mềm, không bấm joystick, chọn goal, kích hoạt mission hay tự phát lệnh vận tốc. Khi backend nối lại rosbridge, source tự phát một gói <code>/cmd_in</code> mode <code>STOP</code> với vận tốc 0; người vận hành cần biết điều này trước khi nối vào ROS graph của robot.

**Trạng thái xác nhận:** checkout ROBOT_HMI dùng để khảo sát là <code>codex/combine-total</code> tại <code>8994721b12ee55604f5e194cc66dd8aee0cb326c</code>; local <code>origin/main</code> là <code>268693b</code>. **Ref triển khai chưa được chủ dự án xác nhận. Không chạy bước clone/checkout ROBOT_HMI cho đến khi điền ref đã chốt ở mục 1.** GPU NVIDIA Ampere và RAM 64 GB chưa cho biết CPU là <code>amd64</code> hay <code>arm64</code>. IP LAN, ROS domain/DDS, serial camera và các thiết bị cũng chưa xác nhận. Các lệnh cài có nhánh điều kiện theo kết quả kiểm tra trên máy mới; đừng lấy thông số của máy làm việc cũ.

## 0. Thành phần và ranh giới cần biết

Sơ đồ chạy trên **cùng một máy Ubuntu mới**, nếu máy này gắn hai RealSense:

~~~text
/image_front, /image_rear -> camera gateway -> RTP 127.0.0.1:5004/5006
                                            -> MediaMTX HTTPS :8889, ICE UDP :8189
/odom, /cmd_vel, /gesture, /tf, /tf_static -> rosbridge 127.0.0.1:9090 -> backend
/map -> worker rclpy do backend mở trực tiếp
backend -> /cmd_in qua rosbridge (custom robot_hmi_msgs; adapter vẫn là mock)
browser LAN -> Vite HTTPS <IP_LAN>:5173 -> API/WS backend 127.0.0.1:3001
                                          -> WHEP MediaMTX cùng IP:8889
backend -> PostgreSQL 127.0.0.1:5432 + DATA_DIR
~~~

Nếu hai topic ảnh đã được một máy khác trong cùng ROS domain publish đúng hợp đồng, máy HMI chỉ cần gateway và MediaMTX; không clone/chạy thêm camera node. Nếu muốn video demo thay vì camera thật, bỏ toàn bộ nhánh camera/MediaMTX/gateway và đặt <code>CAMERA_MEDIA_MODE=demo</code>. Repository human detection chỉ cần cho **ô cử chỉ live** trên Navigation từ <code>/gesture</code>; web, đăng nhập, bản đồ, ROS status và đường publish <code>/cmd_in</code> vẫn chạy khi không có nó. Route <code>/gesture</code> hiện redirect về <code>/navigation</code>, không có trang human detection độc lập đang vận hành.

### Bảng phụ thuộc theo thành phần

Ubuntu 24.04 LTS là nền chung; ROS 2 dùng Jazzy. Python hệ thống của Ubuntu 24.04 là 3.12. Không có yêu cầu CUDA cho gateway hiện tại: nó dùng <code>vp8enc</code> bằng CPU. Dấu “—” nghĩa là thành phần không dùng runtime đó, không phải phiên bản chưa biết.

| Thành phần, chức năng | Repository/source | OS / ROS / Node / Python | Gói hệ thống tối thiểu | Dependency npm / Python / ROS |
|---|---|---|---|---|
| Contracts và control-domain: schema, logic mock | ROBOT_HMI <code>packages/contracts</code>, <code>packages/control-domain</code> | 24.04 / — / Node 22.23.3 / — | Git, Node/npm; build tools nếu npm native fallback | <code>zod</code>; control-domain dùng contracts; cài bằng lockfile riêng |
| Backend: đăng nhập, API, WS, trạng thái và lệnh HMI | ROBOT_HMI <code>backend</code> | 24.04 / bridge Jazzy / Node 22.23.3 / — | PostgreSQL server/client, OpenSSL | <code>express</code>, <code>pg</code>, <code>argon2</code>, <code>ws</code>, <code>yaml</code>, contracts/control-domain và các gói trong <code>backend/package-lock.json</code> |
| Frontend: Navigation, Mapping, camera | ROBOT_HMI <code>frontend</code> | 24.04 / — / Node 22.23.3 / — | FFmpeg có encoder <code>libx264</code> nếu tạo demo MP4 | React 19, Vite 8, MUI, Playwright chỉ cho test, dependencies trong <code>frontend/package-lock.json</code> |
| Kiểu message <code>CmdIn</code>, rosbridge | ROBOT_HMI <code>ros2_ws/src/robot_hmi_msgs</code>; rosbridge từ APT | 24.04 / Jazzy / — / Python 3.12 theo ROS | ROS apt source, colcon | <code>ament_cmake</code>, <code>rosidl_default_generators</code>, <code>geometry_msgs</code>, <code>ros-jazzy-rosbridge-suite</code> |
| Worker bản đồ <code>/map</code> | ROBOT_HMI <code>backend/src/ros/occupancy_map_worker.py</code> | 24.04 / Jazzy / do backend mở / Python 3.12 | Không thêm ngoài ROS | <code>rclpy</code>, <code>nav_msgs</code>; mã hóa PNG bằng thư viện chuẩn Python |
| Camera node hai RealSense, nếu máy mới trực tiếp gắn camera | [ros2_amr_UI](https://github.com/quac1605/ros2_amr_UI) package <code>camera</code> | 24.04 / Jazzy / — / — | <code>libopencv-dev</code>, RealSense SDK/dev, USB phù hợp | <code>rclcpp</code>, <code>sensor_msgs</code>, OpenCV, <code>librealsense2</code>; không cần <code>cv_bridge</code> cho source hiện tại |
| Gateway ảnh ROS sang VP8/RTP, nếu video live | ROBOT_HMI <code>tools/ros-camera</code> | 24.04 / Jazzy / — / Python 3.12 | GStreamer tools/base/good | <code>rclpy</code>, <code>sensor_msgs</code>; plugin <code>rawvideoparse</code>, <code>videoconvert</code>, <code>vp8enc</code>, <code>rtpvp8pay</code> |
| MediaMTX WHEP/WebRTC, nếu video live | ROBOT_HMI config; binary ngoài Git | 24.04 / — / — / — | MediaMTX **v1.21.2**, binary đúng CPU | Không có npm/Python; installer của project chỉ tải <code>linux_amd64</code> |
| Cử chỉ live, **chỉ khi cần ô cử chỉ thật** | [human_detect](https://github.com/kietdeptrai3007/human_detect) package <code>human_detection</code> | 24.04 / Jazzy / — / Python 3.12, CPU path đã mô tả | <code>python3-venv</code>, <code>python3-numpy</code>; GPU không bắt buộc | Venv <code>--system-site-packages</code>; torch/torchvision CPU, ultralytics, mediapipe, OpenCV, lapx từ <code>requirements.txt</code>; ROS <code>rclpy</code>, <code>sensor_msgs</code>, <code>std_msgs</code>, <code>vision_msgs</code>…; ARM64 chưa kiểm wheel |
| PostgreSQL: user, session, map/mission metadata | Ubuntu APT; schema ROBOT_HMI <code>backend/migrations</code> | 24.04 / — / — / — | <code>postgresql</code>, <code>postgresql-client</code> (Ubuntu 24.04 mặc định PG 16) | Migration phải chạy riêng, server không tự migrate |

### Bảng thiết bị, cổng, cấu hình và dữ liệu ngoài Git

| Thành phần | Thiết bị / nguồn | Cổng và phạm vi | Biến/cấu hình quan trọng | Không có sau clone |
|---|---|---|---|---|
| Backend + DB | Nguồn ROS qua rosbridge, DB, ổ lưu file | backend <code>127.0.0.1:3001/tcp</code>; DB <code>127.0.0.1:5432/tcp</code> | <code>DATABASE_URL</code>, <code>SESSION_SECRET</code>, <code>DATA_DIR</code>, <code>ROBOT_ADAPTER=mock</code>, <code>ROSBRIDGE_URL</code>, <code>ROS_MAP_ENABLED</code>, <code>ROS_MAP_SETUP</code>, <code>ROS_DOMAIN_ID</code> ở shell, <code>APP_ORIGIN</code>, <code>TRUST_LOOPBACK_PROXY</code> | <code>backend/.env</code>, database dump, <code>DATA_DIR</code> cùng assets bản đồ |
| Frontend/Vite | Browser cùng máy hoặc máy LAN | HTTPS <code>&lt;IP_LAN&gt;:5173/tcp</code> | <code>HMI_LAN_IP</code>, <code>VITE_ROBOT_CLIENT=remote</code>; script LAN áp <code>HMI_BACKEND_URL</code> và TLS | <code>docs/public/demo/front.mp4</code>, <code>rear.mp4</code>, <code>manifest.json</code>; cert/key IP |
| rosbridge + custom msg | ROS graph/DDS của robot | WebSocket <code>127.0.0.1:9090/tcp</code>; DDS theo mạng robot, chưa biết cổng | <code>ROS_DOMAIN_ID</code>, RMW/DDS phải khớp robot; source overlay <code>robot_hmi_msgs</code> | Không có secret; cần build/install workspace |
| Worker map | Publisher <code>/map</code> kiểu <code>nav_msgs/msg/OccupancyGrid</code> | ROS DDS; không mở TCP riêng | Thừa hưởng <code>ROS_DOMAIN_ID</code> từ backend; tự source <code>ROS_MAP_SETUP</code> | Nguồn SLAM/map live và bản đồ lưu cũ |
| Camera node | 2 RealSense, cáp USB, serial đã xác nhận | ROS DDS, topic <code>/image_front</code>, <code>/image_rear</code> | <code>camera_params.yaml</code>: serial, frame ID, 640×360, BGR8, QoS Best Effort | Camera vật lý; **ba sửa đổi local chưa commit** trong repository camera |
| Gateway + MediaMTX | Hai Image ROS đúng metadata | RTP <code>127.0.0.1:5004/5006/udp</code>; MediaMTX HTTPS <code>&lt;IP_LAN&gt;:8889/tcp</code>, ICE <code>&lt;IP_LAN&gt;:8189/udp</code>; auth callback về 3001 loopback | <code>CAMERA_MEDIA_MODE=ros</code>, <code>CAMERA_WHEP_BASE_URL</code>, <code>HMI_LAN_IP</code>, <code>mediamtx.yml</code> | <code>tools/ros-camera/.bin/mediamtx</code>, <code>.local/lan-&lt;IP&gt;.crt/.key</code> |
| Human gesture (tùy chọn) | <code>/image_front</code>, các model suy luận | <code>/gesture</code> kiểu <code>std_msgs/msg/Int32</code>; không có TCP riêng | <code>enable_cmd_vel: false</code> phải giữ; <code>ROS_DOMAIN_ID</code>, venv và overlay human | Venv; **model runtime có trong Git**; dataset/video train không có Git và không cần để chạy gesture |

Source chính cho bảng: <code>backend/src/config.js</code>, <code>backend/config/ros_status.yaml</code>, <code>backend/src/runtime.js</code>, <code>frontend/vite.config.js</code>, <code>tools/run_hmi_lan.sh</code>, <code>tools/ros-camera/*</code>, các <code>package.json</code>, <code>package-lock.json</code>, <code>package.xml</code> và <code>requirements.txt</code> của các repository. Tài liệu kế hoạch cũ mô tả “production” hoặc điều khiển thật không thay đổi giới hạn của source hiện tại.

## 1. Kiểm tra máy mới, GitHub và chốt mã triển khai

Chạy trên **máy mới**, bằng tài khoản Linux sẽ chạy HMI. Kết quả kỳ vọng: Ubuntu Noble 24.04, <code>amd64/x86_64</code> hoặc <code>arm64/aarch64</code>, RAM gần 64 GB; ghi lại kernel/Jetson, địa chỉ IP LAN thực tế. NVIDIA Ampere chỉ là GPU. Nếu CPU ngoài hai kiến trúc này, dừng quy trình vì Node/ROS/MediaMTX chưa đánh giá.

~~~bash
cat /etc/os-release
dpkg --print-architecture
uname -m
uname -r
free -h
nvidia-smi || true
if test -f /etc/nv_tegra_release; then
  cat /etc/nv_tegra_release
  dpkg-query -W nvidia-jetpack 2>/dev/null || true
fi
ip -br -4 address
if command -v lsusb >/dev/null 2>&1; then
  lsusb
else
  echo 'CHUA_CAI: usbutils (chưa có lsusb)'
fi
~~~

Nếu <code>nvidia-smi</code> chưa có, ghi nhận trạng thái driver; gateway VP8 hiện không dùng GPU. Trên Jetson, ghi thêm L4T/JetPack từ khối kiểm trên trước khi chọn đường RealSense.

Ghi các giá trị đã xác nhận vào biên bản bàn giao: <code>HMI_REF</code> (nhánh/commit ROBOT_HMI), <code>HMI_LAN_IP</code> là IPv4 riêng đã gán cho máy, <code>ROS_DOMAIN_ID</code>, RMW/DDS của robot, serial và vị trí trước/sau của camera. <code>tools/run_hmi_lan.sh</code> chỉ nhận IPv4 RFC1918 đã gán; default <code>10.1.10.32</code> là của máy cũ, **luôn** đặt <code>HMI_LAN_IP</code> tường minh.

Trước khi cài Git và công cụ truy cập GitHub, kiểm gói đã có. Dòng <code>OK</code> nghĩa là APT đã cài gói đó; dòng <code>CHUA_CAI</code> thì thực hiện lệnh <code>apt install</code> ngay sau khối kiểm. Ví dụ khi đủ: <code>OK: git đã cài</code>, <code>OK: openssh-client đã cài</code>, <code>OK: ca-certificates đã cài</code>, <code>OK: curl đã cài</code>. Phiên bản cụ thể xem bằng <code>git --version</code>, <code>ssh -V</code>, <code>curl --version</code>.

~~~bash
for pkg in git openssh-client ca-certificates curl; do
  if dpkg -s "$pkg" 2>/dev/null | grep -qx 'Status: install ok installed'; then
    printf 'OK: %s đã cài\n' "$pkg"
  else
    printf 'CHUA_CAI: %s\n' "$pkg"
  fi
done
~~~

Kiểm SSH tới GitHub. <code>ssh -T</code> có thể trả exit code 1 dù xác thực thành công; phép kiểm repo chắc hơn là <code>git ls-remote</code> trả exit code 0.

~~~bash
sudo apt update
sudo apt install -y git openssh-client ca-certificates curl
ssh -T git@github.com
git ls-remote git@github.com:quac1605/ROBOT_HMI.git HEAD
~~~

Nếu chưa có quyền SSH, tạo khóa cá nhân **trên máy mới** theo quy trình của tổ chức và thêm public key vào tài khoản/deploy key GitHub. Không chép private key vào hướng dẫn hoặc repository. Có thể dùng HTTPS nếu repository và chính sách tổ chức cho phép.

**Bước clone/checkout ROBOT_HMI đang chờ xác nhận ref.** Không dùng <code>main</code> chỉ vì nó là default, cũng không tự chọn <code>codex/combine-total</code> chỉ vì máy khảo sát đang checkout nhánh đó. Sau khi ref được xác nhận, người bảo trì phải điền lệnh clone + checkout ref cố định, rồi kiểm <code>git rev-parse HEAD</code> khớp commit đã chốt. Kiểm tiếp:

~~~bash
cd "$HOME/ROBOT_HMI"
git status --short --branch
git rev-parse HEAD
git remote -v
git submodule status
git ls-files .gitmodules .gitattributes
if command -v git-lfs >/dev/null 2>&1; then git lfs ls-files; fi
~~~

Ở checkout đã khảo sát, không có submodule, <code>.gitmodules</code> hoặc <code>.gitattributes</code>/LFS. Không cần <code>git submodule update</code> hay tải model qua LFS cho các commit đã xem; vẫn chạy kiểm tra trên ref triển khai vì ref khác có thể khác.

**Chỉ nếu cần tự chạy hai camera RealSense trên máy mới:** clone [ros2_amr_UI](https://github.com/quac1605/ros2_amr_UI) thành <code>$HOME/ros2_amr_UI</code>, ghi SHA sau clone và đối chiếu với bản đã khảo sát <code>10afe8af89dc04cba55c27b705621c8336934b1c</code>. Repository camera local hiện có thay đổi **chưa commit** ở <code>src/camera/include/intel_camera_node.hpp</code>, <code>src/camera/src/camera_handler.cpp</code>, <code>src/camera/src/intel_camera_node.cpp</code>; chúng thêm phát hiện mất frame 3 giây và retry từng camera. **Clone từ GitHub không chứa các sửa đổi này.** Muốn hành vi đó phải review/commit/push hoặc bàn giao patch hợp lệ, rồi kiểm <code>git diff --check</code> và build lại; không suy đoán rằng GitHub đã có.

**Chỉ nếu cần ô cử chỉ live:** clone [human_detect](https://github.com/kietdeptrai3007/human_detect) thành <code>$HOME/human_detect</code>; source khảo sát ở <code>main</code>, commit <code>d1e851da6ec97052571c8c04c81d850e8b08faa6</code>. Repository này chứa cả package camera khác; chỉ build <code>human_detection</code> nếu đã dùng repository camera riêng. Kiểm <code>git rev-parse HEAD</code>, submodule/LFS tương tự. Model runtime (<code>best.pt</code>, <code>ddnet_gesture.pt</code>, <code>pose_landmarker_lite.task</code>) đã track trong Git. Dataset, video train, <code>runs/</code> bị ignore và không cần cho suy luận.

## 2. Cài hệ thống, ROS 2, Node và dependency theo kiến trúc

Chỉ tiếp tục khi <code>dpkg --print-architecture</code> là <code>amd64</code> hoặc <code>arm64</code> và <code>VERSION_CODENAME=noble</code>. Ghi log version trước/sau cài. Với Jetson, kiểm JetPack/L4T và kernel; **không** tự áp lệnh DKMS của máy x86 cho Jetson.

~~~bash
dpkg --print-architecture
. /etc/os-release
printf '%s\n' "$VERSION_CODENAME"
locale
~~~

**Kiểm trước khi cài gói dùng chung.** Vòng lặp in tên từng gói đã cài; không coi <code>apt-cache policy</code> có candidate là đã cài. Ví dụ trên máy đã đủ: <code>OK: python3 đã cài</code>, <code>OK: postgresql đã cài</code>, <code>OK: ffmpeg đã cài</code> (các gói khác cũng có dòng <code>OK</code>). Nếu có <code>CHUA_CAI</code>, cài gói cần cho thành phần đã chọn bằng khối bên dưới. <code>ffmpeg</code> chỉ cần để **tạo** video demo nếu bộ asset chưa được bàn giao; PostgreSQL phục vụ backend. GStreamer chỉ cần ở nhánh video ROS. Nếu APT không có candidate trên kiến trúc máy, ghi lại <code>apt-cache policy &lt;tên-gói&gt;</code> và xử lý trước khi tiếp tục.

~~~bash
for pkg in software-properties-common gnupg build-essential cmake pkg-config usbutils \
  python3 python3-venv python3-pip python3-dev openssl \
  postgresql postgresql-client ffmpeg file; do
  if dpkg -s "$pkg" 2>/dev/null | grep -qx 'Status: install ok installed'; then
    printf 'OK: %s đã cài\n' "$pkg"
  else
    printf 'CHUA_CAI: %s\n' "$pkg"
  fi
done
if command -v python3 >/dev/null 2>&1; then python3 --version; fi
if command -v ffmpeg >/dev/null 2>&1; then
  if ffmpeg -hide_banner -encoders 2>/dev/null | grep -qw libx264; then
    echo 'OK: FFmpeg có encoder libx264'
  else
    echo 'THIEU: FFmpeg libx264'
  fi
fi
if command -v pg_isready >/dev/null 2>&1; then
  pg_isready -h 127.0.0.1 || true
fi
~~~

Ví dụ console khi gói đã cài và dịch vụ chạy: <code>OK: FFmpeg có encoder libx264</code> và <code>127.0.0.1:5432 - accepting connections</code>. PostgreSQL có thể đã **cài nhưng chưa chạy**, khi đó <code>pg_isready</code> báo <code>no response</code>; vẫn cần <code>systemctl enable --now</code>. Phiên bản APT xem bằng <code>dpkg-query -W postgresql python3 ffmpeg</code>.

~~~bash
sudo apt update
sudo apt install -y software-properties-common gnupg build-essential cmake pkg-config usbutils \
  python3 python3-venv python3-pip python3-dev \
  openssl postgresql postgresql-client file
sudo systemctl enable --now postgresql
pg_isready -h 127.0.0.1
~~~

Kỳ vọng <code>pg_isready</code> báo accepting connections. Phép kiểm DB này chưa kiểm tài khoản/mật khẩu. Nếu cần **tạo mới** bộ video demo và <code>ffmpeg</code> đang báo <code>CHUA_CAI</code>, cài riêng rồi xác nhận encoder <code>libx264</code>; nếu đã bàn giao đủ bộ asset, có thể bỏ bước cài FFmpeg:

~~~bash
sudo apt install -y ffmpeg
ffmpeg -hide_banner -encoders | grep -w libx264
~~~

Kỳ vọng FFmpeg in dòng encoder <code>libx264</code>, không chỉ <code>libx264rgb</code>.

Cài **ROS 2 Jazzy cho Ubuntu Noble**, theo [hướng dẫn APT chính thức](https://docs.ros.org/en/jazzy/Installation/Ubuntu-Install-Debs.html), có binary cho [amd64 và arm64](https://repo.test.ros2.org/en/jazzy/Installation/Ubuntu-Install-Debs.html). **Kiểm trước khi cài:** mỗi package ROS/colcon cần có dòng <code>OK</code>, và phải nạp được Jazzy, tìm được <code>rosbridge_server</code>. Dòng <code>CHUA_CAI</code> chỉ gói thiếu. <code>ros2-apt-source</code> là gói cấu hình APT, khác với runtime Jazzy.

~~~bash
for pkg in ros2-apt-source ros-jazzy-ros-base ros-jazzy-rosbridge-suite \
  ros-jazzy-rclpy ros-jazzy-nav-msgs ros-jazzy-sensor-msgs \
  ros-jazzy-geometry-msgs ros-jazzy-std-msgs \
  ros-jazzy-rosidl-default-generators ros-jazzy-ament-cmake \
  python3-colcon-common-extensions; do
  if dpkg -s "$pkg" 2>/dev/null | grep -qx 'Status: install ok installed'; then
    printf 'OK: %s đã cài\n' "$pkg"
  else
    printf 'CHUA_CAI: %s\n' "$pkg"
  fi
done
if test -r /opt/ros/jazzy/setup.bash; then
  source /opt/ros/jazzy/setup.bash
  printf 'ROS_DISTRO=%s\n' "$ROS_DISTRO"
  if ros2 pkg prefix rosbridge_server >/dev/null 2>&1; then
    printf 'OK: rosbridge_server tại %s\n' "$(ros2 pkg prefix rosbridge_server)"
  else
    echo 'THIEU: rosbridge_server'
  fi
else
  echo 'THIEU: /opt/ros/jazzy/setup.bash'
fi
if command -v colcon >/dev/null 2>&1 && colcon --help >/dev/null 2>&1; then
  echo 'OK: colcon CLI'
else
  echo 'THIEU: colcon CLI'
fi
~~~

Ví dụ console khi đủ: <code>OK: ros2-apt-source đã cài</code>, <code>OK: ros-jazzy-rosbridge-suite đã cài</code>, <code>ROS_DISTRO=jazzy</code>, <code>OK: rosbridge_server tại /opt/ros/jazzy</code>, <code>OK: colcon CLI</code>; các gói còn lại cũng phải có dòng <code>OK</code>. Nếu apt source đã <code>OK</code>, bỏ qua phần tải/cài <code>ros2-apt-source</code> dưới đây; vẫn kiểm candidate và cài những gói ROS còn thiếu. Trên máy chưa có apt source:

~~~bash
sudo add-apt-repository -y universe
sudo apt update
ROS_APT_SOURCE_VERSION="$(curl -fsSL https://api.github.com/repos/ros-infrastructure/ros-apt-source/releases/latest | python3 -c 'import json,sys; print(json.load(sys.stdin)["tag_name"])')"
curl -fL -o /tmp/ros2-apt-source.deb "https://github.com/ros-infrastructure/ros-apt-source/releases/download/$ROS_APT_SOURCE_VERSION/ros2-apt-source_$ROS_APT_SOURCE_VERSION.noble_all.deb"
sudo dpkg -i /tmp/ros2-apt-source.deb
~~~

Sau khi APT source sẵn sàng, chỉ chạy <code>apt install</code> nếu vòng kiểm báo thiếu gói; cài toàn bộ danh sách sau vẫn an toàn vì APT giữ nguyên gói đã đúng phiên bản. Trước khi cài, <code>apt-cache policy</code> phải có candidate cho kiến trúc CPU đã kiểm:

~~~bash
sudo apt update
apt-cache policy ros-jazzy-ros-base ros-jazzy-rosbridge-suite
sudo apt install -y ros-jazzy-ros-base ros-jazzy-rosbridge-suite \
  ros-jazzy-rclpy ros-jazzy-nav-msgs ros-jazzy-sensor-msgs \
  ros-jazzy-geometry-msgs ros-jazzy-std-msgs \
  ros-jazzy-rosidl-default-generators ros-jazzy-ament-cmake \
  python3-colcon-common-extensions
source /opt/ros/jazzy/setup.bash
printf 'ROS_DISTRO=%s\n' "$ROS_DISTRO"
ros2 pkg prefix rosbridge_server
~~~

Kỳ vọng <code>ROS_DISTRO=jazzy</code>, <code>rosbridge_server</code> ở <code>/opt/ros/jazzy</code>. Dùng **một** ROS Jazzy APT, không chạy <code>human_detect/install_ros2_jazzy.sh</code> vì script đó cài Conda/RoboStack khác môi trường trên.

Cài [nvm](https://github.com/nvm-sh/nvm/releases) và Node đúng <code>.nvmrc</code>. [Node 22.23.3 có binary Linux x64 và ARM64](https://nodejs.org/en/download/archive/v22.23.3). <code>run_hmi_lan.sh</code> chỉ tự nạp nvm nếu không có <code>node</code> trong PATH; luôn <code>nvm use</code> trước khi chạy để tránh dùng nhầm system Node. Sau khi đã clone ref HMI được xác nhận, **kiểm trước khi tải nvm/Node**:

~~~bash
cd "$HOME/ROBOT_HMI"
if test -s "$HOME/.nvm/nvm.sh"; then
  . "$HOME/.nvm/nvm.sh"
  echo 'OK: nvm đã cài'
  if nvm use --silent >/dev/null 2>&1 &&
     test "$(node --version)" = "v$(cat .nvmrc)" &&
     command -v npm >/dev/null 2>&1 &&
     npm --version >/dev/null 2>&1; then
    printf 'OK: Node %s; npm %s\n' "$(node --version)" "$(npm --version)"
  else
    echo 'THIEU/SAI: Node theo .nvmrc hoặc npm'
  fi
else
  echo 'CHUA_CAI: nvm'
fi
~~~

Ví dụ console nếu đủ: <code>OK: nvm đã cài</code> và <code>OK: Node v22.23.3; npm 10.9.9</code> (npm có thể có bản vá khác). Nếu cả hai dòng <code>OK</code>, bỏ qua lệnh tải/cài bên dưới và chỉ chạy <code>nvm use</code> khi mở terminal mới. Nếu thiếu nvm, chạy cả khối; nếu chỉ thiếu Node, chạy từ <code>nvm install</code> sau khi source nvm.

~~~bash
curl -fsSL https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.8/install.sh | bash
export NVM_DIR="$HOME/.nvm"
. "$NVM_DIR/nvm.sh"
cd "$HOME/ROBOT_HMI"
nvm install
nvm use
node --version
npm --version
~~~

Kỳ vọng Node <code>v22.23.3</code>. Nếu nvm không tải được binary cho kiến trúc vừa kiểm, dừng và kiểm Node archive chính thức, không dùng Node phiên bản ngẫu nhiên.

### Camera thật: RealSense và MediaMTX theo CPU

Bỏ toàn bộ mục này nếu dùng video demo. Nếu publisher ảnh đã chạy ở máy ROS khác, bỏ riêng phần cài RealSense/OpenCV và build camera node trên máy HMI; **vẫn cần MediaMTX và gateway** ở máy HMI để hiển thị video live. **Kiểm trước khi cài GStreamer**: cần đủ ba gói APT và bốn plugin thực thi. Ví dụ console khi đủ là bốn dòng <code>OK: GStreamer plugin ...</code> cùng ba dòng <code>OK: ... đã cài</code>; thiếu một plugin thì <code>CHUA_CAI</code> hoặc <code>THIEU</code> sẽ chỉ ra chỗ cần xử lý.

~~~bash
for pkg in gstreamer1.0-tools gstreamer1.0-plugins-base gstreamer1.0-plugins-good; do
  if dpkg -s "$pkg" 2>/dev/null | grep -qx 'Status: install ok installed'; then
    printf 'OK: %s đã cài\n' "$pkg"
  else
    printf 'CHUA_CAI: %s\n' "$pkg"
  fi
done
for plugin in rawvideoparse videoconvert vp8enc rtpvp8pay; do
  if command -v gst-inspect-1.0 >/dev/null 2>&1 &&
     gst-inspect-1.0 "$plugin" >/dev/null 2>&1; then
    printf 'OK: GStreamer plugin %s\n' "$plugin"
  else
    printf 'THIEU: GStreamer plugin %s\n' "$plugin"
  fi
done
~~~

Ví dụ đầu ra khi đủ bốn plugin:

~~~text
OK: GStreamer plugin rawvideoparse
OK: GStreamer plugin videoconvert
OK: GStreamer plugin vp8enc
OK: GStreamer plugin rtpvp8pay
~~~

Nếu đã đủ thì bỏ qua lệnh cài, vẫn kiểm lại sau nâng cấp hệ thống. Nếu thiếu:

~~~bash
sudo apt install -y gstreamer1.0-tools gstreamer1.0-plugins-base gstreamer1.0-plugins-good
for plugin in rawvideoparse videoconvert vp8enc rtpvp8pay; do
  gst-inspect-1.0 "$plugin" >/dev/null || exit 1
done
~~~

Kỳ vọng cả bốn plugin đều tìm thấy. Package camera hiện dùng <code>librealsense2</code> và OpenCV, hai RealSense serial trong YAML là của máy cũ. Khi máy HMI trực tiếp gắn camera, **kiểm trước khi cài OpenCV/ROS C++**:

~~~bash
dpkg --print-architecture
uname -r
apt-cache policy libopencv-dev ros-jazzy-rclcpp ros-jazzy-sensor-msgs
for pkg in libopencv-dev ros-jazzy-rclcpp ros-jazzy-sensor-msgs; do
  if dpkg -s "$pkg" 2>/dev/null | grep -qx 'Status: install ok installed'; then
    printf 'OK: %s đã cài\n' "$pkg"
  else
    printf 'CHUA_CAI: %s\n' "$pkg"
  fi
done
if pkg-config --exists opencv4; then
  printf 'OK: OpenCV %s\n' "$(pkg-config --modversion opencv4)"
else
  echo 'THIEU: OpenCV opencv4.pc'
fi
if command -v lsusb >/dev/null 2>&1; then lsusb; else echo 'CHUA_CAI: usbutils'; fi
~~~

Ví dụ khi đủ: <code>OK: libopencv-dev đã cài</code>, <code>OK: ros-jazzy-rclcpp đã cài</code>, <code>OK: ros-jazzy-sensor-msgs đã cài</code>, <code>OK: OpenCV 4.x</code>. Cài những gói thiếu cho AMD64 hoặc ARM64 khi APT có candidate:

~~~bash
sudo apt install -y libopencv-dev ros-jazzy-rclcpp ros-jazzy-sensor-msgs
~~~

[RealSense Linux packages](https://github.com/realsenseai/librealsense/blob/master/doc/distribution_linux.md) mô tả Ubuntu 24 và AMD64/ARM, nhưng trang này ghi giới hạn kernel của gói DKMS. **Kiểm SDK trước khi thêm APT source RealSense**; máy khảo sát có SDK ở <code>/usr/local</code> dù các gói <code>librealsense2-*</code> của APT không có, nên kiểm cả thư viện và công cụ thực thi:

~~~bash
for pkg in librealsense2-dev librealsense2-utils; do
  if dpkg -s "$pkg" 2>/dev/null | grep -qx 'Status: install ok installed'; then
    printf 'OK: %s đã cài từ APT\n' "$pkg"
  else
    printf 'CHUA_CAI_APT: %s\n' "$pkg"
  fi
done
if pkg-config --exists realsense2; then
  printf 'OK: librealsense2 SDK %s\n' "$(pkg-config --modversion realsense2)"
else
  echo 'THIEU: librealsense2 SDK'
fi
if command -v rs-enumerate-devices >/dev/null 2>&1; then
  printf 'OK: rs-enumerate-devices tại %s\n' "$(command -v rs-enumerate-devices)"
else
  echo 'THIEU: rs-enumerate-devices'
fi
~~~

Ví dụ khi SDK đã dùng được: <code>OK: librealsense2 SDK 2.x</code> và <code>OK: rs-enumerate-devices tại /usr/bin/rs-enumerate-devices</code> (đường dẫn có thể là <code>/usr/local/bin</code>). Nếu cả hai có <code>OK</code>, không thêm một bản SDK APT khác vào cùng máy; chạy <code>rs-enumerate-devices</code> để kiểm **hai camera vật lý và serial riêng**. Nếu **chỉ một** kiểm tra SDK/utility báo thiếu, bổ sung đúng phần đó theo cùng phương pháp và phiên bản cài hiện có, rồi kiểm lại cả hai; không trộn SDK source ở <code>/usr/local</code> với APT RealSense. Trên **AMD64 Ubuntu chuẩn**, nếu SDK thiếu hoàn toàn, đối chiếu kernel và nguồn APT RealSense với tài liệu chính thức rồi cài SDK/dev như sau; kiểm candidate trước khi chấp nhận:

~~~bash
sudo mkdir -p /etc/apt/keyrings
curl -fsSL https://librealsense.realsenseai.com/Debian/librealsenseai.asc | gpg --dearmor | sudo tee /etc/apt/keyrings/librealsenseai.gpg >/dev/null
echo "deb [signed-by=/etc/apt/keyrings/librealsenseai.gpg] https://librealsense.realsenseai.com/Debian/apt-repo noble main" | sudo tee /etc/apt/sources.list.d/librealsense.list
sudo apt update
apt-cache policy librealsense2-dev librealsense2-utils librealsense2-dkms
sudo apt install -y librealsense2-dev librealsense2-utils
pkg-config --modversion realsense2 opencv4
rs-enumerate-devices
~~~

Kỳ vọng <code>pkg-config</code> in version và <code>rs-enumerate-devices</code> thấy đúng hai serial. Chỉ cài <code>librealsense2-dkms</code> khi kernel cụ thể nằm trong phạm vi hỗ trợ đã kiểm; nếu camera không có frame, phải xử lý SDK/udev/USB trước khi chạy HMI. Với **ARM64/Jetson**, kiểm board/JetPack, kernel và [hướng dẫn RealSense cho Jetson](https://github.com/realsenseai/librealsense/blob/master/doc/installation_jetson.md) trước; quy trình hai camera này chưa được xác minh trên Jetson. Đây là **điểm chặn video live** cho đến khi SDK và hai camera xuất ảnh đúng trên máy mới.

MediaMTX installer <code>tools/ros-camera/install_mediamtx.sh</code> ghim v1.21.2, SHA-256 và **chỉ tải linux_amd64**. **Kiểm binary đã có trước khi cài**, gồm kiến trúc ELF và version; output mẫu khi đúng trên AMD64 là <code>OK: MediaMTX v1.21.2 (amd64)</code>:

~~~bash
cd "$HOME/ROBOT_HMI"
media_bin=tools/ros-camera/.bin/mediamtx
cpu_arch="$(dpkg --print-architecture)"
if test -x "$media_bin"; then
  file "$media_bin"
  media_type="$(file -b "$media_bin")"
  case "$cpu_arch:$media_type" in
    amd64:*x86-64*|arm64:*aarch64*)
      if test "$("$media_bin" --version)" = 'v1.21.2'; then
        printf 'OK: MediaMTX v1.21.2 (%s)\n' "$cpu_arch"
      else
        echo 'THIEU/SAI: MediaMTX version'
      fi
      ;;
    *) echo 'THIEU/SAI: MediaMTX khác kiến trúc CPU' ;;
  esac
else
  echo 'CHUA_CAI: MediaMTX binary'
fi
~~~

Nếu dòng MediaMTX đã <code>OK</code>, bỏ qua installer; vẫn kiểm WHEP/ICE ở mục 6. Trên AMD64 khi binary còn thiếu:

~~~bash
cd "$HOME/ROBOT_HMI"
bash tools/ros-camera/install_mediamtx.sh
tools/ros-camera/.bin/mediamtx --version
~~~

Kỳ vọng <code>v1.21.2</code>. **Không chạy script này trên ARM64.** [Release v1.21.2](https://github.com/bluenviron/mediamtx/releases/tag/v1.21.2) và [quy trình build chính thức](https://github.com/bluenviron/mediamtx/blob/v1.21.2/scripts/binaries.mk) cho biết có target Linux ARM64 và checksum release, nhưng chúng tôi chưa thử binary đó trong luồng HMI trên máy ARM mới. ARM64 **chưa đạt điều kiện triển khai video live** cho đến khi người triển khai tải đúng asset <code>mediamtx_v1.21.2_linux_arm64.tar.gz</code>, đối chiếu <code>checksums.sha256</code> của cùng release, giải nén binary vào <code>tools/ros-camera/.bin/mediamtx</code>, xác nhận <code>--version</code> và chạy kiểm WHEP/ICE trên LAN. Không đổi tên bản AMD64 để chạy trên ARM64.

## 3. Cài lockfile, build ROS và chuẩn bị tài nguyên

Chạy sau khi clone đúng ref HMI và Node đúng version. Root repository không có <code>package.json</code> để <code>npm ci</code> ở root; dùng bốn lockfile con, theo thứ tự vì hai package dùng đường dẫn <code>file:</code>. **Kiểm bốn cây npm trước khi cài**; <code>npm ls</code> phải exit 0 và in bốn dòng <code>OK</code> sau đây khi đã đủ:

~~~bash
cd "$HOME/ROBOT_HMI"
. "$HOME/.nvm/nvm.sh"
nvm use
for dir in packages/contracts packages/control-domain backend frontend; do
  if test -d "$dir/node_modules" &&
     npm ls --prefix "$dir" --all --include=dev >/dev/null 2>&1; then
    printf 'OK: %s npm dependencies\n' "$dir"
  else
    printf 'CHUA_CAI/SAI: %s npm dependencies\n' "$dir"
  fi
done
~~~

~~~text
OK: packages/contracts npm dependencies
OK: packages/control-domain npm dependencies
OK: backend npm dependencies
OK: frontend npm dependencies
~~~

<code>npm ls</code> kiểm cây hiện tại theo manifest; nó không chứng minh toàn bộ file khớp chính xác lockfile. Với clone mới, lockfile đổi hoặc bất kỳ dòng <code>CHUA_CAI/SAI</code> nào, chạy <code>npm ci</code> đúng thứ tự dưới đây. Nếu cả bốn <code>OK</code>, đúng ref/lockfile đã nghiệm thu và chưa thay đổi, có thể bỏ qua cài lại.

~~~bash
cd "$HOME/ROBOT_HMI"
. "$HOME/.nvm/nvm.sh"
nvm use
npm ci --prefix packages/contracts
npm ci --prefix packages/control-domain
npm ci --prefix backend
npm ci --include=dev --prefix frontend
~~~

Kỳ vọng bốn lệnh exit 0. <code>npm ci</code> có thể biên dịch <code>argon2</code> native trên kiến trúc này; nếu fail, lưu log npm, kiểm <code>node -v</code>, <code>g++</code>, Python và kiến trúc, không sửa lockfile tùy tiện.

**Video demo bắt buộc ngay cả khi <code>CAMERA_MEDIA_MODE=ros</code>.** <code>frontend/tooling/demoAssetsPlugin.mjs</code> yêu cầu hai MP4 lúc Vite start/build. Clone GitHub không có <code>docs/public/demo/</code> vì <code>docs/*</code> bị ignore. Nếu có bộ <code>front.mp4</code>, <code>rear.mp4</code>, <code>manifest.json</code> hợp lệ từ máy cũ, bàn giao qua kênh được phép và kiểm hash. Nếu cả bộ chưa có, tạo video **tổng hợp, không chứa hình thật**:

~~~bash
cd "$HOME/ROBOT_HMI/frontend"
ffmpeg -hide_banner -encoders | grep -w libx264
npm run assets:demo
ls -lh ../docs/public/demo/front.mp4 ../docs/public/demo/rear.mp4 ../docs/public/demo/manifest.json
~~~

Script cố ý từ chối ghi đè nếu chỉ có một phần bộ file; khi đó khôi phục đầy đủ từ bản bàn giao hoặc xử lý thủ công sau khi sao lưu. Không coi video demo là kiểm tra camera vật lý.

**Kiểm trước khi build custom ROS message**; khi đã có overlay đúng từ chính workspace HMI, console in <code>OK: robot_hmi_msgs/CmdIn đã build</code>. Nếu báo <code>CHUA_BUILD</code> hoặc ref/source message đã đổi, chạy khối build bên dưới:

~~~bash
source /opt/ros/jazzy/setup.bash
if test -r "$HOME/ROBOT_HMI/ros2_ws/install/setup.bash"; then
  source "$HOME/ROBOT_HMI/ros2_ws/install/setup.bash"
  msg_prefix="$(ros2 pkg prefix robot_hmi_msgs 2>/dev/null)"
  if [[ "$msg_prefix" == "$HOME/ROBOT_HMI/ros2_ws/install"* ]] &&
     ros2 interface show robot_hmi_msgs/msg/CmdIn >/dev/null 2>&1; then
    echo 'OK: robot_hmi_msgs/CmdIn đã build'
  else
    echo 'CHUA_BUILD: robot_hmi_msgs/CmdIn'
  fi
else
  echo 'CHUA_BUILD: robot_hmi_msgs/CmdIn'
fi
~~~

Build custom ROS message từ workspace HMI:

~~~bash
cd "$HOME/ROBOT_HMI/ros2_ws"
source /opt/ros/jazzy/setup.bash
colcon build --packages-select robot_hmi_msgs --symlink-install
source install/setup.bash
ros2 interface show robot_hmi_msgs/msg/CmdIn
~~~

Kỳ vọng thấy các field <code>target</code>, <code>mode</code>, <code>joystick</code>, <code>original_poss</code>. **Terminal rosbridge phải source Jazzy rồi overlay này** để advertise <code>/cmd_in</code> đúng kiểu. Terminal backend không cần overlay message cho Node, nhưng cần <code>ROS_DOMAIN_ID</code> để worker map kế thừa; worker tự source <code>/opt/ros/jazzy/setup.bash</code> theo <code>ROS_MAP_SETUP</code>.

**Nếu camera node chạy trên máy này:** clone source camera như mục 1, dùng <code>rs-enumerate-devices</code> để thay serial trước/sau trong <code>$HOME/ros2_amr_UI/src/camera/config/camera_params.yaml</code>. **Kiểm trước khi build:** sau khi source Jazzy, <code>ros2 pkg prefix camera</code> phải trỏ vào overlay của repository camera này; console in <code>OK: camera ROS package đã build</code>. Nếu không, hoặc source/ref camera đã đổi, chạy khối build riêng package <code>camera</code>. Kiểm hai camera thật trước khi chuyển sang live mode.

~~~bash
source /opt/ros/jazzy/setup.bash
if test -r "$HOME/ros2_amr_UI/install/setup.bash"; then
  source "$HOME/ros2_amr_UI/install/setup.bash"
  camera_prefix="$(ros2 pkg prefix camera 2>/dev/null)"
  if [[ "$camera_prefix" == "$HOME/ros2_amr_UI/install"* ]]; then
    echo 'OK: camera ROS package đã build'
  else
    echo 'CHUA_BUILD: camera ROS package'
  fi
else
  echo 'CHUA_BUILD: camera ROS package'
fi
~~~

~~~bash
cd "$HOME/ros2_amr_UI"
source /opt/ros/jazzy/setup.bash
colcon build --packages-select camera --symlink-install
source install/setup.bash
ros2 pkg prefix camera
~~~

Kỳ vọng prefix trong <code>$HOME/ros2_amr_UI/install</code>. Source camera publish <code>/image_front</code>/<code>/image_rear</code> kiểu <code>sensor_msgs/msg/Image</code>, BGR8 640×360, <code>step=1920</code>, frame ID <code>camera_front_link</code>/<code>camera_rear_link</code>; gateway từ chối ảnh lệch hợp đồng. Code có fallback chọn camera khác khi serial không khớp, vì vậy phải xem ảnh thực tế để xác nhận trước/sau.

**Nếu cần gesture live và CPU AMD64:** chỉ cài package human sau khi ROS/camera đã sẵn sàng. Script của repo tạo venv **trong root human_detect**, không ở <code>~/gesture_venv</code> như một README cũ. Pin CPU torch và package Python trong <code>requirements.txt</code>; nó đã thử trên laptop Python 3.12, chưa chứng minh trên robot. Với ARM64/Jetson, kiểm wheel torch/mediapipe/lapx tương thích trước, chưa coi bước này đã kiểm chứng.

**Kiểm trước ba gói APT mà script human có thể tự cài**, rồi kiểm venv/thư viện trước khi gọi <code>setup_venv.sh</code>. Script dưới kiểm phiên bản các gói được pin trong <code>requirements.txt</code>, Python 3.12, import ROS và <code>pip check</code>.

~~~bash
for pkg in python3-venv python3-numpy ros-jazzy-vision-msgs; do
  if dpkg -s "$pkg" 2>/dev/null | grep -qx 'Status: install ok installed'; then
    printf 'OK: %s đã cài\n' "$pkg"
  else
    printf 'CHUA_CAI: %s\n' "$pkg"
  fi
done
~~~

Ví dụ console nếu đủ: <code>OK: python3-venv đã cài</code>, <code>OK: python3-numpy đã cài</code>, <code>OK: ros-jazzy-vision-msgs đã cài</code>. Nếu thiếu, <code>setup_venv.sh</code> sẽ cài chúng bằng APT sau khi người vận hành xem lại candidate.

~~~bash
source /opt/ros/jazzy/setup.bash
gesture_python="$HOME/human_detect/gesture_venv/bin/python"
if test -x "$gesture_python"; then
  if "$gesture_python" - <<'PY'
import importlib
import importlib.metadata
import sys

pins = {
    "torch": "2.14.1+cpu",
    "torchvision": "0.29.1+cpu",
    "ultralytics": "8.4.178",
    "mediapipe": "1.1.1",
    "opencv-python": "4.11.0.86",
    "opencv-contrib-python": "4.11.0.86",
}
try:
    assert sys.version_info[:2] == (3, 12), "cần Python 3.12"
    for package, expected in pins.items():
        actual = importlib.metadata.version(package)
        assert actual == expected, f"{package}: {actual} != {expected}"
        print(f"OK: Python {package} {actual}")
    numpy_version = importlib.metadata.version("numpy")
    assert numpy_version.split(".")[0] == "1", f"numpy {numpy_version} cần <2"
    print(f"OK: Python numpy {numpy_version}")
    lapx_version = importlib.metadata.version("lapx")
    assert tuple(map(int, lapx_version.split(".")[:2])) >= (0, 9)
    print(f"OK: Python lapx {lapx_version}")
    setuptools_version = importlib.metadata.version("setuptools")
    setuptools_tuple = tuple(map(int, setuptools_version.split(".")[:3]))
    assert (77, 0, 3) <= setuptools_tuple < (80,), "setuptools ngoài khoảng yêu cầu"
    print(f"OK: Python setuptools {setuptools_version}")
    yaml_version = importlib.metadata.version("PyYAML")
    assert tuple(map(int, yaml_version.split(".")[:2])) >= (6, 0)
    print(f"OK: Python PyYAML {yaml_version}")
    for module in ("torch", "torchvision", "ultralytics", "mediapipe",
                   "cv2", "yaml", "rclpy", "vision_msgs.msg"):
        importlib.import_module(module)
    print("OK: Python ROS imports")
except (AssertionError, ImportError, OSError, RuntimeError, ValueError,
        importlib.metadata.PackageNotFoundError) as exc:
    print(f"CHUA_CAI/SAI: gesture Python dependencies: {exc}")
    raise SystemExit(1)
PY
  then
    if "$gesture_python" -m pip check; then
      echo 'OK: gesture_venv và thư viện Python'
    else
      echo 'CHUA_CAI/SAI: pip check báo xung đột'
      false
    fi
  else
    echo 'CHUA_CAI/SAI: kiểm pin hoặc import thất bại'
    false
  fi
else
  echo 'CHUA_CAI: gesture_venv'
  false
fi
~~~

Ví dụ đầu ra khi các thư viện đã đúng (các dòng khác trong danh sách pin cũng phải <code>OK</code>):

~~~text
OK: Python torch 2.14.1+cpu
OK: Python mediapipe 1.1.1
OK: Python ROS imports
No broken requirements found.
OK: gesture_venv và thư viện Python
~~~

Đây là **mẫu kỳ vọng**, chưa phải kết quả trên máy robot. Chỉ khi có thêm dòng cuối <code>OK: gesture_venv và thư viện Python</code> mới bỏ qua <code>setup_venv.sh</code>. Nếu thiếu/sai thì chạy script dưới đây và kiểm lại. <code>--system-site-packages</code> có thể khiến <code>pip check</code> thấy xung đột từ gói hệ thống, cần đọc tên gói trong log trước khi kết luận venv lỗi.

~~~bash
cd "$HOME/human_detect"
bash ros2_amr_UI-main/src/human_detection/setup_venv.sh
~~~

**Kiểm trước khi build package human ROS**; nếu overlay của repository human đã có thì console in <code>OK: human_detection ROS package đã build</code>. Chỉ build khi nhận <code>CHUA_BUILD</code> hoặc source/ref package đã đổi:

~~~bash
source /opt/ros/jazzy/setup.bash
if test -r "$HOME/human_detect/gesture_venv/bin/activate" &&
   test -r "$HOME/human_detect/ros2_amr_UI-main/install/setup.bash"; then
  source "$HOME/human_detect/gesture_venv/bin/activate"
  source "$HOME/human_detect/ros2_amr_UI-main/install/setup.bash"
  human_prefix="$(ros2 pkg prefix human_detection 2>/dev/null)"
  if [[ "$human_prefix" == "$HOME/human_detect/ros2_amr_UI-main/install"* ]]; then
    echo 'OK: human_detection ROS package đã build'
  else
    echo 'CHUA_BUILD: human_detection ROS package'
  fi
  deactivate
else
  echo 'CHUA_BUILD: human_detection ROS package'
fi
~~~

~~~bash
cd "$HOME/human_detect"
cd ros2_amr_UI-main
source /opt/ros/jazzy/setup.bash
source ../gesture_venv/bin/activate
colcon build --packages-select human_detection --symlink-install
source install/setup.bash
ros2 pkg prefix human_detection
grep -n 'enable_cmd_vel: false' "$(ros2 pkg prefix human_detection)/share/human_detection/config/gesture_params.yaml"
python3 -c 'import rclpy, torch, ultralytics, mediapipe, cv2; print("gesture imports OK")'
deactivate
~~~

Giữ <code>enable_cmd_vel: false</code> trong <code>ros2_amr_UI-main/src/human_detection/config/gesture_params.yaml</code> và kiểm bản config đã install trước khi launch. Chỉ chạy <code>gesture.launch.py</code>; <code>people_tracking.launch.py</code> đã gồm gesture node và không được chạy đồng thời với nó. Dataset, video và weights trung gian ngoài Git chỉ cần khi train/đánh giá, không phải cài runtime HMI; một số checkpoint và ba model runtime đã có trong Git.

**Thứ tự source mỗi terminal:** ROS APT trước → overlay ROS cần dùng sau; riêng gesture: ROS APT → activate venv <code>--system-site-packages</code> → overlay human. Không để venv gesture hoạt động trong terminal chạy backend, vì worker <code>/map</code> gọi <code>python3</code> theo PATH của backend và có thể dùng nhầm thư viện venv.

## 4. Cấu hình PostgreSQL, HMI, LAN HTTPS và dữ liệu

Tạo database mới nếu chưa có dữ liệu phải giữ. Nếu chuyển từ máy cũ, cần bàn giao **cặp** PostgreSQL dump và <code>DATA_DIR</code> (asset bản đồ SQL), cùng phiên bản schema; không chỉ chuyển database. Bàn giao riêng cây bản đồ robot chứa YAML/PGM và <code>rtabmap.db</code> tới đường dẫn mà backend đặt trong <code>MAP_CATALOG_ROOT</code>. Danh sách Navigation remote đọc cây này; quyền chỉ đọc đủ để liệt kê/chọn, còn nút **× → Đồng ý** cần quyền xóa trên filesystem hoặc mount. Nếu chỉ đồng bộ một bản sao sang backend, việc xóa từ web chỉ tác động bản sao, phải thiết lập chiều đồng bộ xóa để cập nhật robot. Không đưa password, <code>SESSION_SECRET</code>, private key hay dump vào Git/tài liệu.

~~~bash
sudo systemctl status postgresql --no-pager
sudo -u postgres createuser --login --pwprompt robot_hmi
sudo -u postgres createdb --owner=robot_hmi robot_hmi
psql -h 127.0.0.1 -U robot_hmi -d robot_hmi -W -c 'SELECT 1'
~~~

Hai lệnh tạo user/DB dành cho DB mới; nếu báo đã tồn tại, kiểm quyền và backup trước khi thay đổi. <code>psql</code> hỏi mật khẩu tương tác; kết quả kỳ vọng là một hàng giá trị <code>1</code>. PostgreSQL phải nghe trên loopback; không cần mở 5432 ra LAN.

Tạo <code>DATA_DIR</code> là đường dẫn tuyệt đối nằm trên ổ ghi được của user HMI, không là symlink. <code>staging</code> và <code>assets</code> do backend tạo dưới cùng cây để hard link được. Có thể dùng:

~~~bash
mkdir -p "$HOME/.local/share/robot-hmi/data"
chmod 700 "$HOME/.local/share/robot-hmi/data"
realpath "$HOME/.local/share/robot-hmi/data"
~~~

Copy mẫu cấu hình, sửa **trực tiếp trên máy mới**. Đừng ghi giá trị bí mật vào lịch sử shell hoặc tài liệu. Mật khẩu trong URL PostgreSQL phải URL-encode các ký tự đặc biệt. Tạo <code>SESSION_SECRET</code> ngẫu nhiên 64–128 ký tự hex ở máy mới (ví dụ dùng <code>openssl rand -hex 32</code> rồi nhập vào editor cục bộ); không dùng chuỗi ví dụ từ tài liệu cũ. Các khóa cần điền:

~~~text
NODE_ENV=development
HOST=127.0.0.1
PORT=3001
APP_ORIGIN=https://<IP_LAN_DA_XAC_NHAN>:5173
DATABASE_URL=postgresql://<USER>:<MAT_KHAU_DA_URL_ENCODE>@127.0.0.1:5432/<DB>
SESSION_SECRET=<TAO_CUC_BO_KHONG_CHIA_SE>
ROBOT_ADAPTER=mock
CAMERA_MEDIA_MODE=demo  # đổi thành ros chỉ khi video live sẵn sàng
CAMERA_WHEP_BASE_URL=https://<IP_LAN_DA_XAC_NHAN>:5173
DATA_DIR=<DUONG_DAN_TUYET_DOI_TU_REALPATH>
TRUST_LOOPBACK_PROXY=true
ROSBRIDGE_URL=ws://127.0.0.1:9090
ROS_MAP_ENABLED=true
ROS_MAP_SETUP=/opt/ros/jazzy/setup.bash
MAP_CATALOG_ROOT=/home/vistar/ket_qua_g3/ban_do
~~~

Các dòng trên là **mẫu khóa**, không copy nguyên placeholder vào <code>.env</code>. <code>APP_ORIGIN</code> phải đúng origin, không thêm <code>/login</code> hay dấu <code>/</code> cuối. <code>run_hmi_lan.sh</code> override <code>HOST</code>, <code>PORT</code>, <code>APP_ORIGIN</code>, <code>CAMERA_WHEP_BASE_URL</code>, <code>TRUST_LOOPBACK_PROXY</code> từ <code>HMI_LAN_IP</code>; vẫn ghi <code>.env</code> nhất quán để lệnh migration/kiểm config không mơ hồ. <code>ROSBRIDGE_URL</code> để trống thì không subscribe ROS hay publish <code>/cmd_in</code>/<code>/selected_map</code>; <code>ROS_MAP_ENABLED=false</code> thì không đọc <code>/map</code> live. <code>MAP_CATALOG_ROOT</code> là cây bản đồ backend đọc được; nếu chạy backend trên máy khác, mount/sync cây bản đồ của robot tới đây. Từ 13/11/2026, <code>/selected_map</code> gửi đúng tên hiển thị trên UI, ví dụ <code>{"data":"Phòng_B2"}</code>; <code>ROBOT_MAP_ROOT</code> không còn dùng. Node robot tự tìm thư mục bản đồ theo tên. <code>ROS_DOMAIN_ID</code> đặt ở shell của các tiến trình, không có trong <code>.env.example</code> hiện tại.

~~~bash
cd "$HOME/ROBOT_HMI"
test -e backend/.env || cp backend/.env.example backend/.env
chmod 600 backend/.env
nano backend/.env
~~~

Chạy migration riêng, vì server cần schema đã migrate nhưng không tự chạy migration/tạo bảng. Kiểm đúng DB target trước khi chạy; đây là lệnh ghi schema. Tài khoản admin tạo bằng lệnh riêng, nhập password kín ở terminal, không lưu trong file hướng dẫn:

~~~bash
cd "$HOME/ROBOT_HMI"
. "$HOME/.nvm/nvm.sh"
nvm use
MIGRATE_DATABASE=true node --env-file=backend/.env backend/scripts/migrate.mjs
read -r -p 'Admin username: ' PROVISION_ADMIN_USERNAME
read -r -s -p 'Admin password: ' PROVISION_ADMIN_PASSWORD; printf '\n'
export PROVISION_ADMIN_USERNAME PROVISION_ADMIN_PASSWORD
PROVISION_ADMIN=true node --env-file=backend/.env backend/scripts/provision-admin.mjs
unset PROVISION_ADMIN_USERNAME PROVISION_ADMIN_PASSWORD
~~~

Kỳ vọng <code>MIGRATION_CHECKED_OR_APPLIED</code> và <code>ADMIN_CREATED</code> hoặc <code>ADMIN_ALREADY_EXISTS_UNCHANGED</code>. Trường hợp thứ hai **không** đổi mật khẩu tài khoản cũ. Nếu restore DB từ máy cũ, backup/restore theo quy trình DBA, sau đó chạy migration trên đúng database và restore/đối chiếu <code>DATA_DIR</code> tương ứng; không xóa bảng hoặc sửa checksum migration để vượt lỗi.

Tạo chứng chỉ HTTPS có SAN IP đúng LAN trên máy mới. Script tạo cert 30 ngày và từ chối ghi đè; bàn giao cert public cho máy xem trong LAN qua kênh tin cậy, không chia sẻ <code>.key</code>. Browser phải chấp nhận/trust cert này trong profile sẽ dùng HMI.

~~~bash
cd "$HOME/ROBOT_HMI"
read -r -p 'IPv4 LAN riêng đã gán trên máy: ' HMI_LAN_IP
export HMI_LAN_IP
bash tools/ros-camera/create_lan_dev_cert.sh "$HMI_LAN_IP"
openssl x509 -in "tools/ros-camera/.local/lan-$HMI_LAN_IP.crt" -noout -dates -ext subjectAltName
~~~

Kỳ vọng SAN chứa chính <code>IP Address:&lt;HMI_LAN_IP&gt;</code>. LAN browser chỉ cần <code>5173/tcp</code> và <code>8189/udp</code> đến máy HMI; <code>3001</code>, <code>9090</code>, RTP <code>5004/5006</code>, DB <code>5432</code> giữ loopback. MediaMTX <code>8889/tcp</code> bind LAN IP để Vite proxy nội bộ gọi; browser dùng đường WHEP cùng origin <code>5173</code>. Nếu firewall đang bật, cho phép 5173/tcp và 8189/udp **chỉ từ dải LAN đã xác nhận**, rồi kiểm lại từ máy xem. Chưa có IP/subnet nên không ghi rule UFW cụ thể.

## 5. Khởi động đồng thời, đúng một instance mỗi vai trò

Điền <code>ROS_DOMAIN_ID</code> đúng robot cho **mọi terminal ROS** và terminal web/backend; cùng RMW/DDS nếu hệ robot có cấu hình riêng. Nếu chưa xác nhận domain/mạng, chỉ kiểm web demo và test đơn vị; không kết luận tích hợp ROS đã đạt. Các lệnh dưới đây là tiến trình foreground trong terminal riêng, log hiển thị tại terminal đó. PostgreSQL được systemd quản lý; xem <code>journalctl -u postgresql</code> khi cần. Hiện **không đề xuất tự khởi động HMI sau reboot**: script LAN chạy Vite dev server, chưa có bộ service giám sát đủ camera/bridge/gateway và ref/hardware còn chưa xác nhận. Sau reboot, mở lại các terminal theo thứ tự này.

Trước khi mở thêm camera/bridge/media, kiểm tiến trình và cổng để tránh trùng node hoặc <code>EADDRINUSE</code>:

~~~bash
pgrep -af 'intel_camera_node|gesture_node|rosbridge_websocket|ros_camera_gateway|mediamtx|backend/src/server|vite' || true
ss -lntup | grep -E ':(3001|5173|8889|9090|8189|5004|5006)\b' || true
~~~

**Terminal C — camera node, chỉ khi chưa có publisher hợp lệ ở đâu khác.** Phải đã build, cắm đúng hai camera và cập nhật serial. Không chạy camera package nằm trong human_detect song song.

~~~bash
read -r -p 'ROS_DOMAIN_ID đã xác nhận: ' ROS_DOMAIN_ID
export ROS_DOMAIN_ID
source /opt/ros/jazzy/setup.bash
source "$HOME/ros2_amr_UI/install/setup.bash"
ros2 launch camera camera.launch.py
~~~

**Terminal G — gesture, chỉ khi cần cử chỉ live và venv/package đã kiểm.** Mở sau khi camera trước publish ảnh. Giữ <code>enable_cmd_vel=false</code>.

~~~bash
read -r -p 'ROS_DOMAIN_ID đã xác nhận: ' ROS_DOMAIN_ID
export ROS_DOMAIN_ID
source /opt/ros/jazzy/setup.bash
source "$HOME/human_detect/gesture_venv/bin/activate"
source "$HOME/human_detect/ros2_amr_UI-main/install/setup.bash"
ros2 launch human_detection gesture.launch.py
~~~

**Terminal R — một rosbridge trên loopback.** Overlay HMI phải được source sau Jazzy. <code>address:=127.0.0.1</code> là launch argument có trong ROS Jazzy đang khảo sát.

~~~bash
read -r -p 'ROS_DOMAIN_ID đã xác nhận: ' ROS_DOMAIN_ID
export ROS_DOMAIN_ID
cd "$HOME/ROBOT_HMI"
bash tools/run_rosbridge.sh
~~~

Script source Jazzy và overlay `robot_hmi_msgs`, rồi chạy một rosbridge dùng
chung cho mọi topic backend cần. Backend ở Terminal A nối tới cùng tiến trình
qua `ROSBRIDGE_URL=ws://127.0.0.1:9090`; `/cmd_in` và `/map_name`
(`std_msgs/msg/String`) không cần terminal hoặc rosbridge riêng. Worker `/map`
vẫn dùng `rclpy` trực tiếp và được backend mở từ Terminal A. Node SLAM robot
hiện chưa subscribe `/map_name`, nên topic này chưa đổi tên thư mục lưu map
trên robot. Nếu bridge đặt ở
máy khác, chạy script với `ROSBRIDGE_BIND_ADDRESS=<IPv4_LAN_CUA_MAY_BRIDGE>`
và, nếu cần, `ROSBRIDGE_PORT=<PORT>`, rồi đặt `ROSBRIDGE_URL` trên máy HMI
thành `ws://<IPv4_LAN_CUA_MAY_BRIDGE>:<PORT>`. ROS domain/DDS của bridge phải
khớp nguồn topic robot; chỉ cho phép máy HMI truy cập cổng bridge.

Listener SLAM là tiến trình riêng, không phải một rosbridge thứ hai. Sau khi
bật driver LiDAR/IMU, trên robot dùng cùng `ROS_DOMAIN_ID` và chạy:

~~~bash
cd "$HOME/goi_nhom_dien_tu"
python3 run_on_command.py --source "$HOME/ROBOT_HMI/ros2_ws/install/setup.bash" --khong-hien
~~~

Lệnh trên giả định hai repo đã nằm ở các đường dẫn đó; chỉnh `--source` theo
workspace HMI thực tế nếu khác. Listener hiện chỉ subscribe `/cmd_in`.

**Terminal A — backend + Vite HTTPS, một script cho hai tiến trình.** Dùng IP đã gán và Node đã ghim. Script đợi <code>/api/health/live</code> backend trước khi mở Vite LAN. <code>ROS_DOMAIN_ID</code> được worker map kế thừa; không activate venv gesture tại terminal này.

~~~bash
read -r -p 'ROS_DOMAIN_ID đã xác nhận: ' ROS_DOMAIN_ID
export ROS_DOMAIN_ID
read -r -p 'IPv4 LAN riêng đã gán trên máy: ' HMI_LAN_IP
export HMI_LAN_IP
cd "$HOME/ROBOT_HMI"
. "$HOME/.nvm/nvm.sh"
nvm use
bash tools/run_hmi_lan.sh
~~~

Kỳ vọng in <code>HMI LAN: https://&lt;IP&gt;:5173/login</code>. Script dùng Vite dev server để phục vụ web trong LAN; <code>frontend/dist</code> từ bước build chỉ là phép kiểm, chưa được script phục vụ.

**Terminal M — MediaMTX, chỉ khi camera mode ROS và đúng binary CPU đã được kiểm.** Mở sau backend vì MediaMTX gọi auth callback của backend.

~~~bash
read -r -p 'IPv4 LAN riêng đã gán trên máy: ' HMI_LAN_IP
export HMI_LAN_IP
cd "$HOME/ROBOT_HMI"
bash tools/ros-camera/run_mediamtx.sh
~~~

**Terminal V — gateway video ROS → RTP, chỉ khi có nguồn ảnh và MediaMTX.** Gateway là subscriber, không mở thiết bị camera. Gateway chỉ cần source Jazzy để import <code>rclpy</code> và <code>sensor_msgs</code>; nó không dùng package camera trong Python.

~~~bash
read -r -p 'ROS_DOMAIN_ID đã xác nhận: ' ROS_DOMAIN_ID
export ROS_DOMAIN_ID
source /opt/ros/jazzy/setup.bash
cd "$HOME/ROBOT_HMI"
python3 -u tools/ros-camera/ros_camera_gateway.py
~~~

Gateway log số frame theo từng camera khoảng mỗi 10 giây. Video live cần Terminal C hoặc publisher ngoài máy, A, M, V đồng thời; web + ROS status cần R và A; map live cần nguồn <code>/map</code> trên ROS graph. Ở mode demo, chỉ cần R và A cùng PostgreSQL, cộng các nguồn ROS muốn hiển thị. Không chạy đồng thời hai camera node cho cùng serial, hai rosbridge trên 9090, hai MediaMTX trên 8889/8189 hay hai gateway gửi cùng RTP ports.

## 6. Checklist kiểm chứng sau cài

Đánh dấu từng mục bằng kết quả **trên máy mới**; việc source và test trên máy làm việc cũ không thay cho nghiệm thu. Không dùng nút manual, goal, mission hoặc <code>ros2 topic pub</code> để kiểm. Nếu kiểm publish <code>/cmd_in</code> trực tiếp, chuẩn bị ROS domain/mạng thử nghiệm cách ly; phép quan sát thụ động STOP lúc backend kết nối chỉ xác nhận đường publish, không xác nhận điều khiển robot thật. Trước các lệnh <code>ros2</code> trong checklist, mở terminal kiểm riêng và chạy:

~~~bash
cd "$HOME/ROBOT_HMI"
. "$HOME/.nvm/nvm.sh"
nvm use
source /opt/ros/jazzy/setup.bash
source "$HOME/ROBOT_HMI/ros2_ws/install/setup.bash"
read -r -p 'ROS_DOMAIN_ID đã xác nhận: ' ROS_DOMAIN_ID
export ROS_DOMAIN_ID
read -r -p 'IPv4 LAN riêng đã gán trên máy: ' HMI_LAN_IP
export HMI_LAN_IP
~~~

| Kiểm tra / lệnh quan sát | Kết quả mong đợi |
|---|---|
| Chạy lại các khối <code>Kiểm trước khi cài</code> ở mục 1–3 cho những thành phần đã chọn | Các gói/thư viện cần dùng đều in <code>OK</code>; không còn <code>CHUA_CAI</code>, <code>THIEU</code> hoặc <code>CHUA_BUILD</code> trong thành phần đó |
| <code>cat /etc/os-release; dpkg --print-architecture; uname -r; free -h</code> | Noble 24.04, CPU đã xác nhận, kernel được ghi nhận, ~64 GB RAM |
| <code>git -C "$HOME/ROBOT_HMI" rev-parse HEAD</code>, <code>git -C "$HOME/ROBOT_HMI" status --short</code>, submodule/LFS | SHA khớp ref đã duyệt; không thiếu checkout cần thiết |
| <code>node -v; npm -v; python3 --version</code>, <code>source /opt/ros/jazzy/setup.bash; echo "$ROS_DISTRO"</code> | Node v22.23.3, Python 3.12, ROS Jazzy |
| <code>ros2 interface show robot_hmi_msgs/msg/CmdIn</code> sau source overlay | Interface có đủ field; rosbridge nhận type |
| <code>pg_isready -h 127.0.0.1</code> và <code>psql -h 127.0.0.1 -U robot_hmi -d robot_hmi -W -c 'SELECT 1'</code> | Server nhận kết nối **và** role/DB/password đúng |
| <code>curl -fsS http://127.0.0.1:3001/api/health/live</code> | HTTP 200 JSON <code>{"status":"ok","live":true}</code> |
| <code>curl --cacert "tools/ros-camera/.local/lan-$HMI_LAN_IP.crt" "https://$HMI_LAN_IP:5173/api/health/live"</code> | HTTPS proxy cũng 200, cert khớp IP |
| Backend unit, frontend unit/lint/build và Python worker test bên dưới | Các suite exit 0; build ra <code>frontend/dist</code> |
| <code>ros2 topic info -v /odom</code>, <code>/cmd_vel</code>, <code>/tf</code>, <code>/tf_static</code> | Kiểu message/QoS đúng; rosbridge subscriber hiện diện; <code>/odom</code> có message mới |
| <code>ros2 topic info -v /map</code> | Có publisher <code>nav_msgs/msg/OccupancyGrid</code>, worker map là subscriber; UI Navigation/Mapping hiển thị map live khi nguồn có dữ liệu |
| <code>ros2 topic info -v /cmd_in</code> | Có publisher rosbridge với kiểu <code>robot_hmi_msgs/msg/CmdIn</code>. Để kiểm payload, mở <code>ros2 topic echo /cmd_in robot_hmi_msgs/msg/CmdIn --once</code> **trước lần backend nối bridge đầu tiên trong domain thử nghiệm cách ly**; chỉ chấp nhận STOP, target rỗng, joystick 0 |
| <code>ros2 topic info -v /image_front</code>, <code>/image_rear</code> và hai lệnh echo ảnh bên dưới (nếu camera) | Mỗi topic đúng một publisher ảnh từ nguồn đã chọn; nhận frame mới có <code>bgr8</code>, 640×360, <code>step=1920</code>, frame ID đúng. Xem video để xác nhận trước/sau không đảo |
| <code>gst-inspect-1.0 vp8enc</code>, <code>tools/ros-camera/.bin/mediamtx --version</code> (nếu live) | Plugin có, MediaMTX v1.21.2 đúng CPU |
| Browser **máy khác cùng LAN** vào <code>https://&lt;IP_LAN&gt;:5173/login</code> | Trust đúng cert, đăng nhập tài khoản HMI, Navigation/Mapping mở được, bản đồ và hai video chuyển động; WebRTC dùng UDP 8189 |
| <code>ros2 topic info -v /gesture</code> (nếu gesture) | <code>std_msgs/msg/Int32</code> từ một gesture node; ô cử chỉ không báo mất tín hiệu khi node/camera hoạt động |

Kiểm ảnh **có frame mới**, vì <code>ros2 topic info</code> chỉ chứng minh publisher còn đăng ký. Trong terminal đã source Jazzy và đúng ROS domain, dùng QoS sensor data như camera node; <code>--no-arr</code> tránh in cả buffer ảnh:

~~~bash
ros2 topic echo /image_front sensor_msgs/msg/Image --once --timeout 5 --no-arr --qos-profile sensor_data
ros2 topic echo /image_rear sensor_msgs/msg/Image --once --timeout 5 --no-arr --qos-profile sensor_data
~~~

Nếu timeout, kiểm camera/USB/DDS trước khi kết luận gateway lỗi. Frame mới không chứng minh trước/sau đúng thiết bị; xem cả hai ảnh/video thực tế.

Các test phần mềm không cần robot:

~~~bash
cd "$HOME/ROBOT_HMI"
. "$HOME/.nvm/nvm.sh"
nvm use
npm run test:unit --prefix backend
cd frontend
node --test test/*.mjs
npm run lint -- --max-warnings=0
VITE_ROBOT_CLIENT=remote npm run build
cd ..
PYTHONDONTWRITEBYTECODE=1 python3 backend/test/test_occupancy_map_worker.py
~~~

Test live <code>backend/test/rosStatus.live.test.mjs</code> tạo topic thử trong namespace riêng, nhưng có publish ROS; chỉ chạy trong ROS domain thử nghiệm cách ly nếu cần. <code>/api/health/ready</code> **hiện luôn 503** do <code>backend/src/server.js</code> hardcode <code>isReady: () => false</code>; không dùng endpoint đó làm tiêu chí nghiệm thu thành công. <code>/api/health/live</code> chỉ chứng minh tiến trình HTTP sống, không chứng minh camera/ROS/DB workflow đạt; đối chiếu đủ các mục khác.

## 7. Lỗi thường gặp và cách khoanh vùng

| Dấu hiệu | Lệnh kiểm (chỉ đọc) | Cách xử lý |
|---|---|---|
| Clone ra nhánh <code>main</code> nhưng giao diện/ROS khác source khảo sát | <code>git branch --show-current; git rev-parse HEAD; git remote -v</code> | Dừng; dùng ref đã được chủ dự án xác nhận, không trộn hướng dẫn của hai nhánh |
| <code>npm ci</code> tại root báo thiếu package.json hoặc lỗi native <code>argon2</code> | <code>node -v; npm -v; ls backend/package-lock.json; g++ --version</code> | Chạy bốn <code>npm ci --prefix</code> đúng thứ tự; nvm Node 22.23.3, build tools đúng CPU |
| Vite báo thiếu <code>docs/public/demo/front.mp4</code> dù dùng camera ROS | <code>ls -l docs/public/demo/; ffmpeg -encoders | grep -w libx264</code> | Bàn giao đủ bộ demo hoặc tạo bằng <code>npm run assets:demo</code>; plugin hiện yêu cầu cả dev/build |
| Backend không mở, <code>MIGRATION_FAILED</code>, đăng nhập không được | <code>pg_isready</code>; <code>psql -h 127.0.0.1 -U robot_hmi -d robot_hmi -W -c 'SELECT 1'</code>; xem log backend | Kiểm URL/role/DB, chạy migration đúng target và provision admin; không in password vào log/chụp màn hình |
| HTTP 200 live nhưng <code>/ready</code> 503 | <code>curl -i http://127.0.0.1:3001/api/health/ready</code> | Đây là hành vi source hiện tại; dùng checklist ROS/DB/UI thay cho readiness |
| Login trả <code>ORIGIN_FORBIDDEN</code>, cookie không giữ | Xem origin trình duyệt, <code>APP_ORIGIN</code>, cert SAN, <code>HMI_LAN_IP</code> | Vào đúng <code>https://&lt;IP&gt;:5173</code>, <code>APP_ORIGIN</code> exact, <code>TRUST_LOOPBACK_PROXY=true</code> qua script |
| Không thấy <code>/odom</code>/<code>/map</code>, rosConnected false | <code>echo "$ROS_DOMAIN_ID"; ros2 topic list -t; ros2 topic info -v /odom; ss -lntp | grep 9090</code> | Khớp domain/RMW/DDS/mạng robot; mở rosbridge trên loopback; <code>/map</code> cần publisher riêng và <code>ROS_MAP_ENABLED=true</code> |
| rosbridge không advertise <code>/cmd_in</code> | <code>ros2 interface show robot_hmi_msgs/msg/CmdIn; ros2 topic info -v /cmd_in</code> | Build <code>robot_hmi_msgs</code>, source Jazzy rồi <code>ROBOT_HMI/ros2_ws/install/setup.bash</code> trước khi launch bridge |
| Camera có topic nhưng video đen/gateway reject | <code>ros2 topic info -v /image_front</code>; xem log gateway và <code>rs-enumerate-devices</code> | Đúng một camera node; sửa serial, USB/SDK, kiểm ảnh <code>bgr8</code>/640×360/<code>step=1920</code>/frame ID; clone GitHub camera thiếu bản sửa no-frame local |
| WHEP 401 hoặc video không phát từ máy LAN | Log MediaMTX/backend; <code>ss -lntup | grep -E ':(5173|8889|8189)\b'</code>; kiểm SAN cert, UDP 8189 | Đăng nhập web trước để nhận grant; đúng một MediaMTX, backend auth callback 3001, proxy/cert cùng IP; mở UDP 8189 từ LAN |
| <code>Exec format error</code> MediaMTX trên ARM64 | <code>uname -m; file tools/ros-camera/.bin/mediamtx</code> | Đã dùng nhầm binary AMD64; dừng video live, kiểm release ARM64 + SHA256 chính thức + chạy thử trên máy mới |
| Ô gesture báo “Mất tín hiệu” | <code>ros2 topic info -v /gesture; ros2 topic hz /gesture</code> | Chỉ cài/run human_detection nếu cần; kiểm <code>/image_front</code>, venv, model; giữ <code>enable_cmd_vel=false</code> |
| <code>EADDRINUSE</code> hoặc camera bị chiếm | <code>pgrep -af 'intel_camera_node|mediamtx|rosbridge_websocket|ros_camera_gateway'; ss -lntup</code> | Dừng instance trùng sau khi xác định PID/chủ sở hữu; không mở thêm node chỉ vì ROS CLI đang ở sai domain |

## 8. Việc còn chặn và vấn đề code/script nên sửa

1. **Ref triển khai ROBOT_HMI chưa được xác nhận.** <code>codex/combine-total</code> và <code>main</code> khác SHA; chốt nhánh hoặc SHA với chủ dự án trước khi điền lệnh clone/checkout. Các kết luận source trong tài liệu này áp cho <code>8994721…</code>.
2. **Camera repo có sửa đổi local chưa commit.** Ba file nêu ở mục 1 thêm timeout/retry từng camera; GitHub clone không bảo đảm tính năng này. Review và commit/push hoặc bàn giao patch có kiểm hash, sau đó test trên hai RealSense thật. File <code>src/camera/src/intel_camera_node.cpp</code> hiện còn có nhánh bắt exception rồi thoát code 0; nếu sau này làm systemd service, <code>Restart=on-failure</code> không restart trường hợp đó.
3. **MediaMTX ARM64:** <code>tools/ros-camera/install_mediamtx.sh</code> hardcode <code>linux_amd64</code>. Sửa script chọn arch với checksum pin riêng, thêm kiểm build/stream trên ARM64 trước khi coi video live đạt. Chưa biết máy mới là AMD64 hay ARM64.
4. **RealSense trên máy mới chưa xác định.** <code>ros2_amr_UI/src/camera/config/camera_params.yaml</code> đang chứa serial cũ và code có fallback chọn sai camera; cần kiểm USB, serial, vị trí, SDK, kernel/JetPack. Jetson hai camera chưa được xác nhận tương thích.
5. **Vite phụ thuộc demo assets ở mọi mode.** <code>frontend/tooling/demoAssetsPlugin.mjs:61-75</code> buộc MP4 cả khi <code>VITE_ROBOT_CLIENT=remote</code>/<code>CAMERA_MEDIA_MODE=ros</code>; cần bàn giao/tạo bộ file hoặc sửa plugin để mode ROS không phụ thuộc video demo.
6. **Readiness chưa phản ánh hệ thống.** <code>backend/src/server.js:35-39</code> hardcode 503. Cần kiểm nguồn robot/ROS/map/camera/DB thật rồi mới triển khai readiness có ý nghĩa; hiện chỉ dùng live + checklist.
7. **Gateway chưa tự hồi phục đầy đủ khi encoder chết.** <code>tools/ros-camera/ros_camera_gateway.py</code> có thể giữ node còn sống khi child GStreamer dừng; cần supervise/restart encoder và kiểm frame counter/stream. <code>tools/run_hmi_lan.sh</code> chạy Vite dev server, mặc định IP máy cũ và có thể dùng system Node sai nếu đã ở PATH; cần script/service cấu hình tường minh trước khi tự khởi động sau reboot.
8. **Human detection trên ARM64/robot thật chưa được kiểm.** <code>human_detect/.../requirements.txt</code> pin wheel CPU; <code>setup_venv.sh</code> có thể fail trên ARM64. Chỉ cần giải quyết khi muốn gesture live. Model runtime có trong Git, dataset train không phải blocker runtime.
9. **ROS mạng và dữ liệu chưa được cung cấp:** IP LAN/subnet, <code>ROS_DOMAIN_ID</code>, RMW/DDS, nguồn <code>/map</code>/<code>/odom</code>/<code>/cmd_vel</code>/TF, hai camera, database cũ và <code>DATA_DIR</code>. Cần điền biên bản bàn giao và chạy checklist trên chính máy mới. Không có test nào trên máy hiện tại bảo đảm “không còn lỗi” trên robot.

**Mức kiểm chứng của tài liệu:** Đã đọc source/manifests/locks/scripts/tài liệu và so nhánh local; backend unit 36/36, frontend unit 5/5, lint và build remote, Python map worker 3/3 đạt trên máy khảo sát (Ubuntu 24.04 x86_64). Các khối kiểm chỉ đọc đã thử trên máy khảo sát: ROS, Node/npm, GStreamer và MediaMTX báo <code>OK</code>; <code>ffmpeg</code> hiện báo <code>CHUA_CAI</code>, PostgreSQL đã cài nhưng <code>pg_isready</code> báo <code>no response</code>, RealSense SDK ở <code>/usr/local</code> dù gói APT báo chưa cài. Những kết quả đó chỉ minh họa cách đọc console, không phải nghiệm thu máy robot mới. Chưa chạy cài đặt trên máy robot mới; chưa thử RealSense, WebRTC LAN, ROS graph robot, human detection trên kiến trúc máy mới. Những bước đó phải nghiệm thu bằng checklist mục 6 trước khi sử dụng.

Nguồn tham chiếu cập nhật: [ROS Jazzy Ubuntu deb](https://docs.ros.org/en/jazzy/Installation/Ubuntu-Install-Debs.html), [Node 22.23.3 binaries](https://nodejs.org/en/download/archive/v22.23.3), [RealSense Linux](https://github.com/realsenseai/librealsense/blob/master/doc/distribution_linux.md), [RealSense Jetson](https://github.com/realsenseai/librealsense/blob/master/doc/installation_jetson.md), [MediaMTX v1.21.2](https://github.com/bluenviron/mediamtx/releases/tag/v1.21.2).
