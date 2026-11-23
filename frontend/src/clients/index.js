import { createHttpWsRobotClient } from './httpWsRobotClient.js';

const mode = import.meta.env.VITE_ROBOT_CLIENT ?? 'remote';
if (mode !== 'remote') {
  throw new Error('HMI chỉ hỗ trợ VITE_ROBOT_CLIENT=remote và dữ liệu ROS 2 từ robot.');
}

export const robotClient = createHttpWsRobotClient();
