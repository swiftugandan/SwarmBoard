import React from 'react';
import { ArrowUpRight, CheckCircle2, FileDiff, Terminal, XCircle } from 'lucide-react';
import type { CardExecutionArtifacts } from '@swarm/types';

interface DiffAndTestsPanelProps {
  branch: string;
  artifacts: CardExecutionArtifacts | undefined;
  onOpenBranchInWorkspace: (branch: string) => void;
}

export const DiffAndTestsPanel: React.FC<DiffAndTestsPanelProps> = ({
  branch,
  artifacts,
  onOpenBranchInWorkspace,
}) => {
  return (
    <div className="space-y-5">
      <section className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-xs font-semibold text-slate-900 flex items-center gap-1.5">
            <FileDiff className="w-3.5 h-3.5 text-slate-500" />
            <span>Code Changes</span>
          </h3>
          <button
            type="button"
            onClick={() => onOpenBranchInWorkspace(branch)}
            className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900/20 rounded cursor-pointer"
          >
            <span>Open in Code</span>
            <ArrowUpRight className="w-3.5 h-3.5" />
          </button>
        </div>

        {artifacts?.unifiedDiff ? (
          <pre className="p-3.5 rounded-lg bg-slate-950 text-slate-200 text-[11px] font-mono leading-relaxed overflow-x-auto max-h-80">
            {artifacts.unifiedDiff.split('\n').map((line, i) => {
              const cls =
                line.startsWith('+') && !line.startsWith('+++')
                  ? 'text-emerald-400 bg-emerald-950/40 block'
                  : line.startsWith('-') && !line.startsWith('---')
                    ? 'text-rose-400 bg-rose-950/40 block'
                    : line.startsWith('@@')
                      ? 'text-sky-400 block'
                      : 'block';
              return (
                <span key={i} className={cls}>
                  {line}
                </span>
              );
            })}
          </pre>
        ) : (
          <div className="p-4 rounded-lg border border-dashed border-slate-200 text-xs text-slate-400 text-center">
            No file changes yet. Edits will appear here once the agent modifies the workspace.
          </div>
        )}
      </section>

      <section className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-xs font-semibold text-slate-900 flex items-center gap-1.5">
            <Terminal className="w-3.5 h-3.5 text-slate-500" />
            <span>Test Results</span>
          </h3>
          {artifacts?.lastTestPassed === true && (
            <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700">
              <CheckCircle2 className="w-3.5 h-3.5" />
              Passed
            </span>
          )}
          {artifacts?.lastTestPassed === false && (
            <span className="inline-flex items-center gap-1 text-xs font-medium text-rose-700">
              <XCircle className="w-3.5 h-3.5" />
              Failed
            </span>
          )}
        </div>

        {artifacts?.lastTestOutput ? (
          <pre className="p-3.5 rounded-lg bg-slate-950 text-slate-200 text-[11px] font-mono leading-relaxed overflow-x-auto max-h-64 whitespace-pre-wrap">
            {artifacts.lastTestOutput}
          </pre>
        ) : (
          <div className="p-4 rounded-lg border border-dashed border-slate-200 text-xs text-slate-400 text-center">
            Tests have not run for this task yet.
          </div>
        )}
      </section>
    </div>
  );
};
