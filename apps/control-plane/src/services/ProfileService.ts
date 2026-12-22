import crypto from 'node:crypto';
import type { EventBus, ProfileRepository } from '@swarm/ports';
import type { ActorKind, ActorProfile } from '@swarm/types';

const PROFILE_ID_REGEX = /^[a-z0-9][a-z0-9_-]{2,48}$/;
const MODEL_ID_REGEX = /^[A-Za-z0-9._:/-]{2,80}$/;

export const AVATAR_PRESETS = {
  human: [
    {
      label: 'Studio Portrait 1',
      url: '/src/assets/images/avatar_human_lead_1797943851273.jpg',
    },
    {
      label: 'Studio Portrait 2',
      url: '/src/assets/images/avatar_human_reviewer_1797943851837.jpg',
    },
  ],
  agent: [
    {
      label: 'Cobalt Arch',
      url: '/src/assets/images/avatar_agent_atlas_1797943851098.jpg',
    },
    {
      label: 'Titanium Prism',
      url: '/src/assets/images/avatar_agent_nova_1797943849151.jpg',
    },
    {
      label: 'Amber Ring',
      url: '/src/assets/images/avatar_agent_veritas_1797943851163.jpg',
    },
  ],
} as const;

const LOCAL_AVATAR_REGEX = /^\/src\/assets\/images\/[A-Za-z0-9._-]+\.(jpg|jpeg|png|webp|svg)$/i;

function sanitizeAvatarUrl(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string' || !raw.trim()) return fallback;
  const trimmed = raw.trim();
  if (trimmed.length > 500) {
    throw new Error('Avatar URL must be 500 characters or fewer.');
  }
  if (LOCAL_AVATAR_REGEX.test(trimmed)) {
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' && !parsed.username && !parsed.password) {
      return parsed.toString();
    }
  } catch {
    // fall through to error
  }
  throw new Error('Avatar URL must be a workspace preset image or an https:// URL.');
}

function slugifyId(name: string, kind: ActorKind): string {
  const prefix = kind === 'human' ? 'hum' : 'agt';
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24);
  return `${prefix}-${base || crypto.randomBytes(3).toString('hex')}`;
}

function normalizeHandle(raw: unknown, name: string): string {
  const candidate = typeof raw === 'string' && raw.trim() ? raw.trim() : name.split(/\s+/)[0] || 'member';
  const cleaned = candidate
    .replace(/^@+/, '')
    .toLowerCase()
    .replace(/[^a-z0-9._-]/g, '')
    .slice(0, 30);
  return `@${cleaned || 'member'}`;
}

function createStarterProfiles(): ActorProfile[] {
  const now = Date.now();
  return [
    {
      id: 'hum-priya',
      kind: 'human',
      name: 'Priya Nair',
      handle: '@priya',
      role: 'Engineering Lead',
      avatarUrl: AVATAR_PRESETS.human[0].url,
      createdAt: now,
      updatedAt: now,
    },
    {
      id: 'hum-elena',
      kind: 'human',
      name: 'Elena Rostova',
      handle: '@elena',
      role: 'Staff Reviewer',
      avatarUrl: AVATAR_PRESETS.human[1].url,
      createdAt: now + 1,
      updatedAt: now + 1,
    },
    {
      id: 'agt-atlas',
      kind: 'agent',
      name: 'Atlas',
      handle: '@atlas',
      role: 'Full-Stack Engineer',
      avatarUrl: AVATAR_PRESETS.agent[0].url,
      specialty: 'Pragmatic bug fixes, clean module boundaries, and clear incremental diffs.',
      createdAt: now + 2,
      updatedAt: now + 2,
    },
    {
      id: 'agt-nova',
      kind: 'agent',
      name: 'Nova',
      handle: '@nova',
      role: 'Security & Systems',
      avatarUrl: AVATAR_PRESETS.agent[1].url,
      specialty: 'Cryptography, authentication, input validation, and concurrency safety.',
      createdAt: now + 3,
      updatedAt: now + 3,
    },
    {
      id: 'agt-veritas',
      kind: 'agent',
      name: 'Veritas',
      handle: '@veritas',
      role: 'QA & Verification',
      avatarUrl: AVATAR_PRESETS.agent[2].url,
      specialty: 'Boundary-condition unit tests, regression suites, and skill refinement.',
      createdAt: now + 4,
      updatedAt: now + 4,
    },
  ];
}

export interface ProfileServiceDeps {
  repository: ProfileRepository;
  eventBus: EventBus;
}

/**
 * Manages persisted human and agent identities (IDs, display names, handles, roles, avatars, and specialties).
 */
export class ProfileService {
  private readonly repo: ProfileRepository;
  private readonly eventBus: EventBus;
  private profiles = new Map<string, ActorProfile>();

  constructor(deps: ProfileServiceDeps) {
    this.repo = deps.repository;
    this.eventBus = deps.eventBus;

    const stored = this.repo.loadAllProfiles();
    if (stored.length === 0) {
      for (const starter of createStarterProfiles()) {
        this.profiles.set(starter.id, starter);
        this.repo.saveProfile(starter);
      }
    } else {
      for (const p of stored) {
        this.profiles.set(p.id, p);
      }
    }
  }

