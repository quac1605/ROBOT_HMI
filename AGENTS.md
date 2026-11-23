# Nguồn dữ liệu vận hành và kiểm thử

Theo yêu cầu người dùng ngày 18/11/2026, ROBOT_HMI chỉ chạy với dữ liệu ROS 2
thực tế nhận từ robot.

- Không thêm lại mock client/adapter, telemetry tự sinh, bản đồ mẫu, video demo,
  mô phỏng chuyển động, đường đi hoặc kết quả nhiệm vụ.
- Frontend chỉ dùng remote; backend dùng `ROBOT_ADAPTER=ros`, camera ROS/WHEP
  và `/map` từ rclpy. Không fallback sang dữ liệu giả khi thiếu hoặc mất ROS.
- Pose và vận tốc đo đến từ `/odom`; `/cmd_in` là lệnh, không phải phản hồi đo.
  Thiếu vận tốc đo trả `null`, không tự trả zero hoặc xác nhận đã dừng.
- Chưa có contract ACK/action feedback thì báo chưa hỗ trợ; không suy ra robot
  hoàn thành nhiệm vụ hay lưu bản đồ từ việc gửi lệnh hoặc hết thời gian.
- Kiểm thử hành vi bằng `npm run test:ros-live --prefix backend`. Bài test chỉ
  subscribe topic thật, không publish dữ liệu mẫu hay lệnh điều khiển. Không có
  dữ liệu robot phải báo chưa kiểm chứng, không đổi sang fixture để đạt test.
- Build/lint/kiểm tra cú pháp vẫn được chạy độc lập với robot. Test fixture cũ
  không phải bằng chứng nghiệm thu cho phiên bản ROS-only.
- Giữ dữ liệu DB, bản đồ robot, tài khoản và cấu hình bí mật hiện có khi sửa mã.
