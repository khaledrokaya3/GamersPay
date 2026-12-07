import { createReadStream } from 'node:fs';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { clientIp } from '../common/http/client-meta';
import { parseBody } from '../http/parse';
import { requireUser, routeSpec } from '../http/route';

const bodySchema = z
  .object({
    password: z.string().regex(/^\d{8,32}$/),
    zipPassword: z.string().min(8).max(128),
    includeAttachments: z.boolean().default(false),
  })
  .strict();

export async function registerBackupRoutes(app: FastifyInstance): Promise<void> {
  app.post(
    '/backup',
    routeSpec({
      tag: 'backup',
      summary: 'Download an encrypted zip backup',
      description: 'Body: { password, zipPassword, includeAttachments }',
      limit: { max: 3, timeWindow: 60 * 60 * 1000 },
    }),
    async (request, reply) => {
      const user = requireUser(request);
      const body = parseBody(bodySchema, request.body);
      const zip = await app.ctx.backup.createZip({
        password: body.password,
        zipPassword: body.zipPassword,
        includeAttachments: body.includeAttachments,
        userId: user.userId,
        ipAddress: clientIp(request),
      });
      const stream = createReadStream(zip.filePath);
      stream.on('close', () => app.ctx.backup.removeTemp(zip.filePath));
      return reply
        .type('application/zip')
        .header('content-disposition', `attachment; filename="${zip.fileName}"`)
        .send(stream);
    },
  );
}
