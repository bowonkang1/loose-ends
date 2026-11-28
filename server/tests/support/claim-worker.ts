// Worker thread for the concurrent-claim test: waits at a shared start barrier, then
// claims small batches from a shared file database until nothing is left, completing
// each claim, and reports which records it received.
import { parentPort, workerData } from 'node:worker_threads';
import { openDatabase } from '../../src/db/connection.ts';
import { claimRecords, completeClaim } from '../../src/services/queue.ts';

const { file, workerId, barrier } = workerData as { file: string; workerId: string; barrier: SharedArrayBuffer };
const gate = new Int32Array(barrier);
const pause = new Int32Array(new SharedArrayBuffer(4));
const db = openDatabase(file);
parentPort!.postMessage({ ready: true });
Atomics.wait(gate, 0, 0); // released by the main thread once every worker is ready

const got: string[] = [];
for (;;) {
  const claim = claimRecords(db, { workerId, limit: 3 });
  if (!claim.entries.length) break;
  got.push(...claim.entries.map((e) => e.recordId));
  Atomics.wait(pause, 0, 0, 1); // hold the claim briefly so workers interleave
  completeClaim(db, { claimId: claim.claimId });
}
db.close();
parentPort!.postMessage({ got });
