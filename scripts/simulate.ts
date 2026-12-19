import { connect, disconnect } from '../src/db/client.js';
import { createLogger } from '../src/util/logger.js';

const log = createLogger('simulate');

interface Step {
  team: string;
  description: string;
  update: Record<string, unknown>;
}

/**
 * Administrator-side script that writes directly to MongoDB, bypassing the API
 * entirely. The notification pipeline is driven by the change stream, not by the
 * write path, so these updates reach subscribers exactly like API writes do.
 * Every step uses `$set` on explicit dotted paths so only the named fields are
 * reported as changed.
 */
const STEPS: Step[] = [
  {
    team: 'CSK',
    description: 'Match won against Mumbai Indians',
    update: { 'stats.played': 1, 'stats.won': 1, 'stats.points': 2, 'stats.netRunRate': 0.812 },
  },
  {
    team: 'MI',
    description: 'Match lost to Chennai Super Kings',
    update: { 'stats.played': 1, 'stats.lost': 1, 'stats.netRunRate': -0.812, 'stats.position': 6 },
  },
  {
    team: 'RCB',
    description: 'Captaincy handed over',
    update: { captain: 'Virat Kohli' },
  },
  {
    team: 'CSK',
    description: 'Overseas pace signing added to the squad',
    update: { 'squad.4': { name: 'Nathan Ellis', role: 'Bowler', country: 'Australia' } },
  },
  {
    team: 'KKR',
    description: 'Head coach replaced',
    update: { coach: 'Abhishek Nayar' },
  },
  {
    team: 'CSK',
    description: 'Table position improved after net run rate revision',
    update: { 'stats.position': 1, 'stats.netRunRate': 1.204 },
  },
];

const DELAY_MS = Number(process.env.SIMULATE_DELAY_MS ?? 2500);

async function main(): Promise<void> {
  const repos = await connect();
  log.info('starting administrator simulation', { steps: STEPS.length, delayMs: DELAY_MS });

  for (const [index, step] of STEPS.entries()) {
    const result = await repos.teams.updateOne(
      { code: step.team },
      { $set: { ...step.update, updatedAt: new Date() } },
    );
    log.info(`step ${index + 1}/${STEPS.length}`, {
      team: step.team,
      change: step.description,
      fields: Object.keys(step.update),
      matched: result.matchedCount,
    });
    if (index < STEPS.length - 1) await sleep(DELAY_MS);
  }

  log.info('simulation complete');
  await disconnect();
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

main().catch((error: unknown) => {
  log.error('simulation failed', { reason: error instanceof Error ? error.message : String(error) });
  process.exit(1);
});
