# Khởi động ROBOT_HMI, xem camera, `/gesture`, bản đồ `/map` và vị trí `/odom` trong LAN

> Cập nhật 17/12/2026 với trang Lấy hàng tự động (mục 7.4) và migration 004. Chỉ dùng dữ liệu ROS 2 thật. Camera nguồn 15 FPS,
> gateway mã hóa H.264 bằng GPU Intel (phương án C + D). Xem
> [cấu hình camera](tools/ros-camera/README.md) và [kết quả kiểm chứng](tools/ros-camera/VALIDATION.md).

Tài liệu này dành cho người mới tiếp quản repository tại
`/home/vistar/projects/ROBOT_HMI`. Mục tiêu của lần chạy là: mở trang HMI từ
một máy khác trong LAN, đăng nhập bằng tài khoản đã có, xem camera trước/sau
và bản đồ ROS `/map` trên Navigation hoặc Mapping. Trang Navigation còn hiển thị
tọa độ và hướng robot từ `/odom`, trạng thái nhận diện cử chỉ từ `/gesture` cạnh
ô camera. Hướng dẫn này dùng **rosbridge cài bằng APT
trong `/opt/ros/jazzy`** và cấu hình LAN của repository hiện tại. Nếu mạng
thay đổi, kiểm lại IP trước khi chạy.

Ứng dụng dùng `ROBOT_ADAPTER=ros`, `CAMERA_MEDIA_MODE=ros`, frontend
`remote` và `ROS_MAP_ENABLED=true`; `ROSBRIDGE_URL` bắt buộc. Không còn
client/adapter mô phỏng, video demo hoặc dữ liệu tự sinh khi mất ROS.
Vị trí và vận tốc đo lấy từ `/odom`; thiếu vận tốc hợp lệ sẽ trả `null`.
Các lệnh `/cmd_in`, `/map_name`, `/selected_map`, `/lift` gửi qua rosbridge là lệnh thật.
Khi backend nối lại rosbridge, nó gửi `STOP` với joystick 0 và target rỗng.

Mapping giữ ảnh gần nhất trong cùng phiên khi `/map` gián đoạn và báo dữ liệu
cũ. Navigation đọc YAML/PGM trong `MAP_CATALOG_ROOT`, chờ `/map` khớp và
`/odom` mới sau khi chọn bản đồ. Ô trống (`occupancy=0`) có màu **#FFFFCC**;
ô chưa biết (`-1`) vẫn xám #B0BEC5.

**Dừng Mapping** đóng phiên HMI và gửi `STOP`; đây không phải ACK robot đã
đứng yên hoặc đã lưu file. API `finish_mapping`, snapshot/grid SQL và
route/mission legacy chưa có tích hợp ROS sẽ trả `501 ROS_OPERATION_NOT_SUPPORTED`.
Không có tiến độ hay kết quả nhiệm vụ tự sinh. Xem camera/bản đồ không xác nhận
khả năng điều khiển phần cứng.

## 1. Hiểu các thành phần trước khi mở terminal

```text
Camera ROS node ── /image_front, /image_rear ──> ROS camera gateway
                                                    │ H.264/RTP bằng GPU Intel
                                                    ▼
Máy xem web ── WebRTC UDP :8189 ─────────────────> MediaMTX
      │                                             ▲ HTTPS :8889 (WHEP)
      └── HTTPS :5173 ──> Vite ── WHEP proxy ───────┘
                              └── API/WS loopback ──> Backend :3001 ── PostgreSQL dev
                                                        ▲
Node ROS phát /map ── nav_msgs/msg/OccupancyGrid ──> worker rclpy ──> API bản đồ
Node ROS phát /odom, /gesture, /tf, /tf_static ──> rosbridge_server :9090
                                                       ⇅ WebSocket loopback
                                            Backend :3001 ── /cmd_in ──> robot
```

| Thành phần | Chạy ở đâu | Vai trò |
| --- | --- | --- |
| Camera ROS node | Máy Ubuntu gắn camera | Publish hai topic ảnh. Chỉ chạy **một** node. |
| ROS camera gateway | Cùng máy Ubuntu | Subscribe hai topic, kiểm metadata, mã hóa video. |
| MediaMTX | Cùng máy Ubuntu | Nhận RTP trên loopback; cấp WebRTC video cho browser. |
| Backend + worker `/map` | Cùng máy Ubuntu | Đăng nhập, API/WS, camera grant; subscribe `/map` liên tục khi backend chạy; lấy `/odom`, `/gesture` và TF qua rosbridge khi `ROSBRIDGE_URL` được đặt. |
| rosbridge_server | Cùng máy Ubuntu | Một cầu WebSocket cục bộ cho backend đọc `/odom`, `/gesture`, `/tf`, `/tf_static` và phát `/cmd_in`, `/map_name`, `/selected_map`, `/lift`. |
| Vite | Cùng máy Ubuntu | Phục vụ frontend qua HTTPS; proxy API/WS vào backend và WHEP vào MediaMTX. |
| Browser | Máy Ubuntu hoặc máy khác trong LAN | Mở HMI, nhận WebRTC và xem ảnh bản đồ qua cùng Origin `5173`. |

Chạy `tools/run_hmi_stack.sh` ở mục 5 trong một terminal để mở theo thứ tự
S → R → A → B → C và xem log chung; `Ctrl+C` dừng các tiến trình script đã mở.
S là camera node khi chưa có publisher, R là rosbridge, A là backend và Vite,
B là MediaMTX, C là gateway. Các node của robot phát
`/map`, `/odom`, TF là nguồn bên ngoài HMI và phải được khởi động theo quy
trình của robot.

## 2. Trước mỗi lần chạy: chọn IP và kiểm tra môi trường

Các lệnh trong tài liệu chạy trên **máy Ubuntu chứa repository** trừ khi ghi
"máy xem web". Mở một terminal kiểm tra:

```bash
cd /home/vistar/projects/ROBOT_HMI
pwd
ip -br -4 address
source /home/vistar/.nvm/nvm.sh
nvm use
node --version
pg_isready -h 127.0.0.1 -p 5432
```

- `pwd` phải là `/home/vistar/projects/ROBOT_HMI`; `.nvmrc` hiện yêu cầu
  Node `22.23.3`. `pg_isready` phải báo PostgreSQL nhận kết nối. Nó **chưa**
  chứng minh mật khẩu/database đúng.
- Chọn **IP của máy Ubuntu** trên mạng mà browser truy cập được, không chọn IP
  của máy browser hoặc `127.0.0.1`. Ví dụ bên dưới dùng `10.1.10.32`. Nếu IP
  khác, thay giá trị ở **mọi terminal**. `export` ở một terminal không tự truyền
  sang terminal khác.
- Máy xem web phải có đường mạng đến IP đó. Browser cần tới `5173/tcp` và
  `8189/udp` trên Ubuntu. Vite trên chính Ubuntu gọi MediaMTX ở `8889/tcp`;
  browser không gọi trực tiếp cổng này. Backend `3001/tcp` và RTP
  `5004/5006/udp` chỉ cần loopback; không mở chúng ra LAN. Rosbridge `9090/tcp`
  cũng chỉ dành cho backend trên Ubuntu.
- `ROS_DOMAIN_ID` (và cấu hình DDS nếu có) phải giống robot trong terminal
  kiểm ROS và terminal chạy script tổng. Script truyền chúng cho S/R/A/C;
  worker `/map` thừa hưởng môi trường backend. Nếu chạy từng nhóm thủ công,
  đặt biến trong **từng terminal** trước các lệnh mục 4–5.

Kiểm tra nhanh các thành phần đã cài, **không cài lại nếu chúng đang có**:

```bash
test -d frontend/node_modules && echo 'Frontend dependencies: có'
test -d backend/node_modules && echo 'Backend dependencies: có'
test -x tools/ros-camera/.bin/mediamtx && echo 'MediaMTX: có'
source /opt/ros/jazzy/setup.bash
ros2 pkg prefix rosbridge_server
python3 -c 'import rclpy, nav_msgs.msg' && echo 'ROS Python cho /map: có'
test -f ros2_ws/install/setup.bash && echo 'Workspace robot_hmi_msgs đã build'
test -f /home/vistar/projects/ros2_ws/install/setup.bash && echo 'Workspace camera đã build'
python3 tools/ros-camera/hardware_h264.py
test -f backend/.env && echo 'Backend dev env: có'
```

`ros2 pkg prefix rosbridge_server` phải in `/opt/ros/jazzy`. Lệnh
`hardware_h264.py` kiểm quyền truy cập GPU và plugin, tự dùng runtime local
nếu đã cài; chưa kiểm mã hóa ảnh thật. Nếu thiếu mục nào, xử lý theo mục 3.
Nếu mọi mục đã có, kiểm thêm interface ROS bằng
`source ros2_ws/install/setup.bash && ros2 interface show robot_hmi_msgs/msg/CmdIn`;
nếu lệnh này lỗi thì build lại như mục 3.2. Sau đó đi thẳng **mục 4**. Đừng
gửi nội dung `backend/.env`, mật khẩu, cookie, CSRF, camera grant hoặc SDP vào
chat/ticket.

Trên máy này, `ros-jazzy-rosbridge-suite` đã được cài qua APT và
`robot_hmi_msgs` đã build. Chỉ chạy rosbridge từ `/opt/ros/jazzy`.

## 3. Chuẩn bị một lần, chỉ cho phần còn thiếu

### 3.1. Dependencies và MediaMTX

Nếu `node_modules` của package nào thiếu, từ repository root cài bằng lockfile:

```bash
cd /home/vistar/projects/ROBOT_HMI
source /home/vistar/.nvm/nvm.sh
nvm use
npm ci --prefix packages/contracts
npm ci --prefix packages/control-domain
npm ci --prefix backend
npm ci --prefix frontend
```

`npm ci` tải package và **thay nội dung `node_modules`** của package đích;
chỉ chạy các dòng cho package bị thiếu, theo thứ tự ở trên.

Dev và build không cần video mẫu hoặc FFmpeg. Camera UI chỉ lấy ảnh ROS thật qua WHEP.

Nếu MediaMTX chưa có:

```bash
cd /home/vistar/projects/ROBOT_HMI
bash tools/ros-camera/install_mediamtx.sh
```

Script tải MediaMTX v1.21.2 đã ghim và kiểm SHA-256. Gateway cần Intel GPU
có driver VA-API hỗ trợ H.264 và tài khoản chạy đọc/ghi được `/dev/dri/renderD*`.
Nếu thiếu GStreamer cơ bản, cài:

```bash
sudo apt install gstreamer1.0-tools gstreamer1.0-plugins-base \
  gstreamer1.0-plugins-good
```

Trên Ubuntu 24.04 **amd64**, cài các plugin VA/H.264 còn thiếu vào project:

```bash
cd /home/vistar/projects/ROBOT_HMI
bash tools/ros-camera/install_h264_runtime.sh
python3 tools/ros-camera/hardware_h264.py
```

