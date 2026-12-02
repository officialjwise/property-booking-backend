import type { Provider } from '@nestjs/common';
import { OneTimeTokenService } from './one-time-token.service';

/** Collaborators every capability above uses. */
export const SHARED_PROVIDERS: Provider[] = [OneTimeTokenService];
