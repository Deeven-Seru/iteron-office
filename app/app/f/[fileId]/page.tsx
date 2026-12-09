'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '@clerk/nextjs';
import { OrganizationSwitcher, Show, UserButton } from '@clerk/nextjs';
import { useParams, useRouter } from 'next/navigation';

type Share = {
  shareId: string; granteeType: 'user' | 'organization'; granteeId: string;
  role: 'viewer' | 'editor'; expiresAt?: string | null; createdAt?: string;
};

export default function FilePage() {
  const params = useParams<{ fileId: string }>();
  const fileId = params.fileId;
  const { getToken } = useAuth();
  const router = useRouter();

  const [name, setName] = useState('Document');
  const [role, setRole] = useState<string>('viewer');
  const [editorUrl, setEditorUrl] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [shares, setShares] = useState<Share[]>([]);
  const [granteeType, setGranteeType] = useState<'user' | 'organization'>('user');
  const [granteeId, setGranteeId] = useState('');
  const [shareRole, setShareRole] = useState<'viewer' | 'editor'>('viewer');
  const iframeRef = useRef<HTMLIFrameElement>(null);

  const editorOrigin = useMemo(() => {
    try { return editorUrl ? new URL(editorUrl).origin : ''; } catch { return ''; }
  }, [editorUrl]);

  async function api(path: string, init: RequestInit = {}) {
    const token = await getToken();
    const headers = new Headers(init.headers || {});
    if (token) headers.set('Authorization', `Bearer ${token}`);
    if (init.body) headers.set('Content-Type', 'application/json');
    const res = await fetch(path, { ...init, headers, cache: 'no-store' });
    const payload = await res.json().catch(() => ({})) as { error?: string; [k: string]: unknown };
    if (!res.ok) throw new Error(payload.error || `Request failed (${res.status})`);
    return payload;
  }

  async function openEditor(mode: 'edit' | 'readonly' = 'edit') {
    setBusy(true); setError('');
    try {
      const p = await api('/api/editor-token', { method: 'POST', body: JSON.stringify({ fileId, mode }) });
      setEditorUrl(String(p.editorUrl || ''));
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not open document'); }
    finally { setBusy(false); }
  }

  const loadMeta = useCallback(async () => {
    try {
      const p = await api('/api/files'); const list = (p.files as Array<{ fileId: string; name: string; role: string }>) || [];
      const found = list.find((f) => f.fileId === fileId);
      if (!found) throw new Error('file not found or no access');
      setName(found.name); setRole(found.role || 'viewer');
      if (found.role === 'owner') await loadShares();
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not load file'); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fileId]);

  async function loadShares() {
    try { const p = await api(`/api/files/${fileId}/share`); setShares((p.shares as Share[]) || []); }
    catch { /* only owner */ }
  }

  useEffect(() => { loadMeta(); }, [loadMeta]);

  // coolwsd postMessage — verify `origin`, never trust `event.source` alone.
  useEffect(() => {
    if (!editorOrigin) return;
    function onMessage(event: MessageEvent) {
      if (event.origin !== editorOrigin) return;
      let data: { MessageId?: string; Values?: { NewName?: string; [k: string]: unknown } } = {};
      try { data = typeof event.data === 'string' ? JSON.parse(event.data) : event.data || {}; } catch { return; }
      const id = data.MessageId || '';
      if (id === 'App_TokenExpired') {
        // Re-request a short-lived token; documents are not unsaved-checked here.
        void openEditor();
      } else if (id === 'App_Saved' || id === 'App_SaveAs' || id === 'App_SaveAsReplace') {
        setNotice('Saved'); setTimeout(() => setNotice(''), 1800);
      } else if (id === 'File_Rename' && data.Values?.NewName) {
        setName(String(data.Values.NewName));
      } else if (id === 'UI_Close') {
        router.push('/');
      } else if (id === 'Document_Loaded') {
        setNotice('Ready'); setTimeout(() => setNotice(''), 1500);
      }
    }
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editorOrigin, fileId]);

  async function addShare() {
    if (!granteeId.trim()) return;
    setBusy(true); setError('');
    try {
      await api(`/api/files/${fileId}/share`, {
        method: 'POST',
        body: JSON.stringify({ granteeType, granteeId: granteeId.trim(), role: shareRole }),
      });
      setGranteeId(''); await loadShares();
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not share'); }
    finally { setBusy(false); }
  }

  async function revoke(shareId: string) {
    try { await api(`/api/files/${fileId}/share?shareId=${encodeURIComponent(shareId)}`, { method: 'DELETE' }); await loadShares(); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not revoke'); }
  }

  return (
    <main className="editor-shell">
      <header className="editor-topbar">
        <div className="editor-left"><a href="/" aria-label="Back">←</a><strong>{name}</strong><small>{role}</small></div>
        <div className="editor-right">
          {notice && <span className="notice">{notice}</span>}
          {!editorUrl ? <button disabled={busy} onClick={() => openEditor(role === 'viewer' ? 'readonly' : 'edit')}>Open</button> : null}
          <Show when="signed-in"><OrganizationSwitcher /><UserButton /></Show>
        </div>
      </header>

      {error && <p className="error banner" role="alert">{error}</p>}

      <div className="editor-layout">
        <section className="editor-frame-wrap">
          {editorUrl ? (
            <iframe
              ref={iframeRef}
              title={name}
              src={editorUrl}
              allow="clipboard-read; clipboard-write; fullscreen"
              allowFullScreen
              referrerPolicy="no-referrer"
            />
          ) : (
            <div className="editor-empty"><h2>Open {name}</h2><button disabled={busy} onClick={() => openEditor(role === 'viewer' ? 'readonly' : 'edit')}>Open document</button></div>
          )}
        </section>

        {role === 'owner' && (
          <aside className="share-panel">
            <h2>Sharing</h2>
            <p>Share with a Clerk <b>user id</b>, or your organization id.</p>
            <label>Principal type
              <select value={granteeType} onChange={(e) => setGranteeType(e.target.value as 'user' | 'organization')}>
                <option value="user">User</option><option value="organization">Organization</option>
              </select>
            </label>
            <label>{granteeType === 'user' ? 'Clerk user id' : 'Organization id'}
              <input value={granteeId} onChange={(e) => setGranteeId(e.target.value)} placeholder={granteeType === 'user' ? 'user_...' : 'org_...'} />
            </label>
            <label>Role
              <select value={shareRole} onChange={(e) => setShareRole(e.target.value as 'viewer' | 'editor')}>
                <option value="viewer">Viewer</option><option value="editor">Editor</option>
              </select>
            </label>
            <button disabled={busy || !granteeId.trim()} onClick={addShare}>Share</button>
            <ul>
              {shares.length === 0 ? <li className="empty">No shares yet.</li> : shares.map((s) => (
                <li key={s.shareId}>
                  <span><b>{s.granteeId}</b><small>{s.granteeType} · {s.role}</small></span>
                  <button aria-label="Revoke" onClick={() => revoke(s.shareId)}>×</button>
                </li>
              ))}
            </ul>
          </aside>
        )}
      </div>
    </main>
  );
}
