'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { Navbar } from '@/components/Navbar';
import { Footer } from '@/components/Footer';
import {
  DEFAULT_PROFILE,
  PROFILE_AVATARS,
  SUBTITLE_DEFAULTS,
  profileInitials,
  useProfile,
  type SubtitleDefault,
  type MotionPreference,
  type LibraryView,
  type LibrarySort,
} from '@/context/ProfileContext';
import { useLanguage } from '@/context/LanguageContext';
import { useWatchlist } from '@/context/WatchlistContext';
import type { PlaybackPosition } from '@/context/WatchlistContext';
import type { MediaItem } from '@/types/media';

const SETTINGS_TABS = [
  ['profile', 'Profile'],
  ['playback', 'Playback'],
  ['appearance', 'Appearance'],
  ['library', 'Library'],
  ['language', 'Language'],
  ['data', 'Your data'],
] as const;
type SettingsTab = (typeof SETTINGS_TABS)[number][0];

export default function AccountSettingsPage() {
  const { profile, updateProfile } = useProfile();
  const { languages, code, setLanguage } = useLanguage();
  const {
    watchlist,
    savedItems,
    watchProgress,
    playbackPositions,
    clearWatchlist,
    clearWatchProgress,
    restoreLibraryData,
  } = useWatchlist();
  const [draft, setDraft] = useState(profile);
  const [notice, setNotice] = useState('');
  const [activeSection, setActiveSection] = useState<SettingsTab>('profile');

  useEffect(() => {
    setDraft(profile);
  }, [profile]);
  useEffect(() => {
    const syncTab = () => {
      const id = window.location.hash.slice(1);
      setActiveSection(SETTINGS_TABS.find(([tab]) => tab === id)?.[0] || 'profile');
    };
    syncTab();
    window.addEventListener('hashchange', syncTab);
    window.addEventListener('popstate', syncTab);
    return () => {
      window.removeEventListener('hashchange', syncTab);
      window.removeEventListener('popstate', syncTab);
    };
  }, []);
  const dirty = JSON.stringify(draft) !== JSON.stringify(profile);

  const saveProfile = (event: React.FormEvent) => {
    event.preventDefault();
    if (!draft.name.trim()) return;
    updateProfile({ ...draft, name: draft.name.trim() });
    setNotice('Profile settings saved.');
  };

  const restoreTabDefaults = () => {
    setDraft((current) => {
      switch (activeSection) {
        case 'profile':
          return { ...current, name: DEFAULT_PROFILE.name, avatar: DEFAULT_PROFILE.avatar };
        case 'playback':
          return {
            ...current,
            autoplayNext: DEFAULT_PROFILE.autoplayNext,
            defaultVolume: DEFAULT_PROFILE.defaultVolume,
            subtitleDefault: DEFAULT_PROFILE.subtitleDefault,
          };
        case 'appearance':
          return { ...current, motion: DEFAULT_PROFILE.motion };
        case 'library':
          return {
            ...current,
            libraryView: DEFAULT_PROFILE.libraryView,
            librarySort: DEFAULT_PROFILE.librarySort,
          };
        default:
          return current;
      }
    });
    setNotice('Tab defaults loaded. Save to apply.');
  };

  const exportData = () => {
    const data = new Blob(
      [
        JSON.stringify(
          {
            version: 1,
            exportedAt: new Date().toISOString(),
            profile,
            language: code,
            library: savedItems,
            watchProgress,
            playbackPositions,
          },
          null,
          2,
        ),
      ],
      { type: 'application/json' },
    );
    const url = URL.createObjectURL(data);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'tea-plus-data.json';
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const importData = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const input = event.currentTarget;
    const file = input.files?.[0];
    if (!file) return;
    try {
      if (file.size > 10 * 1024 * 1024) throw new Error('Backup files must be 10 MB or smaller.');
      const parsed: unknown = JSON.parse(await file.text());
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('This backup is not a Tea+ data file.');
      }
      const backup = parsed as Record<string, unknown>;
      if (backup.version !== 1) {
        throw new Error('This backup version is not supported.');
      }
      if (!Array.isArray(backup.library)) throw new Error('The backup library is invalid.');
      const library = backup.library;
      if (
        library.some((item) => {
          if (!item || typeof item !== 'object' || Array.isArray(item)) return true;
          const record = item as Record<string, unknown>;
          return (
            typeof record.id !== 'string' ||
            typeof record.title !== 'string' ||
            !['movie', 'tv'].includes(String(record.type)) ||
            typeof record.year !== 'number' ||
            typeof record.tmdbId !== 'number' ||
            typeof record.rating !== 'string' ||
            typeof record.duration !== 'string' ||
            typeof record.synopsis !== 'string' ||
            typeof record.backdropUrl !== 'string' ||
            typeof record.posterUrl !== 'string' ||
            !Array.isArray(record.genre) ||
            !record.genre.every((genre: unknown) => typeof genre === 'string')
          );
        })
      ) {
        throw new Error('One or more library entries are invalid.');
      }
      const language = typeof backup.language === 'string' ? backup.language : code;
      if (!languages.some((item) => item.code === language)) throw new Error('The backup language is invalid.');

      const cleanProgress: Record<string, number> = {};
      if (backup.watchProgress && typeof backup.watchProgress === 'object' && !Array.isArray(backup.watchProgress)) {
        for (const [id, value] of Object.entries(backup.watchProgress)) {
          if (id.length <= 200 && typeof value === 'number' && Number.isFinite(value)) {
            cleanProgress[id] = Math.max(0, Math.min(100, value));
          }
        }
      }
      const cleanPositions: Record<string, PlaybackPosition> = {};
      if (
        backup.playbackPositions &&
        typeof backup.playbackPositions === 'object' &&
        !Array.isArray(backup.playbackPositions)
      ) {
        for (const [id, value] of Object.entries(backup.playbackPositions)) {
          if (!value || typeof value !== 'object') continue;
          const position = value as Record<string, unknown>;
          if (
            id.length <= 200 &&
            typeof position.time === 'number' &&
            Number.isFinite(position.time) &&
            typeof position.duration === 'number' &&
            Number.isFinite(position.duration) &&
            position.duration > 0 &&
            typeof position.season === 'number' &&
            Number.isFinite(position.season) &&
            typeof position.episode === 'number' &&
            Number.isFinite(position.episode)
          ) {
            cleanPositions[id] = position as unknown as PlaybackPosition;
          }
        }
      }
      const importedProfile =
        backup.profile && typeof backup.profile === 'object' && !Array.isArray(backup.profile)
          ? (backup.profile as typeof profile)
          : profile;
      if (!window.confirm(`Replace this browser's settings and library with ${library.length} backup titles?`)) {
        return;
      }
      updateProfile(importedProfile);
      setLanguage(language);
      restoreLibraryData(library as MediaItem[], cleanProgress, cleanPositions);
      setNotice('Backup restored on this device.');
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not restore that backup.');
    } finally {
      input.value = '';
    }
  };

  return (
    <div className="account-page">
      <Navbar watchlistCount={watchlist.length} />
      <main className="account-main">
        <div className="account-heading">
          <p className="account-kicker">Tea+ account</p>
          <h1>Account &amp; settings</h1>
          <p>Personalize your profile and viewing preferences on this device.</p>
        </div>
        <div className="account-layout">
          <nav className="account-nav" aria-label="Settings sections">
            {SETTINGS_TABS.map(([id, label]) => (
              <a
                key={id}
                href={`#${id}`}
                aria-current={activeSection === id ? 'page' : undefined}
                onClick={(event) => {
                  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                  event.preventDefault();
                  if (activeSection !== id) window.history.pushState(null, '', `#${id}`);
                  setActiveSection(id);
                  setNotice('');
                }}
              >
                {label}
              </a>
            ))}
            <Link href="/subscription">Subscription</Link>
          </nav>
          <div className="account-sections">
            <form onSubmit={saveProfile}>
              {activeSection === 'profile' && (
                <section id="profile" className="account-card">
                  <div className="account-card-title">
                    <div className={`account-avatar profile-color-${draft.avatar}`}>
                      {profileInitials(draft.name) || '?'}
                    </div>
                    <div>
                      <h2>Profile</h2>
                      <p>Choose how your profile appears in Tea+.</p>
                    </div>
                  </div>
                  <label className="account-field">
                    Display name
                    <input
                      required
                      maxLength={60}
                      value={draft.name}
                      onChange={(e) => {
                        setDraft({ ...draft, name: e.target.value });
                        setNotice('');
                      }}
                    />
                  </label>
                  <fieldset className="account-avatars">
                    <legend>Avatar color</legend>
                    <div className="account-avatar-options">
                      {PROFILE_AVATARS.map((avatar) => (
                        <label
                          key={avatar}
                          className={`account-avatar-option profile-color-${avatar}`}
                          title={avatar}
                        >
                          <input
                            type="radio"
                            name="avatar"
                            value={avatar}
                            checked={draft.avatar === avatar}
                            onChange={() => {
                              setDraft({ ...draft, avatar });
                              setNotice('');
                            }}
                          />
                          <span className="sr-only">{avatar}</span>
                        </label>
                      ))}
                    </div>
                  </fieldset>
                </section>
              )}
              {activeSection === 'playback' && (
                <section id="playback" className="account-card">
                  <h2>Playback</h2>
                  <p>Set defaults for the video player.</p>
                  <label className="account-toggle">
                    <span>
                      <strong>Play next episode</strong>
                      <small>Continue automatically when an episode ends.</small>
                    </span>
                    <input
                      type="checkbox"
                      checked={draft.autoplayNext}
                      onChange={(e) => {
                        setDraft({ ...draft, autoplayNext: e.target.checked });
                        setNotice('');
                      }}
                    />
                  </label>
                  <label className="account-field">
                    Default volume <span>{Math.round(draft.defaultVolume * 100)}%</span>
                    <input
                      type="range"
                      min="0"
                      max="1"
                      step="0.05"
                      value={draft.defaultVolume}
                      onChange={(e) => {
                        setDraft({ ...draft, defaultVolume: Number(e.target.value) });
                        setNotice('');
                      }}
                    />
                  </label>
                  <label className="account-field">
                    Preferred subtitles
                    <select
                      value={draft.subtitleDefault}
                      onChange={(e) => {
                        setDraft({ ...draft, subtitleDefault: e.target.value as SubtitleDefault });
                        setNotice('');
                      }}
                    >
                      {SUBTITLE_DEFAULTS.map((lang) => (
                        <option key={lang} value={lang}>
                          {
                            {
                              off: 'Off',
                              en: 'English',
                              es: 'Spanish',
                              hi: 'Hindi',
                              ur: 'Urdu',
                              ar: 'Arabic',
                              fr: 'French',
                            }[lang]
                          }
                        </option>
                      ))}
                    </select>
                    <small>Applied when the source includes a matching subtitle track.</small>
                  </label>
                </section>
              )}
              {activeSection === 'appearance' && (
                <section id="appearance" className="account-card">
                  <h2>Appearance</h2>
                  <p>Adjust motion throughout Tea+.</p>
                  <label className="account-field">
                    Motion effects
                    <select
                      value={draft.motion}
                      onChange={(e) => {
                        setDraft({ ...draft, motion: e.target.value as MotionPreference });
                        setNotice('');
                      }}
                    >
                      <option value="system">Follow device preference</option>
                      <option value="reduced">Reduce motion</option>
                      <option value="full">Full motion</option>
                    </select>
                  </label>
                </section>
              )}
              {activeSection === 'library' && (
                <section id="library" className="account-card">
                  <h2>Library</h2>
                  <p>Choose how your library opens by default.</p>
                  <label className="account-field">
                    Default view
                    <select
                      value={draft.libraryView}
                      onChange={(e) => {
                        setDraft({ ...draft, libraryView: e.target.value as LibraryView });
                        setNotice('');
                      }}
                    >
                      <option value="grid">Grid</option>
                      <option value="showcase">List</option>
                    </select>
                  </label>
                  <label className="account-field">
                    Default sort
                    <select
                      value={draft.librarySort}
                      onChange={(e) => {
                        setDraft({ ...draft, librarySort: e.target.value as LibrarySort });
                        setNotice('');
                      }}
                    >
                      <option value="recent">Recently added</option>
                      <option value="rating">Highest rated</option>
                      <option value="year">Release year</option>
                      <option value="alphabetical">Title A–Z</option>
                    </select>
                  </label>
                </section>
              )}
              {['profile', 'playback', 'appearance', 'library'].includes(activeSection) && (
                <div className="account-actions">
                  <button
                    className="account-primary"
                    type="submit"
                    disabled={!dirty || !draft.name.trim()}
                  >
                    Save settings
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setDraft(profile);
                      setNotice('Changes discarded.');
                    }}
                    disabled={!dirty}
                  >
                    Discard changes
                  </button>
                  <button type="button" onClick={restoreTabDefaults}>
                    Restore tab defaults
                  </button>
                  <span role="status">{notice}</span>
                </div>
              )}
            </form>
            {activeSection === 'language' && (
              <section id="language" className="account-card">
                <h2>Language</h2>
                <p>
                  Choose your preferred language for catalog titles and descriptions where
                  available.
                </p>
                <label className="account-field">
                  Preferred language
                  <select value={code} onChange={(e) => setLanguage(e.target.value)}>
                    {languages.map((language) => (
                      <option key={language.code} value={language.code}>
                        {language.native} · {language.english}
                      </option>
                    ))}
                  </select>
                </label>
                <small>Language changes are saved automatically.</small>
              </section>
            )}
            {activeSection === 'data' && (
              <section id="data" className="account-card">
                <h2>Your data</h2>
                <p>Your profile and library are stored in this browser.</p>
                <div className="account-data-actions">
                  <Link href="/library">Open library ({watchlist.length})</Link>
                  <button type="button" onClick={exportData}>
                    Export data
                  </button>
                  <label className="account-data-import">
                    Import backup
                    <input type="file" accept="application/json,.json" onChange={importData} />
                  </label>
                  <span role="status">{notice}</span>
                  <button
                    type="button"
                    disabled={!Object.keys(watchProgress).length}
                    onClick={() => {
                      if (window.confirm('Clear all saved viewing progress on this device?'))
                        clearWatchProgress();
                    }}
                  >
                    Clear viewing progress
                  </button>
                  <button
                    type="button"
                    disabled={!watchlist.length}
                    onClick={() => {
                      if (window.confirm('Clear all titles from your library on this device?'))
                        clearWatchlist();
                    }}
                  >
                    Clear library
                  </button>
                </div>
              </section>
            )}
          </div>
        </div>
      </main>
      <Footer />
    </div>
  );
}