Installer không cần sudo, lấy gói từ APT và đặt trong
`tools/ros-camera/.local/h264-runtime` (không có sau clone). Nó dùng driver Intel
đã có trên hệ thống; không cài driver hoặc cấp quyền GPU. Nếu đã có runtime,
script giữ nguyên. Gateway báo lỗi nếu thiếu GPU/plugin hoặc encoder chết;
không chuyển sang encoder CPU. Máy dùng NVIDIA/Jetson chưa được hỗ trợ bởi
pipeline Intel này. Chi tiết: [camera gateway](tools/ros-camera/README.md).

Camera node C++ ở workspace riêng cần `libopencv-dev`, ROS `sensor_msgs`
và SDK `librealsense2`. Máy này có OpenCV và librealsense2 2.58.4 ở
`/usr/local`. Nếu camera workspace chưa build, kiểm và build **một lần**:

```bash
pkg-config --modversion opencv4 realsense2
source /opt/ros/jazzy/setup.bash
cd /home/vistar/projects/ros2_ws
colcon build --packages-select camera --symlink-install --executor sequential \
  --cmake-args -DCMAKE_BUILD_TYPE=Release
source install/setup.bash
ros2 pkg prefix camera
```

Cần bàn giao cả source camera đã sửa tại workspace riêng. `fps` trong YAML
và mặc định C++ đều là **15**, áp dụng vào profile capture RealSense 640×360.
Sau build phải dừng node cũ ở terminal sở hữu rồi chạy lại; không mở driver thứ hai.

Nếu `opencv4`/`sensor_msgs` thiếu, chạy
`sudo apt install libopencv-dev ros-jazzy-sensor-msgs` rồi build lại. Nếu
`realsense2` thiếu, cài SDK
RealSense theo [hướng dẫn package camera](</home/vistar/projects/ros2_ws/src/camera/README.md>)
và kiểm `pkg-config` trước khi build; APT repository hiện tại trên máy này
không có candidate `librealsense2-dev`. Không ghi đè SDK RealSense đang chạy
chỉ để cài rosbridge; rosbridge không phụ thuộc SDK camera.

Nếu lệnh kiểm Python ROS ở mục 2 thất bại, cài bằng
`sudo apt install ros-jazzy-rclpy ros-jazzy-nav-msgs` rồi kiểm lại sau khi
source Jazzy. Backend dùng
rosbridge để đọc `/odom`, `/gesture` và TF, đồng thời phát `/cmd_in`; worker
`/map` dùng `rclpy` riêng. Chỉ cần rosbridge trên máy Ubuntu chạy backend;
browser không kết nối trực tiếp tới cổng `9090`.

### 3.2. Cài rosbridge và dependencies ROS 2 bằng APT

Chỉ dùng gói ROS 2 Jazzy trong `/opt/ros/jazzy`. Cài package **không tự mở**
cổng `9090`; cổng chỉ được dùng khi chạy Terminal R ở mục 5. Trên máy này
`ros-jazzy-rosbridge-suite` đã được cài, nên nếu các lệnh kiểm dưới đây đều
đạt thì bỏ qua lệnh cài và đi tiếp. Không cài rosbridge bằng `pip` hoặc chạy
script giải nén `.deb` cũ trong repository.

**Bước 1 — kiểm hệ ROS và nguồn APT:**

```bash
cd /home/vistar/projects/ROBOT_HMI
source /opt/ros/jazzy/setup.bash
echo "ROS_DISTRO=${ROS_DISTRO}"
apt-cache policy ros-jazzy-rosbridge-suite
```

`ROS_DISTRO` phải là `jazzy`; `apt-cache policy` phải có `Candidate` từ ROS 2
repository cho Ubuntu Noble. Nếu thiếu ROS 2 hoặc candidate, cấu hình ROS 2
Jazzy và APT repository chính thức trước khi cài; không dùng gói của distro
khác. Trên máy này source `/opt/ros/jazzy/setup.bash` đã hoạt động.

**Bước 2 — cài một lần nếu package còn thiếu:**

```bash
sudo apt update
apt-get -s install ros-jazzy-rosbridge-suite ros-jazzy-rclpy \
  ros-jazzy-nav-msgs ros-jazzy-rosidl-default-generators \
  python3-colcon-common-extensions
sudo apt install ros-jazzy-rosbridge-suite ros-jazzy-rclpy \
  ros-jazzy-nav-msgs ros-jazzy-rosidl-default-generators \
  python3-colcon-common-extensions
```

Đọc kết quả mô phỏng `apt-get -s` trước khi cài, nhất là danh sách package
bị gỡ/nâng cấp. APT tự kéo các dependencies Python của rosbridge và `rosapi`.
Nếu tất cả gói đã có, `apt install` không cần chạy lại. Không mở firewall
cho `9090`: backend và rosbridge chạy cùng máy, chỉ bind `127.0.0.1`.

**Bước 3 — build kiểu message riêng của HMI (nếu chưa build):**

```bash
source /opt/ros/jazzy/setup.bash
cd /home/vistar/projects/ROBOT_HMI/ros2_ws
colcon build --packages-select robot_hmi_msgs
source install/setup.bash
ros2 interface show robot_hmi_msgs/msg/CmdIn
```

Build lại sau mỗi lần thay file `.msg`. Terminal R phải source cả ROS Jazzy
và workspace này để rosbridge phát `/cmd_in` đúng kiểu. Đây là workspace HMI;
camera nằm ở `/home/vistar/projects/ros2_ws` riêng.
Sau lần đổi hợp đồng `/cmd_in` này, khởi động lại Terminal R và A sau build;
node robot cũng phải build/source cùng phiên bản `robot_hmi_msgs`. Interface
hiện dùng mode `MANUAL`, `AUTO`, `STOP`, `SLAM`, vận tốc `v_m`, `v_rad`,
`original_poss` kiểu `PoseStamped` và `target` kiểu `PoseStamped[]`.

**Bước 4 — kiểm package và cổng trước khi khởi động:**

```bash
source /opt/ros/jazzy/setup.bash
ros2 pkg prefix rosbridge_server
ros2 pkg prefix rosapi
ss -ltnp 'sport = :9090'
```

Hai lệnh `ros2 pkg prefix` phải in `/opt/ros/jazzy`. Nếu `9090` đã có
listener, xem PID và đường dẫn executable; dùng tiến trình rosbridge hợp lệ
đang chạy hoặc dừng nó bằng `Ctrl+C` tại terminal sở hữu trước khi chạy lại.
Không chạy thêm instance và không dùng `pkill`/`fuser -k` để giải phóng cổng.
`ROSBRIDGE_URL` trong `backend/.env` giữ `ws://127.0.0.1:9090`; không đổi
thành IP LAN của browser. Package APT không tự tạo dịch vụ khởi động cùng máy,
vì vậy Terminal R phải chạy mỗi lần dùng HMI.

### 3.3. Backend development và tài khoản

Chỉ nếu `backend/.env` chưa tồn tại:

```bash
cd /home/vistar/projects/ROBOT_HMI/backend
test -e .env || cp .env.example .env
chmod 600 .env
```

Mở `.env` **trong editor trên máy Ubuntu**. Điền `DATABASE_URL` của database
development đã chuẩn bị, `SESSION_SECRET` ngẫu nhiên 64–128 ký tự hex, và
`DATA_DIR` là đường dẫn tuyệt đối. Có thể tạo secret cục bộ bằng
`openssl rand -hex 32`; không dùng secret mẫu hay gửi secret ra ngoài. Giữ
`NODE_ENV=development`, `HOST=127.0.0.1`, `PORT=3001`,
`ROBOT_ADAPTER=ros`, `CAMERA_MEDIA_MODE=ros`, `ROS_MAP_ENABLED=true`,
`ROS_MAP_SETUP=/opt/ros/jazzy/setup.bash` (hoặc để dùng mặc định Jazzy) và
`ROSBRIDGE_URL=ws://127.0.0.1:9090`. Đặt `MAP_CATALOG_ROOT` tới thư mục
`ban_do` backend đọc được, mặc định `/home/vistar/ket_qua_g3/ban_do`. Nếu tách máy,
phải mount/sync bản đồ từ robot tới backend và giữ tên thư mục. Từ 13/11/2026,
`/selected_map` gửi đúng tên hiển thị trên UI; `ROBOT_MAP_ROOT` không còn được dùng.
Worker `/map` chạy độc lập với
`ROSBRIDGE_URL`; backend vẫn bắt buộc URL hợp lệ để đọc `/odom` và gửi lệnh. Script
khởi động LAN ở mục 5
sẽ ghi đè `APP_ORIGIN`, `CAMERA_WHEP_BASE_URL` và `TRUST_LOOPBACK_PROXY` theo
IP; URL WHEP dùng cổng **5173** cùng Origin với web. **Không dùng
`backend/.env.test` để chạy web app.**

Nếu `DATA_DIR` đang là đường dẫn dev mặc định và chưa có thư mục:

```bash
mkdir -p /home/vistar/.local/share/robot-hmi/dev
```

Chạy migration khi tạo database dev mới **hoặc sau khi cập nhật code có file
migration mới**. Bản cập nhật nút Dừng cần migration
`003_mapping_stop.sql`; nếu bỏ qua, database sẽ từ chối trạng thái `stopped`.
Trang Lấy hàng tự động cần `004_pickup_positions.sql` để tạo bảng vị trí và chỉ mục.
Trước khi chạy, xác nhận `DATABASE_URL` trỏ đúng database dev;
chạy từ cwd `backend`:

```bash
cd /home/vistar/projects/ROBOT_HMI/backend
source /home/vistar/.nvm/nvm.sh
nvm use
MIGRATE_DATABASE=true node --env-file=.env scripts/migrate.mjs
```

Migration **ghi schema vào database đích**; server không tự chạy migration.
Script bỏ qua migration đã áp dụng có cùng SHA-256 và áp dụng file mới trong
transaction; file cũ bị sửa sẽ báo drift thay vì âm thầm chạy lại. Kỳ vọng
`MIGRATION_CHECKED_OR_APPLIED`. Nếu báo `MIGRATION_FAILED`, dừng và kiểm
database/schema, không xóa bảng hay sửa checksum cho qua lỗi. Tài khoản admin
ở đoạn sau là bước riêng, chỉ tạo nếu chưa có tài khoản phù hợp.

Nếu chưa có **bất kỳ** tài khoản HMI dev phù hợp, script hiện có có thể tạo
admin một lần. Không chạy để "đoán lại" mật khẩu của user đã tồn tại:

```bash
cd /home/vistar/projects/ROBOT_HMI/backend
read -rp 'Tên admin mới: ' PROVISION_ADMIN_USERNAME
read -rsp 'Mật khẩu admin mới: ' PROVISION_ADMIN_PASSWORD; printf '\n'
export PROVISION_ADMIN_USERNAME PROVISION_ADMIN_PASSWORD
PROVISION_ADMIN=true node --env-file=.env scripts/provision-admin.mjs
unset PROVISION_ADMIN_USERNAME PROVISION_ADMIN_PASSWORD
```

Lệnh có thể **ghi user mới** vào DB dev. Kỳ vọng `ADMIN_CREATED` hoặc
`ADMIN_ALREADY_EXISTS_UNCHANGED`; trường hợp thứ hai **không đổi mật khẩu**
user cũ. Username phải có 3–64 ký tự chữ/số/`_`/`-`; mật khẩu dài ít nhất 12
byte UTF-8. Nhập mật khẩu trong terminal riêng, không đưa lên command line,
log chia sẻ hay tài liệu.

