import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { ApiError } from '../../data/api';
import { createUser, listUsers, resetUserPassword, updateUser } from '../../data/usersApi';
import {
  canDeactivate,
  canPromote,
  canReactivate,
  canResetPassword,
  passwordChecklist,
  roleLabel,
  sortUsers,
  userErrorMessage,
  userFormFailure,
  usernameError,
} from '../../domain/adminUsers';
import type { AdminRole, AdminUserRow } from '../../domain/adminUsers';
import { validatePassword } from '../../domain/passwordPolicy';
import { AdminGate } from './AdminGate';
import type { AdminSessionUser } from './AdminGate';
import { ConfirmDialog, Modal } from './Modal';
import { Live, Pagination, formatDateTime } from './ui';

const PAGE_SIZE = 20;
import type { Notice } from './ui';

type Confirm = { kind: 'deactivate' | 'reactivate' | 'promote'; user: AdminUserRow };

const errorText = (error: unknown): string => (error instanceof ApiError ? userErrorMessage(error.code) : userErrorMessage(''));

type FormFailure = { field: 'username' | 'password'; message: string };

const formFailure = (error: unknown, form: 'create' | 'reset'): FormFailure =>
  error instanceof ApiError ? userFormFailure(error, form) : { field: form === 'reset' ? 'password' : 'username', message: userErrorMessage('') };

