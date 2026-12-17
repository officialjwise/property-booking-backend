import { randomUUID } from 'node:crypto';
import {
  ErrorCode,
  NotificationKind,
  type CursorPage,
  type NotificationView,
} from '@officialjwise/property-booking-contracts';
import {
  api,
  bearer,
  bootHttp,
  enableTotpOverHttp,
  registerOverHttp,
  signInOverHttp,
  type HttpHarness,
} from '../support/http-harness';

/** A person's own notifications over HTTP (MSG-013, MSG-018, NFR-026). */
describe('notifications (e2e)', () => {
  let harness: HttpHarness;

  beforeAll(async () => {
    harness = await bootHttp();
    await harness.reset();
  });

  afterAll(async () => {
    await harness.close();
  });

  it('shows a person what they were told, lets only them read it, and refuses what makes no sense', async () => {
    await registerOverHttp(harness, 'told@notifications.test');
    const told = await signInOverHttp(harness, 'told@notifications.test');
    await registerOverHttp(harness, 'other@notifications.test');
    const other = await signInOverHttp(harness, 'other@notifications.test');
    // Setting up two-step verification raises a security notice.
    await enableTotpOverHttp(harness, told);
    await harness.deliverOutbox();
    const get = (path: string, who = told) =>
      harness.http().get(api(path)).set('Authorization', bearer(who));

    const { items } = (await get('/me/notifications?unread=true').expect(200))
      .body as CursorPage<NotificationView>;
    expect(items).toHaveLength(1);
    const [notification] = items;
    expect(notification).toEqual({
      id: expect.any(String) as string,
      kind: NotificationKind.Security,
      subject: { type: 'account', id: expect.any(String) as string },
      organizationId: null,
      details: { notice: 'authenticator_added' },
      createdAt: expect.any(String) as string,
      readAt: null,
    });
    expect((await get('/me/notifications/unread-count').expect(200)).body).toEqual({ unread: 1 });

    const patch = (id: string, body: object, who = told) =>
      harness
        .http()
        .patch(api(`/me/notifications/${id}`))
        .set('Authorization', bearer(who))
        .send(body);
    const mark = (body: object, who = told) =>
      harness
        .http()
        .post(api('/me/notifications/read-markers'))
        .set('Authorization', bearer(who))
        .send(body);

    const refused = await patch(notification!.id, { isRead: true }, other).expect(404);
    expect(refused.body).toMatchObject({ error: { code: ErrorCode.NOT_FOUND } });
    await mark({ lastReadNotificationId: notification!.id }, other).expect(404);
    await patch(randomUUID(), { isRead: true }).expect(404);
    await patch(notification!.id, { isRead: 'yes' }).expect(422);
    await patch(notification!.id, { isRead: true, kind: 'security' }).expect(422);
    await mark({}).expect(422);
    await get('/me/notifications?unread=maybe').expect(422);

    const read = await patch(notification!.id, { isRead: true }).expect(200);
    expect((read.body as NotificationView).readAt).not.toBeNull();
    await patch(notification!.id, { isRead: false }).expect(200);
    const marked = await mark({ lastReadNotificationId: notification!.id }).expect(201);
    expect(marked.body).toEqual({ unread: 0 });
    expect((await get('/me/notifications?unread=true').expect(200)).body).toMatchObject({
      items: [],
    });
    expect((await get('/me/notifications?unread=false').expect(200)).body).toMatchObject({
      items: [{ id: notification!.id }],
    });
  });
});
