import { Controller, Get, HttpCode, HttpStatus, Res } from '@nestjs/common';
import {
  ApiOkResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
  ApiTags,
} from '@nestjs/swagger';
import { HealthStatus } from '@officialjwise/property-booking-contracts';
import type { Response } from 'express';
import { Public } from '@/modules/authorization/public';
import { HealthService } from '../application/health.service';
import { BuildInfoResponseDto, LivenessResponseDto, ReadinessResponseDto } from './health.dto';
import { APP_VERSION } from '@/config/app-version';

// Kept in step with apps/api/package.json by the release workflow.

// Probes are called by the orchestrator, which holds no token.
@ApiTags('Health')
@Public()
@Controller('health')
export class HealthController {
  constructor(private readonly health: HealthService) {}

  @Get('live')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Liveness probe',
    description:
      'Returns 200 while the process is running. Checks no dependency, so an orchestrator will not restart the pod because the database is slow.',
  })
  @ApiOkResponse({ type: LivenessResponseDto })
  live(): LivenessResponseDto {
    return this.health.liveness();
  }

  @Get('ready')
  @ApiOperation({
    summary: 'Readiness probe',
    description:
      'Returns 200 when the instance can serve traffic and 503 when it cannot. Postgres is required; Redis being down reports degraded but still ready.',
  })
  @ApiOkResponse({ type: ReadinessResponseDto })
  @ApiServiceUnavailableResponse({ type: ReadinessResponseDto })
  async ready(@Res({ passthrough: true }) response: Response): Promise<ReadinessResponseDto> {
    const result = await this.health.readiness();
    response.status(
      result.status === HealthStatus.Down ? HttpStatus.SERVICE_UNAVAILABLE : HttpStatus.OK,
    );
    return result as ReadinessResponseDto;
  }

  @Get('info')
  @ApiOperation({
    summary: 'Build information',
    description: 'What is actually deployed here: version, commit and environment.',
  })
  @ApiOkResponse({ type: BuildInfoResponseDto })
  info(): BuildInfoResponseDto {
    return this.health.info(APP_VERSION);
  }
}
