# Kiểm chứng C + D bằng camera thật — 18/11/2026

Máy: Intel Core Ultra 5 125U, Intel Graphics/i915, Ubuntu 24.04,
GStreamer 1.24.2, Intel iHD 24.1.0, ROS 2 Jazzy, MediaMTX v1.21.2.
Hai RealSense D435i thực tế hỗ trợ 640×360 @ 15 FPS và đều khởi động
thành công ở BGR8/640×360/15 FPS sau khi build gói `camera` ở Release.

Plugin VA/H.264 được lấy từ gói Ubuntu trong runtime riêng của gateway;
không thay driver/gói hệ thống. `vainfo` xác nhận H.264 constrained-baseline
với VAEntrypointEncSlice. Pipeline dùng `vah264enc`, không encoder CPU dự phòng.

## Bài kiểm tra ảnh thật 15 giây

`source /opt/ros/jazzy/setup.bash` rồi chạy
`python3 tools/ros-camera/verify_camera_live.py --seconds 15`
với node camera thật đang hoạt động. Gateway production được test khởi động.
FPS dưới đây đo theo khoảng nhận frame đầu/cuối; thời gian khởi động gateway
nằm trong cửa sổ test nên số frame RTP thấp hơn số frame ROS.

| Chỉ số | Camera trước (front) | Camera sau (rear) |
| --- | ---: | ---: |
| Frame ROS nhận được | 205 | 206 |
| FPS ROS đo được | 13,66 | 13,79 |
| FPS RTP đo được | 13,52 | 13,75 |
| Frame RTP nhận được | 169 | 172 |
| Frame H.264 giải mã được | 169 | 172 |
| Gián đoạn sequence RTP trên loopback | 0 | 0 |

Cả hai luồng có SPS/PPS/IDR, giải mã bằng `vah264dec`, đúng
constrained-baseline và 640×360. FPS cấu hình là 15; đây không phải cam kết
15 ảnh/giây trong mọi điều kiện tải. Ảnh/video tạm được xóa khi test kết thúc.

Sau đó chạy gateway và MediaMTX với cấu hình production hiện tại. MediaMTX
báo cả `front` và `rear`: `stream is available and online, 1 track (H264)`.
TLS/signaling khởi động trên 127.0.0.1:8889, ICE UDP 8189. Không thay auth.

## Mẫu CPU 5 giây

Đo chênh lệch user+system CPU ticks trong `/proc`, sau khi pipeline khởi động.
**100% tương đương một CPU logic hoạt động hết thời gian**, không phải 100%
của toàn máy. Không chạy trình nhận/giải mã của bài test ở bước đo này.

| Tiến trình | CPU |
| --- | ---: |
| Node nguồn, cả hai camera | 5,4% |
| Gateway Python, cả hai camera | 8,4% |
| GStreamer encoder trước | 7,4% |
| GStreamer encoder sau | 7,6% |
| MediaMTX, chưa có người xem | 0,8% |

Đây là mẫu ngắn khi **không chạy SLAM, không có `/odom`, không mở UI**.
Không có phép đo VP8 trước thay đổi trong cùng điều kiện để suy ra phần trăm
CPU tiết kiệm. Chưa kiểm chứng WebRTC trên trình duyệt/LAN, chất lượng ảnh
khi robot di chuyển, độ trễ từ cảm biến, hay tần số `/odom` tại motion planner.
Cần đo tiếp các chỉ số đó khi toàn bộ stack robot hoạt động.

Build C++ thành công; kiểm tra cú pháp Python/Bash, YAML và `git diff --check`
đạt. Khi GPU bị sandbox che, preflight trả lỗi thay vì dùng CPU. Các tiến
trình camera/gateway/MediaMTX dùng để test đã được dừng sau kiểm chứng.