### 3.4. Chứng chỉ HTTPS theo IP hiện tại

Trên máy Ubuntu, từ repository root:

```bash
cd /home/vistar/projects/ROBOT_HMI
export HMI_LAN_IP=10.1.10.32   # THAY bằng IP của máy Ubuntu ở mục 2
ls -l "tools/ros-camera/.local/lan-${HMI_LAN_IP}.crt" \
      "tools/ros-camera/.local/lan-${HMI_LAN_IP}.key"
```

Nếu **cả hai file chưa có**, tạo một lần:

```bash
bash tools/ros-camera/create_lan_dev_cert.sh "$HMI_LAN_IP"
```

Nếu chỉ thiếu một file, dừng để kiểm tra; script cố ý không ghi đè. Kiểm
chứng chỉ (không in private key):

```bash
openssl x509 -in "tools/ros-camera/.local/lan-${HMI_LAN_IP}.crt" \
  -noout -dates -ext subjectAltName -fingerprint -sha256
```

`subjectAltName` phải chứa IP hiện tại, ngày hết hạn còn hiệu lực. Ghi lại
SHA-256 fingerprint để kiểm trên browser. Chứng chỉ development tự ký có hiệu
lực đến ngày 31/12/9999 (thực tế không cần gia hạn); private key nằm trong
thư mục Git bỏ qua. Chứng chỉ cũ giữ nguyên hạn đến khi được cấp lại.
Nếu IP đổi, tạo cặp
file cho IP mới; không dùng chứng chỉ của IP cũ. Nếu **cùng IP nhưng chứng chỉ
đã hết hạn**, script sẽ không ghi đè: dừng các dịch vụ HTTPS, lưu cặp file cũ
vào thư mục riêng chỉ bạn đọc được, rồi tạo cặp mới:

```bash
cd /home/vistar/projects/ROBOT_HMI
umask 077
backup_dir="tools/ros-camera/.local/cert-backup-$(date +%Y%m%dT%H%M%S)"
mkdir -m 700 "$backup_dir"
mv -- "tools/ros-camera/.local/lan-${HMI_LAN_IP}.crt" \
       "tools/ros-camera/.local/lan-${HMI_LAN_IP}.key" "$backup_dir/"
bash tools/ros-camera/create_lan_dev_cert.sh "$HMI_LAN_IP"
```

Chỉ làm khi đã xác nhận đúng IP và **cả hai file cũ** tồn tại. Sau đó kiểm
fingerprint mới và chấp nhận chứng chỉ mới trên browser.

## 4. Kiểm tra nguồn ROS trước khi chạy web

### 4.1. Hai camera

Mở một terminal **kiểm tra tạm thời** trên máy Ubuntu (terminal này không cần
giữ mở khi đã sang mục 5):

```bash
source /opt/ros/jazzy/setup.bash
source /home/vistar/projects/ros2_ws/install/setup.bash
pgrep -af intel_camera_node || true
ros2 topic info --verbose /image_front
ros2 topic info --verbose /image_rear
```

Mỗi topic phải có publisher loại `sensor_msgs/msg/Image`. Nếu publisher đã
chạy, **không** launch node thứ hai. Nếu `pgrep` cho thấy node đang chạy nhưng
ROS CLI không thấy publisher, kiểm `ROS_DOMAIN_ID`/môi trường DDS trước khi
mở thêm thiết bị camera. Nếu node chưa chạy, mở **Terminal S ở mục 5** sau
khi package `camera` đã build và hai camera vật lý sẵn sàng.

Sau đó kiểm `ros2 topic info --verbose` lại. Lệnh launch dùng tham số camera
trong `/home/vistar/projects/ros2_ws/src/camera/config/camera_params.yaml` và
mở thiết bị camera; chỉ chạy một instance. Gateway HMI hiện yêu cầu ảnh `bgr8`,
`640×360`, stride `1920`, frame ID `camera_front_link`/
`camera_rear_link`, với QoS `BEST_EFFORT`. Nếu node đã đổi dữ liệu, gateway sẽ
từ chối ảnh thay vì hiển thị nhầm camera.

Publisher hiện trên ROS graph **không** chứng minh có frame mới. Khi camera bị
đứng, thử từng topic với QoS của cảm biến:

```bash
ros2 topic echo /image_front --once --timeout 5 --field header --qos-profile sensor_data
ros2 topic echo /image_rear --once --timeout 5 --field header --qos-profile sensor_data
```

Node camera trong workspace `/home/vistar/projects/ros2_ws` hiện phát hiện
pipeline không có frame quá 3 giây và thử khởi tạo lại từng camera. Nếu log
liên tục báo `No color frames for 3 seconds`, kiểm USB/cáp/nguồn và log node;
gateway và MediaMTX không thể tạo ảnh khi hai topic không phát frame.

### 4.2. Bản đồ `/map`

Trong terminal kiểm tra đã source Jazzy ở trên, chạy:

```bash
ros2 topic info /map -v
```

Để thấy bản đồ thật, topic phải có **Publisher count ít nhất 1**, type
`nav_msgs/msg/OccupancyGrid`. Nếu chưa có publisher, mở node SLAM hoặc
`map_server` của robot theo quy trình robot của bạn; HMI không tự tạo bản đồ.
Nếu lệnh báo `Unknown topic '/map'`, nguồn chưa chạy hoặc `ROS_DOMAIN_ID`/DDS
của terminal khác với robot. Sau khi Terminal A ở mục 5 chạy, lệnh này còn
phải thấy **hai subscription** tên `robot_hmi_map_raster`: một
`RELIABLE`/`TRANSIENT_LOCAL` nhận map đã phát trước đó, và một
`BEST_EFFORT`/`VOLATILE` nhận luồng đang cập nhật. Không cần khởi động lại HMI
khi publisher `/map` xuất hiện sau.

### 4.3. Vị trí `/odom` và hệ tọa độ TF

Trong cùng môi trường ROS 2 với robot:

```bash
ros2 topic info /odom -v
ros2 topic echo /odom --once
ros2 topic info /tf -v
ros2 topic info /tf_static -v
```

`/odom` cần publisher loại `nav_msgs/msg/Odometry`. Trong message, xem
`header.frame_id` (thường là `odom`), `pose.pose.position.x/y` (mét) và
`pose.pose.orientation.x/y/z/w` (quaternion). Backend chuẩn hóa quaternion
rồi tính yaw; Navigation hiển thị X, Y và góc quay theo độ trong ô trạng thái.
Nếu chưa có message, kiểm nguồn ROS, `ROS_DOMAIN_ID` và DDS trước khi mở HMI.

Map và odometry có thể ở **hai hệ tọa độ khác nhau**. Nếu `/map` có
`header.frame_id=map` và `/odom` có `header.frame_id=odom`, robot cần publish
TF `map ← odom` qua `/tf` hoặc `/tf_static`; thử:

```bash
ros2 run tf2_ros tf2_echo map odom
```

Lệnh chạy liên tục; thấy transform mới rồi nhấn `Ctrl+C`. Không có transform
thì HMI vẫn có thể hiện X/Y/yaw của `/odom`, nhưng **không đặt marker robot
vào lưới `/map` bằng tọa độ odom**. Khi frame giống nhau, HMI dùng pose trực
tiếp. Pose cũ hoặc nằm ngoài vùng lưới cũng không được vẽ. Lần kiểm ngày
22/10/2026 từng thấy `/odom` ở frame `odom`, `/map` ở frame `map` và node SLAM
có transform động `map ← odom`. Đó là quan sát ở thời điểm cũ, không bảo đảm
publisher vẫn chạy khi người mới tiếp quản. `/tf_static` không có publisher
vẫn hợp lệ nếu transform cần thiết đã đến từ `/tf`. Backend subscribe
`/tf_static` với QoS
`RELIABLE`/`TRANSIENT_LOCAL` để nhận transform tĩnh đã phát trước lúc nối;
transform động từ `/tf` phải còn mới trong 1500 ms.

### 4.4. Vận tốc đo từ `/odom` và chiều điều khiển `/cmd_in`

Backend lấy `linear.x` (m/s), `angular.z` (rad/s) trong `/odom.twist.twist`.
`/cmd_vel` không còn là nguồn vận tốc của HMI. Vận tốc hợp lệ cần header stamp
ROS dương và tăng liên tiếp. `robot.state.velocity` dùng timeout **1500 ms**;
thiếu mẫu hợp lệ, quá hạn hoặc mất kết nối thì `null`, không tự hiển thị 0.
Riêng observation dùng trong control/xác nhận dừng phải mới **dưới 200 ms**.
Có vận tốc hiển thị chưa chắc có mẫu đo đủ mới cho control; tuổi mẫu tính theo
lúc backend nhận, không đo độ trễ end-to-end. Trong terminal cùng ROS domain:

```bash
ros2 topic echo /odom --once --no-arr
ros2 topic hz /odom
```

Lệnh `hz` chạy đến khi nhấn `Ctrl+C`. Sau khi Terminal R/A chạy, kiểm
`ros2 topic info /cmd_in -v`: rosbridge advertise `robot_hmi_msgs/msg/CmdIn`.
Khi kết nối, backend gửi `STOP` với joystick 0 và `target=[]`; thông báo đã gửi
không phải phản hồi thực thi của robot. Không gửi lệnh thử chỉ để kiểm web.
Khi ROS và điều kiện điều khiển của HMI sẵn sàng, trên NavigationPage bật manual
phát `MANUAL`. Nhả joystick hoặc phím W/A/S/D phát vận tốc 0 trong mode
`MANUAL`; switch vẫn bật và có thể lái tiếp trên cùng quyền điều khiển. HMI
tiếp tục gửi lệnh 0 khi đang chờ để watchdog không thu hồi quyền vì thiếu
lệnh. Tắt switch manual trả quyền và phát `AUTO`; bấm **Yêu cầu dừng** hoặc
Space phát `STOP` và trả quyền. Quyền điều khiển có thời hạn 15 giây và không
tự gia hạn; nếu hết hạn, mất camera/trạng thái hoặc mất kết nối, switch sẽ tắt
và cần bật lại khi điều kiện sẵn sàng. Nút **Chọn điểm hiện tại** hoặc **Chọn
điểm đích** chỉ chọn công cụ trên bản đồ; sau khi nhấn/kéo/thả trên bản đồ,
backend nhận `PUT /api/navigation/original-position` hoặc
`PUT /api/navigation/target` và phát ngay một gói `AUTO` cập nhật
`original_poss` hoặc `target`. Không cần bấm **Bắt đầu** nhiệm vụ để gửi một
điểm đích. `AUTO` mang `joystick.v_m = 0`, `joystick.v_rad = 0`; mỗi pose có
`header.frame_id = map`, vị trí mét và hướng quaternion. Khi chưa chọn vị trí
ban đầu, `original_poss.header.stamp = 0`. Các mode khác `AUTO` gửi `target=[]`.
Dừng mapping hoặc yêu cầu dừng phát `STOP` với vận tốc 0; API hủy mission legacy chưa hỗ trợ ROS.
Ở trang Mapping, **Dừng** đóng phiên HMI mà không chờ `/odom` xác nhận. Có thể
nhập tên mới và bấm **Bắt đầu** tiếp; lệnh Start vẫn cần rosbridge kết nối.
Trạng thái “đã gửi STOP” chỉ là xác nhận đường gửi tới rosbridge, không phải
ACK của listener robot. Robot hiện có thể cần 10–20 giây để lưu phiên trước;
`/map_name` chưa được robot sử dụng. Không coi việc UI trở về Bắt đầu là bằng
chứng robot đã dừng hoặc đã lưu bản đồ. Nút Dừng không tạo map đã lưu trong HMI.

