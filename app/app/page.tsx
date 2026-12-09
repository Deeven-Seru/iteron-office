'use client';

import { useCallback, useEffect, useState } from 'react';
import { useAuth } from '@clerk/nextjs';
import { OrganizationSwitcher, Show, SignInButton, SignUpButton, UserButton } from '@clerk/nextjs';
import { useRouter } from 'next/navigation';

type FileItem = {
  fileId: string; name: string; mime: string; size: number; version: number;
  updatedAt: string; role?: string; ownerId: string;
};

const BLANK = [
  { type: '.docx', label: 'Document', hint: 'Word-compatible' },
  { type: '.xlsx', label: 'Spreadsheet', hint: 'Excel-compatible' },
  { type: '.pptx', label: 'Presentation', hint: 'PowerPoint-compatible' },
  { type: '.odt', label: 'ODT', hint: 'OpenDocument text' },
  { type: '.ods', label: 'ODS', hint: 'OpenDocument sheet' },
  { type: '.odp', label: 'ODP', hint: 'OpenDocument slides' },
];

const ACCEPT = '.doc,.docx,.xls,.xlsx,.ppt,.pptx,.odt,.ods,.odp,.txt,.md,.csv,.pdf';

export default function Dashboard() {
  const { getToken, isSignedIn } = useAuth();
  const router = useRouter();
  const [files, setFiles] = useState<FileItem[]>([]);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function api(path: string, init: RequestInit = {}) {
    const token = await getToken();
    const headers = new Headers(init.headers || {});
    if (token) headers.set('Authorization', `Bearer ${token}`);
    if (!(init.body instanceof FormData) && init.body) headers.set('Content-Type', 'application/json');
    const res = await fetch(path, { ...init, headers, cache: 'no-store' });
    const payload = await res.json().catch(() => ({})) as { error?: string; [k: string]: unknown };
    if (!res.ok) throw new Error(payload.error || `Request failed (${res.status})`);
    return payload;
  }

  const load = useCallback(async () => {
    if (!isSignedIn) return;
    try { const p = await api('/api/files'); setFiles((p.files as FileItem[]) || []); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not load files'); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isSignedIn]);

  useEffect(() => { load(); }, [load]);

  async function create(type: string) {
    setBusy(true); setError('');
    try {
      const base = name.trim() || 'Untitled';
      const title = base.toLowerCase().endsWith(type) ? base.slice(0, -type.length) : base;
      const p = await api('/api/files', { method: 'POST', body: JSON.stringify({ name: title, type }) });
      router.push(`/f/${(p.file as FileItem).fileId}`);
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not create'); }
    finally { setBusy(false); }
  }

  async function upload(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]; if (!file) return;
    setBusy(true); setError('');
    try {
      const form = new FormData(); form.set('file', file); form.set('name', file.name);
      const p = await api('/api/files/upload', { method: 'POST', body: form });
      router.push(`/f/${(p.file as FileItem).fileId}`);
    } catch (e) { setError(e instanceof Error ? e.message : 'Upload failed'); }
    finally { setBusy(false); event.target.value = ''; }
  }

  return (
    <main className="shell">
      <header className="topbar">
        <a className="brand" href="https://iteron.deeven.me" aria-label="Iteron Office">
          <img src="https://iteron.deeven.me/assets/logo-white.svg" alt="Iteron Office" width="150" height="60" />
        </a>
        <Show when="signed-in">
          <div className="account"><OrganizationSwitcher /><UserButton /></div>
        </Show>
      </header>

      <Show when="signed-out">
        <section className="hero-auth">
          <h1>Your office, in the browser.</h1>
          <p>Documents, spreadsheets, presentations, sharing and real-time editing — in one workspace.</p>
          <div className="actions"><SignInButton mode="modal" /><SignUpButton mode="modal" /></div>
        </section>
      </Show>

      <Show when="signed-in">
        <section className="workspace">
          <div className="title-row"><div><h1>Documents</h1><p>Create, upload, edit and share.</p></div></div>
          {error && <p className="error" role="alert">{error}</p>}

          <div className="create-panel">
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Document name" aria-label="Document name" />
            <div className="template-grid">
              {BLANK.map((t) => (
                <button key={t.type} disabled={busy} onClick={() => create(t.type)}>
                  <strong>{t.label}</strong><small>{t.hint}</small>
                </button>
              ))}
            </div>
            <label className="upload">
              <span>Upload a file</span>
              <input type="file" accept={ACCEPT} disabled={busy} onChange={upload} />
              <small>DOCX, XLSX, PPTX, ODF, PDF, CSV, text · up to 100 MB</small>
            </label>
          </div>

          <div className="file-list">
            {files.length === 0 ? <p className="empty">No documents yet. Create or upload one.</p> : files.map((file) => (
              <button className="file-row" key={file.fileId} onClick={() => router.push(`/f/${file.fileId}`)}>
                <span className="file-icon" aria-hidden="true">{file.name.split('.').pop()?.slice(0, 4).toUpperCase() || 'DOC'}</span>
                <span className="file-name"><strong>{file.name}</strong><small>Version {file.version} · {formatSize(file.size)} · {file.role || 'member'}</small></span>
                <span className="file-date">{new Date(file.updatedAt).toLocaleDateString()}</span>
              </button>
            ))}
          </div>
        </section>
      </Show>
    </main>
  );
}

function formatSize(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / 1024 / 1024).toFixed(1)} MB`;
}