function PasswordField({ id, value, onChange, invalid, describedBy }: { id: string; value: string; onChange: (value: string) => void; invalid: boolean; describedBy: string }) {
  const [visible, setVisible] = useState(false);
  const checklist = passwordChecklist(value);
  return (
    <div className="ad-field">
      <label htmlFor={id}>Contraseña</label>
      <div className="ad-pw">
        <input
          id={id}
          className="ad-input"
          type={visible ? 'text' : 'password'}
          autoComplete="new-password"
          autoCapitalize="off"
          spellCheck={false}
          value={value}
          aria-invalid={invalid ? true : undefined}
          aria-describedby={`${id}-rules ${describedBy}`}
          onChange={(event) => onChange(event.target.value)}
        />
        <button type="button" className="ad-btn" aria-pressed={visible} onClick={() => setVisible((v) => !v)}>
          {visible ? 'Ocultar' : 'Mostrar'}
        </button>
      </div>
      <ul id={`${id}-rules`} className="ad-pw-rules" aria-label="Requisitos de la contraseña">
        {checklist.map((item) => (
          <li key={item.id} data-met={item.met}>
            <span aria-hidden="true">{item.met ? '✓' : '○'}</span> {item.label}
            <span className="visually-hidden"> ({item.met ? 'cumple' : 'falta'})</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function CreateForm({ onCancel, onSubmit }: { onCancel: () => void; onSubmit: (input: { username: string; password: string; role: AdminRole }) => Promise<FormFailure | null> }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<AdminRole>('admin');
  const [error, setError] = useState('');
  const [field, setField] = useState<'username' | 'password' | null>(null);
  const [busy, setBusy] = useState(false);
  const userRef = useRef<HTMLInputElement>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const nameProblem = usernameError(username);
    if (nameProblem) {
      setError(nameProblem);
      setField('username');
      userRef.current?.focus();
      return;
    }
    if (!validatePassword(password).ok) {
      setError('La contraseña todavía no cumple los requisitos de la lista.');
      setField('password');
      document.getElementById('new-user-password')?.focus();
      return;
    }
    setBusy(true);
    const failure = await onSubmit({ username: username.trim(), password, role });
    setBusy(false);
    if (failure) {
      setError(failure.message);
      setField(failure.field);
      if (failure.field === 'password') document.getElementById('new-user-password')?.focus();
      else userRef.current?.focus();
    }
  };

  return (
    <form className="ad-dialog-body" onSubmit={(event) => void submit(event)} noValidate>
      <h2 id="new-user-title">Nuevo usuario</h2>
      <div className="ad-field">
        <label htmlFor="new-user-name">Usuario</label>
        <input
          id="new-user-name"
          ref={userRef}
          className="ad-input"
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          autoFocus
          value={username}
          aria-invalid={field === 'username' ? true : undefined}
          aria-describedby="new-user-error"
          onChange={(event) => {
            setUsername(event.target.value);
            setError('');
            setField(null);
          }}
        />
      </div>
      <PasswordField id="new-user-password" value={password}
        onChange={(value) => {
          setPassword(value);
          setError('');
          setField(null);
        }}
        invalid={field === 'password'} describedBy="new-user-error" />
      <div className="ad-field">
        <label htmlFor="new-user-role">Rol</label>
        <select id="new-user-role" className="ad-select" value={role} onChange={(event) => setRole(event.target.value as AdminRole)}>
          <option value="admin">{roleLabel('admin')}</option>
          <option value="superadmin">{roleLabel('superadmin')}</option>
        </select>
        {role === 'superadmin' && <p className="ad-hint">Un superadministrador puede gestionar usuarios y nunca puede volver a ser administrador.</p>}
      </div>
      <p id="new-user-error" className="ad-error" role="alert">
        {error}
      </p>
      <div className="ad-dialog-actions">
        <button type="button" className="ad-btn" onClick={onCancel}>
          Cancelar
        </button>
        <button type="submit" className="ad-btn" data-kind="primary" disabled={busy} aria-busy={busy || undefined}>
          Crear usuario
        </button>
      </div>
    </form>
  );
}

function ResetForm({ user, onCancel, onSubmit }: { user: AdminUserRow; onCancel: () => void; onSubmit: (password: string) => Promise<FormFailure | null> }) {
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!validatePassword(password).ok) {
      setError('La contraseña todavía no cumple los requisitos de la lista.');
      document.getElementById('reset-password')?.focus();
      return;
    }
    setBusy(true);
    const failure = await onSubmit(password);
    setBusy(false);
    if (failure) {
      setError(failure.message);
      document.getElementById('reset-password')?.focus();
    }
  };

  return (
    <form className="ad-dialog-body" onSubmit={(event) => void submit(event)} noValidate>
      <h2 id="reset-title">Restablecer contraseña de {user.username}</h2>
      <p className="ad-hint">Se cierran las sesiones abiertas de ese usuario y tendrá que entrar con la contraseña nueva.</p>
      <PasswordField id="reset-password" value={password}
        onChange={(value) => {
          setPassword(value);
          setError('');
        }}
        invalid={Boolean(error)} describedBy="reset-error" />
      <p id="reset-error" className="ad-error" role="alert">
        {error}
      </p>
      <div className="ad-dialog-actions">
        <button type="button" className="ad-btn" onClick={onCancel}>
          Cancelar
        </button>
        <button type="submit" className="ad-btn" data-kind="primary" disabled={busy} aria-busy={busy || undefined}>
          Guardar contraseña
        </button>
      </div>
    </form>
  );
}

const CONFIRM_COPY: Record<Confirm['kind'], { title: (name: string) => string; label: string; body: (name: string) => string; done: (name: string) => string }> = {
  deactivate: {
    title: (name) => `Desactivar a ${name}`,
    label: 'Desactivar',
    body: (name) => `${name} no va a poder entrar al panel y se cierran sus sesiones abiertas. Podés reactivarlo cuando quieras.`,
    done: (name) => `${name} quedó desactivado.`,
  },
  reactivate: {
    title: (name) => `Reactivar a ${name}`,
    label: 'Reactivar',
    body: (name) => `${name} va a poder volver a entrar al panel con su contraseña actual.`,
    done: (name) => `${name} quedó reactivado.`,
  },
  promote: {
    title: (name) => `Hacer superadmin a ${name}`,
    label: 'Hacer superadmin',
    body: (name) => `${name} va a poder gestionar usuarios. Esto no se puede deshacer: un superadministrador nunca vuelve a ser administrador.`,
    done: (name) => `${name} ahora es superadministración.`,
  },
};

function Content({ me }: { me: AdminSessionUser }) {
  const [users, setUsers] = useState<AdminUserRow[] | null>(null);
  const [loadError, setLoadError] = useState('');
  const [notice, setNotice] = useState<Notice>(null);
  const [creating, setCreating] = useState(false);
  const [resetting, setResetting] = useState<AdminUserRow | null>(null);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [confirmError, setConfirmError] = useState('');
  const [busy, setBusy] = useState(false);
  const [page, setPage] = useState(1);

  const reload = useCallback(async () => {
    try {
      setUsers(await listUsers());
      setLoadError('');
    } catch (error) {
      setLoadError(errorText(error));
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const sorted = useMemo(() => sortUsers(users ?? []), [users]);
  const totalPages = Math.max(1, Math.ceil(sorted.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pagedUsers = sorted.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);

  const runConfirm = async () => {
    if (!confirm) return;
    const { kind, user } = confirm;
    setBusy(true);
    setConfirmError('');
    try {
      await updateUser(user.id, kind === 'promote' ? { role: 'superadmin' } : { active: kind === 'reactivate' });
      await reload();
      setNotice({ kind: 'ok', text: CONFIRM_COPY[kind].done(user.username) });
      setConfirm(null);
    } catch (error) {
      setConfirmError(errorText(error));
    } finally {
      setBusy(false);
    }
  };

  const closeConfirm = () => {
    setConfirm(null);
    setConfirmError('');
  };

  if (loadError && !users) {
    return (
      <div className="ad-wrap">
        <h1>Usuarios</h1>
        <div className="ad-alert" role="alert">
          {loadError}{' '}
          <button type="button" className="ad-btn" onClick={() => void reload()}>
            Reintentar
          </button>
        </div>
      </div>
    );
  }
  if (!users) return <p className="ad-wrap ad-loading">Cargando…</p>;

  const copy = confirm ? CONFIRM_COPY[confirm.kind] : null;

  return (
    <div className="ad-wrap">
      <div className="ad-head">
        <h1>Usuarios</h1>
        <button type="button" className="ad-btn" data-kind="primary" onClick={() => setCreating(true)}>
          Nuevo usuario
        </button>
      </div>
      <p className="ad-lead">Quién puede entrar al panel. Solo la superadministración ve y gestiona esta sección.</p>
      <Live notice={notice} />
      {loadError && (
        <div className="ad-alert" role="alert">
          {loadError}
        </div>
      )}
      {sorted.length === 0 ? (
        <div className="ad-empty">
          <strong>Todavía no hay usuarios.</strong>
          Creá el primero con el botón &ldquo;Nuevo usuario&rdquo;.
        </div>
      ) : (
        <>
        <ul className="ad-list" aria-label="Usuarios del panel">
          {pagedUsers.map((user) => (
            <li key={user.id} className="ad-card ad-user" data-active={user.active}>
              <div className="ad-user-info">
                <div className="ad-user-main">
                  <span className="ad-user-name">{user.username}</span>
                  {user.id === me.id && <span className="ad-badge">vos</span>}
                  <span className="ad-badge" data-tone={user.role === 'superadmin' ? 'info' : undefined}>
                    {roleLabel(user.role)}
                  </span>
                  <span className="ad-badge" data-tone={user.active ? 'ok' : 'danger'}>
                    {user.active ? 'Activo' : 'Inactivo'}
                  </span>
                </div>
                <span className="meta">Creado el {formatDateTime(user.created_at)}</span>
              </div>
              <div className="ad-user-actions">
                {canPromote(me, user) && (
                  <button type="button" className="ad-btn" aria-label={`Hacer superadmin a ${user.username}`} onClick={() => setConfirm({ kind: 'promote', user })}>
                    Hacer superadmin
                  </button>
                )}
                {canResetPassword(me, user) && (
                  <button type="button" className="ad-btn" aria-label={`Restablecer contraseña de ${user.username}`} onClick={() => setResetting(user)}>
                    Restablecer contraseña
                  </button>
                )}
                {canDeactivate(me, user) && (
                  <button type="button" className="ad-btn" data-kind="danger" aria-label={`Desactivar a ${user.username}`} onClick={() => setConfirm({ kind: 'deactivate', user })}>
                    Desactivar
                  </button>
                )}
                {canReactivate(me, user) && (
                  <button type="button" className="ad-btn" aria-label={`Reactivar a ${user.username}`} onClick={() => setConfirm({ kind: 'reactivate', user })}>
                    Reactivar
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
        <Pagination page={safePage} totalPages={totalPages} total={sorted.length} onPage={setPage} />
        </>
      )}

      <Modal open={creating} onClose={() => setCreating(false)} labelledBy="new-user-title">
        <CreateForm
          onCancel={() => setCreating(false)}
          onSubmit={async (input) => {
            try {
              await createUser(input);
            } catch (error) {
              return formFailure(error, 'create');
            }
            await reload();
            setNotice({ kind: 'ok', text: `Creamos el usuario ${input.username.toLowerCase()}.` });
            setCreating(false);
            return null;
          }}
        />
      </Modal>

      <Modal open={Boolean(resetting)} onClose={() => setResetting(null)} labelledBy="reset-title">
        {resetting && (
          <ResetForm
            user={resetting}
            onCancel={() => setResetting(null)}
            onSubmit={async (password) => {
              try {
                await resetUserPassword(resetting.id, password);
              } catch (error) {
                return formFailure(error, 'reset');
              }
              setNotice({ kind: 'ok', text: `Restablecimos la contraseña de ${resetting.username}.` });
              setResetting(null);
              return null;
            }}
          />
        )}
      </Modal>

      <ConfirmDialog
        open={Boolean(confirm)}
        title={copy && confirm ? copy.title(confirm.user.username) : ''}
        confirmLabel={copy?.label ?? ''}
        busy={busy}
        onConfirm={() => void runConfirm()}
        onClose={closeConfirm}
      >
        <p>{copy && confirm ? copy.body(confirm.user.username) : ''}</p>
        <p className="ad-error" role="alert">
          {confirmError}
        </p>
      </ConfirmDialog>
    </div>
  );
}

function Denied() {
  return (
    <div className="ad-wrap">
      <h1>Usuarios</h1>
      <div className="ad-empty">
        <strong>No tenés permiso para ver esta sección.</strong>
        Solo la superadministración puede gestionar usuarios. Si lo necesitás, pedile acceso a quien administra el panel.
      </div>
    </div>
  );
}

export default function UsersPage() {
  return <AdminGate>{(user) => (user.role === 'superadmin' ? <Content me={user} /> : <Denied />)}</AdminGate>;
}