  list(kind?: ActorKind): ActorProfile[] {
    const all = Array.from(this.profiles.values()).sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === 'human' ? -1 : 1;
      return a.createdAt - b.createdAt;
    });
    return kind ? all.filter((p) => p.kind === kind) : all;
  }

  get(id: string | undefined): ActorProfile | undefined {
    if (!id) return undefined;
    return this.profiles.get(id);
  }

  getDefaultHuman(): ActorProfile {
    return this.list('human')[0] ?? createStarterProfiles()[0];
  }

  getDefaultAgent(): ActorProfile {
    return this.list('agent')[0] ?? createStarterProfiles()[2];
  }

  create(input: {
    id?: string;
    kind: ActorKind;
    name: string;
    handle?: string;
    role?: string;
    avatarUrl?: string;
    model?: string;
    specialty?: string;
  }): ActorProfile {
    if (input.kind !== 'human' && input.kind !== 'agent') {
      throw new Error('Profile kind must be "human" or "agent".');
    }
    const name = typeof input.name === 'string' ? input.name.trim() : '';
    if (!name || name.length > 80) {
      throw new Error('Profile name is required and must be 80 characters or fewer.');
    }

    let id = typeof input.id === 'string' && input.id.trim()
      ? input.id.trim().toLowerCase()
      : slugifyId(name, input.kind);

    if (!PROFILE_ID_REGEX.test(id)) {
      throw new Error('Profile ID must be 3–49 characters using lowercase letters, numbers, dashes, or underscores.');
    }
    if (this.profiles.has(id)) {
      if (input.id) {
        throw new Error(`Profile ID "${id}" already exists.`);
      }
      id = `${id}-${crypto.randomBytes(2).toString('hex')}`;
    }

    const fallbackAvatar =
      input.kind === 'human' ? AVATAR_PRESETS.human[0].url : AVATAR_PRESETS.agent[0].url;
    const avatarUrl = sanitizeAvatarUrl(input.avatarUrl, fallbackAvatar);

    let model: string | undefined;
    if (input.kind === 'agent' && typeof input.model === 'string' && input.model.trim()) {
      if (!MODEL_ID_REGEX.test(input.model.trim())) {
        throw new Error('Model override contains invalid characters.');
      }
      model = input.model.trim();
    }

    const specialty =
      input.kind === 'agent' && typeof input.specialty === 'string' && input.specialty.trim()
        ? input.specialty.trim().slice(0, 400)
        : undefined;

    const now = Date.now();
    const profile: ActorProfile = {
      id,
      kind: input.kind,
      name,
      handle: normalizeHandle(input.handle, name),
      role: (typeof input.role === 'string' ? input.role.trim() : '').slice(0, 60) ||
        (input.kind === 'human' ? 'Engineer' : 'Autonomous Agent'),
      avatarUrl,
      model,
      specialty,
      createdAt: now,
      updatedAt: now,
    };

    this.profiles.set(profile.id, profile);
    this.repo.saveProfile(profile);
    this.emitUpdated();
    return { ...profile };
  }

  update(
    id: string,
    patch: {
      name?: string;
      handle?: string;
      role?: string;
      avatarUrl?: string;
      model?: string;
      specialty?: string;
    }
  ): ActorProfile {
    const existing = this.profiles.get(id);
    if (!existing) {
      throw new Error(`Profile not found: ${id}`);
    }

    const next: ActorProfile = { ...existing };

    if (patch.name !== undefined) {
      const name = typeof patch.name === 'string' ? patch.name.trim() : '';
      if (!name || name.length > 80) {
        throw new Error('Profile name must be between 1 and 80 characters.');
      }
      next.name = name;
    }

    if (patch.handle !== undefined) {
      next.handle = normalizeHandle(patch.handle, next.name);
    }

    if (patch.role !== undefined) {
      const role = typeof patch.role === 'string' ? patch.role.trim() : '';
      if (role.length > 60) {
        throw new Error('Role must be 60 characters or fewer.');
      }
      next.role = role || (existing.kind === 'human' ? 'Engineer' : 'Autonomous Agent');
    }

    if (patch.avatarUrl !== undefined) {
      next.avatarUrl = sanitizeAvatarUrl(patch.avatarUrl, existing.avatarUrl);
    }

    if (existing.kind === 'agent' && patch.model !== undefined) {
      const trimmed = typeof patch.model === 'string' ? patch.model.trim() : '';
      if (!trimmed) {
        next.model = undefined;
      } else {
        if (!MODEL_ID_REGEX.test(trimmed)) {
          throw new Error('Model override contains invalid characters.');
        }
        next.model = trimmed;
      }
    }

    if (existing.kind === 'agent' && patch.specialty !== undefined) {
      const trimmed = typeof patch.specialty === 'string' ? patch.specialty.trim() : '';
      next.specialty = trimmed ? trimmed.slice(0, 400) : undefined;
    }

    next.updatedAt = Date.now();
    this.profiles.set(next.id, next);
    this.repo.saveProfile(next);
    this.emitUpdated();
    return { ...next };
  }

  delete(id: string): boolean {
    const existing = this.profiles.get(id);
    if (!existing) return false;

    const sameKind = this.list(existing.kind);
    if (sameKind.length <= 1) {
      throw new Error(`Cannot delete the last remaining ${existing.kind} profile.`);
    }

    this.profiles.delete(id);
    this.repo.deleteProfile(id);
    this.emitUpdated();
    return true;
  }

  private emitUpdated(): void {
    this.eventBus.emit({
      type: 'profiles_updated',
      profiles: this.list(),
    });
  }
}
