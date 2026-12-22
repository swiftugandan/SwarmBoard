import type {
  ActorKind,
  ActorProfile,
  AdminOverview,
  BoardResponse,
  CardDetailResponse,
  KanbanCard,
  RepoOverview,
  SkillDefinition,
  SkillMutationResponse,
  TestRunOutput,
  WorkspaceSettings,
} from '@swarm/types';

export type {
  ActorKind,
  ActorProfile,
  AdminOverview,
  BoardResponse,
  CardDetailResponse,
  RepoOverview,
  SkillMutationResponse,
  TestRunOutput,
  WorkspaceSettings,
};

export interface AvatarPresetsResponse {
  human: Array<{ label: string; url: string }>;
  agent: Array<{ label: string; url: string }>;
}

export class ApiError extends Error {
  readonly status: number;
  readonly findings?: string[];

  constructor(status: number, message: string, findings?: string[]) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.findings = findings;
  }
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init?.headers ?? {}),
    },
  });

  const text = await res.text();
  let parsed: Record<string, unknown> = {};
  if (text) {
    try {
      parsed = JSON.parse(text) as Record<string, unknown>;
    } catch {
      parsed = { error: text };
    }
  }

  if (!res.ok) {
    const msg =
      typeof parsed.error === 'string' && parsed.error
        ? parsed.error
        : `Request failed with status ${res.status}`;
    const findings = Array.isArray(parsed.findings) ? (parsed.findings as string[]) : undefined;
    throw new ApiError(res.status, msg, findings);
  }

  return parsed as T;
}

// --- Board & Card Endpoints ---

export function fetchBoard(): Promise<BoardResponse> {
  return requestJson<BoardResponse>('/api/board');
}

export function fetchCardDetails(cardId: string): Promise<CardDetailResponse> {
  return requestJson<CardDetailResponse>(`/api/cards/${encodeURIComponent(cardId)}`);
}

export function createCard(payload: {
  title: string;
  description: string;
  priority: 'P0' | 'P1' | 'P2';
  assignedAgentId?: string;
  ownerHumanId?: string;
  budgetCapUsd?: number;
  maxDepth?: number;
  startImmediately: boolean;
}): Promise<{ card: KanbanCard; started: boolean }> {
  return requestJson('/api/cards', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function assignCard(
  cardId: string,
  payload: { assignedAgentId?: string; ownerHumanId?: string }
): Promise<{ card: KanbanCard }> {
  return requestJson(`/api/cards/${encodeURIComponent(cardId)}/assign`, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
}

export function startCard(cardId: string): Promise<{ started: boolean; cardId: string }> {
  return requestJson(`/api/cards/${encodeURIComponent(cardId)}/start`, {
    method: 'POST',
  });
}

export function rerunCard(cardId: string): Promise<{ started: boolean; cardId: string }> {
  return requestJson(`/api/cards/${encodeURIComponent(cardId)}/rerun`, {
    method: 'POST',
  });
}

export function cancelCard(cardId: string): Promise<{ cancelled: boolean; cardId: string }> {
  return requestJson(`/api/cards/${encodeURIComponent(cardId)}/cancel`, {
    method: 'POST',
  });
}

export function steerCard(
  cardId: string,
  text: string,
  actorId?: string
): Promise<{ mode: 'steered_live' | 'started_continuation'; card: KanbanCard }> {
  return requestJson(`/api/cards/${encodeURIComponent(cardId)}/steer`, {
    method: 'POST',
    body: JSON.stringify({ text, actorId }),
  });
}

export function approveMergeCard(
  cardId: string,
  promoteMutatedSkill: boolean,
  actorId?: string
): Promise<{ card: KanbanCard; merge: { merged: boolean; sha: string; message: string } }> {
  return requestJson(`/api/cards/${encodeURIComponent(cardId)}/approve-merge`, {
    method: 'POST',
    body: JSON.stringify({ promoteMutatedSkill, actorId }),
  });
}

export function deleteCard(cardId: string): Promise<{ deleted: boolean }> {
  return requestJson(`/api/cards/${encodeURIComponent(cardId)}`, {
    method: 'DELETE',
  });
}

// --- Repository & Test Runner Endpoints ---

export function fetchRepoOverview(branch: string): Promise<RepoOverview> {
  return requestJson(`/api/repo/overview?branch=${encodeURIComponent(branch)}`);
}

export function fetchRepoFile(
  branch: string,
  filePath: string
): Promise<{ path: string; branch: string; content: string }> {
  return requestJson(
    `/api/repo/file?branch=${encodeURIComponent(branch)}&path=${encodeURIComponent(filePath)}`
  );
}

export function saveRepoFile(payload: {
  path: string;
  content: string;
  commitMessage: string;
}): Promise<{ saved: boolean; sha: string }> {
  return requestJson('/api/repo/file', {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
}

export function runRepoTests(branch: string): Promise<TestRunOutput> {
  return requestJson('/api/repo/test', {
    method: 'POST',
    body: JSON.stringify({ branch }),
  });
}

// --- Skills Endpoints ---

export function fetchSkills(): Promise<{ skills: SkillDefinition[] }> {
  return requestJson('/api/skills');
}

export function mutateSkill(payload: {
  baseSkillName: string;
  addedInstruction: string;
  promoteIfSafe: boolean;
}): Promise<SkillMutationResponse> {
  return requestJson('/api/skills/mutate', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function saveSkill(payload: {
  name: string;
  markdown: string;
}): Promise<{ saved: boolean; path: string; skills: SkillDefinition[] }> {
  return requestJson('/api/skills/save', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

// --- Workspace Settings & Admin Endpoints ---

export function fetchSettings(): Promise<{ settings: WorkspaceSettings }> {
  return requestJson('/api/settings');
}

export function updateSettings(
  patch: Partial<WorkspaceSettings>
): Promise<{ settings: WorkspaceSettings }> {
  return requestJson('/api/settings', {
    method: 'PUT',
    body: JSON.stringify(patch),
  });
}

export function fetchAdminOverview(): Promise<AdminOverview> {
  return requestJson('/api/admin/overview');
}

export function releaseIdleSandboxes(): Promise<{
  releasedCount: number;
  activeSandboxes: number;
}> {
  return requestJson('/api/admin/release-idle-sandboxes', {
    method: 'POST',
  });
}

// --- Human & Agent Profiles Endpoints ---

export function fetchProfiles(): Promise<{
  profiles: ActorProfile[];
  avatarPresets: AvatarPresetsResponse;
}> {
  return requestJson('/api/profiles');
}

export function createProfile(payload: {
  id?: string;
  kind: ActorKind;
  name: string;
  handle?: string;
  role?: string;
  avatarUrl?: string;
  model?: string;
  specialty?: string;
}): Promise<{ profile: ActorProfile; profiles: ActorProfile[] }> {
  return requestJson('/api/profiles', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function updateProfile(
  profileId: string,
  patch: {
    name?: string;
    handle?: string;
    role?: string;
    avatarUrl?: string;
    model?: string;
    specialty?: string;
  }
): Promise<{ profile: ActorProfile; profiles: ActorProfile[] }> {
  return requestJson(`/api/profiles/${encodeURIComponent(profileId)}`, {
    method: 'PUT',
    body: JSON.stringify(patch),
  });
}

export function deleteProfile(
  profileId: string
): Promise<{ deleted: boolean; profiles: ActorProfile[] }> {
  return requestJson(`/api/profiles/${encodeURIComponent(profileId)}`, {
    method: 'DELETE',
  });
}
