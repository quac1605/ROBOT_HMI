/** No simulated success for operations without a robot feedback contract. */
export function unsupportedRosOperation() {
    throw Object.assign(new Error('ROS_OPERATION_NOT_SUPPORTED'), {
        code: 'ROS_OPERATION_NOT_SUPPORTED', status: 501,
    });
}
