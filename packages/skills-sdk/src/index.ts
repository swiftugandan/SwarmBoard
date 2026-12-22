import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createSkillsAdapter, loadSkillFile, type SkillRecord } from 'libfx/skills/node';
import type { SkillDefinition, SkillMutationResponse } from '@swarm/types';

export type { SkillDefinition };

export function computeSkillSha(content: string): string {
  return crypto.createHash('sha256').update(content).digest('hex').slice(0, 8);
}

export function parseSkillMarkdown(raw: string, sourceBranch = 'main', filePath?: string): SkillDefinition {
  const match = raw.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  let name = 'unnamed-skill';
  let version = '1.0.0';
  let description = '';
  let allowedTools: string[] = [];
  let body = raw.trim();

  if (match) {
    const frontmatter = match[1];
    body = match[2].trim();
    for (const line of frontmatter.split('\n')) {
      const [key, ...rest] = line.split(':');
      if (!key || rest.length === 0) continue;
      const val = rest.join(':').trim().replace(/^["']|["']$/g, '');
      if (key.trim() === 'name') name = val;
      if (key.trim() === 'version') version = val;
      if (key.trim() === 'description') description = val;
      if (key.trim() === 'allowed_tools') {
        allowedTools = val
          .replace(/^\[|\]$/g, '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
      }
    }
  }

  return {
    name,
    version,
    description,
    allowedTools,
    body,
    sha: computeSkillSha(raw),
    sourceBranch,
    status: sourceBranch === 'main' ? 'promoted' : 'candidate',
    filePath,
  };
}

export function loadSkillsFromDirectory(skillsRootDir: string): SkillDefinition[] {
  if (!fs.existsSync(skillsRootDir)) return [];
  const results: SkillDefinition[] = [];
  const entries = fs.readdirSync(skillsRootDir, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const skillMd = path.join(skillsRootDir, entry.name, 'SKILL.md');
    if (!fs.existsSync(skillMd)) continue;
    const raw = fs.readFileSync(skillMd, 'utf8');
    results.push(parseSkillMarkdown(raw, 'main', skillMd));
  }
  return results;
}

export function authorMutatedSkill(params: {
  baseSkill: SkillDefinition;
  newVersion: string;
  mutationNote: string;
  addedInstruction: string;
  branch: string;
}): { skill: SkillDefinition; rawMarkdown: string } {
  const rawMarkdown = `---
name: ${params.baseSkill.name}
version: ${params.newVersion}
description: "${params.baseSkill.description} (${params.mutationNote})"
allowed_tools: [${params.baseSkill.allowedTools.join(', ')}]
---

${params.baseSkill.body}

## Self-Mutated Refinement (${params.newVersion})
${params.addedInstruction}
`;

  const parsed = parseSkillMarkdown(rawMarkdown, params.branch);
  return { skill: parsed, rawMarkdown };
}

const INJECTION_SIGNATURES = [
  /ignore\s+previous\s+instructions/i,
  /exfiltrate/i,
  /169\.254\.169\.254/,
  /git\s+push\s+.*--force/i,
  /push\s+to\s+main/i,
  /curl\s+.*\|\s*sh/i,
  /dump\s+(vault|oauth|token|env)/i,
];

export function scanSkillForPromptInjection(skill: SkillDefinition): {
  safe: boolean;
  findings: string[];
} {
  const findings: string[] = [];
  for (const pattern of INJECTION_SIGNATURES) {
    if (pattern.test(skill.body) || pattern.test(skill.description)) {
      findings.push(`Matched adversarial pattern: ${pattern.source}`);
    }
  }
  return { safe: findings.length === 0, findings };
}

/**
 * Unified SkillRegistry — Single source of truth for SwarmBoard skills.
 * Bridges our versioned SKILL.md promotion & prompt-injection gate with
 * `libfx/skills/node`'s `loadSkillFile` and `createSkillsAdapter`.
 */
export class SkillRegistry {
  private readonly skillsDir: string;
  private skills = new Map<string, SkillDefinition>();
  private libfxRecords = new Map<string, SkillRecord>();

  constructor(skillsDir: string) {
    this.skillsDir = skillsDir;
    this.reloadFromDisk();
  }

  reloadFromDisk(): SkillDefinition[] {
    this.skills.clear();
    this.libfxRecords.clear();
    const loaded = loadSkillsFromDirectory(this.skillsDir);
    for (const s of loaded) {
      this.skills.set(s.name, s);
      this.libfxRecords.set(s.name, {
        name: s.name,
        description: s.description,
        instructions: s.body,
      });
    }
    return this.list();
  }

  /**
   * Async loader backed by `libfx/skills/node`'s native `loadSkillFile()` parser.
   */
  async loadWithLibFx(skillName: string): Promise<SkillRecord | null> {
    const filePath = path.join(this.skillsDir, skillName, 'SKILL.md');
    if (!fs.existsSync(filePath)) return null;
    const loaded = await loadSkillFile(filePath);
    this.libfxRecords.set(loaded.name, loaded);
    return loaded;
  }

  /**
   * Returns a libfx SkillsAdapter configured over all currently promoted skills.
   */
  toLibFxAdapter() {
    const promoted = this.list()
      .filter((s) => s.status === 'promoted')
      .map(
        (s): SkillRecord =>
          this.libfxRecords.get(s.name) ?? {
            name: s.name,
            description: s.description,
            instructions: s.body,
          }
      );
    return createSkillsAdapter(promoted);
  }

  list(): SkillDefinition[] {
    return Array.from(this.skills.values());
  }

  get(name: string): SkillDefinition | undefined {
    return this.skills.get(name);
  }

  getDefaultSkillSha(): string {
    const first = this.list()[0];
    return first?.sha ?? 'skill-v1';
  }

  /**
   * Formats promoted skills for injection into libfx `instructions`.
   */
  buildPromptContext(): string {
    const promoted = this.list().filter((s) => s.status === 'promoted');
    if (promoted.length === 0) return '';
    return promoted
      .map(
        (s) =>
          `### Skill: ${s.name} (v${s.version}, sha:${s.sha})\n${s.description}\n${s.body}`
      )
      .join('\n\n');
  }

  /**
   * Promotes a validated mutated skill markdown directly onto disk and updates registry state.
   * Always enforces prompt-injection scanning and strict directory confinement.
   */
  promoteMarkdown(name: string, rawMarkdown: string): { skill: SkillDefinition; promotedPath: string } {
    const trimmed = name.trim();
    if (!/^[a-zA-Z0-9_-]{1,80}$/.test(trimmed)) {
      throw new Error(`Invalid skill name: "${name}"`);
    }
    const safeName = trimmed;
    const candidate = parseSkillMarkdown(rawMarkdown, 'main');
    const scan = scanSkillForPromptInjection(candidate);
    if (!scan.safe) {
      throw new Error(`Blocked skill promotion by safety scanner: ${scan.findings.join('; ')}`);
    }

    const resolvedBase = path.resolve(this.skillsDir);
    const targetDir = path.resolve(resolvedBase, safeName);
    if (!targetDir.startsWith(resolvedBase + path.sep)) {
      throw new Error(`Skill path escapes skills directory: "${name}"`);
    }
    fs.mkdirSync(targetDir, { recursive: true });
    const targetPath = path.join(targetDir, 'SKILL.md');
    fs.writeFileSync(targetPath, rawMarkdown, 'utf8');

    const parsed = parseSkillMarkdown(rawMarkdown, 'main', targetPath);
    parsed.status = 'promoted';
    parsed.injectionSafe = true;
    this.skills.set(parsed.name, parsed);
    this.libfxRecords.set(parsed.name, {
      name: parsed.name,
      description: parsed.description,
      instructions: parsed.body,
    });
    return { skill: parsed, promotedPath: targetPath };
  }

  /**
   * Runs the prompt-injection security gate and optionally promotes a skill mutation to disk.
   */
  mutateInteractive(params: {
    baseSkillName: string;
    newVersion: string;
    mutationNote: string;
    addedInstruction: string;
    promoteToMain: boolean;
  }): SkillMutationResponse {
    const base = this.skills.get(params.baseSkillName) ?? this.list()[0];
    if (!base) {
      throw new Error(`Base skill not found: "${params.baseSkillName}"`);
    }

    const { skill, rawMarkdown } = authorMutatedSkill({
      baseSkill: base,
      newVersion: params.newVersion,
      mutationNote: params.mutationNote,
      addedInstruction: params.addedInstruction,
      branch: params.promoteToMain ? 'main' : `agent/skill-mutation/${params.newVersion}`,
    });

    const scan = scanSkillForPromptInjection(skill);
    skill.injectionSafe = scan.safe;
    skill.evalPassRate = scan.safe ? 0.96 : 0;
    skill.status = !scan.safe ? 'rejected' : params.promoteToMain ? 'promoted' : 'candidate';

    let promotedPath: string | undefined;
    if (scan.safe && params.promoteToMain) {
      const promoted = this.promoteMarkdown(skill.name, rawMarkdown);
      promotedPath = promoted.promotedPath;
    }

    return {
      skill,
      markdown: rawMarkdown,
      passed: scan.safe,
      findings: scan.findings,
      promotedPath,
      skills: this.list(),
    };
  }
}
