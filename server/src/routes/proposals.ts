import { Router } from 'express';
import { z } from 'zod';
import type { AppContext } from '../context.ts';
import { PublicError } from '../lib/errors.ts';
import { decideProposal, getProposal, listProposals } from '../services/proposals.ts';
import { parseInput } from '../services/validation.ts';
import { pageQuery } from './pagination.ts';

/*
 * User review of agent proposals. This HTTP path is the ONLY way a proposal is
 * decided: the agent has no tool for it. Decisions are recorded with actor
 * 'user' on the proposal and on the resulting transition.
 */
export function proposalsRouter(ctx: AppContext): Router {
  const { db } = ctx;
  const router = Router();

  router.get('/proposals', (req, res) => {
    const q = parseInput(pageQuery.extend({ status: z.enum(['pending', 'applied', 'rejected', 'stale']).optional() }), req.query);
    res.json({ ...listProposals(db, q), limit: q.limit, offset: q.offset });
  });

  router.get('/proposals/:id', (req, res) => {
    const p = getProposal(db, req.params.id);
    if (!p) throw new PublicError(404, 'proposal_not_found', 'Proposal not found');
    res.json({
      ...p,
      intention: db.prepare('SELECT id, title, status FROM intentions WHERE id = ?').get(p.intentionId) ?? null,
      record: db.prepare('SELECT id, source_type AS sourceType, source_ref AS sourceRef, reliability, source_adapter AS adapter FROM records WHERE id = ?').get(p.recordId) ?? null,
    });
  });

  router.post('/proposals/:id/decision', (req, res) => {
    const body = parseInput(z.object({ decision: z.enum(['approve', 'reject']), note: z.string().max(1000).optional() }).strict(), req.body ?? {});
    const result = decideProposal(db, req.params.id, body);
    const p = getProposal(db, req.params.id)!;
    ctx.agent()?.events.emit({ type: 'proposal_decided', proposalId: p.id, intentionId: p.intentionId, decision: result.status, actor: 'user', transitionId: result.transitionId });
    if (result.status === 'stale') {
      throw new PublicError(409, 'stale_proposal', `The proposal no longer matches the current state (${result.staleReason}); it was marked stale`);
    }
    res.json({ ok: true, ...result, proposal: p });
  });

  return router;
}
