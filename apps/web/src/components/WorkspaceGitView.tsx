import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  FileCode2,
  GitBranch,
  GitCommit,
  Play,
  Save,
  Terminal,
  XCircle,
} from 'lucide-react';
import {
  ApiError,
  fetchRepoFile,
  fetchRepoOverview,
  runRepoTests,
  saveRepoFile,
  type RepoOverview,
  type TestRunOutput,
} from '../lib/api';
import { Select } from './common/Select';

interface WorkspaceGitViewProps {
  runTestsSignal: number;
  refreshSignal: number;
  branchRequest?: { branch: string; nonce: number } | null;
}

export const WorkspaceGitView: React.FC<WorkspaceGitViewProps> = ({
  runTestsSignal,
  refreshSignal,
  branchRequest,
}) => {
  const [branch, setBranch] = useState('main');
  const [overview, setOverview] = useState<RepoOverview | null>(null);
  const [selectedFile, setSelectedFile] = useState<string>('src/auth.mjs');
  const [fileContent, setFileContent] = useState<string>('');
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveNote, setSaveNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [viewMode, setViewMode] = useState<'file' | 'diff' | 'commits'>('file');
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<TestRunOutput | null>(null);

  useEffect(() => {
    if (!branchRequest?.branch) return;
    setBranch(branchRequest.branch);
    setViewMode(branchRequest.branch === 'main' ? 'file' : 'diff');
    setSaveNote(null);
  }, [branchRequest]);

  const loadOverview = useCallback(async (targetBranch: string) => {
    try {
      const data = await fetchRepoOverview(targetBranch);
      setOverview(data);
      if (data.branch !== targetBranch) {
        setBranch(data.branch);
        if (targetBranch !== 'main') {
          setSaveNote({
            ok: false,
            text: `Branch "${targetBranch}" has no pushed commits yet — showing main.`,
          });
        }
      }
      setSelectedFile((prev) => (data.files.includes(prev) ? prev : data.files[0] ?? ''));
    } catch {
      // ignore transient error
    }
  }, []);

  const loadFile = useCallback(async (targetBranch: string, filePath: string) => {
    if (!filePath) return;
    try {
      const data = await fetchRepoFile(targetBranch, filePath);
      setFileContent(data.content);
      setDirty(false);
    } catch {
      // ignore if file doesn't exist on newly selected branch
    }
  }, []);

  const executeTests = useCallback(async (targetBranch: string) => {
    setTesting(true);
    try {
      const output = await runRepoTests(targetBranch);
      setTestResult(output);
    } catch (err) {
      setSaveNote({
        ok: false,
        text: err instanceof ApiError ? err.message : 'Test execution failed',
      });
    } finally {
      setTesting(false);
    }
  }, []);

  useEffect(() => {
    loadOverview(branch);
  }, [branch, refreshSignal, loadOverview]);

  useEffect(() => {
    if (selectedFile) {
      loadFile(branch, selectedFile);
    }
  }, [branch, selectedFile, refreshSignal, loadFile]);

  useEffect(() => {
    if (runTestsSignal > 0) {
      executeTests(branch);
    }
  }, [runTestsSignal, branch, executeTests]);

  const handleSaveMainFile = async () => {
    if (!selectedFile || branch !== 'main') return;
    setSaving(true);
    setSaveNote(null);
    try {
      const data = await saveRepoFile({
        path: selectedFile,
        content: fileContent,
        commitMessage: `chore(human): update ${selectedFile}`,
      });
      setDirty(false);
      setSaveNote({ ok: true, text: `Committed to main (${data.sha})` });
      await loadOverview('main');
    } catch (err) {
      setSaveNote({
        ok: false,
        text: err instanceof ApiError ? err.message : 'Failed to save file',
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex-1 flex flex-col min-h-0 overflow-hidden bg-slate-50">
      {/* Branch & View Controls */}
      <div className="px-6 py-3 bg-white border-b border-slate-200 flex flex-wrap items-center justify-between gap-4 shrink-0">
        <div className="flex items-center gap-3">
          <Select
            ariaLabel="Select Git branch"
            mono
            size="sm"
            menuMinWidth={260}
            value={branch}
            onChange={(nextBranch) => {
              setBranch(nextBranch);
              setViewMode(nextBranch === 'main' ? 'file' : 'diff');
              setSaveNote(null);
            }}
            triggerLeading={<GitBranch className="w-3.5 h-3.5 text-slate-500" />}
            className="max-w-[260px]"
            options={(overview?.branches ?? ['main']).map((b) => ({
              value: b,
              label: b,
              description: b === 'main' ? 'Protected default branch' : 'Scoped agent branch',
              leading: <GitBranch className="w-3.5 h-3.5 text-slate-400" />,
            }))}
          />

          <div className="flex items-center gap-1 border-l border-slate-200 pl-3">
            {[
              { id: 'file' as const, label: 'Files' },
              { id: 'diff' as const, label: 'Branch Diff' },
              { id: 'commits' as const, label: `Commits (${overview?.commits.length ?? 0})` },
            ].map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setViewMode(t.id)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                  viewMode === t.id
                    ? 'bg-slate-900 text-white'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center gap-3">
          {saveNote && (
            <span
              className={`text-xs font-mono ${saveNote.ok ? 'text-emerald-700' : 'text-amber-700'}`}
            >
              {saveNote.text}
            </span>
          )}
          {viewMode === 'file' && branch === 'main' && dirty && (
            <button
              type="button"
              onClick={handleSaveMainFile}
              disabled={saving}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
            >
              <Save className="w-3.5 h-3.5" />
              <span>{saving ? 'Committing...' : 'Save & Commit'}</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => executeTests(branch)}
            disabled={testing}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900/20 cursor-pointer"
          >
            <Play className="w-3.5 h-3.5" />
            <span>{testing ? 'Running tests...' : 'Run Tests'}</span>
          </button>
        </div>
      </div>

      {/* Main Split: File Tree + Editor / Diff / Commits */}
      <div className="flex-1 flex min-h-0 overflow-hidden">
        {/* File Tree Sidebar */}
        <aside className="w-60 bg-white border-r border-slate-200 overflow-y-auto p-3 shrink-0">
          <div className="px-2 pb-2 mb-2 border-b border-slate-100 text-[11px] font-semibold text-slate-500">
            Files
          </div>
          <div className="space-y-0.5">
            {(overview?.files ?? []).map((f) => {
              const active = f === selectedFile && viewMode === 'file';
              return (
                <button
                  key={f}
                  type="button"
                  onClick={() => {
                    setSelectedFile(f);
                    setViewMode('file');
                  }}
                  className={`w-full text-left px-2.5 py-1.5 rounded-md text-xs font-mono flex items-center gap-2 transition-colors cursor-pointer ${
                    active
                      ? 'bg-slate-900 text-white'
                      : 'text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  <FileCode2 className="w-3.5 h-3.5 shrink-0 opacity-70" />
                  <span className="truncate">{f}</span>
                </button>
              );
            })}
          </div>
        </aside>

        {/* Right Workspace Content + Bottom Test Terminal */}
        <div className="flex-1 flex flex-col min-w-0 overflow-hidden">
          <div className="flex-1 overflow-auto p-6">
            {viewMode === 'file' && (
              <div className="h-full flex flex-col bg-white border border-slate-200 rounded-xl overflow-hidden">
                <div className="px-4 py-2.5 border-b border-slate-200 bg-slate-50 flex items-center justify-between text-xs font-mono text-slate-600">
                  <span>
                    {selectedFile} · {branch}
                  </span>
                  <span>{branch === 'main' ? 'Editable (commits to main)' : 'Read-only agent branch'}</span>
                </div>
                <textarea
                  value={fileContent}
                  readOnly={branch !== 'main'}
                  onChange={(e) => {
                    setFileContent(e.target.value);
                    setDirty(true);
                  }}
                  spellCheck={false}
                  className="flex-1 w-full p-4 font-mono text-xs leading-relaxed text-slate-900 bg-white resize-none focus:outline-none min-h-[340px]"
                />
              </div>
            )}

            {viewMode === 'diff' && (
              <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                <div className="px-4 py-2.5 border-b border-slate-200 bg-slate-50 text-xs font-mono text-slate-600">
                  git diff main...{branch}
                </div>
                {overview?.diffFromMain ? (
                  <pre className="p-4 text-xs font-mono leading-relaxed overflow-x-auto bg-slate-950 text-slate-200">
                    {overview.diffFromMain.split('\n').map((line, idx) => {
                      const cls =
                        line.startsWith('+') && !line.startsWith('+++')
                          ? 'text-emerald-400 bg-emerald-950/40 block'
                          : line.startsWith('-') && !line.startsWith('---')
                          ? 'text-rose-400 bg-rose-950/40 block'
                          : line.startsWith('@@')
                          ? 'text-sky-400 block'
                          : 'block';
                      return (
                        <span key={idx} className={cls}>
                          {line}
                        </span>
                      );
                    })}
                  </pre>
                ) : (
                  <div className="p-8 text-center text-xs text-slate-500">
                    {branch === 'main'
                      ? 'Select an agent/* branch above to inspect its diff against main.'
                      : 'No diff between main and this branch.'}
                  </div>
                )}
              </div>
            )}

            {viewMode === 'commits' && (
              <div className="bg-white border border-slate-200 rounded-xl divide-y divide-slate-100">
                {(overview?.commits ?? []).map((c) => (
                  <div key={c.sha} className="p-4 space-y-1.5">
                    <div className="flex items-center justify-between gap-4">
                      <div className="flex items-center gap-2 min-w-0">
                        <GitCommit className="w-4 h-4 text-slate-400 shrink-0" />
                        <span className="text-sm font-medium text-slate-900 truncate">{c.subject}</span>
                      </div>
                      <span className="text-xs font-mono text-slate-500 shrink-0">{c.shortSha}</span>
                    </div>
                    <div className="text-xs text-slate-500 flex items-center gap-2 pl-6">
                      <span>{c.author}</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono">{c.date}</span>
                    </div>
                    {c.body && (
                      <pre className="ml-6 mt-2 p-2.5 rounded-lg bg-slate-50 border border-slate-200/70 text-[11px] font-mono text-slate-600 whitespace-pre-wrap">
                        {c.body}
                      </pre>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Live Test Output Drawer */}
          {testResult && (
            <div className="h-52 border-t border-slate-200 bg-slate-950 text-slate-100 flex flex-col shrink-0">
              <div className="px-4 py-2 border-b border-slate-800 flex items-center justify-between text-xs font-mono">
                <div className="flex items-center gap-2">
                  <Terminal className="w-3.5 h-3.5 text-slate-400" />
                  <span>Test output · {testResult.branch}</span>
                  {testResult.exitCode === 0 ? (
                    <span className="inline-flex items-center gap-1 text-emerald-400">
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      Passed ({testResult.durationMs} ms)
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 text-rose-400">
                      <XCircle className="w-3.5 h-3.5" />
                      Failed (exit {testResult.exitCode})
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => setTestResult(null)}
                  className="text-slate-400 hover:text-white cursor-pointer"
                >
                  Close
                </button>
              </div>
              <pre className="flex-1 overflow-auto p-4 text-[11px] font-mono leading-relaxed whitespace-pre-wrap text-slate-200">
                {[testResult.stdout, testResult.stderr].filter(Boolean).join('\n')}
              </pre>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
