'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { Footer } from '@/components/Footer';
import { Navbar } from '@/components/Navbar';

type MediaFile = {
  filename: string;
  size: number;
  modifiedAt: string;
  contentType: string;
};

function formatBytes(bytes: number): string {
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(0)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
}

export default function LocalMediaPage() {
  const [files, setFiles] = useState<MediaFile[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [token, setToken] = useState('');
  const [unlocked, setUnlocked] = useState(false);
  const [transcode, setTranscode] = useState(false);
  const [loading, setLoading] = useState(false);
  const [notice, setNotice] = useState('');

  const loadFiles = useCallback(async () => {
    setLoading(true);
    try {
      const response = await fetch('/api/media', { cache: 'no-store' });
      const data = await response.json();
      if (response.status === 401) {
        setUnlocked(false);
        setFiles([]);
      } else if (!response.ok) {
        setNotice(data.error || 'Local media could not be loaded.');
      } else {
        const nextFiles = Array.isArray(data.files) ? (data.files as MediaFile[]) : [];
        setFiles(nextFiles);
        setUnlocked(true);
        setSelected((current) => (current && nextFiles.some((file) => file.filename === current) ? current : null));
        setNotice('');
      }
    } catch {
      setNotice('Tea+ could not reach the local media service.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadFiles();
  }, [loadFiles]);

  const selectedFile = useMemo(
    () => files.find((file) => file.filename === selected) || null,
    [files, selected],
  );
  const mediaPath = selectedFile ? `/api/media/${encodeURIComponent(selectedFile.filename)}` : '';
  const playbackUrl = transcode && mediaPath ? `/api/transcode?url=${encodeURIComponent(mediaPath)}` : mediaPath;

  const unlock = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setNotice('');
    setLoading(true);
    try {
      const response = await fetch('/api/media/session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Could not unlock local media.');
      setToken('');
      await loadFiles();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not unlock local media.');
    } finally {
      setLoading(false);
    }
  };

  const lock = async () => {
    await fetch('/api/media/session', { method: 'DELETE' }).catch(() => undefined);
    setUnlocked(false);
    setFiles([]);
    setSelected(null);
    setTranscode(false);
  };

  return (
    <div className="account-page">
      <Navbar watchlistCount={0} />
      <main className="account-main">
        <header className="account-heading">
          <p className="account-kicker">Tea+ on this device</p>
          <h1>Local media</h1>
          <p>Browse and play video files from your configured media folder.</p>
        </header>
        <div className="account-layout">
          <nav className="account-nav" aria-label="Media navigation">
            <Link href="/library">Library</Link>
            <Link href="/browse">Explore catalog</Link>
            {unlocked && (
              <button type="button" onClick={() => void lock()}>
                Lock local media
              </button>
            )}
          </nav>
          <section className="account-sections">
            {!unlocked ? (
              <div className="account-card">
                <h2>Unlock your media folder</h2>
                <p>Enter the access token configured by the Tea+ server administrator.</p>
                <form onSubmit={unlock} className="account-form">
                  <label>
                    Access token
                    <input
                      type="password"
                      autoComplete="current-password"
                      value={token}
                      onChange={(event) => setToken(event.target.value)}
                      required
                    />
                  </label>
                  <button type="submit" disabled={loading}>
                    {loading ? 'Unlocking…' : 'Unlock folder'}
                  </button>
                </form>
              </div>
            ) : (
              <div className="account-card">
                <div className="account-card-title">
                  <div>
                    <h2>Your videos</h2>
                    <p>{files.length} files found in the configured folder.</p>
                  </div>
                  <button type="button" onClick={() => void loadFiles()} disabled={loading}>
                    Refresh
                  </button>
                </div>
                {selectedFile && (
                  <div style={{ margin: '1.25rem 0' }}>
                    <h3>{selectedFile.filename}</h3>
                    <video
                      key={`${selectedFile.filename}:${transcode ? 'transcode' : 'direct'}`}
                      controls
                      playsInline
                      preload="metadata"
                      src={playbackUrl}
                      style={{ display: 'block', width: '100%', maxHeight: '70vh', background: '#000' }}
                    />
                    <label style={{ display: 'inline-flex', gap: '.5rem', alignItems: 'center', marginTop: '.75rem' }}>
                      <input
                        type="checkbox"
                        checked={transcode}
                        onChange={(event) => setTranscode(event.target.checked)}
                      />
                      Transcode for browser compatibility (requires FFmpeg)
                    </label>
                  </div>
                )}
                {files.length ? (
                  <div style={{ display: 'grid', gap: '.5rem' }}>
                    {files.map((file) => (
                      <button
                        key={file.filename}
                        type="button"
                        className="account-data-actions"
                        onClick={() => {
                          setSelected(file.filename);
                          setTranscode(false);
                        }}
                        aria-pressed={selected === file.filename}
                        style={{ display: 'flex', justifyContent: 'space-between', textAlign: 'left' }}
                      >
                        <span>{file.filename}</span>
                        <span>{formatBytes(file.size)}</span>
                      </button>
                    ))}
                  </div>
                ) : (
                  <p>No supported videos were found in this folder.</p>
                )}
              </div>
            )}
            {notice && <p role="status" className="account-card">{notice}</p>}
          </section>
        </div>
      </main>
      <Footer />
    </div>
  );
}
