import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Play, Plus } from 'lucide-react';
import type { ActorProfile, SsePayload, WorkspaceSettings } from '@swarm/types';
import { fetchProfiles, fetchSettings, type AvatarPresetsResponse } from './lib/api';
import { KanbanWorkbench } from './components/KanbanWorkbench';
import { SettingsAdminView } from './components/SettingsAdminView';
import { SkillsWorkbench } from './components/SkillsWorkbench';
import { WorkspaceGitView } from './components/WorkspaceGitView';

type ActiveTab = 'board' | 'workspace' | 'skills' | 'settings';

const ACTIVE_HUMAN_STORAGE_KEY = 'swarmboard.activeHumanId';

export const App: React.FC = () => {
  const [activeTab, setActiveTab] = useState<ActiveTab>('board');
  const [showCreateTask, setShowCreateTask] = useState(false);
  const [showNewSkill, setShowNewSkill] = useState(false);
  const [runTestsSignal, setRunTestsSignal] = useState(0);
  const [refreshSignal, setRefreshSignal] = useState(0);
  const [settings, setSettings] = useState<WorkspaceSettings | null>(null);
  const [profiles, setProfiles] = useState<ActorProfile[]>([]);
  const [avatarPresets, setAvatarPresets] = useState<AvatarPresetsResponse | null>(null);
  const [activeHumanId, setActiveHumanId] = useState<string>(() => {
    try {
      return window.localStorage.getItem(ACTIVE_HUMAN_STORAGE_KEY) || '';
    } catch {
      return '';
    }
  });
  const [branchRequest, setBranchRequest] = useState<{ branch: string; nonce: number } | null>(
    null
  );
  const pendingRefreshRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const handleChangeActiveHuman = useCallback((humanId: string) => {
    setActiveHumanId(humanId);
    try {
      window.localStorage.setItem(ACTIVE_HUMAN_STORAGE_KEY, humanId);
    } catch {
      // ignore storage quota errors
    }
  }, []);

  const syncProfiles = useCallback(
    (nextProfiles: ActorProfile[]) => {
      setProfiles(nextProfiles);
      setActiveHumanId((prev) => {
        if (prev && nextProfiles.some((p) => p.kind === 'human' && p.id === prev)) {
          return prev;
        }
        const firstHuman = nextProfiles.find((p) => p.kind === 'human')?.id ?? '';
        if (firstHuman) {
          try {
            window.localStorage.setItem(ACTIVE_HUMAN_STORAGE_KEY, firstHuman);
          } catch {
            // ignore
          }
        }
        return firstHuman;
      });
    },
    []
  );

  const loadBootstrap = useCallback(async () => {
    try {
      const [settingsRes, profilesRes] = await Promise.all([fetchSettings(), fetchProfiles()]);
      setSettings(settingsRes.settings);
      setAvatarPresets(profilesRes.avatarPresets);
      syncProfiles(profilesRes.profiles);
    } catch {
      // ignore transient error
    }
  }, [syncProfiles]);

  useEffect(() => {
    loadBootstrap();
  }, [loadBootstrap]);

  const scheduleRefresh = useCallback(() => {
    if (pendingRefreshRef.current) return;
    pendingRefreshRef.current = setTimeout(() => {
      pendingRefreshRef.current = null;
      setRefreshSignal((s) => s + 1);
    }, 120);
  }, []);

  // Live Server-Sent Events subscription
  useEffect(() => {
    const source = new EventSource('/api/stream');
    source.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data) as SsePayload;
        if (data.type === 'settings_updated') {
          setSettings(data.settings);
          return;
        }
        if (data.type === 'profiles_updated') {
          syncProfiles(data.profiles);
          return;
        }
        if (data.type !== 'connected') {
          scheduleRefresh();
        }
      } catch {
        // ignore malformed frames
      }
    };
    return () => {
      source.close();
      if (pendingRefreshRef.current) {
        clearTimeout(pendingRefreshRef.current);
        pendingRefreshRef.current = null;
      }
    };
  }, [scheduleRefresh, syncProfiles]);

  // Global keyboard shortcuts (1/2/3/4 switch views, N creates task on Board)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      const isEditable =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.getAttribute('role') === 'combobox' ||
          Boolean(target.closest('[role="listbox"]')) ||
          target.isContentEditable);
      if (isEditable || showCreateTask || showNewSkill) return;

      if (e.key === '1') setActiveTab('board');
      else if (e.key === '2') setActiveTab('workspace');
      else if (e.key === '3') setActiveTab('skills');
      else if (e.key === '4') setActiveTab('settings');
      else if (e.key.toLowerCase() === 'n' && activeTab === 'board') {
        e.preventDefault();
        setShowCreateTask(true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeTab, showCreateTask, showNewSkill]);

  const handleOpenBranchInWorkspace = useCallback((branch: string) => {
    setBranchRequest((prev) => ({ branch, nonce: (prev?.nonce ?? 0) + 1 }));
    setActiveTab('workspace');
  }, []);

  return (
    <div className="h-screen flex flex-col bg-slate-50 text-slate-900 overflow-hidden">
      {/* 3-Zone Top Bar: [Wordmark] — [4 Clean Nav Links] — [1 Primary CTA] */}
      <header className="h-14 bg-white border-b border-slate-200 px-6 flex items-center justify-between gap-8 shrink-0">
        {/* Zone 1: Brand Wordmark */}
        <div className="flex items-center shrink-0">
          <button
            type="button"
            onClick={() => setActiveTab('board')}
            className="text-sm font-bold tracking-tight text-slate-900 whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900/20 rounded cursor-pointer"
          >
            SwarmBoard
          </button>
        </div>

        {/* Zone 2: Horizontal Navigation (4 crisp single-word links) */}
        <nav aria-label="Primary" className="flex items-center gap-6 overflow-x-auto">
          {[
            { id: 'board' as const, label: 'Board' },
            { id: 'workspace' as const, label: 'Code' },
            { id: 'skills' as const, label: 'Skills' },
            { id: 'settings' as const, label: 'Settings' },
          ].map((item) => {
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`text-sm font-medium whitespace-nowrap shrink-0 py-1 border-b-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900/20 cursor-pointer ${
                  active
                    ? 'border-slate-900 text-slate-900'
                    : 'border-transparent text-slate-500 hover:text-slate-900'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </nav>

        {/* Zone 3: Single Context-Aware Primary CTA */}
        <div className="flex items-center justify-end shrink-0 min-w-[108px]">
          {activeTab === 'board' && (
            <button
              type="button"
              onClick={() => setShowCreateTask(true)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900/20 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>New Task</span>
            </button>
          )}
          {activeTab === 'workspace' && (
            <button
              type="button"
              onClick={() => setRunTestsSignal((n) => n + 1)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900/20 cursor-pointer"
            >
              <Play className="w-3.5 h-3.5" />
              <span>Run Tests</span>
            </button>
          )}
          {activeTab === 'skills' && (
            <button
              type="button"
              onClick={() => setShowNewSkill(true)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900/20 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>New Skill</span>
            </button>
          )}
          {activeTab === 'settings' && (
            <button
              type="button"
              onClick={() => {
                setActiveTab('board');
                setShowCreateTask(true);
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900/20 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>New Task</span>
            </button>
          )}
        </div>
      </header>

      {/* Active Workspace Viewport */}
      <main className="flex-1 flex flex-col min-h-0 overflow-hidden">
        {activeTab === 'board' && (
          <KanbanWorkbench
            showCreateModal={showCreateTask}
            onCloseCreateModal={() => setShowCreateTask(false)}
            refreshSignal={refreshSignal}
            settings={settings}
            profiles={profiles}
            activeHumanId={activeHumanId}
            onChangeActiveHuman={handleChangeActiveHuman}
            onOpenBranchInWorkspace={handleOpenBranchInWorkspace}
          />
        )}
        {activeTab === 'workspace' && (
          <WorkspaceGitView
            runTestsSignal={runTestsSignal}
            refreshSignal={refreshSignal}
            branchRequest={branchRequest}
          />
        )}
        {activeTab === 'skills' && (
          <SkillsWorkbench
            showNewSkillModal={showNewSkill}
            onCloseNewSkillModal={() => setShowNewSkill(false)}
            refreshSignal={refreshSignal}
          />
        )}
        {activeTab === 'settings' && (
          <SettingsAdminView
            settings={settings}
            profiles={profiles}
            avatarPresets={avatarPresets}
            activeHumanId={activeHumanId}
            refreshSignal={refreshSignal}
            onSettingsChanged={setSettings}
            onProfilesChanged={syncProfiles}
            onChangeActiveHuman={handleChangeActiveHuman}
          />
        )}
      </main>
    </div>
  );
};

export default App;
