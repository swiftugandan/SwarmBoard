import type { EventBus, WorkspaceSettingsRepository } from '@swarm/ports';
import type { WorkspaceSettings } from '@swarm/types';

const MODEL_ID_REGEX = /^[A-Za-z0-9._:/-]{2,80}$/;

export function createDefaultWorkspaceSettings(): WorkspaceSettings {
  return {
    defaultModel: process.env.SWARM_MODEL?.trim() || 'gemini-3-flash-preview',
    defaultBudgetCapUsd: 3.0,
    defaultMaxDepth: 2,
    defaultMaxActiveReplicas: 4,
    autoStartNewTasks: true,
    autoPromoteSafeSkills: false,
    updatedAt: Date.now(),
  };
}

export interface WorkspaceSettingsServiceDeps {
  repository: WorkspaceSettingsRepository;
  eventBus: EventBus;
}

/**
 * Manages persisted workspace-level defaults and governance parameters.
 * Never stores or exposes API keys or secrets.
 */
export class WorkspaceSettingsService {
  private readonly repo: WorkspaceSettingsRepository;
  private readonly eventBus: EventBus;
  private current: WorkspaceSettings;

  constructor(deps: WorkspaceSettingsServiceDeps) {
    this.repo = deps.repository;
    this.eventBus = deps.eventBus;

    const defaults = createDefaultWorkspaceSettings();
    const stored = this.repo.loadSettings();
    if (stored) {
      this.current = {
        ...defaults,
        ...stored,
      };
    } else {
      this.current = defaults;
      this.repo.saveSettings(this.current);
    }
  }

  get(): WorkspaceSettings {
    return { ...this.current };
  }

  update(patch: Partial<WorkspaceSettings>): WorkspaceSettings {
    const next: WorkspaceSettings = { ...this.current };

    if (patch.defaultModel !== undefined) {
      if (typeof patch.defaultModel !== 'string' || !MODEL_ID_REGEX.test(patch.defaultModel.trim())) {
        throw new Error(
          'Model identifier must be 2–80 characters using letters, numbers, dots, dashes, colons, or slashes.'
        );
      }
      next.defaultModel = patch.defaultModel.trim();
    }

    if (patch.defaultBudgetCapUsd !== undefined) {
      const val = Number(patch.defaultBudgetCapUsd);
      if (!Number.isFinite(val) || val < 0.25 || val > 50) {
        throw new Error('Default budget cap must be between $0.25 and $50.00.');
      }
      next.defaultBudgetCapUsd = Number(val.toFixed(2));
    }

    if (patch.defaultMaxDepth !== undefined) {
      const val = Number(patch.defaultMaxDepth);
      if (!Number.isInteger(val) || val < 0 || val > 3) {
        throw new Error('Max sub-agent depth must be an integer between 0 and 3.');
      }
      next.defaultMaxDepth = val;
    }

    if (patch.defaultMaxActiveReplicas !== undefined) {
      const val = Number(patch.defaultMaxActiveReplicas);
      if (!Number.isInteger(val) || val < 1 || val > 8) {
        throw new Error('Max parallel sub-agents must be an integer between 1 and 8.');
      }
      next.defaultMaxActiveReplicas = val;
    }

    if (patch.autoStartNewTasks !== undefined) {
      if (typeof patch.autoStartNewTasks !== 'boolean') {
        throw new Error('autoStartNewTasks must be a boolean.');
      }
      next.autoStartNewTasks = patch.autoStartNewTasks;
    }

    if (patch.autoPromoteSafeSkills !== undefined) {
      if (typeof patch.autoPromoteSafeSkills !== 'boolean') {
        throw new Error('autoPromoteSafeSkills must be a boolean.');
      }
      next.autoPromoteSafeSkills = patch.autoPromoteSafeSkills;
    }

    next.updatedAt = Date.now();
    this.current = next;
    this.repo.saveSettings(next);
    this.eventBus.emit({
      type: 'settings_updated',
      settings: next,
    });
    return { ...next };
  }
}
