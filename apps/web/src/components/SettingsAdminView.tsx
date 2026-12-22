import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  Play,
  RefreshCw,
  Save,
  ShieldCheck,
  Trash2,
  XCircle,
} from 'lucide-react';
import type { ActorProfile, AdminOverview, TestRunOutput, WorkspaceSettings } from '@swarm/types';
import {
  ApiError,
  fetchAdminOverview,
  fetchSettings,
  releaseIdleSandboxes,
  runRepoTests,
  updateSettings,
  type AvatarPresetsResponse,
} from '../lib/api';
import { Select } from './common/Select';
import { ProfilesSection } from './settings/ProfilesSection';

const PRESET_MODELS = [
  {
    id: 'gemini-3-flash-preview',
    label: 'gemini-3-flash-preview',
    meta: 'Recommended',
    description: 'Fast, low-latency default for iterative coding loops',
  },
  {
    id: 'gemini-3.1-pro-preview',
    label: 'gemini-3.1-pro-preview',
    description: 'Higher reasoning depth for complex architectural tasks',
  },
];

interface SettingsAdminViewProps {
  settings: WorkspaceSettings | null;
  profiles: ActorProfile[];
  avatarPresets: AvatarPresetsResponse | null;
  activeHumanId: string;
  refreshSignal: number;
  onSettingsChanged: (next: WorkspaceSettings) => void;
  onProfilesChanged: (next: ActorProfile[]) => void;
  onChangeActiveHuman: (humanId: string) => void;
}

function formatUptime(totalSec: number): string {
  if (totalSec < 60) return `${totalSec}s`;
  const mins = Math.floor(totalSec / 60);
  if (mins < 60) return `${mins}m ${totalSec % 60}s`;
  const hours = Math.floor(mins / 60);
  return `${hours}h ${mins % 60}m`;
}

