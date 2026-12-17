import { lazy, Suspense } from 'react';
import { Navigate, Route, Routes } from 'react-router';
import RequireAuth from './auth/RequireAuth.jsx';
import LoginPage from './pages/LoginPage.jsx';
import MappingPage from './pages/MappingPage.jsx';

const ProtectedShell = lazy(() => import('./components/layout/ProtectedShell.jsx'));
const NavigationPage = lazy(() => import('./pages/NavigationPage.jsx'));
const PackingPage = lazy(() => import('./pages/PackingPage.jsx'));

function LoadingRoute() {
  return <p role="status">Đang tải giao diện…</p>;
}

function DeferredRoute({ children }) {
  return <Suspense fallback={<LoadingRoute />}>{children}</Suspense>;
}

export default function App() {
  return (
    <Routes>
      {/* Route Login công khai, không cần bảo vệ */}
      <Route path="/login" element={<LoginPage />} />

      {/* Nhóm các route yêu cầu đăng nhập */}
      <Route element={<RequireAuth />}>
        <Route
          element={<DeferredRoute><ProtectedShell /></DeferredRoute>}
        >
          <Route index element={<Navigate to="/navigation" replace />} />
          {/* StatusPage đã gộp vào NavigationPage (cửa sổ trạng thái nổi); giữ /status để link cũ không gãy */}
          <Route path="/status" element={<Navigate to="/navigation" replace />} />
          <Route path="/mapping" element={<MappingPage />} />
          <Route path="/navigation" element={<DeferredRoute><NavigationPage /></DeferredRoute>} />
          <Route path="/package" element={<DeferredRoute><PackingPage /></DeferredRoute>} />
          <Route path="/gesture" element={<Navigate to="/navigation" replace />} />
          <Route path="/teleop" element={<Navigate to="/navigation" replace />} />
        </Route>
      </Route>

      {/* Bất kỳ route lạ nào cũng chuyển về /navigation */}
      <Route path="*" element={<Navigate to="/navigation" replace />} />
    </Routes>
  );
}
