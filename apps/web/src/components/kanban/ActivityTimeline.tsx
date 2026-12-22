import React, { useEffect, useRef } from 'react';
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  GitCommit,
  MessageSquare,
  Sparkles,
  Terminal,
  User,
  Wrench,
} from 'lucide-react';
import type { ActorProfile, AgentActivityEvent } from '@swarm/types';
import { ActorAvatar } from '../common/ActorAvatar';

interface ActivityTimelineProps {
  events: AgentActivityEvent[];
  profilesById: Map<string, ActorProfile>;
  isRunning?: boolean;
}

const KIND_LABELS: Record<AgentActivityEvent['kind'], string> = {
  thought: 'Update',
  tool_call: 'Tool',
  tool_result: 'Output',
  subagent: 'Sub-Agent',
  skill_mutation: 'Skill',
  git_commit: 'Commit',
  human_steer: 'Note',
  status: 'Status',
  error: 'Error',
};

function humanizeSpeaker(raw: string): string {
  if (raw === 'Coordinator (gen:0)') return 'Agent';
  if (raw === 'Human Reviewer' || raw === 'Human QA') return 'You';
  if (raw === 'Git Proxy') return 'Git';
  return raw.replace(/\s*\(gen:\d+\)/g, '');
}

function getEventIcon(kind: AgentActivityEvent['kind']) {
  switch (kind) {
    case 'thought':
      return <Bot className="w-3.5 h-3.5 text-slate-500" />;
    case 'tool_call':
      return <Wrench className="w-3.5 h-3.5 text-slate-500" />;
    case 'tool_result':
      return <Terminal className="w-3.5 h-3.5 text-slate-400" />;
    case 'subagent':
      return <Sparkles className="w-3.5 h-3.5 text-sky-600" />;
    case 'skill_mutation':
      return <Sparkles className="w-3.5 h-3.5 text-emerald-600" />;
    case 'git_commit':
      return <GitCommit className="w-3.5 h-3.5 text-emerald-600" />;
    case 'human_steer':
      return <User className="w-3.5 h-3.5 text-sky-700" />;
    case 'error':
      return <AlertTriangle className="w-3.5 h-3.5 text-rose-600" />;
    default:
      return <CheckCircle2 className="w-3.5 h-3.5 text-slate-400" />;
  }
}

export const ActivityTimeline: React.FC<ActivityTimelineProps> = ({
  events,
  profilesById,
  isRunning,
}) => {
  const bottomRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (isRunning && bottomRef.current) {
      bottomRef.current.scrollIntoView({ behavior: 'smooth', block: 'end' });
    }
  }, [events.length, isRunning]);

  if (events.length === 0) {
    return (
      <div className="py-10 text-center space-y-1.5">
        <MessageSquare className="w-5 h-5 text-slate-300 mx-auto" />
        <p className="text-xs font-medium text-slate-600">No activity yet</p>
        <p className="text-xs text-slate-400">
          Start the agent to watch its steps, file edits, and test runs live.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-2">
      {events.map((evt) => {
        const isError = evt.kind === 'error';
        const isHuman = evt.kind === 'human_steer';
        const actor = evt.actorId ? profilesById.get(evt.actorId) : undefined;
        const displayName = actor?.name ?? humanizeSpeaker(evt.agentLabel);

        return (
          <div
            key={evt.id}
            className={`p-3 rounded-lg border text-xs space-y-1 ${
              isError
                ? 'bg-rose-50/70 border-rose-200'
                : isHuman
                  ? 'bg-sky-50/60 border-sky-200/80'
                  : 'bg-white border-slate-200'
            }`}
          >
            <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500">
              <span className="inline-flex items-center gap-1.5 font-medium text-slate-800 min-w-0">
                {actor ? <ActorAvatar profile={actor} size="xs" /> : getEventIcon(evt.kind)}
                <span className="truncate">{displayName}</span>
                {actor && (
                  <span className="font-mono text-[10px] text-slate-400 shrink-0">{actor.id}</span>
                )}
                <span className="text-slate-400 font-normal shrink-0">
                  · {KIND_LABELS[evt.kind]}
                </span>
              </span>
              <span className="font-mono tabular-nums shrink-0 text-slate-400">
                {new Date(evt.timestamp).toLocaleTimeString([], {
                  hour: '2-digit',
                  minute: '2-digit',
                  second: '2-digit',
                })}
              </span>
            </div>

            <div className="text-slate-800 leading-relaxed break-words pl-6">{evt.summary}</div>

            {evt.detail && (
              <details className="pl-6 pt-0.5">
                <summary className="text-[11px] text-slate-500 hover:text-slate-800 cursor-pointer select-none">
                  Show details
                </summary>
                <pre className="mt-1.5 p-2.5 rounded-md bg-slate-950 text-slate-200 text-[11px] font-mono overflow-x-auto max-h-48 whitespace-pre-wrap">
                  {evt.detail}
                </pre>
              </details>
            )}
          </div>
        );
      })}
      <div ref={bottomRef} />
    </div>
  );
};
