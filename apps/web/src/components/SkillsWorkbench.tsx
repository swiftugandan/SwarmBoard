import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  FlaskConical,
  Save,
  ShieldAlert,
  ShieldCheck,
  X,
} from 'lucide-react';
import type { SkillDefinition } from '@swarm/types';
import { ApiError, fetchSkills, mutateSkill, saveSkill } from '../lib/api';

interface SkillsWorkbenchProps {
  showNewSkillModal: boolean;
  onCloseNewSkillModal: () => void;
  refreshSignal: number;
}

export const SkillsWorkbench: React.FC<SkillsWorkbenchProps> = ({
  showNewSkillModal,
  onCloseNewSkillModal,
  refreshSignal,
}) => {
  const [skills, setSkills] = useState<SkillDefinition[]>([]);
  const [selectedKey, setSelectedKey] = useState<string>('');
  const [editorMarkdown, setEditorMarkdown] = useState('');
  const [mutationInstruction, setMutationInstruction] = useState('');
  const [promoteImmediately, setPromoteImmediately] = useState(true);
  const [statusMsg, setStatusMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  // New skill modal state
  const [newSkillName, setNewSkillName] = useState('');
  const [newSkillDesc, setNewSkillDesc] = useState('');
  const [newSkillBody, setNewSkillBody] = useState('');

  const loadSkills = useCallback(async () => {
    try {
      const data = await fetchSkills();
      setSkills(data.skills);
      setSelectedKey((prev) => {
        if (prev && data.skills.some((s) => `${s.name}@${s.sha}` === prev)) return prev;
        const first = data.skills[0];
        return first ? `${first.name}@${first.sha}` : '';
      });
    } catch {
      // ignore transient error
    }
  }, []);

  useEffect(() => {
    loadSkills();
  }, [loadSkills, refreshSignal]);

  const selectedSkill = skills.find((s) => `${s.name}@${s.sha}` === selectedKey) ?? null;

  useEffect(() => {
    if (!selectedSkill) return;
    const md = `---
name: ${selectedSkill.name}
version: ${selectedSkill.version}
description: ${selectedSkill.description}
allowed_tools: ${selectedSkill.allowedTools.join(', ')}
---

${selectedSkill.body}
`;
    setEditorMarkdown(md);
  }, [selectedSkill]);

  const handleSaveSkill = async () => {
    if (!selectedSkill) return;
    setBusy(true);
    setStatusMsg(null);
    try {
      const data = await saveSkill({ name: selectedSkill.name, markdown: editorMarkdown });
      if (data.skills) setSkills(data.skills);
      setStatusMsg({
        ok: true,
        text: `Saved to ${data.path}. Agents will load this skill on their next turn.`,
      });
    } catch (err) {
      setStatusMsg({
        ok: false,
        text: err instanceof ApiError ? err.message : 'Could not save skill',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleMutateSkill = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedSkill || !mutationInstruction.trim()) return;
    setBusy(true);
    setStatusMsg(null);
    try {
      const data = await mutateSkill({
        baseSkillName: selectedSkill.name,
        addedInstruction: mutationInstruction.trim(),
        promoteIfSafe: promoteImmediately,
      });
      if (data.skills) setSkills(data.skills);
      if (data.passed) {
        setMutationInstruction('');
        setSelectedKey(`${data.skill.name}@${data.skill.sha}`);
        setStatusMsg({
          ok: true,
          text: data.promotedPath
            ? `Validated & promoted ${data.skill.name}@${data.skill.sha} to ${data.promotedPath}`
            : `Validated candidate ${data.skill.name}@${data.skill.sha} (canary passed).`,
        });
      } else {
        setStatusMsg({
          ok: false,
          text: `Rejected by prompt-injection scanner: ${data.findings.join(' · ')}`,
        });
      }
    } catch (err) {
      setStatusMsg({
        ok: false,
        text: err instanceof ApiError ? err.message : 'Mutation failed',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleCreateSkill = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newSkillName.trim() || !newSkillBody.trim()) return;
    setBusy(true);
    setStatusMsg(null);
    const slug = newSkillName.trim().toLowerCase().replace(/[^a-z0-9-_]/g, '-');
    const md = `---
name: ${slug}
version: 1.0.0
description: ${newSkillDesc.trim() || slug}
allowed_tools: list_files, read_file, write_file, run_tests
---

# ${newSkillName.trim()}

${newSkillBody.trim()}
`;
    try {
      const data = await saveSkill({ name: slug, markdown: md });
      if (data.skills) setSkills(data.skills);
      setNewSkillName('');
      setNewSkillDesc('');
      setNewSkillBody('');
      onCloseNewSkillModal();
      setStatusMsg({ ok: true, text: `Created skill at ${data.path}.` });
    } catch (err) {
      setStatusMsg({
        ok: false,
        text: err instanceof ApiError ? err.message : 'Could not create skill',
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex-1 flex min-h-0 overflow-hidden bg-slate-50">
      {/* Left Skill List */}
      <aside className="w-72 bg-white border-r border-slate-200 overflow-y-auto p-4 space-y-2 shrink-0">
        <div className="pb-2 border-b border-slate-100 flex items-center justify-between">
          <h2 className="text-xs font-semibold text-slate-900">Agent Skills</h2>
          <span className="text-xs font-mono tabular-nums text-slate-500">{skills.length}</span>
        </div>

        <div className="space-y-1.5">
          {skills.map((s) => {
            const key = `${s.name}@${s.sha}`;
            const active = key === selectedKey;
            return (
              <button
                key={key}
                type="button"
                onClick={() => {
                  setSelectedKey(key);
                  setStatusMsg(null);
                }}
                className={`w-full text-left p-3 rounded-lg border transition-colors cursor-pointer space-y-1 ${
                  active
                    ? 'border-slate-900 bg-slate-900 text-white'
                    : 'border-slate-200 bg-white text-slate-900 hover:border-slate-300'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold truncate">{s.name}</span>
                  <span
                    className={`text-[11px] font-mono shrink-0 ${
                      active ? 'text-slate-300' : 'text-slate-500'
                    }`}
                  >
                    v{s.version}
                  </span>
                </div>
                <div
                  className={`text-[11px] truncate ${
                    active ? 'text-slate-300' : 'text-slate-500'
                  }`}
                >
                  {s.description}
                </div>
                <div className="text-[10px] font-mono flex items-center justify-between text-slate-400">
                  <span>@{s.sha}</span>
                  <span>{s.status}</span>
                </div>
              </button>
            );
          })}
        </div>
      </aside>

      {/* Main Skill Editor & Safe Mutation Panel */}
      <div className="flex-1 overflow-y-auto p-6">
        <div className="max-w-4xl mx-auto space-y-6">
          {statusMsg && (
            <div
              className={`p-3.5 rounded-xl border text-xs flex items-start gap-2 ${
                statusMsg.ok
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                  : 'bg-rose-50 border-rose-200 text-rose-900'
              }`}
            >
              {statusMsg.ok ? (
                <ShieldCheck className="w-4 h-4 shrink-0 mt-0.5" />
              ) : (
                <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
              )}
              <span>{statusMsg.text}</span>
            </div>
          )}

          {selectedSkill ? (
            <>
              <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between gap-4">
                  <div>
                    <h1 className="text-sm font-semibold text-slate-900">
                      {selectedSkill.name}
                    </h1>
                    <div className="text-xs font-mono text-slate-500">
                      v{selectedSkill.version} · .skills/{selectedSkill.name}/SKILL.md
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={handleSaveSkill}
                    disabled={busy}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900/20 cursor-pointer"
                  >
                    <Save className="w-3.5 h-3.5" />
                    <span>Save Skill</span>
                  </button>
                </div>
                <textarea
                  value={editorMarkdown}
                  onChange={(e) => setEditorMarkdown(e.target.value)}
                  rows={14}
                  spellCheck={false}
                  className="w-full p-5 font-mono text-xs leading-relaxed text-slate-900 bg-white focus:outline-none resize-y"
                />
              </section>

              <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                <div>
                  <h2 className="text-sm font-semibold text-slate-900">
                    Add a Verified Rule
                  </h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Every update is checked by the prompt-injection safety scanner before agents can load it.
                  </p>
                </div>

                <form onSubmit={handleMutateSkill} className="space-y-3">
                  <textarea
                    rows={3}
                    maxLength={4000}
                    value={mutationInstruction}
                    onChange={(e) => setMutationInstruction(e.target.value)}
                    placeholder="Add a concrete engineering rule, e.g.: Always test edge cases for empty input, invalid UTF-8, and boundary lengths."
                    className="w-full px-3.5 py-2.5 text-xs bg-white border border-slate-200 rounded-lg text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900/20"
                  />
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={promoteImmediately}
                        onChange={(e) => setPromoteImmediately(e.target.checked)}
                      />
                      <span>Save directly to {selectedSkill.name} if safety checks pass</span>
                    </label>
                    <button
                      type="submit"
                      disabled={busy || !mutationInstruction.trim()}
                      className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900/20 cursor-pointer"
                    >
                      <FlaskConical className="w-3.5 h-3.5" />
                      <span>Verify &amp; Apply</span>
                    </button>
                  </div>
                </form>
              </section>
            </>
          ) : (
            <div className="p-10 bg-white border border-slate-200 rounded-xl text-center space-y-1.5">
              <p className="text-sm font-medium text-slate-900">No skills selected</p>
              <p className="text-xs text-slate-500">
                Choose a skill on the left or create a new one from the top bar.
              </p>
            </div>
          )}
        </div>
      </div>

      {/* Create New Skill Modal */}
      {showNewSkillModal && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/40 flex items-center justify-center p-4"
          onClick={onCloseNewSkillModal}
        >
          <div
            className="w-full max-w-lg bg-white rounded-xl border border-slate-200 shadow-lg p-6 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-slate-900">Create Agent Skill</h2>
              <button
                type="button"
                onClick={onCloseNewSkillModal}
                className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
                aria-label="Close modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleCreateSkill} className="space-y-4">
              <div className="space-y-1">
                <label className="block text-xs font-medium text-slate-700">Skill Slug</label>
                <input
                  type="text"
                  required
                  maxLength={80}
                  value={newSkillName}
                  onChange={(e) => setNewSkillName(e.target.value)}
                  placeholder="e.g., node-test-patterns"
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg text-slate-900"
                />
              </div>

              <div className="space-y-1">
                <label className="block text-xs font-medium text-slate-700">Short Description</label>
                <input
                  type="text"
                  value={newSkillDesc}
                  onChange={(e) => setNewSkillDesc(e.target.value)}
                  placeholder="How agents should structure unit tests and error handling"
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg text-slate-900"
                />
              </div>

              <div className="space-y-1">
                <label className="block text-xs font-medium text-slate-700">Instructions (Markdown)</label>
                <textarea
                  rows={5}
                  required
                  value={newSkillBody}
                  onChange={(e) => setNewSkillBody(e.target.value)}
                  placeholder="Write concrete guidelines agents will follow when executing cards..."
                  className="w-full px-3 py-2 text-xs font-mono border border-slate-200 rounded-lg text-slate-900"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={onCloseNewSkillModal}
                  className="px-4 py-2 text-xs font-medium text-slate-600 hover:text-slate-900 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
                >
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>Save Skill</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
