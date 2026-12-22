import crypto from 'node:crypto';
import express, { type Router } from 'express';
import { parseSkillMarkdown, scanSkillForPromptInjection } from '@swarm/skills-sdk';
import type { SsePayload } from '@swarm/types';
import type { PlatformRuntime } from '../runtime.ts';
import { AVATAR_PRESETS } from '../services/ProfileService.ts';

function verifyTimingSafeToken(expected: string, provided: string): boolean {
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(provided, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/**
 * Control Plane HTTP & SSE Router mounted at /api.
 */
export function createControlPlaneRouter(runtime: PlatformRuntime): Router {
  const router = express.Router();
  const { boardService, orchestrator, skillRegistry, eventBus, settingsService, profileService } = runtime;

  // Guard mutating browser requests against cross-site origins & optional Bearer token in production
  router.use((req, res, next) => {
    const apiToken = process.env.SWARM_API_TOKEN?.trim();
    if (apiToken && req.path !== '/health') {
      const authHeader = req.header('authorization') ?? '';
      const provided = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
      if (!verifyTimingSafeToken(apiToken, provided)) {
        res.status(401).json({ error: 'Unauthorized' });
        return;
      }
    }

    if (req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'OPTIONS') {
      const origin = req.header('origin');
      const host = req.header('x-forwarded-host') || req.header('host');
      if (origin && host) {
        try {
          const originHost = new URL(origin).host;
          if (originHost !== host) {
            res.status(403).json({ error: 'Cross-origin mutation rejected' });
            return;
          }
        } catch {
          res.status(403).json({ error: 'Invalid Origin header' });
          return;
        }
      }
    }
    next();
  });

  // --- Health & Readiness ---
  router.get('/health', (_req, res) => {
    const cards = boardService.listCards();
    const runningCardIds = cards.filter((c) => orchestrator.isCardRunning(c.id)).map((c) => c.id);
    res.json({
      status: 'ok',
      backend: orchestrator.backendName,
      uptimeSec: Math.floor(process.uptime()),
      activeSandboxes: runtime.tier1.listActive().length,
      runningCards: runningCardIds.length,
      branches: runtime.gitProxy.listBranches().length,
      promotedSkills: skillRegistry.list().filter((s) => s.status === 'promoted').length,
    });
  });

  // --- Live Server-Sent Events Stream with Last-Event-ID Replay ---
  router.get('/stream', (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const headerLastId = req.header('last-event-id');
    const queryLastSeq = typeof req.query.lastEventSeq === 'string' ? req.query.lastEventSeq : undefined;
    const rawSeq = headerLastId ?? queryLastSeq;
    const parsedSeq = rawSeq !== undefined ? Number.parseInt(rawSeq, 10) : NaN;
    const lastEventSeq = Number.isFinite(parsedSeq) && parsedSeq >= 0 ? parsedSeq : undefined;

    const writeFrame = (payload: SsePayload) => {
      res.write(`id: ${payload.eventSeq}\ndata: ${JSON.stringify(payload)}\n\n`);
    };

    const connectedPayload: SsePayload = {
      eventSeq: eventBus.currentSeq,
      type: 'connected',
      timestamp: Date.now(),
    };
    writeFrame(connectedPayload);

    const unsubscribe = eventBus.subscribe(writeFrame, lastEventSeq);

    const keepAlive = setInterval(() => {
      res.write(': keepalive\n\n');
    }, 20_000);

    req.on('close', () => {
      clearInterval(keepAlive);
      unsubscribe();
    });
  });

  // --- Kanban Board & Autonomous Agent APIs ---
  router.get('/board', (_req, res) => {
    const cards = boardService.listCards();
    const runningCardIds = cards.filter((c) => orchestrator.isCardRunning(c.id)).map((c) => c.id);
    res.json({
      cards,
      runningCardIds,
      runningStartedAt: orchestrator.getRunningStartedAtMap(),
      stats: {
        activeSandboxes: runtime.tier1.listActive().length,
        branches: runtime.gitProxy.listBranches().length,
        promotedSkills: skillRegistry.list().filter((s) => s.status === 'promoted').length,
      },
    });
  });

  router.post('/cards', (req, res) => {
    const {
      title,
      description,
      priority,
      assignedAgentId,
      ownerHumanId,
      budgetCapUsd,
      maxDepth,
      maxActiveReplicas,
      startImmediately,
    } = req.body ?? {};
    if (!title || typeof title !== 'string' || !title.trim()) {
      res.status(400).json({ error: 'Task title is required' });
      return;
    }
    if (title.trim().length > 200) {
      res.status(400).json({ error: 'Task title must be 200 characters or fewer' });
      return;
    }
    if (typeof description === 'string' && description.length > 4000) {
      res.status(400).json({ error: 'Task description must be 4000 characters or fewer' });
      return;
    }
    const defaults = settingsService.get();
    const shouldStart =
      typeof startImmediately === 'boolean' ? startImmediately : defaults.autoStartNewTasks;

    const card = boardService.createCard({
      title,
      description: typeof description === 'string' && description.trim() ? description : title,
      priority: priority === 'P0' || priority === 'P2' ? priority : 'P1',
      assignedAgentId: typeof assignedAgentId === 'string' ? assignedAgentId : undefined,
      ownerHumanId: typeof ownerHumanId === 'string' ? ownerHumanId : undefined,
      budgetCapUsd:
        typeof budgetCapUsd === 'number' && Number.isFinite(budgetCapUsd)
          ? budgetCapUsd
          : defaults.defaultBudgetCapUsd,
      maxDepth:
        typeof maxDepth === 'number' && Number.isFinite(maxDepth) ? maxDepth : defaults.defaultMaxDepth,
      maxActiveReplicas:
        typeof maxActiveReplicas === 'number' && Number.isFinite(maxActiveReplicas)
          ? maxActiveReplicas
          : defaults.defaultMaxActiveReplicas,
    });

    if (shouldStart) {
      orchestrator.startCardInBackground(card.id);
    }

    res.status(201).json({ card, started: shouldStart });
  });

  router.patch('/cards/:id/assign', (req, res) => {
    const { assignedAgentId, ownerHumanId } = req.body ?? {};
    try {
      const card = boardService.assignCard(req.params.id, {
        assignedAgentId: typeof assignedAgentId === 'string' ? assignedAgentId : undefined,
        ownerHumanId: typeof ownerHumanId === 'string' ? ownerHumanId : undefined,
      });
      res.json({ card });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Assignment failed';
      res.status(msg.startsWith('Card not found') ? 404 : 400).json({ error: msg });
    }
  });

  router.get('/cards/:id', (req, res) => {
    const details = boardService.getCardDetails(req.params.id);
    if (!details) {
      res.status(404).json({ error: 'Card not found' });
      return;
    }
    res.json(details);
  });

  router.delete('/cards/:id', async (req, res) => {
    const ok = await boardService.deleteCard(req.params.id);
    if (!ok) {
      res.status(404).json({ error: 'Card not found' });
      return;
    }
    res.json({ deleted: true });
  });

  router.post('/cards/:id/start', (req, res) => {
    const result = orchestrator.startCardInBackground(req.params.id);
    if (!result.started) {
      res.status(400).json({ error: result.reason || 'Could not start agent' });
      return;
    }
    res.status(202).json({ started: true, cardId: req.params.id });
  });

  router.post('/cards/:id/rerun', (req, res) => {
    const result = orchestrator.startCardInBackground(req.params.id);
    if (!result.started) {
      res.status(400).json({ error: result.reason || 'Could not re-run agent' });
      return;
    }
    res.status(202).json({ started: true, cardId: req.params.id });
  });

  router.post('/cards/:id/cancel', (req, res) => {
    const cancelled = orchestrator.cancelCard(req.params.id);
    if (!cancelled) {
      res.status(404).json({ error: 'No active agent run found for this card' });
      return;
    }
    res.json({ cancelled: true, cardId: req.params.id });
  });

  router.post('/cards/:id/steer', async (req, res) => {
    const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
    const actorId = typeof req.body?.actorId === 'string' ? req.body.actorId.trim() : undefined;
    if (!text) {
      res.status(400).json({ error: 'Steering message is required' });
      return;
    }
    if (text.length > 4000) {
      res.status(400).json({ error: 'Steering message must be 4000 characters or fewer' });
      return;
    }
    try {
      const outcome = await orchestrator.steerCard(req.params.id, text, actorId);
      res.json(outcome);
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : 'Card not found' });
    }
  });

  router.post('/cards/:id/approve-merge', async (req, res) => {
    try {
      const promoteMutatedSkill = Boolean(req.body?.promoteMutatedSkill);
      const actorId = typeof req.body?.actorId === 'string' ? req.body.actorId.trim() : undefined;
      const result = await boardService.approveAndMergeCard(req.params.id, {
        promoteMutatedSkill,
        actorId,
      });
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Merge failed' });
    }
  });

  // --- Workspace Git Repository & Live Test Runner APIs ---
  router.get('/repo/overview', (req, res) => {
    const branch = typeof req.query.branch === 'string' && req.query.branch.trim() ? req.query.branch.trim() : 'main';
    const branches = runtime.gitProxy.listBranches();
    const effectiveBranch = branches.includes(branch) ? branch : 'main';
    const files = runtime.gitProxy.listRepoFiles(effectiveBranch);
    const commits = runtime.gitProxy.getCommitLog(effectiveBranch, 15);
    const diffFromMain =
      effectiveBranch !== 'main' ? runtime.gitProxy.getUnifiedDiff({ branch: effectiveBranch }) : '';

    res.json({
      branch: effectiveBranch,
      branches,
      files,
      commits,
      diffFromMain,
    });
  });

  router.get('/repo/file', (req, res) => {
    const filePath = typeof req.query.path === 'string' ? req.query.path : '';
    const branch = typeof req.query.branch === 'string' && req.query.branch.trim() ? req.query.branch.trim() : 'main';
    if (!filePath) {
      res.status(400).json({ error: 'File path is required' });
      return;
    }
    try {
      const content = runtime.gitProxy.readRepoFile(filePath, branch);
      res.json({ path: filePath, branch, content });
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : 'File not found' });
    }
  });

  router.put('/repo/file', async (req, res) => {
    const { path: filePath, content, commitMessage } = req.body ?? {};
    if (!filePath || typeof filePath !== 'string' || typeof content !== 'string') {
      res.status(400).json({ error: 'path and content are required' });
      return;
    }
    if (content.length > 512_000) {
      res.status(413).json({ error: 'File content exceeds 512KB limit' });
      return;
    }
    try {
      const result = await runtime.gitProxy.humanSaveRepoFile(filePath, content, commitMessage);
      eventBus.emit({ type: 'repo_updated' });
      res.json({ saved: true, ...result });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Could not save file' });
    }
  });

  router.post('/repo/test', async (req, res) => {
    const branch = typeof req.body?.branch === 'string' && req.body.branch.trim() ? req.body.branch.trim() : 'main';
    try {
      const output = await runtime.tier1.runTestsOnBranch(branch);
      res.json({ branch, ...output });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Test execution failed';
      const status = msg.startsWith('Unknown Git branch') ? 400 : 500;
      res.status(status).json({ error: msg });
    }
  });

  // --- Versioned .skills/ Management & Self-Mutation APIs ---
  router.get('/skills', (_req, res) => {
    res.json({ skills: skillRegistry.list() });
  });

  router.post('/skills/mutate', (req, res) => {
    const { baseSkillName, addedInstruction, newVersion, promoteIfSafe } = req.body ?? {};
    if (!addedInstruction || typeof addedInstruction !== 'string' || !addedInstruction.trim()) {
      res.status(400).json({ error: 'Mutation instruction is required' });
      return;
    }
    if (addedInstruction.length > 4000) {
      res.status(400).json({ error: 'Mutation instruction must be 4000 characters or fewer' });
      return;
    }
    try {
      const baseName = typeof baseSkillName === 'string' ? baseSkillName : 'code-review';
      const existing = skillRegistry.get(baseName);
      const nextVer =
        typeof newVersion === 'string' && newVersion.trim()
          ? newVersion.trim()
          : existing
            ? `${existing.version.split('.').slice(0, 2).join('.')}.${Number(existing.version.split('.')[2] || 0) + 1}`
            : '1.0.1';

      const result = skillRegistry.mutateInteractive({
        baseSkillName: baseName,
        addedInstruction,
        newVersion: nextVer,
        mutationNote: 'Interactive workbench refinement',
        promoteToMain: Boolean(promoteIfSafe),
      });

      if (result.promotedPath) {
        eventBus.emit({ type: 'skills_updated' });
      }
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Mutation failed' });
    }
  });

  router.post('/skills/save', (req, res) => {
    const { name, markdown } = req.body ?? {};
    if (!name || typeof name !== 'string' || !markdown || typeof markdown !== 'string') {
      res.status(400).json({ error: 'Skill name and markdown content are required' });
      return;
    }
    if (name.trim().length > 80 || markdown.length > 100_000) {
      res.status(400).json({ error: 'Skill name or markdown exceeds maximum allowed size' });
      return;
    }
    const parsed = parseSkillMarkdown(markdown, 'main');
    const scan = scanSkillForPromptInjection(parsed);
    if (!scan.safe) {
      res.status(400).json({
        error: `Blocked by prompt-injection scanner: ${scan.findings.join('; ')}`,
        findings: scan.findings,
      });
      return;
    }
    const promoted = skillRegistry.promoteMarkdown(name, markdown);
    eventBus.emit({ type: 'skills_updated' });
    res.json({ saved: true, path: promoted.promotedPath, skills: skillRegistry.list() });
  });

  // --- Workspace Settings & Admin Controls ---
  router.get('/settings', (_req, res) => {
    res.json({ settings: settingsService.get() });
  });

  router.put('/settings', (req, res) => {
    try {
      const updated = settingsService.update(req.body ?? {});
      res.json({ settings: updated });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid settings payload' });
    }
  });

  router.get('/admin/overview', (_req, res) => {
    const cards = boardService.listCards();
    const runningCardIds = new Set(cards.filter((c) => orchestrator.isCardRunning(c.id)).map((c) => c.id));
    const runningWorkflowIds = new Set(
      cards.filter((c) => runningCardIds.has(c.id)).map((c) => c.rootWorkflowId)
    );
    const activeSandboxes = runtime.tier1.listActive();
    const idleSandboxes = activeSandboxes.filter((vm) => !runningWorkflowIds.has(vm.workflowId));

    res.json({
      backend: orchestrator.backendName,
      uptimeSec: Math.floor(process.uptime()),
      apiKeyConfigured: Boolean(process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY),
      authTokenEnabled: Boolean(process.env.SWARM_API_TOKEN?.trim()),
      counts: {
        totalCards: cards.length,
        backlogCards: cards.filter((c) => c.column === 'backlog').length,
        inProgressCards: cards.filter((c) => c.column === 'in_progress' || c.column === 'contract_gate').length,
        needsReviewCards: cards.filter((c) => c.column === 'needs_human').length,
        doneCards: cards.filter((c) => c.column === 'qa_done').length,
        runningCards: runningCardIds.size,
        activeSandboxes: activeSandboxes.length,
        idleSandboxes: idleSandboxes.length,
        branches: runtime.gitProxy.listBranches().length,
        promotedSkills: skillRegistry.list().filter((s) => s.status === 'promoted').length,
        blockedPushAttempts: runtime.gitProxy.getBlockedAttempts().length,
      },
      guardrails: {
        protectedBranches: ['main', 'master'],
        forcePushBlocked: true,
        promptInjectionScanner: true,
        sandboxEnvScrubbed: true,
      },
    });
  });

  router.post('/admin/release-idle-sandboxes', (_req, res) => {
    const cards = boardService.listCards();
    const runningWorkflowIds = new Set(
      cards.filter((c) => orchestrator.isCardRunning(c.id)).map((c) => c.rootWorkflowId)
    );
    const activeSandboxes = runtime.tier1.listActive();
    let releasedCount = 0;

    for (const vm of activeSandboxes) {
      if (!runningWorkflowIds.has(vm.workflowId)) {
        runtime.tier1.release(vm.id);
        releasedCount += 1;
      }
    }

    // Clear activeSandboxId references on cards whose sandbox was released
    if (releasedCount > 0) {
      for (const card of cards) {
        if (runningWorkflowIds.has(card.rootWorkflowId)) continue;
        const artifacts = boardService.getArtifacts(card.id);
        if (artifacts.activeSandboxId && !runtime.tier1.getInstance(artifacts.activeSandboxId)) {
          artifacts.activeSandboxId = null;
          boardService.saveArtifacts(artifacts);
        }
      }
      eventBus.emit({ type: 'board_updated' });
    }

    res.json({
      releasedCount,
      activeSandboxes: runtime.tier1.listActive().length,
    });
  });

  // --- Human & Agent Profiles API ---
  router.get('/profiles', (_req, res) => {
    res.json({
      profiles: profileService.list(),
      avatarPresets: AVATAR_PRESETS,
    });
  });

  router.post('/profiles', (req, res) => {
    try {
      const profile = profileService.create(req.body ?? {});
      res.status(201).json({ profile, profiles: profileService.list() });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Could not create profile' });
    }
  });

  router.put('/profiles/:id', (req, res) => {
    try {
      const profile = profileService.update(req.params.id, req.body ?? {});
      res.json({ profile, profiles: profileService.list() });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not update profile';
      res.status(msg.startsWith('Profile not found') ? 404 : 400).json({ error: msg });
    }
  });

  router.delete('/profiles/:id', (req, res) => {
    try {
      const deleted = profileService.delete(req.params.id);
      if (!deleted) {
        res.status(404).json({ error: 'Profile not found' });
        return;
      }
      boardService.reassignDeletedProfile(req.params.id);
      res.json({ deleted: true, profiles: profileService.list() });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Could not delete profile' });
    }
  });

  return router;
}
