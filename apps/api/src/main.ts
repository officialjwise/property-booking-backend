import 'reflect-metadata';
import './config/load-env';
import { Logger } from '@nestjs/common';
import { API_VERSION } from '@officialjwise/property-booking-contracts';
import { createApp } from './bootstrap/create-app';
import { buildOpenApiDocument, mountSwagger } from './bootstrap/swagger';
import { EnvironmentValidationError } from './config/env.schema';

async function bootstrap(): Promise<void> {
  const logger = new Logger('Bootstrap');
  const { app, config } = await createApp();

  if (config.features.swagger) {
    mountSwagger(app, buildOpenApiDocument(app));
  }

  await app.listen(config.http.port, '0.0.0.0');

  logger.log(
    `${config.role} listening on port ${config.http.port} ` +
      `(${config.env}, api ${API_VERSION}, commit ${config.commit})`,
  );
  if (config.features.swagger) {
    logger.log(`API documentation at ${config.http.appUrl}/docs`);
  }

  const disabled = Object.entries(config.features)
    .filter(([name, enabled]) => !enabled && name !== 'swagger')
    .map(([name]) => name);
  if (disabled.length > 0) {
    logger.log(`Gated features off: ${disabled.join(', ')}`);
  }
}

void bootstrap().catch((error: unknown) => {
  // Configuration problems get a readable message rather than a stack trace,
  // because the fix is in an environment file, not in the code.
  if (error instanceof EnvironmentValidationError) {
    process.stderr.write(`\n${error.message}\n\n`);
    process.exit(78); // EX_CONFIG
  }
  process.stderr.write(`Failed to start: ${String(error)}\n`);
  if (error instanceof Error && error.stack) {
    process.stderr.write(`${error.stack}\n`);
  }
  process.exit(1);
});