Hai API chọn điểm chỉ chấp nhận khi rosbridge kết nối, `/odom` còn mới,
trạng thái HMI là `idle` và không có phiên mapping/nhiệm vụ đang chạy. Chúng
không phụ thuộc `physicalEstopActive === false` hoặc cờ
`motionInhibited === false`; các cờ này không còn là điều kiện nhận lệnh
`AUTO` của HMI. Nếu publish qua rosbridge thất bại, API trả lỗi thay vì báo đã
gửi và giữ một pose/target chưa phát. Xem quy trình kiểm trực tiếp ở mục 7.1.

HMI không yêu cầu topic E-stop riêng để bật manual; nút E-stop vật lý và quyền
thực thi `/cmd_in` do robot xử lý. Nếu switch vẫn bị khóa, kiểm tra `/odom` còn
mới, camera đang chọn có frame mới, robot ở chế độ idle và không có lease hoặc
yêu cầu dừng đang chờ. Sau khi mất rồi nối lại rosbridge, HMI trở về `STOP`;
cần chọn lại mode hoặc gửi lại điểm đích.

### 4.5. Trạng thái nhận diện cử chỉ từ `/gesture`

Backend subscribe `/gesture` qua cùng rosbridge ở Terminal R, với kiểu
`std_msgs/msg/Int32`. `gesture_node` nhận diện từ **camera trước** và gửi mã
đã lọc; HMI đổi mã thành nhãn trong ô **Trạng thái:** cạnh video trên
NavigationPage. Đây là thông tin nhận diện, **không phải lệnh `/cmd_in` mà HMI
đã gửi hoặc chuyển động robot đã thực hiện**. Khi chọn Cam sau, nhãn vẫn phản
ánh camera trước và giao diện ghi `(cam trước)` để tránh nhầm nguồn.

| `data` trên `/gesture` | Nhãn trên NavigationPage |
| --- | --- |
| `0` | Đi tới |
| `1` | Dừng |
| `2` | Đi lùi |
| `3` | Sang trái |
| `4` | Sang phải |
| `5` | Chưa nhận diện |
| Mã khác | Không xác định |

Node nguồn dự kiến publish cả mã `5` khi không nhận diện được cử chỉ, khoảng
10 Hz. Nếu không có message mới trong **1000 ms** hoặc rosbridge ngắt kết nối,
UI hiện **Mất tín hiệu**; trình duyệt mất luồng `robot.state` cũng hiện nhãn
này. Terminal kiểm ROS phải dùng cùng `ROS_DOMAIN_ID`/DDS với Terminal R:

```bash
source /opt/ros/jazzy/setup.bash
ros2 topic info /gesture -v
ros2 topic echo /gesture --once  # chỉ chạy khi có publisher; sẽ đợi message
ros2 topic hz /gesture           # chạy liên tục, nhấn Ctrl+C để dừng
```

Kỳ vọng topic có kiểu `std_msgs/msg/Int32`, có publisher từ `gesture_node` và
subscriber `rosbridge_websocket` sau khi Terminal R và A chạy. HMI chỉ đọc
`/gesture`; các topic phụ `/gesture/name`, `/gesture/raw` và
`/gesture/debug_image` trong `INTERFACE.md` không được dùng cho ô trạng thái.

## 5. Khởi động toàn bộ web bằng một terminal

Sau khi hoàn tất mục 2–4, chạy **một lệnh** trên máy Ubuntu chứa repository:

```bash
cd /home/vistar/projects/ROBOT_HMI
HMI_LAN_IP=10.1.10.32 bash tools/run_hmi_stack.sh
```

Thay IP bằng IPv4 LAN thực tế của máy. Nếu robot dùng domain khác `0`, chạy
`export ROS_DOMAIN_ID=ID_THUC_TE` trong terminal này trước lệnh trên; cấu hình
RMW/DDS cũng được truyền cho cả năm nhóm. Script tự nạp Jazzy, overlay camera,
overlay HMI cho rosbridge và nvm/Node cho backend. Giữ terminal mở để xem log;
nhấn `Ctrl+C` một lần để dừng gateway, MediaMTX, backend/Vite, rosbridge và
camera node **do script mở**. Camera publisher có sẵn được dùng lại và không
bị script dừng. Nếu một tiến trình khác đã chiếm cổng HMI hoặc gateway đang
chạy, script báo lỗi trước khi mở nhóm nào; kiểm đúng chủ sở hữu tiến trình
rồi dừng ở terminal đó trước khi chạy lại. Script không chạy listener SLAM
trên robot ở mục 5.2; tiến trình ấy cần bật riêng sau driver LiDAR/IMU.
Sau khi mở camera node, script chờ frame thật trên cả hai topic (tối đa
35 giây mỗi topic) rồi mới mở rosbridge và web. Nếu hết hạn, xem log camera
và kiểm USB, nguồn, `ROS_DOMAIN_ID`/DDS.

Các lệnh S/R/A/B/C dưới đây là cách chạy từng nhóm riêng khi cần chẩn đoán
lỗi hoặc khởi động lại một phần. Không chạy chúng đồng thời với script tổng.
Trong các mục sau, nếu chỉ dẫn khởi động lại một Terminal R/A/B/C mà bạn
đang dùng script tổng, hãy dừng script tổng và chạy lại chính script đó.

| Thứ tự | Terminal giữ mở | Chạy gì | Bỏ qua khi nào |
| --- | --- | --- | --- |
| 1 | S | ROS camera node | Bỏ qua nếu `intel_camera_node` đã phát frame mới trên cả hai topic. |
| 2 | R | rosbridge hệ thống ở `127.0.0.1:9090` | Bỏ qua nếu đã có **đúng một** rosbridge hệ thống hoạt động. |
| 3 | A | Backend và Vite HTTPS bằng một script | Không chạy nếu backend/Vite hiện tại đã đúng IP và cấu hình. |
| 4 | B | MediaMTX | Không chạy bản thứ hai khi cổng RTP/WebRTC đã có instance đúng. |
| 5 | C | ROS camera gateway | Bỏ qua nếu gateway hiện tại có bộ đếm frame tăng. |

Terminal kiểm tra ở mục 4/6 chỉ dùng lệnh ngắn, không tính là dịch vụ giữ mở.
Các node robot phát `/map`, `/odom`, `/tf` phải được khởi động theo hệ robot;
HMI không tạo các topic này. Nếu chúng chưa phát, web vẫn mở nhưng dữ liệu
đó sẽ báo chờ. Nếu robot dùng `ROS_DOMAIN_ID` khác `0`, chạy
`export ROS_DOMAIN_ID=ID_THUC_TE` (thay bằng số domain của robot) trong
terminal chạy script tổng, hoặc trong từng Terminal S, R, A, C khi chạy
thủ công; dùng cùng cấu hình DDS/RMW.

Trước khi chạy, kiểm tra cổng để tránh mở bản thứ hai:

```bash
ss -lntup | grep -E ':(3001|5173|8889|8189|5004|5006|9090)\b' || true
curl -sS -o /dev/null -w 'Backend HTTP %{http_code}\n' \
  http://127.0.0.1:3001/api/health/live
```

Nếu backend trả `200` hoặc cổng đã có tiến trình, xem terminal/log của tiến
trình đó. Nếu là HMI cũ hoặc IP cũ, dừng bằng `Ctrl+C` ở đúng terminal trước
khi chạy lại. **Terminal A sẽ tự mở cả cổng 3001 và 5173**; không chạy thêm
backend hay Vite trong terminal khác. `curl` lỗi kết nối hoặc `HTTP 000` chỉ
cho biết backend chưa trả lời, không phải lý do để dừng một tiến trình khác.

### 5.1. Terminal S — ROS camera node (chỉ mở khi chưa chạy)

Trong terminal kiểm tra ở mục 4.1, xác nhận chưa có node đang dùng camera.
Sau đó mở **Terminal S mới** trên Ubuntu:

```bash
source /opt/ros/jazzy/setup.bash
source /home/vistar/projects/ros2_ws/install/setup.bash
ros2 launch camera camera.launch.py
```

Giữ Terminal S mở. Trong terminal kiểm tra, chạy hai lệnh `ros2 topic echo`
ở mục 4.1; cần thấy header ảnh mới của cả `/image_front` và `/image_rear`.
Nếu camera node đã chạy và hai topic có frame mới, **không mở Terminal S**.

### 5.2. Terminal R — rosbridge hệ thống (mở trước Terminal A)

Trước tiên chạy `ss -ltnp 'sport = :9090'`. Nếu `127.0.0.1:9090` đã có
listener, kiểm PID/executable phải thuộc `/opt/ros/jazzy/lib/rosbridge_server/`;
dùng tiến trình đó nếu nó hoạt động. Nếu cổng trống, mở **Terminal R mới**:

```bash
cd /home/vistar/projects/ROBOT_HMI
bash tools/run_rosbridge.sh
```

Kỳ vọng log báo WebSocket server chạy ở cổng `9090`; `ss -lnt | grep :9090`
phải cho thấy địa chỉ `127.0.0.1:9090`. Script source Jazzy và overlay HMI,
kiểm kiểu `robot_hmi_msgs/msg/CmdIn`, rồi chạy **một** rosbridge cho tất cả
topic backend dùng: nhận `/odom`, `/gesture`, `/tf`, `/tf_static`
và phát `/cmd_in`, `/map_name` (`std_msgs/msg/String`). Không mở rosbridge riêng
cho từng topic. Trong `backend/.env`, đặt `ROSBRIDGE_URL=ws://127.0.0.1:9090`.
Dữ liệu `/map_name` hiện mới được HMI phát; node SLAM robot chưa subscribe
topic này, nên tên thư mục bản đồ phía robot chưa đổi theo tên người dùng.
Dùng cùng `ROS_DOMAIN_ID` và môi trường DDS với node robot phát topic. Nếu
script báo thiếu overlay, quay lại build ở mục 3.2. Nếu cổng do tiến trình
khác chiếm, xác định nó trước khi dừng;
không chạy thêm rosbridge để thử chiếm cùng cổng.
Giữ terminal này mở trong suốt thời gian dùng HMI.

