/**
 * Whether the support tile is on somebody's portal home. #317, Support SRS SUP 62, TDD 12.2.
 *
 * Asks `supportPolicy.seeTile`, the same module every support endpoint asks, which answers yes
 * for every employee: everybody may raise a request.
 */

import type { Actor } from '../../core/auth/actor.js';
import type { Guard } from '../../core/auth/policy.js';
import type { AppVisibility } from '../../core/portal/app-visibility.js';
import { supportPolicy } from './policy.js';

export function supportVisibility(guard: Guard): AppVisibility {
  return {
    app: 'support',
    canSee(actor: Actor): Promise<boolean> {
      return Promise.resolve(guard.permits(supportPolicy.seeTile(actor)));
    },
  };
}
