import { Module } from '@nestjs/common';
import { JobRuns } from './job-runs';

/** The record of scheduled job runs, for modules that run jobs. */
@Module({
  providers: [JobRuns],
  exports: [JobRuns],
})
export class JobsModule {}