Nếu backend HMI nằm trên máy khác với rosbridge, đặt
`ROSBRIDGE_BIND_ADDRESS=<IPv4_LAN_CUA_MAY_CHAY_BRIDGE>` và tùy chọn
`ROSBRIDGE_PORT=<PORT>` trước khi chạy script. Máy backend đặt
`ROSBRIDGE_URL=ws://<IPv4_LAN_CUA_MAY_CHAY_BRIDGE>:<PORT>`; URL phải trỏ tới
**cùng một** tiến trình rosbridge đó. Chỉ cho phép máy HMI truy cập cổng
rosbridge trên mạng robot. ROS domain/DDS của tiến trình bridge phải thấy
các topic của robot; worker `/map` trên máy backend vẫn dùng ROS 2 trực tiếp.

**Terminal S — listener SLAM trên robot.** Đây là tiến trình nhận lệnh, chạy
riêng với rosbridge. Bật driver LiDAR/IMU trước, dùng cùng `ROS_DOMAIN_ID`, rồi
chạy đúng gói SLAM đã cài trên robot:

```bash
cd /home/vistar/goi_nhom_dien_tu
python3 run_on_command.py --source /home/vistar/projects/ROBOT_HMI/ros2_ws/install/setup.bash --khong-hien
```

Khi listener chưa chạy hoặc chưa subscribe `/cmd_in`, rosbridge vẫn có thể nhận
lệnh từ HMI nhưng robot không bắt đầu SLAM; trang Mapping sẽ chờ `/odom` và
`/map` mới rồi báo chưa xác nhận. Không tự gửi lại STOP rồi SLAM, vì STOP có
thể lưu và kết thúc phiên đang chạy.

### 5.3. Terminal A — Backend và frontend HTTPS

```bash
cd /home/vistar/projects/ROBOT_HMI
source /home/vistar/.nvm/nvm.sh
nvm use
export HMI_LAN_IP=10.1.10.32   # THAY bằng IP Ubuntu ở mục 2
bash tools/run_hmi_lan.sh
```

Kỳ vọng `ROBOT_HMI backend listening on 127.0.0.1:3001` và
`HMI LAN: https://<IP>:5173/login`, sau đó Vite báo ready. Script kiểm IP đã
gán, chứng chỉ còn hạn/có SAN đúng IP và `backend/.env` tồn tại. Nó đặt
`APP_ORIGIN=https://<IP>:5173`, `CAMERA_WHEP_BASE_URL=https://<IP>:5173`,
`TRUST_LOOPBACK_PROXY=true`, `VITE_ROBOT_CLIENT=remote`, rồi chạy backend và
Vite dev server. Vite proxy API/WS vào backend loopback và WHEP
`/front/whep`, `/rear/whep` vào MediaMTX `https://<IP>:8889` bằng chứng chỉ
đã kiểm. Với `ROSBRIDGE_URL` trong `backend/.env`, backend duy trì kết nối tới
Terminal R, subscribe `/odom`, `/gesture`, `/tf`, `/tf_static` và gửi trạng thái mới nhất
qua WebSocket `/ws`. Một lần `Ctrl+C` dừng cả backend lẫn Vite.

Vite dev server phục vụ code hiện tại và hot reload; **không cần build trước
mỗi lần chạy**. Khi muốn kiểm build riêng, từ `frontend/` chạy
`VITE_ROBOT_CLIENT=remote npm run build`. `remote` là mặc định và là mode duy
nhất hợp lệ. Build không khởi động server. Backend dùng DB cho đăng nhập,
phiên HMI và dữ liệu đã lưu; script LAN không chạy migration.
Nếu `BACKEND_START_FAILED`, kiểm PostgreSQL, `.env`, migration và cổng 3001;
không tiếp tục đăng nhập khi backend chưa chạy.

**Sau khi sửa backend, package mà backend import, hoặc pull commit đổi các file
đó, phải khởi động lại Terminal A.**
Vite có thể cập nhật frontend trên browser, nhưng tiến trình Node đã chạy vẫn
giữ module backend cũ trong bộ nhớ. Nếu dùng script tổng, nhấn `Ctrl+C`, chờ
các cổng trống rồi chạy lại lệnh đầu mục 5; tải lại NavigationPage. Nếu chạy
thủ công, dừng đúng Terminal A, chờ cổng `3001` và `5173` trống, rồi chạy lại
mục 5.3; giữ R, B, C và node camera nếu vẫn hoạt động. Không mở script thứ hai
trong lúc bản cũ còn giữ cổng. Nếu vừa đổi file `.msg`, build lại
`robot_hmi_msgs` rồi khởi động lại R và A (hoặc script tổng).

### 5.4. Terminal B — MediaMTX

```bash
cd /home/vistar/projects/ROBOT_HMI
export HMI_LAN_IP=10.1.10.32   # THAY bằng IP Ubuntu ở mục 2
bash tools/ros-camera/run_mediamtx.sh
```

Kỳ vọng log có `WebRTC started with listeners on <IP>:8889 ...
<IP>:8189` và `path front/rear RTP source started`. Script bind WHEP/ICE trên
IP LAN, dùng chứng chỉ cho IP đó và chỉ cho phép Origin web tương ứng.
MediaMTX kiểm camera grant qua backend loopback. Browser chỉ cần tin cậy
Origin `5173`; WHEP đi qua Vite, còn media đi trực tiếp qua UDP `8189`.
Chỉ **một** MediaMTX được nhận RTP `127.0.0.1:5004/5006`. Nếu một bản khác
chiếm cổng RTP, UI có thể báo `CAMERA_WHEP_HTTP_404` vì bản LAN không có stream.

### 5.5. Terminal C — ROS camera gateway

```bash
cd /home/vistar/projects/ROBOT_HMI
source /opt/ros/jazzy/setup.bash
source /home/vistar/projects/ros2_ws/install/setup.bash
python3 -u tools/ros-camera/ros_camera_gateway.py
```

Kỳ vọng log front/rear cho biết **Intel VA-API H.264**, RTP loopback
`5004`/`5006`, và `sent frames front=... rear=...` tăng mỗi 10 giây.
MediaMTX phải báo cả hai path `stream is available and online, 1 track (H264)`.
Nguồn và gateway đều cấu hình **15 FPS**, 640×360; bitrate encoder **700 kbit/s
mỗi camera**. Hai encoder vẫn chạy khi chưa có người xem. CPU còn xử lý ROS,
copy ảnh và đổi BGR sang NV12; phần mã hóa H.264 chuyển sang GPU.
Nếu encoder chết, gateway thoát báo lỗi và dọn các child; xử lý lỗi rồi khởi động lại.

Không có terminal riêng cho `/map`: worker `robot_hmi_map_raster` tự khởi động
trong backend của Terminal A khi `ROS_MAP_ENABLED=true`. Backend giữ hai
subscription `/map` ngay cả khi chưa có browser. Khi đang xem nguồn ROS và tab
hiển thị, frontend hỏi metadata khoảng mỗi giây và tải PNG khi revision đổi;
trên NavigationPage, polling chỉ bật sau khi chọn bản đồ và nhận `/map`, `/odom`
mới. Tab ẩn tạm dừng polling và refresh khi quay lại.
Rosbridge ở Terminal R nhận các topic
trạng thái ROS, còn backend giữ subscription `/odom` và TF khi chưa có browser.

### 5.6. Áp dụng bản cập nhật C + D trên máy đang chạy

Nếu đang dùng `run_hmi_stack.sh`, dừng script bằng `Ctrl+C` trước bước 1 và
chạy lại script sau bước 3. Các bước 1, 4 và 5 dưới đây áp dụng khi chạy
từng terminal thủ công.

1. Dừng Terminal C (gateway), B (MediaMTX) và node camera tại terminal sở hữu.
2. Build lại camera theo mục 3.1; kiểm YAML và C++ mặc định 15 FPS. Chỉ cập nhật
   HMI mà chưa bàn giao/build workspace camera sẽ không giảm FPS nguồn.
3. Chạy installer nếu thiếu plugin, rồi `hardware_h264.py` đến khi đạt.
4. Chạy lại node camera, Terminal B và C bằng source/config mới. Cả RTP encoder
   và SDP MediaMTX phải cùng H.264; không giữ MediaMTX cấu hình VP8 cũ.
5. Khởi động lại Terminal A nếu backend/config ROS-only cũng được cập nhật;
   tải lại trang để tạo phiên WebRTC mới. Frontend tự thương lượng codec.

### 5.7. Kiểm chứng đường camera bằng dữ liệu thật

Giữ **node nguồn camera** chạy, dừng B và C để giải phóng UDP 5004/5006.
Trong terminal cùng ROS domain:

```bash
cd /home/vistar/projects/ROBOT_HMI
source /opt/ros/jazzy/setup.bash
python3 tools/ros-camera/verify_camera_live.py --seconds 15
```

Test tự mở gateway production, đọc cả hai topic và RTP, kiểm 15 FPS ±20%,
SPS/PPS/IDR, sequence RTP và giải mã H.264 bằng GPU. Cần ít nhất 45 frame
mỗi camera và giải mã được ít nhất 95% frame RTP. Test không tạo ảnh hoặc
phát lệnh ROS; video tạm và gateway do test mở được dọn khi kết thúc.
Sau test, nếu đã dùng script tổng thì chạy lại lệnh đầu mục 5; nếu chạy thủ
công thì mở lại B/C theo mục 5.4–5.5. Không chạy thêm gateway song song.

[Kết quả đã đo](tools/ros-camera/VALIDATION.md) trên hai camera thật chưa bao gồm
SLAM, `/odom` hay browser. Khi robot chạy toàn bộ stack, cần đo CPU theo tiến
trình, tần số và độ trễ `/odom` tại motion planner, video front/rear trên UI.
Không dùng kết quả test camera riêng để kết luận robot đã hết lượn.

## 6. Kiểm tra dịch vụ trước khi mở browser

Trong terminal kiểm tra trên máy Ubuntu (thay IP cho đúng):

```bash
cd /home/vistar/projects/ROBOT_HMI
export HMI_LAN_IP=10.1.10.32
curl --cacert "tools/ros-camera/.local/lan-${HMI_LAN_IP}.crt" \
  -sS -o /dev/null -w 'Web/API HTTP %{http_code}\n' \
  "https://${HMI_LAN_IP}:5173/api/health/live"
ss -lntu | grep -E ':(3001|5173|8889|8189|5004|5006|9090)\b' || true
```

Kỳ vọng health live `200`; đây chỉ chứng minh HTTP/backend chạy. `ready` có
thể trả `503` vì robot source chưa được xác minh và `hardwareReady=false`, dù
camera và `/map` vẫn xem được. `5173/tcp`, `8889/tcp`, `8189/udp` phải nghe
trên IP LAN; `3001/tcp`, `9090/tcp` và `5004/5006/udp` phải ở `127.0.0.1`. Browser chỉ
cần tới `5173/tcp` và `8189/udp`; `8889/tcp` là đường Vite tới MediaMTX trên
cùng máy Ubuntu. Nếu `curl` báo lỗi TLS, kiểm IP trong chứng chỉ; **không**
chuyển sang `curl -k` để che lỗi.

Kiểm tra ROS sau khi backend đã chạy:

```bash
source /opt/ros/jazzy/setup.bash
source /home/vistar/projects/ROBOT_HMI/ros2_ws/install/setup.bash
ros2 topic info /map -v
ros2 topic info /odom -v
ros2 topic info /gesture -v
ros2 topic info /cmd_in -v
ros2 topic info /tf -v
ros2 topic info /tf_static -v
```

