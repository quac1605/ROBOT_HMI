/**
 * backend/src/ros/rosbridgeCmdInPublisher.js
 *
 * PHÁT GÓI /cmd_in (ROS 2: robot_hmi_msgs/msg/CmdIn) QUA KẾT NỐI rosbridge DÙNG CHUNG.
 *
 * rosbridge phải chạy trong terminal đã source ros2_ws/install/setup.bash, nếu không
 * nó không biết kiểu robot_hmi_msgs/msg/CmdIn và từ chối advertise.
 *
 * Gói phát lúc mất kết nối bị bỏ, không xếp hàng. Mỗi lần mở kết nối mới,
 * phát STOP với target rỗng; không phát lại mode, vận tốc hay đích cũ.
 * Phải tạo trước client.start() vì topic được advertise lúc mở kết nối.
 */
import { CMD_IN_TOPIC, CMD_IN_ROS_TYPE, buildCmdInMessage, toRosCmdIn } from '@robot-hmi/contracts/cmdIn';

export function createRosbridgeCmdInPublisher({ client, onReconnect = null }) {
    let disposed = false;

    client.advertise(CMD_IN_TOPIC, {
        type: CMD_IN_ROS_TYPE,
        onReconnect: () => {
            if (disposed) return null;
            onReconnect?.();
            return buildCmdInMessage({ mode: 'STOP' });
        },
    });

    return {
        publish(message) {
            if (disposed) return false;
            return client.publish(CMD_IN_TOPIC, toRosCmdIn(message));
        },
        // Client thuộc runtime (dùng chung với rosStatusService), publisher không đóng nó.
        dispose() { disposed = true; },
    };
}
