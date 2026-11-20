import { Inject, Injectable } from '@nestjs/common';

export const FEATURE_FLAGS = 'FEATURE_FLAGS';
export type FeatureFlags = Record<string, boolean>;

@Injectable()
export class FeatureFlagsService {
  constructor(@Inject(FEATURE_FLAGS) private readonly flags: FeatureFlags) {}

  getFlags(): FeatureFlags {
    return this.flags;
  }
}
