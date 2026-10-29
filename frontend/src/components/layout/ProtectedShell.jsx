import AppShell from './AppShell.jsx';
import RobotOperationCoordinator from '../RobotOperationCoordinator.jsx';
import ControlOperationCoordinator from '../ControlOperationCoordinator.jsx';

export default function ProtectedShell() {
  return (
    <RobotOperationCoordinator>
      <ControlOperationCoordinator>
        <AppShell />
      </ControlOperationCoordinator>
    </RobotOperationCoordinator>
  );
}
