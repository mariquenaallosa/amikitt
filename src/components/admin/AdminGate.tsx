import { useEffect, useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { apiFetch, apiSend } from '../../data/api';
import { roleLabel } from '../../domain/adminUsers';

export type AdminSessionUser = { id: string; username: string; role: 'admin' | 'superadmin' };
type Children = ReactNode | ((user: AdminSessionUser) => ReactNode);

const iconProps = {
  width: 20,
  height: 20,
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 2,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
  'aria-hidden': true,
  focusable: false,
};

function UserIcon() {
  return (
    <svg viewBox="0 0 24 24" {...iconProps}>
      <circle cx="12" cy="8" r="3.5" />
      <path d="M4.5 20c.8-3.6 3.9-5.5 7.5-5.5s6.7 1.9 7.5 5.5" />
    </svg>
  );
}

function LockIcon() {
  return (
    <svg viewBox="0 0 24 24" {...iconProps}>
      <rect x="5" y="11" width="14" height="9" rx="2" />
      <path d="M8 11V8a4 4 0 0 1 8 0v3" />
    </svg>
  );
}

function EyeIcon({ off = false }: { off?: boolean }) {
  return (
    <svg viewBox="0 0 24 24" {...iconProps}>
      <path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z" />
      <circle cx="12" cy="12" r="3" />
      {off && <path d="M4 4l16 16" />}
    </svg>
  );
}

/** IPS-style user chip: avatar initials in the header, menu with role + Salir. */
function UserMenu({ user, onLogout }: { user: AdminSessionUser; onLogout: () => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (!ref.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div className="ad-user-menu" ref={ref}>
      <button
        type="button"
        className="ad-avatar-btn"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Sesión de ${user.username}`}
        onClick={() => setOpen((value) => !value)}
      >
        <span className="ad-avatar" aria-hidden="true">{user.username.slice(0, 1).toUpperCase()}</span>
      </button>
      {open && (
        <div className="ad-user-panel" role="menu">
          <p className="ad-user-panel-name">{user.username}</p>
          <p className="ad-user-panel-role">{roleLabel(user.role)}</p>
          <button
            type="button"
            className="ad-btn ad-user-logout"
            onClick={() => {
              setOpen(false);
              onLogout();
            }}
          >
            Salir
          </button>
        </div>
      )}
    </div>
  );
}

/** Server-backed admin authentication gate. The session cookie is HttpOnly. */
export function AdminGate({ children }: { children: Children }) {
  const [state, setState] = useState<'checking' | 'locked' | 'open'>('checking');
  const [user, setUser] = useState<AdminSessionUser | null>(null);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [headerSlot, setHeaderSlot] = useState<HTMLElement | null>(null);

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

  useEffect(() => {
    setHeaderSlot(document.getElementById('ad-session-slot'));
  }, []);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      const { user: currentUser } = await apiSend<{ user: AdminSessionUser }>('/api/auth/login', 'POST', { username, password });
      setUser(currentUser);
      setPassword('');
      setState('open');
    } catch {
      setPassword('');
      setError('Usuario o contraseña incorrectos. Probá de nuevo.');
    } finally {
      setSubmitting(false);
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
        {headerSlot && createPortal(<UserMenu user={user} onLogout={() => void logout()} />, headerSlot)}
        {typeof children === 'function' ? children(user) : children}
      </>
    );
  }

  return (
    <div className="ad-login">
      <div className="ad-login-strip" aria-hidden="true">
        <span className="ad-login-logo ad-login-logo--strip">AmiKit</span>
      </div>
      <div className="ad-login-formwrap">
        <form className="gate ad-login-form" onSubmit={(event) => void submit(event)} noValidate>
          <div className="ad-login-row">
            <h1>Iniciar sesión</h1>
            <p className="ad-login-welcome">
              Bienvenido a <strong>AmiKit Administración</strong>
            </p>
            <p className="ad-hint">Ingresá tus datos para entrar al panel.</p>
          </div>
          <div className="ad-field ad-login-row">
            <label htmlFor="admin-username">Usuario</label>
            <div className="ad-input-wrap">
              <span className="ad-input-icon" aria-hidden="true"><UserIcon /></span>
              <input id="admin-username" className="ad-input ad-input--icon" autoComplete="username" autoFocus value={username} onChange={(event) => setUsername(event.target.value)} />
            </div>
          </div>
          <div className="ad-field ad-login-row">
            <label htmlFor="admin-password">Contraseña</label>
            <div className="ad-input-wrap">
              <span className="ad-input-icon" aria-hidden="true"><LockIcon /></span>
              <input
                id="admin-password"
                className="ad-input ad-input--icon ad-input--eye"
                type={showPassword ? 'text' : 'password'}
                autoComplete="current-password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                aria-invalid={error ? true : undefined}
                aria-describedby={error ? 'admin-login-error' : undefined}
              />
              <button
                type="button"
                className="ad-eye-btn"
                aria-label={showPassword ? 'Ocultar clave' : 'Mostrar clave'}
                aria-pressed={showPassword}
                onClick={() => setShowPassword((value) => !value)}
              >
                <EyeIcon off={showPassword} />
              </button>
            </div>
            <p id="admin-login-error" className="ad-error" role="alert">{error}</p>
          </div>
          <button type="submit" className="ad-btn ad-login-row" data-kind="primary" disabled={submitting} aria-busy={submitting || undefined}>
            {submitting ? 'Entrando…' : 'Entrar'}
          </button>
          <img className="ad-login-photo-mobile" src="/img/kit-box-avocado-sunscreen-perfume.jpg" alt="" width="960" height="1280" />
        </form>
      </div>
      <p className="ad-login-foot">AmiKit · Posadas, Misiones</p>
      <div className="ad-login-brand" aria-hidden="true">
        <img className="ad-login-bg" src="/img/kit-box-avocado-sunscreen-perfume.jpg" alt="" width="960" height="1280" />
        <span className="ad-login-logo ad-login-brand-logo">AmiKit</span>
      </div>
    </div>
  );
}
