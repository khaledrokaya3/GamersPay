import type { FastifyInstance } from 'fastify';
import { resetDatabaseSchema, updateSettingsSchema } from '../shared';
import { clientIp, clientUserAgent } from '../common/http/client-meta';
import { clearSessionCookie } from '../common/http/cookies';
import { parseBody } from '../http/parse';
import { requireUser, routeSpec } from '../http/route';

export async function registerSettingsRoutes(app: FastifyInstance): Promise<void> {
  app.get('/settings', routeSpec({ tag: 'settings', summary: 'Read app settings' }), () =>
    app.ctx.settingsGet.execute(),
  );

  app.patch(
    '/settings',
    routeSpec({
      tag: 'settings',
      summary: 'Update app settings',
      description:
        'Body fields are optional: language, theme, timeZone, stockSelectionStrategy, expiryWarningDays, scrambleKeypad, webPushEnabled.',
    }),
    (request) => app.ctx.settingsUpdate.execute(parseBody(updateSettingsSchema, request.body)),
  );

  app.post(
    '/settings/reset-database',
    routeSpec({
      tag: 'settings',
      summary: 'Reset the website database to its first-install state',
      description:
        'Body: { password: string }. Verifies the current owner password, then drops every table in the website database and rebuilds it from DATABASE_SCHEMA.sql. The bot database is not touched. The session ends because the owner user no longer exists.',
      limit: { max: 5, timeWindow: 60_000 },
    }),
    async (request, reply) => {
      const user = requireUser(request);
      const body = parseBody(resetDatabaseSchema, request.body);
      await app.ctx.resetDatabase.execute(user.userId, body.password, {
        ipAddress: clientIp(request),
        userAgent: clientUserAgent(request),
      });
      clearSessionCookie(reply, app.ctx.env.config.cookieSecure);
      return reply.code(204).send();
    },
  );
}
