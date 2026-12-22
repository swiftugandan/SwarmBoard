import React, { useEffect, useState } from 'react';
import { Check, Copy, Pencil, Plus, Trash2, UserCheck, X } from 'lucide-react';
import type { ActorKind, ActorProfile } from '@swarm/types';
import {
  ApiError,
  createProfile,
  deleteProfile,
  updateProfile,
  type AvatarPresetsResponse,
} from '../../lib/api';
import { ActorAvatar } from '../common/ActorAvatar';

interface ProfilesSectionProps {
  profiles: ActorProfile[];
  avatarPresets: AvatarPresetsResponse | null;
  activeHumanId: string;
  onChangeActiveHuman: (humanId: string) => void;
  onProfilesChanged: (profiles: ActorProfile[]) => void;
}

interface EditorState {
  mode: 'create' | 'edit';
  id: string;
  kind: ActorKind;
  name: string;
  handle: string;
  role: string;
  avatarUrl: string;
  model: string;
  specialty: string;
}

export const ProfilesSection: React.FC<ProfilesSectionProps> = ({
  profiles,
  avatarPresets,
  activeHumanId,
  onChangeActiveHuman,
  onProfilesChanged,
}) => {
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [editorError, setEditorError] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  useEffect(() => {
    if (!editor) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setEditor(null);
        setEditorError(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [editor]);

  const humans = profiles.filter((p) => p.kind === 'human');
  const agents = profiles.filter((p) => p.kind === 'agent');

  const openCreate = (kind: ActorKind) => {
    const defaultAvatar =
      kind === 'human'
        ? avatarPresets?.human[0]?.url ?? ''
        : avatarPresets?.agent[0]?.url ?? '';
    setFeedback(null);
    setEditorError(null);
    setEditor({
      mode: 'create',
      id: '',
      kind,
      name: '',
      handle: '',
      role: kind === 'human' ? 'Engineer' : 'Autonomous Agent',
      avatarUrl: defaultAvatar,
      model: '',
      specialty: '',
    });
  };

  const openEdit = (profile: ActorProfile) => {
    setFeedback(null);
    setEditorError(null);
    setEditor({
      mode: 'edit',
      id: profile.id,
      kind: profile.kind,
      name: profile.name,
      handle: profile.handle,
      role: profile.role,
      avatarUrl: profile.avatarUrl,
      model: profile.model ?? '',
      specialty: profile.specialty ?? '',
    });
  };

  const handleCopyId = (id: string) => {
    navigator.clipboard?.writeText(id).catch(() => {});
    setCopiedId(id);
    setTimeout(() => {
      setCopiedId((prev) => (prev === id ? null : prev));
    }, 1400);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editor || !editor.name.trim()) return;
    setBusy(true);
    setFeedback(null);
    setEditorError(null);
    try {
      if (editor.mode === 'create') {
        const res = await createProfile({
          id: editor.id.trim() || undefined,
          kind: editor.kind,
          name: editor.name.trim(),
          handle: editor.handle.trim() || undefined,
          role: editor.role.trim() || undefined,
          avatarUrl: editor.avatarUrl.trim() || undefined,
          model: editor.kind === 'agent' ? editor.model.trim() || undefined : undefined,
          specialty: editor.kind === 'agent' ? editor.specialty.trim() || undefined : undefined,
        });
        onProfilesChanged(res.profiles);
        setFeedback({ ok: true, text: `Created ${res.profile.name} (${res.profile.id}).` });
      } else {
        const res = await updateProfile(editor.id, {
          name: editor.name.trim(),
          handle: editor.handle.trim(),
          role: editor.role.trim(),
          avatarUrl: editor.avatarUrl.trim(),
          model: editor.kind === 'agent' ? editor.model.trim() : undefined,
          specialty: editor.kind === 'agent' ? editor.specialty.trim() : undefined,
        });
        onProfilesChanged(res.profiles);
        setFeedback({ ok: true, text: `Updated ${res.profile.name}.` });
      }
      setEditor(null);
    } catch (err) {
      setEditorError(err instanceof ApiError ? err.message : 'Could not save profile.');
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (profile: ActorProfile) => {
    setBusy(true);
    setFeedback(null);
    setConfirmDeleteId(null);
    try {
      const res = await deleteProfile(profile.id);
      onProfilesChanged(res.profiles);
      if (profile.kind === 'human' && profile.id === activeHumanId) {
        const nextHuman = res.profiles.find((p) => p.kind === 'human');
        if (nextHuman) onChangeActiveHuman(nextHuman.id);
      }
      setFeedback({ ok: true, text: `Removed ${profile.name} (${profile.id}).` });
    } catch (err) {
      setFeedback({
        ok: false,
        text: err instanceof ApiError ? err.message : 'Could not remove profile.',
      });
    } finally {
      setBusy(false);
    }
  };

  const renderGroup = (title: string, subtitle: string, kind: ActorKind, list: ActorProfile[]) => (
    <div className="divide-y divide-slate-100">
      <div className="px-6 py-3 bg-slate-50/70 flex items-center justify-between gap-3">
        <div>
          <h3 className="text-xs font-semibold text-slate-800">{title}</h3>
          <p className="text-[11px] text-slate-500">{subtitle}</p>
        </div>
        <button
          type="button"
          onClick={() => openCreate(kind)}
          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900/20 cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>Add {kind === 'human' ? 'Human' : 'Agent'}</span>
        </button>
      </div>

      {list.map((p) => {
        const isActiveHuman = p.kind === 'human' && p.id === activeHumanId;
        const canDelete = list.length > 1;
        return (
          <div
            key={p.id}
            className="px-6 py-3.5 flex items-center justify-between gap-4 hover:bg-slate-50/50 transition-colors"
          >
            <div className="flex items-center gap-3 min-w-0">
              <ActorAvatar profile={p} size="lg" />
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-xs font-semibold text-slate-900 truncate">{p.name}</span>
                  <span className="text-[11px] text-slate-500">{p.role}</span>
                  <button
                    type="button"
                    onClick={() => handleCopyId(p.id)}
                    title="Copy profile ID"
                    className="inline-flex items-center gap-1 text-[11px] font-mono text-slate-400 hover:text-slate-800 cursor-pointer"
                  >
                    <span>{p.id}</span>
                    {copiedId === p.id ? (
                      <Check className="w-3 h-3 text-emerald-600" />
                    ) : (
                      <Copy className="w-3 h-3" />
                    )}
                  </button>
                </div>
                <div className="text-[11px] text-slate-500 truncate mt-0.5">
                  {p.kind === 'agent'
                    ? p.specialty || 'General-purpose workspace agent'
                    : p.handle}
                  {p.kind === 'agent' && p.model && (
                    <span className="font-mono text-slate-400"> · {p.model}</span>
                  )}
                </div>
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {p.kind === 'human' && (
                <button
                  type="button"
                  onClick={() => onChangeActiveHuman(p.id)}
                  disabled={isActiveHuman}
                  className={`inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium rounded-md transition-colors cursor-pointer ${
                    isActiveHuman
                      ? 'text-emerald-700 bg-emerald-50 cursor-default'
                      : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
                  }`}
                >
                  {isActiveHuman && <UserCheck className="w-3 h-3" />}
                  <span>{isActiveHuman ? 'Active' : 'Act as'}</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => openEdit(p)}
                className="p-1.5 text-slate-400 hover:text-slate-900 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900/20 cursor-pointer"
                title={`Edit ${p.name}`}
                aria-label={`Edit ${p.name}`}
              >
                <Pencil className="w-3.5 h-3.5" />
              </button>

              {canDelete &&
                (confirmDeleteId === p.id ? (
                  <div className="flex items-center gap-1 ml-1">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleDelete(p)}
                      className="px-2 py-1 text-[11px] font-semibold text-white bg-rose-600 rounded hover:bg-rose-700 disabled:opacity-40 cursor-pointer"
                    >
                      Remove
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteId(null)}
                      className="px-1.5 py-1 text-[11px] font-medium text-slate-500 hover:text-slate-900 cursor-pointer"
                    >
                      Cancel
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setConfirmDeleteId(p.id)}
                    className="p-1.5 text-slate-400 hover:text-rose-600 disabled:opacity-40 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900/20 cursor-pointer"
                    title={`Remove ${p.name}`}
                    aria-label={`Remove ${p.name}`}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                ))}
            </div>
          </div>
        );
      })}
    </div>
  );

  const presetsForEditor = editor
    ? editor.kind === 'human'
      ? avatarPresets?.human ?? []
      : avatarPresets?.agent ?? []
    : [];

  return (
    <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
      <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between gap-4">
        <div>
          <h2 className="text-sm font-semibold text-slate-900">Team &amp; Agent Profiles</h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Stable IDs, display names, specialties, and avatars for humans and autonomous agents.
          </p>
        </div>
        {feedback && (
          <span
            className={`text-xs font-medium ${feedback.ok ? 'text-emerald-700' : 'text-rose-700'}`}
          >
            {feedback.text}
          </span>
        )}
      </div>

      <div className="divide-y divide-slate-200">
        {renderGroup(
          'Humans',
          'Attribute task ownership, steering notes, and merge approvals to a real team member.',
          'human',
          humans
        )}
        {renderGroup(
          'Agents',
          'Assign specialized agents to tasks with their own ID, avatar, focus, and optional model.',
          'agent',
          agents
        )}
      </div>

      {/* Create / Edit Profile Modal */}
      {editor && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/40 flex items-center justify-center p-4"
          onClick={() => setEditor(null)}
        >
          <div
            role="dialog"
            aria-modal="true"
            className="w-full max-w-lg bg-white rounded-xl border border-slate-200 shadow-lg p-6 space-y-5"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-base font-semibold text-slate-900">
                  {editor.mode === 'create'
                    ? `Add ${editor.kind === 'human' ? 'Human' : 'Agent'} Profile`
                    : `Edit ${editor.name}`}
                </h3>
                {editor.mode === 'edit' && (
                  <p className="text-xs font-mono text-slate-500 mt-0.5">{editor.id}</p>
                )}
              </div>
              <button
                type="button"
                onClick={() => setEditor(null)}
                className="p-1.5 text-slate-400 hover:text-slate-700 rounded-md cursor-pointer"
                aria-label="Close modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSave} className="space-y-4">
              {editorError && (
                <div className="px-3 py-2 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-800">
                  {editorError}
                </div>
              )}

              {/* Avatar Picker */}
              <div className="space-y-2">
                <label className="block text-xs font-medium text-slate-700">Avatar</label>
                <div className="flex items-center gap-3 flex-wrap">
                  {presetsForEditor.map((preset) => {
                    const selected = editor.avatarUrl === preset.url;
                    return (
                      <button
                        key={preset.url}
                        type="button"
                        onClick={() => setEditor({ ...editor, avatarUrl: preset.url })}
                        className={`p-0.5 rounded-full transition-all cursor-pointer ${
                          selected
                            ? 'ring-2 ring-slate-900 ring-offset-2'
                            : 'opacity-75 hover:opacity-100'
                        }`}
                        title={preset.label}
                      >
                        <img
                          src={preset.url}
                          alt={preset.label}
                          className="w-10 h-10 rounded-full object-cover"
                        />
                      </button>
                    );
                  })}
                </div>
                <input
                  type="text"
                  value={editor.avatarUrl}
                  onChange={(e) => setEditor({ ...editor, avatarUrl: e.target.value })}
                  placeholder="Or paste an https:// avatar image URL..."
                  className="w-full px-3 py-1.5 text-xs font-mono border border-slate-200 rounded-lg text-slate-800 placeholder:text-slate-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900/20"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div className="space-y-1">
                  <label className="block text-xs font-medium text-slate-700">Display Name</label>
                  <input
                    type="text"
                    required
                    maxLength={80}
                    value={editor.name}
                    onChange={(e) => setEditor({ ...editor, name: e.target.value })}
                    placeholder={editor.kind === 'human' ? 'e.g., Jordan Lee' : 'e.g., Orion'}
                    className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900/20"
                  />
                </div>

                <div className="space-y-1">
                  <label className="block text-xs font-medium text-slate-700">Role</label>
                  <input
                    type="text"
                    maxLength={60}
                    value={editor.role}
                    onChange={(e) => setEditor({ ...editor, role: e.target.value })}
                    placeholder={editor.kind === 'human' ? 'Staff Engineer' : 'Performance Agent'}
                    className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900/20"
                  />
                </div>

                <div className="space-y-1">
                  <label className="block text-xs font-medium text-slate-700">Handle</label>
                  <input
                    type="text"
                    maxLength={32}
                    value={editor.handle}
                    onChange={(e) => setEditor({ ...editor, handle: e.target.value })}
                    placeholder={editor.kind === 'human' ? '@jordan' : '@orion'}
                    className="w-full px-3 py-2 text-xs font-mono border border-slate-200 rounded-lg text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900/20"
                  />
                </div>

                {editor.mode === 'create' && (
                  <div className="space-y-1">
                    <label className="block text-xs font-medium text-slate-700">
                      Profile ID <span className="text-slate-400 font-normal">(optional)</span>
                    </label>
                    <input
                      type="text"
                      maxLength={49}
                      value={editor.id}
                      onChange={(e) => setEditor({ ...editor, id: e.target.value })}
                      placeholder={editor.kind === 'human' ? 'hum-jordan' : 'agt-orion'}
                      className="w-full px-3 py-2 text-xs font-mono border border-slate-200 rounded-lg text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900/20"
                    />
                  </div>
                )}
              </div>

              {editor.kind === 'agent' && (
                <>
                  <div className="space-y-1">
                    <label className="block text-xs font-medium text-slate-700">
                      Specialty &amp; Focus
                    </label>
                    <textarea
                      rows={2}
                      maxLength={400}
                      value={editor.specialty}
                      onChange={(e) => setEditor({ ...editor, specialty: e.target.value })}
                      placeholder="Guidance injected into this agent's system prompt..."
                      className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900/20"
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="block text-xs font-medium text-slate-700">
                      Model Override{' '}
                      <span className="text-slate-400 font-normal">
                        (leave blank to inherit workspace default)
                      </span>
                    </label>
                    <input
                      type="text"
                      maxLength={80}
                      value={editor.model}
                      onChange={(e) => setEditor({ ...editor, model: e.target.value })}
                      placeholder="e.g., gemini-3-flash-preview"
                      className="w-full px-3 py-2 text-xs font-mono border border-slate-200 rounded-lg text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900/20"
                    />
                  </div>
                </>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setEditor(null)}
                  className="px-4 py-2 text-xs font-medium text-slate-600 hover:text-slate-900 rounded-lg cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busy || !editor.name.trim()}
                  className="px-4 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-40 cursor-pointer"
                >
                  {busy ? 'Saving...' : editor.mode === 'create' ? 'Create Profile' : 'Save Changes'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </section>
  );
};