Kỳ vọng `/map` có hai subscription của `robot_hmi_map_raster`. Để có ảnh bản đồ
thật, còn cần `Publisher count: 1` trở lên. Nếu publisher bằng `0`, HMI sẽ báo
đang chờ dữ liệu `/map`; đừng thử khởi động worker thứ hai.
`/odom` và `/gesture` cần publisher từ node nguồn tương ứng và
subscription từ `rosbridge_websocket`. `/cmd_in` có publisher từ rosbridge; không cần message
điều khiển khi chỉ xem. Khi map và odom khác frame, `/tf` hoặc `/tf_static`
phải cung cấp transform `map ← odom` như mục 4.3. Nếu rosbridge chưa hiện
trong ROS graph, kiểm Terminal R và `ROS_DOMAIN_ID`/DDS trước khi xem Navigation.

Kiểm mã nguồn và dữ liệu robot thật từ repo root (đã chọn Node theo `.nvmrc`):

```bash
npm run lint --prefix frontend -- --max-warnings=0
npm run build --prefix frontend
source /opt/ros/jazzy/setup.bash
ROSBRIDGE_URL=ws://127.0.0.1:9090 npm run test:ros-live --prefix backend
```

Lint/build chỉ kiểm mã nguồn. Bài test backend chỉ subscribe nguồn robot,
không mở full runtime hay gửi lệnh. Cần rosbridge và dữ liệu `/odom`, `/map`
thật; thiếu dữ liệu phải báo chưa kiểm chứng. Kiểm API bằng phiên đăng nhập
thật theo [hướng dẫn test](docs/test/README.md). Test camera theo mục 5.7.

## 7. Mở và kiểm tra trên máy xem web

1. Kết nối máy xem web với mạng có thể đi đến IP Ubuntu. Mở chính xác
   `https://<IP-UBUNTU>:5173/login`, ví dụ
   `https://10.1.10.32:5173/login`. Không dùng `localhost`, `127.0.0.1` hoặc
   IP cũ: backend kiểm `APP_ORIGIN` chính xác.
2. Browser sẽ cảnh báo chứng chỉ development tự ký. Tự so SHA-256 fingerprint
   với kết quả ở mục 3.4 rồi mới chấp nhận cho Origin `5173`. WHEP đi qua
   cùng Origin nên không cần mở `https://<IP-UBUNTU>:8889/` trong browser.
3. Đăng nhập bằng **tài khoản HMI dev đã có**. Mở Navigation; ô camera ở bên
   phải map. Chọn **Cam trước**, nhìn ảnh có thay đổi; chọn **Cam sau** và
   kiểm lại. Ô **Trạng thái:** cạnh video hiển thị cử chỉ nhận được từ
   `/gesture`; khi xem Cam sau, nhãn `(cam trước)` cho biết nhận diện vẫn lấy từ
   camera trước. Mã `5` hiện **Chưa nhận diện**; không có tín hiệu mới quá một
   giây hiện **Mất tín hiệu**. Sang Mapping và kiểm camera tương tự; Mapping
   không có ô trạng thái cử chỉ này. Không cần bấm joystick hoặc tạo phiên
   mapping để xem camera và cử chỉ.
