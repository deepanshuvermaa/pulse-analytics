import { Routes, Route, Navigate } from 'react-router-dom';
import { lazy, Suspense, useState, useEffect } from 'react';
import { api } from './api';

// Each page is its own chunk: the landing page should not download the dashboard.
const Landing = lazy(() => import('./pages/Landing'));
const Auth = lazy(() => import('./pages/Auth'));
const Projects = lazy(() => import('./pages/Projects'));
const Dashboard = lazy(() => import('./pages/Dashboard'));
const CreateProject = lazy(() => import('./pages/CreateProject'));
const Admin = lazy(() => import('./pages/Admin'));
const Share = lazy(() => import('./pages/Share'));
const Reset = lazy(() => import('./pages/Reset'));

export default function App() {
  const [user, setUser] = useState<any>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const token = api.getToken();
    if (token) {
      // Always fetch fresh user data from server
      api.me()
        .then(data => {
          if (data?.user) { setUser(data.user); localStorage.setItem('pulse_user', JSON.stringify(data.user)); }
          else { api.clearTokens(); localStorage.removeItem('pulse_user'); }
          setLoading(false);
        })
        .catch(() => setLoading(false));
    } else { setLoading(false); }
  }, []);

  function handleAuth(userData: any) {
    setUser(userData);
    localStorage.setItem('pulse_user', JSON.stringify(userData));
  }

  function handleLogout() {
    api.logout();
    setUser(null);
    localStorage.removeItem('pulse_user');
  }

  if (loading) return null;

  return (
    <Suspense fallback={null}>
    <Routes>
      {/* Public shared dashboards need no session at all. */}
      <Route path="/share/:slug" element={<Share />} />
      <Route path="/" element={user ? <Navigate to="/projects" /> : <Landing />} />
      <Route path="/login" element={user ? <Navigate to="/projects" /> : <Auth mode="login" onAuth={handleAuth} />} />
      <Route path="/reset" element={<Reset />} />
      <Route path="/signup" element={user ? <Navigate to="/projects" /> : <Auth mode="signup" onAuth={handleAuth} />} />
      <Route path="/projects" element={user ? <Projects user={user} onLogout={handleLogout} /> : <Navigate to="/login" />} />
      <Route path="/dashboard/:id" element={user ? <Dashboard user={user} onLogout={handleLogout} /> : <Navigate to="/login" />} />
      <Route path="/create-project" element={user ? <CreateProject user={user} /> : <Navigate to="/login" />} />
      <Route path="/admin" element={user?.role === 'admin' ? <Admin onLogout={handleLogout} /> : <Navigate to="/" />} />
    </Routes>
    </Suspense>
  );
}
