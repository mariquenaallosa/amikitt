import { useEffect, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { apiFetch, apiSend } from '../../data/api';
import { roleLabel } from '../../domain/adminUsers';

export type AdminSessionUser = { id: string; username: string; role: 'admin' | 'superadmin' };
type Children = ReactNode | ((user: AdminSessionUser) => ReactNode);

/** Server-backed admin authentication gate. The session cookie is HttpOnly. */
export function AdminGate({ children }: { children: Children }) {
  const [state, setState] = useState<'checking' | 'locked' | 'open'>('checking');
  const [user, setUser] = useState<AdminSessionUser | null>(null);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    void apiFetch<{ user: AdminSessionUser }>('/api/auth/session')
      .then(({ user: currentUser }) => {
        setUser(currentUser);
        setState('open');
      })
      .catch(() => setState('locked'));
  }, []);

  // Lets the server-rendered nav show superadmin-only links (see `[data-requires]` in admin.css),
  // and hides the whole nav until there is a session.
  useEffect(() => {
    if (user) {
      document.documentElement.dataset.role = user.role;
      delete document.documentElement.dataset.locked;
    } else {
      delete document.documentElement.dataset.role;
      document.documentElement.dataset.locked = 'true';
    }
  }, [user]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError('');
    try {
      const { user: currentUser } = await apiSend<{ user: AdminSessionUser }>('/api/auth/login', 'POST', { username, password });
      setUser(currentUser);
      setPassword('');
      setState('open');
    } catch {
      setPassword('');
      setError('Usuario o contraseña incorrectos. Probá de nuevo.');
    }
  };

  const logout = async () => {
    try {
      await apiSend('/api/auth/logout', 'POST');
      setUser(null);
      setState('locked');
    } catch {
      setError('No pudimos cerrar la sesión. Probá de nuevo.');
    }
  };

  if (state === 'checking') return <p className="ad-wrap ad-loading">Cargando…</p>;
  if (state === 'open' && user) {
    return (
      <>
        <div className="ad-wrap ad-session-wrap">
          <p className="ad-session">
            <span>Sesión: <strong>{user.username}</strong> · {roleLabel(user.role)}</span>
            <button type="button" className="ad-btn" onClick={() => void logout()}>Salir</button>
          </p>
        </div>
        {typeof children === 'function' ? children(user) : children}
      </>
    );
  }

  return (
    <form className="gate" onSubmit={(event) => void submit(event)} noValidate>
      <h1>Entrar al panel</h1>
      <p className="ad-hint">Ingresá con tu usuario y contraseña de administración.</p>
      <div className="ad-field">
        <label htmlFor="admin-username">Usuario</label>
        <input id="admin-username" className="ad-input" autoComplete="username" autoFocus value={username} onChange={(event) => setUsername(event.target.value)} />
      </div>
      <div className="ad-field">
        <label htmlFor="admin-password">Contraseña</label>
        <input id="admin-password" className="ad-input" type="password" autoComplete="current-password" value={password} aria-invalid={error ? true : undefined} aria-describedby={error ? 'admin-login-error' : undefined} onChange={(event) => setPassword(event.target.value)} />
        <p id="admin-login-error" className="ad-error" role="alert">{error}</p>
      </div>
      <button type="submit" className="ad-btn" data-kind="primary">Entrar</button>
    </form>
  );
}