4. Trong Navigation `remote`, mở **Bản đồ trên robot**. Danh sách do backend
   đọc từ `MAP_CATALOG_ROOT`; chọn một tên rồi bấm **Xác nhận chọn bản đồ**.
   HMI gửi `std_msgs/msg/String` trên `/selected_map`, `data` là đúng tên
   hiển thị, ví dụ `{"data":"Phòng_B2"}`. Trạng thái **đã gửi** chỉ xác nhận
   rosbridge nhận publish. Node robot phải phát `/map` khớp YAML/PGM đã chọn
   và `/odom` mới thì Navigation mới vẽ lưới. Nếu chưa nhận đủ dữ liệu, trang
   hiển thị chờ; `/map`/pose cũ không được dùng như bản đồ mới. Mapping live
   vẫn chỉ dùng `/map`; nếu đã có ảnh thì giữ ảnh gần nhất và cảnh báo bên dưới
   sau 3 giây không nhận message, nếu chưa có ảnh thì hiện khung chờ. Sau khi dữ liệu mới
   xuất hiện, có thể phóng to, thu nhỏ và kéo bản đồ. Ô **Trạng thái robot**
   hiển thị X, Y theo mét và góc quay theo độ từ `/odom`, kèm `frame_id`.
   Marker và mũi tên hướng trên bản đồ ROS dùng pose đã đổi sang frame của `/map` bằng TF, hoặc
   dùng pose trực tiếp khi hai frame trùng nhau. Thiếu TF, pose cũ hoặc pose
   ngoài vùng bản đồ thì marker không hiện; không nên sửa tọa độ thủ công để
   buộc hiển thị.
   Sau khi gửi lựa chọn, **Chọn điểm hiện tại** phát AUTO qua `/cmd_in` kể cả
   khi chưa có `/odom`; việc đặt pose và đích trên lưới cần `/map` khớp và
   `/odom` mới theo mục 7.1. Nút **Làm mới danh sách** đọc lại filesystem;
   sau khi bấm Dừng Mapping, chờ robot ghi xong YAML/PGM rồi mới làm mới.
   Nút **×** cạnh map mở cảnh báo “Bạn có chắc muốn xóa map TÊN_MAP không?”;
   **Hủy** màu trắng giữ file, **Đồng ý** màu đỏ gửi xóa file trong catalog.
   Nếu backend chỉ đọc bản sao đồng bộ, việc xóa trên HMI không tự xóa file
   gốc ở robot. Xem [quy tắc xóa](OPERATIONS_QUICKSTART.md#xóa-bản-đồ-khỏi-thư-mục).
   Nếu chỉ kiểm camera, bản đồ và telemetry, không bấm các nút điều khiển.
   API `finish_mapping` và route/mission legacy hiện trả `501` vì chưa có
   tích hợp ROS tương ứng; dùng bản đồ thật do robot ghi trong catalog.
   Trong quy trình vận hành được phép,
   nếu thử điều khiển, bật **Bật chế độ manual**, giữ joystick hoặc W/A/S/D,
   rồi nhả: HMI phát lệnh vận tốc 0 nhưng switch vẫn bật để lái tiếp trong thời
   hạn quyền. Tắt switch để về `AUTO`; **Yêu cầu dừng** hoặc Space phát `STOP`.
5. Nếu cần kiểm kỹ, trong DevTools Network: request
   `GET /api/cameras/front/stream` hoặc rear phải trả descriptor `kind=webrtc`;
   `POST https://<IP>:5173/front/whep` hoặc rear phải trả `201`. Khi có
   publisher `/map`, `GET /api/ros-map` trả `status=ready` và
   `GET /api/ros-map/image?revision=...` trả PNG. Hai API map yêu cầu đã đăng
   nhập. Kiểm robot di chuyển/quay: X/Y/yaw ở ô trạng thái thay đổi; marker
   trên bản đồ đổi vị trí/hướng tương ứng nếu TF và map hợp lệ. Trong
   `about:webrtc`/WebRTC internals, ICE remote candidate phải là
   `<IP-UBUNTU>:8189`, có candidate pair được chọn và byte nhận tăng. Không
   chụp/chia sẻ `Authorization`, `grantToken`, cookie hay SDP.
6. Đăng xuất; video phải dừng. Nếu đổi mạng/IP, xem mục 9 rồi đăng nhập lại
   bằng URL mới.

### 7.1. Kiểm gói `/cmd_in` khi chọn vị trí và điểm đích

Chỉ làm bước này khi muốn thử luồng lệnh; chọn điểm đích có thể được bộ xử lý
robot thật tiếp nhận. Trên Ubuntu, mở **terminal kiểm ROS riêng**, dùng cùng
`ROS_DOMAIN_ID`/DDS với Terminal R, rồi bắt đầu nghe **trước khi thao tác**:

```bash
source /opt/ros/jazzy/setup.bash
source /home/vistar/projects/ROBOT_HMI/ros2_ws/install/setup.bash
ros2 interface show robot_hmi_msgs/msg/CmdIn
ros2 topic info /cmd_in -v
ros2 topic echo /cmd_in robot_hmi_msgs/msg/CmdIn
```

`ros2 topic info` phải báo kiểu `robot_hmi_msgs/msg/CmdIn` và publisher
`rosbridge_websocket`. Để `ros2 topic echo` chạy liên tục, không dùng `--once`:
gói `STOP` khi rosbridge mới kết nối có thể xuất hiện trước gói đang cần xem.
Trên NavigationPage `remote`, chọn bản đồ trong **Bản đồ trên robot**, bấm
**Xác nhận chọn bản đồ**, tắt manual và bảo đảm không có phiên mapping/nhiệm
vụ đang chạy. Bản đồ hiện khi `/map` khớp lựa chọn; không cần bấm **Chọn điểm
hiện tại** để mở lưới. Có thể gửi AUTO trước khi có `/odom`; chờ `/odom` mới
trước khi đặt pose trên lưới:

1. Bấm **Chọn điểm hiện tại**: HMI phát ngay một gói AUTO qua `/cmd_in` với
   vận tốc 0, kể cả khi còn chờ `/odom`. Sau khi `/odom` mới đến, nhấn tại vị
   trí ước lượng của robot, kéo theo hướng robot quay rồi thả. Khi UI báo đã
   lưu pose, tìm gói AUTO tiếp theo có
   `mode: AUTO`, `joystick.v_m/v_rad: 0`,
   `original_poss.header.frame_id: map`, stamp khác 0 và
   `original_poss.pose.position.x/y` đúng tọa độ đã chọn. Góc được mã hóa ở
   `original_poss.pose.orientation.z/w` theo `sin(yaw/2)` và `cos(yaw/2)`.
   `target` rỗng sau khi chọn bản đồ mới; chỉ nhận đích mới ở bước 2.
2. Bấm **Chọn điểm đích**, nhấn tại đích trên bản đồ, kéo theo hướng đến rồi
   thả. Sau khi UI báo đã gửi, gói `AUTO` mới phải có `target` gồm **một**
   `PoseStamped` trong frame `map`; `target[0].pose.position.x/y` là tọa độ
   đích, `orientation.z/w` là hướng đích. `original_poss` vẫn chứa vị trí đã
   chọn ở bước 1 và vận tốc vẫn bằng 0. Không cần bấm **Bắt đầu** mission.

Nếu không thấy gói mới, nhìn dòng thông báo dưới hai nút và lọc Network của
browser theo `navigation/original-position` hoặc `navigation/target`. Chỉ
response `200` cùng thông báo đã lưu/đã gửi mới chứng tỏ backend đã gọi
publisher; response `409` kèm mã lỗi nghĩa là gói bị từ chối trước khi phát.
`ROS_UNAVAILABLE` cần kiểm Terminal R và `ROSBRIDGE_URL`; `/odom` không phải
điều kiện để gửi lựa chọn bản đồ hoặc AUTO nhưng cần để hiển thị pose mới;
`MODE_NOT_ALLOWED` cần đưa HMI về `idle`;
`ORIGINAL_POSITION_DURING_MISSION` hoặc `TARGET_DURING_MISSION` cần kết thúc
phiên đang chạy. **`ESTOP_ACTIVE_OR_UNKNOWN` là lỗi của backend cũ**: code
hiện tại không trả mã này khi chọn điểm. Khi gặp nó sau khi đã sửa code, dừng
đúng Terminal A bằng `Ctrl+C`, chạy lại mục 5.3 và tải lại trang; không cần
build lại `robot_hmi_msgs` nếu file `.msg` không đổi. Có thể kiểm PID hiện giữ
cổng backend bằng `ss -ltnp 'sport = :3001'` và thời điểm nó khởi động bằng
`ps -p <PID> -o lstart,cmd`. Không mở thêm backend thứ hai.

### 7.2. Kiểm manual khi nhả joystick

Dùng terminal kiểm ROS ở mục 7.1 và giữ lệnh `ros2 topic echo /cmd_in` chạy.
Khi bật switch manual, gói mới phải có
`mode: MANUAL`, `joystick.v_m: 0`, `joystick.v_rad: 0`. Giữ joystick theo
một hướng: vận tốc tương ứng khác 0. Nhả tay: gói kế tiếp có vận tốc 0,
`mode` vẫn là `MANUAL`, switch trên UI vẫn bật; thử lái lần nữa mà không cần
bật switch lại. Tắt switch: gói `AUTO` với vận tốc 0. Bấm **Yêu cầu dừng**
hoặc Space: gói `STOP` với vận tốc 0. Hãy thực hiện khi robot được phép nhận
lệnh điều khiển.

### 7.3. Hai nút Lên/Xuống và topic `/lift`

Sau khi cập nhật source, khởi động lại backend Terminal A theo mục 5.3 và
tải lại frontend. Với bản production, chạy `npm run build --prefix frontend`
rồi triển khai lại `frontend/dist` theo cách phục vụ hiện có. Không chạy backend
thứ hai. Không cần migration DB, biến môi trường, cổng mới hay build message
mới cho `/lift`; giữ `ROSBRIDGE_URL` và rosbridge Terminal R hiện có. Overlay
`robot_hmi_msgs` vẫn cần cho `/cmd_in` như trước.

Mở terminal cùng ROS_DOMAIN_ID/RMW với rosbridge và quan sát:

```bash
source /opt/ros/jazzy/setup.bash
ros2 interface show std_msgs/msg/String
ros2 topic info /lift -v
ros2 topic echo /lift std_msgs/msg/String
```

Backend tự advertise `/lift` khi kết nối rosbridge. Kiểu phải là
`std_msgs/msg/String`; terminal echo chờ tới khi có người bấm nút, không tự
phát lệnh. Robot chưa có subscriber điều khiển vẫn quan sát được bằng echo.

Khi thiết bị được phép nhận lệnh, đăng nhập và vào **Đi đến đích & trạng thái**.
Bấm **Lên** một lần: echo nhận `data: UP`; bấm **Xuống**: nhận `data: DOWN`.
Không cần bật manual: nâng hạ là module độc lập, không yêu cầu joystick,
camera hoặc `/odom` sẵn sàng, không dùng lease/token của quyền lái.
Biến API web tên `status`; ROS String có trường chuẩn `data`. Request chỉ có
`requestId` và `status`, dùng session/CSRF hiện tại. Backend phải kết nối
rosbridge để gửi lệnh. Không cần giữ nút, không gửi chuỗi JSON và không tự gửi
lại sau reconnect. Thời hạn manual 15 giây không ảnh hưởng nâng hạ.

Trong DevTools, `POST /api/control/lift` trả HTTP 200 và `delivery: "sent"` là
backend đã gửi qua socket, chưa phải robot thực hiện thành công. Không có ACK,
telemetry hay lệnh STOP cho cơ cấu nâng hạ. Nhả nút/tắt manual/nút **Yêu cầu
dừng** không phát lệnh dừng trên `/lift`. Nếu kết quả gửi chưa rõ do mất mạng,
kiểm tra cơ cấu trước khi chủ động gửi lệnh khác.

Hai nút chỉ bị khóa trong lúc gửi request. Nếu HTTP báo `ROS_UNAVAILABLE`,
kiểm rosbridge/ROSBRIDGE_URL; lỗi phiên đăng nhập cần đăng nhập lại. Nếu còn
thấy yêu cầu bật manual hoặc API đòi leaseId/token, khởi động lại backend và
nạp lại frontend mới. Nếu topic không tồn tại, kiểm backend đang chạy source
mới và kết nối rosbridge. Backend không tạo subscriber hay bộ điều khiển cơ
cấu trên robot.

### 7.4. Lấy hàng tự động

Sau khi chạy migration theo mục 3.3, dùng quy trình mục 5 để chạy backend
và frontend mới. Mở `/package` trên cùng địa chỉ HTTPS của HMI, đăng nhập,
chọn và xác nhận bản đồ. Chờ ảnh ROS khớp rồi nhập X, Y theo mét và góc theo
độ. **Lưu vị trí** thêm một mã P mới. Có thể lưu nhiều vị trí trùng tâm.
Nút **Tải lại** đọc danh sách mới nhất, kể cả thay đổi từ tab khác.

Để đi tới một điểm, dùng **Chọn điểm hiện tại** rồi đặt pose và hướng như
trang Điều hướng. Chạm vào khung màu cam, chọn mã nếu có nhiều khung trùng,
đối chiếu tên bản đồ, X, Y và góc rồi bấm **Đồng ý**. Chọn bản đồ và chuẩn bị
pose vẫn có thể phát STOP hoặc AUTO với đích trống theo luồng điều hướng.
Không có lệnh nâng hạ tự động. Nếu mất kết nối khi gửi, kiểm tra robot trước
khi quyết định có gửi một lệnh mới. Sau khi kết nối lại, chọn lại đúng bản đồ.

**Checklist nghiệm thu trên robot khi được phép vận hành**

- [ ] Đăng nhập từ `/package`, tải lại trang, kiểm tra tab và camera. Thử cả
  Điều hướng và Tạo bản đồ, kiểm tra joystick, hiển thị robot và pose ban đầu.
- [ ] Kiểm tra ô trống, số sai, tâm ngoài bản đồ, tọa độ âm, 0 và thập phân.
  Kiểm tra 0°, 90°, 180°, −90° theo +X, +Y, −X, −Y. Với 90° kiểm theta = π/2.
  Kéo, zoom hai ngón, đổi kích thước rồi kiểm tâm và tỷ lệ khung 0,92 × 0,64 m.
- [ ] Xác nhận việc chọn mã khi chồng khung, **Hủy** nhận focus, Escape và chạm
  ra ngoài đóng hộp thoại. Đặt pose, kéo và pinch không chọn nhầm điểm.
- [ ] Đổi A → B → A, mở lại trình duyệt và sau lần khởi động lại hệ thống tiếp
  theo chọn lại bản đồ. Kiểm mã còn nguyên. Xóa có xác nhận chỉ gỡ đúng một
  mã, lỗi xóa giữ nguyên điểm. Bản đồ cùng tên khác nội dung không dùng điểm cũ.
- [ ] Theo dõi `ros2 topic echo /cmd_in robot_hmi_msgs/msg/CmdIn` theo mục 7.1.
  Không có đích khi nhập/lưu/xóa, hủy, tải lại hoặc reconnect. Kiểm tra tab
  khác đổi bản đồ hoặc xóa điểm trong lúc xác nhận. Thử khi đang manual, SLAM,
  nhiệm vụ khác, thiếu pose, thiếu TF cần thiết hoặc mất ROS. Đều phải chặn gửi.
- [ ] Bấm Đồng ý liên tiếp chỉ có một PUT và một gói AUTO mang một đích đúng
  mã, quaternion và hệ map. HMI chỉ xác nhận đã gửi, không tự chuyển điểm
  tiếp theo hoặc phát `/lift`.

## 8. Khi có lỗi, xem theo thứ tự

| Hiện tượng | Kiểm tra đầu tiên | Dừng ở đâu? |
| --- | --- | --- |
| `BACKEND_START_FAILED` | Kiểm `3001` trước: nếu backend cũ đã trả health `200` và đúng IP thì dừng bản cũ hoặc dùng bản đó, không chạy script lần hai. Nếu không, kiểm PostgreSQL, `.env` dev và migration; không in secret. | Terminal A, chưa mở browser. |
| `EADDRINUSE`/port đã dùng | Dịch vụ đã chạy chưa; không khởi động bản thứ hai. | Terminal tương ứng. |
| Rosbridge báo `Address already in use` và thử lại mỗi 5 giây | Chạy `ss -ltnp 'sport = :9090'`, kiểm PID/executable. Đang có một rosbridge hoặc dịch vụ khác giữ cổng; dùng instance đúng đang hoạt động hoặc dừng **đúng tiến trình đó** tại terminal sở hữu. Bản launch mới sẽ tự thử lại; nếu đã nhấn `Ctrl+C` ở Terminal R, chạy lại sau khi cổng trống. Không dùng `pkill`/`fuser -k`. | Terminal R; không dừng backend/camera. |
| Không mở được `https://<IP>:5173` từ máy khác | IP Ubuntu, cùng mạng/route, Wi-Fi client isolation, firewall `5173/tcp`. | Chưa xét camera. |
| `ORIGIN_FORBIDDEN` khi login | URL browser phải trùng `APP_ORIGIN=https://<IP>:5173`; restart backend sau đổi IP. | Đăng nhập. |
| Browser báo lỗi chứng chỉ hoặc camera `NetworkError` | Kiểm chứng chỉ còn hạn/SAN đúng IP và đã tin cậy Origin `5173`. Xem DevTools: WHEP phải gọi `https://<IP>:5173/front/whep` hoặc rear; nếu vẫn gọi `:8889`, backend/Vite đang chạy cấu hình cũ. | Trước WHEP. |
| Vẫn thấy video mẫu hoặc Vite đòi MP4 | Đang chạy checkout/server/build cũ. Kiểm source ROS-only, dừng đúng Terminal A rồi chạy lại và tải lại trang; không tạo thêm demo assets. | Frontend/backend cũ. |
| Camera WHEP `401` | Đã đăng nhập? Backend và callback media còn chạy? Grant còn hạn và đúng camera? | WHEP auth. |
| `CAMERA_WHEP_SIGNALING: CAMERA_WHEP_HTTP_404` | Log `no stream is available on path 'front'` hoặc `rear` nghĩa là MediaMTX chưa nhận luồng RTP. Nếu cùng lúc có `i/o timeout` ở `5004/5006`, kiểm hai topic ảnh có frame mới bằng lệnh mục 4.1 và bộ đếm `sent frames` của gateway; nguồn camera đứng là nguyên nhân đã gặp trên máy này. Nếu có `bind: address already in use`, dùng `ss -ltnup` tìm MediaMTX trùng và dừng đúng bản đó. Sau khi log báo stream online, tải lại UI. | Node camera → gateway → RTP/MediaMTX. |
| WHEP `201` nhưng ICE failed/ô đen | Candidate MediaMTX có IP LAN mới? Máy xem tới được `8189/udp`? Firewall/client isolation? | Đường video, sau signaling. |
| Thiếu `vah264enc`/`h264parse` hoặc không truy cập GPU | Chạy installer đúng Ubuntu 24.04 amd64 rồi `hardware_h264.py`; kiểm driver Intel và quyền render device. Không dùng `gst-inspect` đơn lẻ để kết luận thiếu plugin local. | GPU/plugin. |
| Có RTP nhưng báo VP8 hoặc video không giải mã | Dừng B/C, chạy lại cả hai với config H.264 mới rồi tải lại browser. | Codec RTP/SDP. |
| Nguồn vẫn 30 FPS | Kiểm node đang chạy thuộc workspace nào, `fps` YAML và mặc định C++; build rồi restart đúng node. | Camera source. |
| Test camera báo cổng bận | Dừng B/C, giữ node nguồn; test tự mở gateway riêng. | UDP 5004/5006. |
| Front/rear không online | ROS publisher có hai topic? Gateway counter tăng? Metadata ảnh có đúng `bgr8`/640×360/frame ID? | ROS → gateway → RTP. |
| Có publisher ảnh nhưng MediaMTX vẫn `i/o timeout` | Chạy hai lệnh `ros2 topic echo ... --once --timeout 5` ở mục 4.1. Nếu không có frame, xem log `intel_camera_node` và thiết bị USB; publisher tồn tại không đủ. Gateway `sent frames` đứng yên nghĩa là không có RTP mới cho MediaMTX. | Node camera → gateway. |
| Navigation/Mapping báo chờ `/map` | Chạy `ros2 topic info /map -v`: phải có publisher `nav_msgs/msg/OccupancyGrid` và hai subscriber `robot_hmi_map_raster`; kiểm `ROS_DOMAIN_ID`/DDS và `ROS_MAP_ENABLED=true` nếu không thấy subscriber. | Nguồn ROS → backend. |
| Bấm Dừng mapping nhưng chưa biết robot đã dừng | UI đóng phiên sau `POST /api/mapping/stop`; xem `stopDelivery` trong Network và log listener SLAM trên robot. `sent` chỉ xác nhận gửi tới rosbridge; `unavailable` báo đường gửi chưa sẵn sàng. Thiếu ACK/ID phiên nên không thể xác nhận robot đã lưu xong từ UI. | Browser → backend → rosbridge → listener robot. |
| Bản đồ cũ hoặc PNG lỗi | Kiểm log backend `ROS /map received`, `receivedAgeMs` trong `GET /api/ros-map` và request PNG. Web kiểm metadata khoảng mỗi giây khi tab hiển thị. MappingPage giữ ảnh đã tải trong cùng phiên; sau 3 giây không nhận message hợp lệ, cảnh báo hiện bên dưới. PNG lỗi/chưa tải xong không thay ảnh đang xem. Dừng/đổi phiên/rời trang bỏ ảnh giữ lại. | ROS worker → API → browser. |
| Bản đồ mới chưa xuất hiện trong Navigation | Sau Dừng, chờ robot ghi xong `map.yaml` và `map.pgm`, rồi bấm **Làm mới danh sách**. Kiểm `MAP_CATALOG_ROOT`, quyền đọc thư mục và P5 PGM có đủ raster; danh mục Navigation đọc filesystem robot được mount/sync trên backend. | Robot lưu file → catalog backend. |
| Đã gửi `/selected_map` nhưng vẫn chờ `/map` hoặc `/odom` | Kiểm `ros2 topic echo /selected_map --once`, node robot có subscriber `std_msgs/msg/String`, tên bản đồ gửi đi khớp thư mục trên robot, và nguồn `/map`/`/odom` thật. `/map` phải có lưới và hình học khớp file đã chọn; `/map` cũ không đủ để mở giao diện. Có thể bấm **Chọn điểm hiện tại** để gửi AUTO trước khi có `/odom`, rồi chờ dữ liệu. Source robot đối chiếu 13/11 đã có subscriber nhận tên; kiểm phiên bản node đang chạy theo `readme_ros.md` mục 4.2a. `sent` không phải ACK tải map. | Browser → backend → rosbridge → node robot. |
| API legacy trả `501 ROS_OPERATION_NOT_SUPPORTED` | `finish_mapping`, grid SQL, route/mission chưa tích hợp ROS. Chờ robot ghi YAML/PGM rồi làm mới catalog. | Chức năng chưa hỗ trợ. |
| X/Y/góc quay trống hoặc `/odom` báo cũ | Kiểm publisher `/odom`, Terminal R ở cổng `9090`, `ROSBRIDGE_URL` trong `backend/.env`, `ROS_DOMAIN_ID`/DDS và log kết nối rosbridge. `/odom` phải tới đều trước khi hết hạn 1500 ms. | ROS `/odom` → rosbridge → backend `/ws`. |
| Vận tốc trống/không xác nhận đã dừng | Kiểm `/odom.twist.twist`, header stamp dương/tăng. Hiển thị hết hạn sau 1500 ms; observation control cần dưới 200 ms. Lệnh joystick 0 không chứng minh robot đã dừng. | ROS `/odom` → rosbridge → backend. |
| Ô **Trạng thái:** cạnh camera hiện **Mất tín hiệu** | Kiểm `ros2 topic info /gesture -v`, `ros2 topic echo /gesture --once` và `ros2 topic hz /gesture` theo mục 4.5: cần publisher `std_msgs/msg/Int32` gửi đều, subscriber rosbridge, Terminal R/A cùng ROS domain và WebSocket `/ws` tới browser còn hoạt động. Quá 1000 ms không có message mới sẽ hiện nhãn này. | ROS `/gesture` → rosbridge → backend `/ws` → NavigationPage. |
| Ô **Trạng thái:** hiện **Chưa nhận diện** dù có người trước camera | HMI đã nhận mã `5` từ `gesture_node`; kiểm camera trước và log/điều kiện nhận diện của node nguồn. Chọn Cam sau trên web không đổi nguồn cử chỉ. | `gesture_node` và camera trước. |
| Nhả joystick làm switch manual tắt | Code mới giữ `MANUAL` và gửi vận tốc 0 khi nhả; tải lại trang và xác nhận Terminal A/Vite đang chạy code mới. Nếu tắt sau một khoảng thời gian, kiểm thời hạn quyền 15 giây, camera/trạng thái có còn mới và kết nối control còn hoạt động. Xem mục 7.2. | NavigationPage → control lease → `/cmd_in`. |
| Rosbridge báo không biết kiểu `/cmd_in` | Build `robot_hmi_msgs` ở mục 3.2 rồi source `ROBOT_HMI/ros2_ws/install/setup.bash` trong Terminal R trước khi launch rosbridge hệ thống. | ROS interface → rosbridge. |
| Bấm **Chọn điểm hiện tại/đích** nhưng `/cmd_in` không có gói mới | **Chọn điểm hiện tại** gửi AUTO ngay qua `POST /api/navigation/original-position/prepare`; kéo/thả gửi thêm pose qua `PUT`. **Chọn điểm đích** gửi target sau khi chọn pose. Kiểm trạng thái bên dưới nút, kết nối rosbridge và phiên mapping/mission đang active; backend vừa sửa cần khởi động lại Terminal A. | NavigationPage → API → backend → rosbridge. |
| Có X/Y/góc quay nhưng không thấy marker trên `/map` | So `header.frame_id` của `/odom` với frame của `/map`; nếu khác, kiểm TF `map ← odom` bằng `tf2_echo`. Pose cũ hoặc nằm ngoài lưới cũng không vẽ. | TF/định vị và phạm vi bản đồ. |
| Robot báo `Stale` hoặc health ready `503` | Kiểm nguồn `/odom` và kết nối rosbridge. Health ready hiện chưa phản ánh readiness phần cứng; video chạy không chứng minh ROS/control sẵn sàng. | Nguồn ROS và readiness. |

Đừng giảm kiểm tra Origin, tắt TLS toàn browser, mở backend `3001` ra LAN,
hoặc thêm STUN công cộng chỉ để che một lỗi routing trên mạng nội bộ.

## 9. Khi đổi mạng hoặc IP máy Ubuntu

1. Xem IP mới bằng `ip -br -4 address`; xác nhận máy browser có thể truy cập.
2. Dừng script tổng bằng `Ctrl+C`. Nếu chạy thủ công, dừng Terminal A
   (backend + Vite) và B (MediaMTX); gateway ROS và camera node có thể giữ
   nếu topic vẫn đang chạy.
3. Tạo chứng chỉ **mới** bằng `create_lan_dev_cert.sh <IP-MOI>`; kiểm SAN và
   fingerprint. Chứng chỉ cho IP cũ không tự hợp lệ ở IP mới.
4. Thay `HMI_LAN_IP` khi gọi `tools/run_hmi_stack.sh` rồi chạy lại mục 5.
   Nếu chạy thủ công, thay IP trong cả Terminal A và B rồi mở lại. Vite dev
   server không cần build lại chỉ vì IP đổi.
5. Mở URL mới, chấp nhận chứng chỉ mới sau khi kiểm fingerprint, đăng nhập
   lại, thử cả hai camera, `/map` và `/odom`. Kiểm browser tới `5173/tcp`, `8189/udp`;
   Vite trên Ubuntu phải tới MediaMTX `8889/tcp` tại IP mới. Chỉ đổi IP của
   **máy xem web** thì không cần bước 2–4.

Để hạn chế thay đổi IP, có thể đặt DHCP reservation cho máy Ubuntu trên mạng
thường dùng. Cấu hình hiện tại chọn **một IP LAN**; muốn dùng tên DNS nội bộ
hoặc phục vụ nhiều interface đồng thời cần thiết kế lại chứng chỉ, Origin và
candidate MediaMTX, không chỉ sửa một URL.

## 10. Dừng hệ thống gọn gàng

Đăng xuất HMI, sau đó nhấn `Ctrl+C` trong terminal chạy `run_hmi_stack.sh`.
Script dừng theo thứ tự C → B → A → R → S, chỉ với các tiến trình nó đã mở.
Nếu chạy thủ công, nhấn `Ctrl+C` ở từng terminal theo cùng thứ tự; chỉ dừng
camera node khi bạn sở hữu tiến trình đó và không có ứng dụng khác đang dùng.
Backend có handler shutdown
để đóng socket, thu hồi authority và pool DB; tránh `kill -9` trong thao tác
thông thường. Nếu cần báo lỗi cho người hỗ trợ, gửi lệnh/terminal, HTTP status,
thông báo lỗi đã che secret và IP LAN; không gửi `.env`, mật khẩu, token hoặc
toàn bộ `about:webrtc` chứa ICE credential.

### Tài liệu liên quan

- [Camera gateway](tools/ros-camera/README.md)
- [Luồng bản đồ ROS](tools/ros-map/README.md)
- [Baseline và kết quả tối ưu bước 0–5](OPTIMIZATION_BASELINE.md)
- [Kế hoạch Chặng 10](docs/CHANG_10_ROS_UBUNTU_TRIEN_KHAI.md)
- [Camera node ROS](</home/vistar/projects/ros2_ws/src/camera/README.md>)

Các báo cáo trước 18/11/2026 là lịch sử; nghiệm thu hiện hành dùng nguồn ROS thật.
