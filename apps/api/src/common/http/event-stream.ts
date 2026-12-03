import type { MessageEvent } from '@nestjs/common';
import type { Request, Response } from 'express';
import type { Observable } from 'rxjs';

/**
 * Serves an observable as `text/event-stream`.
 *
 * Nest's own `@Sse()` starts the stream before the handler's promise settles
 * whenever a global interceptor is installed, so a refusal thrown while
 * authorizing arrives as a `200` carrying an `error` event instead of the
 * typed error envelope with its status. A route that must refuse before it
 * streams therefore authorizes first, as an ordinary handler whose errors
 * reach the exception filter, and only then hands its observable here.
 *
 * Each event is written as `event: <type>` and `data: <json>`. The response
 * ends when the observable completes, and the subscription ends when the
 * client goes away.
 */
export function writeEventStream(
  request: Request,
  response: Response,
  events: Observable<MessageEvent>,
): void {
  response.status(200);
  response.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  response.setHeader('Cache-Control', 'no-cache, no-store');
  response.setHeader('Connection', 'keep-alive');
  // Proxies that buffer would hold every event back.
  response.setHeader('X-Accel-Buffering', 'no');
  response.flushHeaders();

  const subscription = events.subscribe({
    next: (event) => {
      const lines = [
        ...(event.type ? [`event: ${event.type}`] : []),
        ...(event.id ? [`id: ${String(event.id)}`] : []),
        `data: ${JSON.stringify(event.data)}`,
      ];
      response.write(`${lines.join('\n')}\n\n`);
    },
    error: () => {
      response.end();
    },
    complete: () => {
      response.end();
    },
  });
  request.on('close', () => {
    subscription.unsubscribe();
  });
}