export const SettingsAdminView: React.FC<SettingsAdminViewProps> = ({
  settings,
  profiles,
  avatarPresets,
  activeHumanId,
  refreshSignal,
  onSettingsChanged,
  onProfilesChanged,
  onChangeActiveHuman,
}) => {
  const [overview, setOverview] = useState<AdminOverview | null>(null);
  const [modelPreset, setModelPreset] = useState<string>('gemini-3-flash-preview');
  const [customModel, setCustomModel] = useState<string>('');
  const [budgetCapInput, setBudgetCapInput] = useState<string>('3.00');
  const [maxDepth, setMaxDepth] = useState<number>(2);
  const [maxActiveReplicas, setMaxActiveReplicas] = useState<number>(4);
  const [autoStartNewTasks, setAutoStartNewTasks] = useState<boolean>(true);
  const [autoPromoteSafeSkills, setAutoPromoteSafeSkills] = useState<boolean>(false);

  const [saving, setSaving] = useState(false);
  const [saveFeedback, setSaveFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  const [cleaning, setCleaning] = useState(false);
  const [testingMain, setTestingMain] = useState(false);
  const [adminNote, setAdminNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [mainTestResult, setMainTestResult] = useState<TestRunOutput | null>(null);

  const syncFormFromSettings = useCallback((s: WorkspaceSettings) => {
    const isPreset = PRESET_MODELS.some((m) => m.id === s.defaultModel);
    if (isPreset) {
      setModelPreset(s.defaultModel);
      setCustomModel('');
    } else {
      setModelPreset('custom');
      setCustomModel(s.defaultModel);
    }
    setBudgetCapInput(s.defaultBudgetCapUsd.toFixed(2));
    setMaxDepth(s.defaultMaxDepth);
    setMaxActiveReplicas(s.defaultMaxActiveReplicas);
    setAutoStartNewTasks(s.autoStartNewTasks);
    setAutoPromoteSafeSkills(s.autoPromoteSafeSkills);
  }, []);

  useEffect(() => {
    if (settings) {
      syncFormFromSettings(settings);
      return;
    }
    fetchSettings()
      .then((res) => onSettingsChanged(res.settings))
      .catch(() => {
        // will retry on refresh
      });
  }, [settings, syncFormFromSettings, onSettingsChanged]);

  const loadOverview = useCallback(async () => {
    try {
      const data = await fetchAdminOverview();
      setOverview(data);
    } catch {
      // ignore transient error
    }
  }, []);

  useEffect(() => {
    loadOverview();
  }, [loadOverview, refreshSignal]);

  const resolvedModel = modelPreset === 'custom' ? customModel.trim() : modelPreset;
  const parsedBudgetCap = Number(budgetCapInput);

  const isDirty = Boolean(
    settings &&
      (resolvedModel !== settings.defaultModel ||
        !Number.isFinite(parsedBudgetCap) ||
        Number(parsedBudgetCap.toFixed(2)) !== settings.defaultBudgetCapUsd ||
        Number(maxDepth) !== settings.defaultMaxDepth ||
        Number(maxActiveReplicas) !== settings.defaultMaxActiveReplicas ||
        autoStartNewTasks !== settings.autoStartNewTasks ||
        autoPromoteSafeSkills !== settings.autoPromoteSafeSkills)
  );

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resolvedModel) {
      setSaveFeedback({ ok: false, text: 'Please enter a valid model identifier.' });
      return;
    }
    if (!Number.isFinite(parsedBudgetCap) || parsedBudgetCap < 0.25 || parsedBudgetCap > 50) {
      setSaveFeedback({ ok: false, text: 'Default spend cap must be between $0.25 and $50.00.' });
      return;
    }
    setSaving(true);
    setSaveFeedback(null);
    try {
      const res = await updateSettings({
        defaultModel: resolvedModel,
        defaultBudgetCapUsd: Number(parsedBudgetCap.toFixed(2)),
        defaultMaxDepth: Number(maxDepth),
        defaultMaxActiveReplicas: Number(maxActiveReplicas),
        autoStartNewTasks,
        autoPromoteSafeSkills,
      });
      onSettingsChanged(res.settings);
      setSaveFeedback({ ok: true, text: 'Workspace defaults saved.' });
    } catch (err) {
      setSaveFeedback({
        ok: false,
        text: err instanceof ApiError ? err.message : 'Could not save settings.',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleReleaseIdle = async () => {
    setCleaning(true);
    setAdminNote(null);
    try {
      const res = await releaseIdleSandboxes();
      setAdminNote({
        ok: true,
        text:
          res.releasedCount > 0
            ? `Released ${res.releasedCount} idle sandbox${res.releasedCount === 1 ? '' : 'es'}.`
            : 'No idle sandboxes to release.',
      });
      await loadOverview();
    } catch (err) {
      setAdminNote({
        ok: false,
        text: err instanceof ApiError ? err.message : 'Could not release idle sandboxes.',
      });
    } finally {
      setCleaning(false);
    }
  };

  const handleRunMainTests = async () => {
    setTestingMain(true);
    setAdminNote(null);
    try {
      const result = await runRepoTests('main');
      setMainTestResult(result);
    } catch (err) {
      setAdminNote({
        ok: false,
        text: err instanceof ApiError ? err.message : 'Test run failed.',
      });
    } finally {
      setTestingMain(false);
    }
  };

  return (
    <div className="flex-1 overflow-y-auto bg-slate-50">
      <div className="max-w-4xl mx-auto px-6 py-8 space-y-6">
        <header className="space-y-1">
          <h1 className="text-lg font-semibold tracking-tight text-slate-900">
            Workspace Settings
          </h1>
          <p className="text-xs text-slate-500">
            Manage human and agent profiles, configure task defaults, and review workspace guardrails.
          </p>
        </header>

        {/* Section 1: Team & Agent Profiles */}
        <ProfilesSection
          profiles={profiles}
          avatarPresets={avatarPresets}
          activeHumanId={activeHumanId}
          onChangeActiveHuman={onChangeActiveHuman}
          onProfilesChanged={onProfilesChanged}
        />

        {/* Section 2: Agent & Task Defaults */}
        <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-100">
            <h2 className="text-sm font-semibold text-slate-900">Agent Defaults</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Applied automatically to newly created tasks and active agent turns.
            </p>
          </div>

          <form onSubmit={handleSaveSettings} className="p-6 space-y-5">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
              <div className="space-y-1.5">
                <label
                  htmlFor="settings-model-select"
                  className="block text-xs font-medium text-slate-700"
                >
                  Model
                </label>
                <Select
                  id="settings-model-select"
                  ariaLabel="Model"
                  mono
                  value={modelPreset}
                  onChange={(val) => {
                    setModelPreset(val);
                    setSaveFeedback(null);
                  }}
                  className="w-full"
                  options={[
                    ...PRESET_MODELS.map((m) => ({
                      value: m.id,
                      label: m.label,
                      meta: m.meta,
                      description: m.description,
                    })),
                    {
                      value: 'custom',
                      label: 'Custom model ID...',
                      description: 'Specify any compatible model identifier',
                    },
                  ]}
                />
                {modelPreset === 'custom' && (
                  <input
                    type="text"
                    value={customModel}
                    onChange={(e) => {
                      setCustomModel(e.target.value);
                      setSaveFeedback(null);
                    }}
                    placeholder="e.g., gemini-3-flash-preview"
                    className="w-full mt-2 px-3 py-2 text-xs font-mono bg-white border border-slate-200 rounded-lg text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900/20"
                  />
                )}
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="settings-budget-input"
                  className="block text-xs font-medium text-slate-700"
                >
                  Default Spend Cap (USD)
                </label>
                <input
                  id="settings-budget-input"
                  type="number"
                  min={0.25}
                  max={50}
                  step={0.25}
                  value={budgetCapInput}
                  onChange={(e) => {
                    setBudgetCapInput(e.target.value);
                    setSaveFeedback(null);
                  }}
                  className="w-full px-3 py-2 text-xs font-mono tabular-nums bg-white border border-slate-200 rounded-lg text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900/20"
                />
                <p className="text-[11px] text-slate-400">
                  Agents pause automatically before exceeding this cap.
                </p>
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="settings-depth-select"
                  className="block text-xs font-medium text-slate-700"
                >
                  Max Sub-Agent Depth
                </label>
                <Select
                  id="settings-depth-select"
                  ariaLabel="Max Sub-Agent Depth"
                  mono
                  value={String(maxDepth)}
                  onChange={(val) => {
                    setMaxDepth(Number(val));
                    setSaveFeedback(null);
                  }}
                  className="w-full"
                  options={[
                    { value: '0', label: '0 — Single agent only', description: 'Disable sub-agent delegation' },
                    { value: '1', label: '1 — Direct sub-agents', description: 'Root agent can spawn specialists' },
                    { value: '2', label: '2 — Standard delegation', description: 'Balanced multi-step delegation' },
                    { value: '3', label: '3 — Deep delegation', description: 'Maximum allowed tree depth' },
                  ]}
                />
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="settings-replicas-select"
                  className="block text-xs font-medium text-slate-700"
                >
                  Max Parallel Sub-Agents
                </label>
                <Select
                  id="settings-replicas-select"
                  ariaLabel="Max Parallel Sub-Agents"
                  mono
                  value={String(maxActiveReplicas)}
                  onChange={(val) => {
                    setMaxActiveReplicas(Number(val));
                    setSaveFeedback(null);
                  }}
                  className="w-full"
                  options={[1, 2, 3, 4, 6, 8].map((n) => ({
                    value: String(n),
                    label: `${n} concurrent sub-agent${n === 1 ? '' : 's'}`,
                  }))}
                />
              </div>
            </div>

            <div className="space-y-2.5 pt-3 border-t border-slate-100">
              <label className="flex items-start gap-2.5 text-xs text-slate-700 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={autoStartNewTasks}
                  onChange={(e) => {
                    setAutoStartNewTasks(e.target.checked);
                    setSaveFeedback(null);
                  }}
                  className="mt-0.5 rounded border-slate-300"
                />
                <span>
                  <span className="font-medium text-slate-900 block">
                    Start agents automatically for new tasks
                  </span>
                  <span className="text-slate-500">
                    Pre-checks &ldquo;Start agent right away&rdquo; when opening the New Task dialog.
                  </span>
                </span>
              </label>

              <label className="flex items-start gap-2.5 text-xs text-slate-700 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={autoPromoteSafeSkills}
                  onChange={(e) => {
                    setAutoPromoteSafeSkills(e.target.checked);
                    setSaveFeedback(null);
                  }}
                  className="mt-0.5 rounded border-slate-300"
                />
                <span>
                  <span className="font-medium text-slate-900 block">
                    Pre-select verified skill updates on merge
                  </span>
                  <span className="text-slate-500">
                    When an agent proposes a skill update that passes safety checks, check it by default in review.
                  </span>
                </span>
              </label>
            </div>

            <div className="flex items-center justify-between gap-4 pt-3 border-t border-slate-100">
              <div className="text-xs min-h-[18px]">
                {saveFeedback && (
                  <span
                    className={`inline-flex items-center gap-1.5 font-medium ${
                      saveFeedback.ok ? 'text-emerald-700' : 'text-rose-700'
                    }`}
                  >
                    {saveFeedback.ok ? (
                      <CheckCircle2 className="w-3.5 h-3.5" />
                    ) : (
                      <XCircle className="w-3.5 h-3.5" />
                    )}
                    {saveFeedback.text}
                  </span>
                )}
              </div>

              <button
                type="submit"
                disabled={saving || !isDirty}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900/20 cursor-pointer"
              >
                <Save className="w-3.5 h-3.5" />
                <span>{saving ? 'Saving...' : 'Save Changes'}</span>
              </button>
            </div>
          </form>
        </section>

        {/* Section 2: Workspace Overview & Admin Maintenance */}
        <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between gap-4">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">Workspace Maintenance</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Live resource counts and routine maintenance actions.
              </p>
            </div>
            <button
              type="button"
              onClick={loadOverview}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Refresh</span>
            </button>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-slate-100 border-b border-slate-100">
            <div className="p-5 space-y-1">
              <div className="text-[11px] font-medium text-slate-500">Tasks</div>
              <div className="text-xl font-semibold font-mono tabular-nums text-slate-900">
                {overview?.counts.totalCards ?? '—'}
              </div>
              <div className="text-[11px] text-slate-400 font-mono tabular-nums">
                {overview ? `${overview.counts.runningCards} running · ${overview.counts.needsReviewCards} review` : ''}
              </div>
            </div>

            <div className="p-5 space-y-1">
              <div className="text-[11px] font-medium text-slate-500">Sandboxes</div>
              <div className="text-xl font-semibold font-mono tabular-nums text-slate-900">
                {overview?.counts.activeSandboxes ?? '—'}
              </div>
              <div className="text-[11px] text-slate-400 font-mono tabular-nums">
                {overview ? `${overview.counts.idleSandboxes} idle` : ''}
              </div>
            </div>

            <div className="p-5 space-y-1">
              <div className="text-[11px] font-medium text-slate-500">Git Branches</div>
              <div className="text-xl font-semibold font-mono tabular-nums text-slate-900">
                {overview?.counts.branches ?? '—'}
              </div>
              <div className="text-[11px] text-slate-400">Including main</div>
            </div>

            <div className="p-5 space-y-1">
              <div className="text-[11px] font-medium text-slate-500">Agent Skills</div>
              <div className="text-xl font-semibold font-mono tabular-nums text-slate-900">
                {overview?.counts.promotedSkills ?? '—'}
              </div>
              <div className="text-[11px] text-slate-400 font-mono tabular-nums">
                {overview ? `Up ${formatUptime(overview.uptimeSec)}` : ''}
              </div>
            </div>
          </div>

          <div className="p-6 space-y-4">
            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={handleReleaseIdle}
                  disabled={cleaning || !overview || overview.counts.idleSandboxes === 0}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-800 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900/20 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>
                    {cleaning
                      ? 'Releasing...'
                      : `Release Idle Sandboxes (${overview?.counts.idleSandboxes ?? 0})`}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={handleRunMainTests}
                  disabled={testingMain}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-800 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900/20 cursor-pointer"
                >
                  <Play className="w-3.5 h-3.5" />
                  <span>{testingMain ? 'Running tests...' : 'Run Main Branch Tests'}</span>
                </button>

                {adminNote && (
                  <span
                    className={`text-xs font-medium ${
                      adminNote.ok ? 'text-emerald-700' : 'text-rose-700'
                    }`}
                  >
                    {adminNote.text}
                  </span>
                )}
              </div>
              <p className="text-[11px] text-slate-400">
                Releasing idle sandboxes frees temporary disk workspaces for inactive tasks while keeping committed Git branches intact.
              </p>
            </div>

            {mainTestResult && (
              <div className="rounded-lg border border-slate-200 overflow-hidden">
                <div className="px-3.5 py-2 bg-slate-50 border-b border-slate-200 flex items-center justify-between text-xs font-mono">
                  <span className="inline-flex items-center gap-2">
                    <span>main branch tests</span>
                    {mainTestResult.exitCode === 0 ? (
                      <span className="text-emerald-700 font-medium">
                        Passed ({mainTestResult.durationMs} ms)
                      </span>
                    ) : (
                      <span className="text-rose-700 font-medium">
                        Failed (exit {mainTestResult.exitCode})
                      </span>
                    )}
                  </span>
                  <button
                    type="button"
                    onClick={() => setMainTestResult(null)}
                    className="text-slate-500 hover:text-slate-900 cursor-pointer"
                  >
                    Dismiss
                  </button>
                </div>
                <pre className="p-3.5 bg-slate-950 text-slate-200 text-[11px] font-mono overflow-x-auto max-h-48 whitespace-pre-wrap">
                  {[mainTestResult.stdout, mainTestResult.stderr].filter(Boolean).join('\n')}
                </pre>
              </div>
            )}
          </div>
        </section>

        {/* Section 3: Safety Guardrails & Environment */}
        <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-100 flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-emerald-700" />
            <div>
              <h2 className="text-sm font-semibold text-slate-900">Safety Guardrails</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Enforced automatically on every agent turn and Git push.
              </p>
            </div>
          </div>

          <div className="divide-y divide-slate-100 text-xs">
            <div className="px-6 py-3 flex items-center justify-between gap-4">
              <div>
                <div className="font-medium text-slate-900">Protected Branches</div>
                <div className="text-slate-500">
                  Agents can only push to scoped task branches; human approval is required to merge.
                </div>
              </div>
              <span className="font-mono text-slate-700 shrink-0">
                {(overview?.guardrails.protectedBranches ?? ['main', 'master']).join(', ')}
              </span>
            </div>

            <div className="px-6 py-3 flex items-center justify-between gap-4">
              <div>
                <div className="font-medium text-slate-900">Force Push Protection</div>
                <div className="text-slate-500">
                  History rewrites are blocked at the repository proxy.
                </div>
              </div>
              <span className="font-medium text-emerald-700 shrink-0">Active</span>
            </div>

            <div className="px-6 py-3 flex items-center justify-between gap-4">
              <div>
                <div className="font-medium text-slate-900">Skill Safety Scanner</div>
                <div className="text-slate-500">
                  Every skill edit or agent-proposed update is scanned for prompt injection before saving.
                </div>
              </div>
              <span className="font-medium text-emerald-700 shrink-0">Active</span>
            </div>

            <div className="px-6 py-3 flex items-center justify-between gap-4">
              <div>
                <div className="font-medium text-slate-900">Server Credentials</div>
                <div className="text-slate-500">
                  Managed strictly via server environment variables and scrubbed from agent sandboxes.
                </div>
              </div>
              <span
                className={`font-medium shrink-0 ${
                  overview?.apiKeyConfigured ? 'text-emerald-700' : 'text-amber-700'
                }`}
              >
                {overview ? (overview.apiKeyConfigured ? 'Configured' : 'Missing env key') : '—'}
              </span>
            </div>

            {overview && overview.counts.blockedPushAttempts > 0 && (
              <div className="px-6 py-3 flex items-center justify-between gap-4">
                <div>
                  <div className="font-medium text-slate-900">Blocked Push Attempts</div>
                  <div className="text-slate-500">
                    Unauthorized branch or force-push attempts rejected during this session.
                  </div>
                </div>
                <span className="font-mono tabular-nums font-medium text-amber-700 shrink-0">
                  {overview.counts.blockedPushAttempts}
                </span>
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
};
