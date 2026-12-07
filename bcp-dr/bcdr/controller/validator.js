'use strict';

// Application validator. Phase 6 ships the STUB: both entry points return PASS
// so the state machine can reach RECOVERED. The real 5-level validator
// (infrastructure → service → API → database → business) is Phase 7, and its
// Level 5 reuses scripts/e2e-business-flow.js (exported as runBusinessFlow()).
//
// The interface is the final one on purpose, so Phase 7 only swaps the body:
//   validateApplication() -> levels 1–4
//   validateBusinessTransaction() -> level 5

const LEVELS = ['infrastructure', 'service', 'api', 'database', 'business'];

function createValidator({ stub = true, logger } = {}) {
  const log = logger || { info() {} };

  async function validateApplication() {
    if (stub) {
      log.info('validator stub: application levels 1–4 → PASS');
      return {
        status: 'PASS',
        stub: true,
        levels: {
          infrastructure: 'PASS',
          service: 'PASS',
          api: 'PASS',
          database: 'PASS'
        }
      };
    }
    throw new Error('real application validator lands in Phase 7');
  }

  async function validateBusinessTransaction() {
    if (stub) {
      log.info('validator stub: business transaction (level 5) → PASS');
      return { status: 'PASS', stub: true, levels: { business: 'PASS' } };
    }
    throw new Error('real business validator lands in Phase 7');
  }

  return { validateApplication, validateBusinessTransaction, stub };
}

module.exports = { createValidator, LEVELS };
