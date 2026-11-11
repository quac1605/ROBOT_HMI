// utils/motionAdmissionGate.js
export function createMotionAdmissionGate() {
    let epoch = 0;
    let locked = false;
    let mappingRestartAllowed = false;

    const fail = () => {
        throw Object.assign(
            new Error('MOTION_ADMISSION_BLOCKED'),
            { code: 'MOTION_ADMISSION_BLOCKED' },
        );
    };

    return {
        // Gọi ở đầu createMission / activateMap để lấy ticket TRƯỚC await
        enter() {
            if (locked) fail();
            return epoch;
        },

        // A Stop without fresh odometry keeps motion admission locked. A new
        // zero-velocity SLAM request may still be dispatched after the old
        // mapping session has been closed and STOP has been attempted.
        enterMappingStart() {
            if (locked && !mappingRestartAllowed) fail();
            return epoch;
        },

        // Gọi SAU mỗi await và ngay TRƯỚC khi claim robot state
        // Nếu stop đã chạy trong lúc đang await → throw
        assert(ticket) {
            if (locked || ticket !== epoch) fail();
        },

        assertMappingStart(ticket) {
            if (ticket !== epoch || (locked && !mappingRestartAllowed)) fail();
        },

        // Gọi khi bắt đầu requestStop
        // Tăng epoch để tất cả ticket cũ trở thành stale
        beginStop() {
            locked = true;
            mappingRestartAllowed = false;
            return ++epoch;
        },

        allowMappingRestart(ticket) {
            if (ticket !== epoch || !locked) return false;
            mappingRestartAllowed = true;
            return true;
        },

        // Gọi sau khi stop observation xác nhận
        confirmStop(ticket) {
            if (ticket !== epoch) return false;
            locked = false;
            mappingRestartAllowed = false;
            return true;
        },

        // Chỉ gọi tại auth lifecycle (logout/login) sau khi timer đã bị hủy
        reset() {
            epoch += 1;
            locked = false;
            mappingRestartAllowed = false;
        },
    };
}
