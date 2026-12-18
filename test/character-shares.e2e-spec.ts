import { randomBytes, randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import request from 'supertest';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/configure-app.js';
import { PrismaService } from '../src/database/prisma.service.js';
import { Prisma } from '../src/generated/prisma/client.js';
import { SESSION_COOKIE } from '../src/modules/auth/session.service.js';

const userId = randomUUID();
const recipientId = randomUUID();
const id = randomUUID();
const shareId = randomUUID();
const copyId = randomUUID();
const origin = 'http://localhost:5173';
const path = `/api/v1/characters/${id}/shares`;
const createdAt = new Date('2026-10-30T10:00:00Z');
const original = {
  name: 'Arin',
  data: { strength: 16, modifier: 3 },
  gameSystemId: randomUUID(),
  sheetSchemaId: randomUUID(),
  owner: { username: 'owner' },
};
const share = {
  id: shareId,
  characterId: id,
  userId: recipientId,
  permission: 'VIEW',
  historyVisible: false,
  createdAt,
  user: { email: 'friend@example.com' },
};
const view = { recipient_email: 'friend@example.com', permission: 'VIEW' };
const edit = { ...view, permission: 'EDIT' };

describe('Sharing HTTP contract', () => {
  let app: INestApplication;
  const cookie = `${SESSION_COOKIE}=${randomBytes(32).toString('base64url')}`;
  const prisma = {
    authSession: { findUnique: vi.fn() },
    character: {
      findFirst: vi.fn(),
      findUniqueOrThrow: vi.fn(),
      create: vi.fn(),
    },
    characterShare: {
      findUnique: vi.fn(),
      findFirst: vi.fn(),
      findMany: vi.fn(),
      create: vi.fn(),
      deleteMany: vi.fn(),
    },
    $queryRaw: vi.fn(),
    $transaction: vi.fn(),
  };
  const http = () => request(app.getHttpServer());
  const call = (method: 'get' | 'post' | 'delete', url = path) =>
    http()[method](url).set('Cookie', cookie).set('Origin', origin);
  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PrismaService)
      .useValue(prisma)
      .compile();
    app = module.createNestApplication({ logger: false });
    configureApp(app);
    await app.init();
  });
  beforeEach(() => {
    vi.resetAllMocks();
    prisma.authSession.findUnique.mockResolvedValue({
      id: randomUUID(),
      expiresAt: new Date(Date.now() + 60_000),
      user: {
        id: userId,
        username: 'owner',
        email: 'owner@example.com',
        createdAt,
      },
    });
    prisma.$transaction.mockImplementation(
      async (callback: (tx: typeof prisma) => Promise<unknown>) =>
        callback(prisma),
    );
    prisma.$queryRaw.mockImplementation(async (sql: TemplateStringsArray) =>
      sql.join('?').includes('FROM users') ? [{ id: recipientId }] : [{ id }],
    );
    prisma.character.findFirst.mockResolvedValue({ id });
    prisma.character.findUniqueOrThrow.mockResolvedValue(original);
    prisma.character.create.mockResolvedValue({ id: copyId });
    prisma.characterShare.findUnique.mockResolvedValue(null);
    prisma.characterShare.findFirst.mockResolvedValue({ permission: 'VIEW' });
    prisma.characterShare.findMany.mockResolvedValue([
      share,
      { ...share, id: randomUUID(), permission: 'EDIT' },
    ]);
    prisma.characterShare.create.mockImplementation(
      async ({ data }: { data: object }) => ({ ...share, ...data }),
    );
    prisma.characterShare.deleteMany.mockResolvedValue({ count: 1 });
  });
  afterAll(async () => {
    await app?.close();
  });

  it.each([
    ['get', path],
    ['post', path],
    ['delete', `${path}/${shareId}`],
  ] as const)('requires a session for %s %s', async (method, url) => {
    const response = await http()
      [method](url)
      .set('Origin', origin)
      .send(view)
      .expect(401);
    expect(response.body.code).toBe('UNAUTHORIZED');
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(prisma.character.findFirst).not.toHaveBeenCalled();
  });
  it.each(['post', 'delete'] as const)(
    'requires an allowed Origin for %s',
    async (method) => {
      for (const value of [undefined, 'https://evil.example']) {
        const pending = http()
          [method](method === 'post' ? path : `${path}/${shareId}`)
          .set('Cookie', cookie)
          .send(view);
        if (value) pending.set('Origin', value);
        await pending.expect(403);
      }
      expect(prisma.$transaction).not.toHaveBeenCalled();
    },
  );
  it.each([
    {},
    { ...view, recipient_email: 'bad-email' },
    { ...view, permission: 'OWNER' },
    { ...view, history_visible: 'true' },
    { ...view, extra: true },
    { ...edit, history_visible: true },
    { ...edit, history_visible: false },
  ])('rejects invalid input %j before database writes', async (body) => {
    await call('post').send(body).expect(400);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
  it.each([
    ['get', '/api/v1/characters/bad/shares'],
    ['post', '/api/v1/characters/bad/shares'],
    ['delete', `${path}/bad`],
    ['delete', `/api/v1/characters/bad/shares/${shareId}`],
  ] as const)('validates UUIDs for %s %s', async (method, url) => {
    await call(method, url).send(view).expect(400);
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(prisma.character.findFirst).not.toHaveBeenCalled();
  });
  it('lists both grant types with EDIT history mapped to null', async () => {
    const response = await call('get').expect(200);
    expect(response.headers['cache-control']).toBe('private, no-store');
    expect(response.body[0]).toEqual({
      id: shareId,
      character_id: id,
      user_id: recipientId,
      recipient_email: share.user.email,
      permission: 'VIEW',
      history_visible: false,
      created_at: createdAt.toISOString(),
    });
    expect(response.body[1].history_visible).toBeNull();
    expect(prisma.character.findFirst).toHaveBeenCalledWith({
      where: { id, ownerId: userId },
      select: { id: true },
    });
    expect(prisma.characterShare.findMany.mock.calls[0][0]).toMatchObject({
      where: { characterId: id },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
  });
  it('hides grants for foreign or missing characters', async () => {
    prisma.character.findFirst.mockResolvedValue(null);
    await call('get').expect(404);
    expect(prisma.characterShare.findMany).not.toHaveBeenCalled();
    prisma.$queryRaw.mockResolvedValue([]);
    await call('post').send(view).expect(404);
    await call('delete', `${path}/${shareId}`).expect(404);
    expect(prisma.character.findUniqueOrThrow).not.toHaveBeenCalled();
    expect(prisma.characterShare.findFirst).not.toHaveBeenCalled();
  });
  it('normalizes recipient email and defaults VIEW history to false without creating a character', async () => {
    const response = await call('post')
      .send({ ...view, recipient_email: ' FRIEND@Example.COM ' })
      .expect(201);
    expect(response.body).toMatchObject({
      share: { permission: 'VIEW', history_visible: false },
      copy_character_id: null,
    });
    expect(prisma.$queryRaw.mock.calls[1].slice(1)).toEqual([
      'friend@example.com',
    ]);
    expect(prisma.characterShare.create.mock.calls[0][0].data).toEqual({
      characterId: id,
      userId: recipientId,
      permission: 'VIEW',
      historyVisible: false,
    });
    expect(prisma.character.create).not.toHaveBeenCalled();
  });
  it('accepts explicit VIEW history visibility', async () => {
    const response = await call('post')
      .send({ ...view, history_visible: true })
      .expect(201);
    expect(response.body.share.history_visible).toBe(true);
  });
  it.each([undefined, userId])(
    'uses the same neutral recipient error (%s)',
    async (recipient) => {
      prisma.$queryRaw
        .mockResolvedValueOnce([{ id }])
        .mockResolvedValueOnce(recipient ? [{ id: recipient }] : []);
      const response = await call('post').send(view).expect(422);
      expect(response.body).toMatchObject({
        code: 'SHARE_UNAVAILABLE',
        message: 'Cannot grant access to this recipient',
      });
      expect(prisma.characterShare.create).not.toHaveBeenCalled();
    },
  );
  it('rejects any existing grant before creating another grant or copy', async () => {
    prisma.characterShare.findUnique.mockResolvedValue({ id: shareId });
    await call('post').send(edit).expect(409);
    expect(prisma.characterShare.create).not.toHaveBeenCalled();
    expect(prisma.character.create).not.toHaveBeenCalled();
  });
  it('maps unique conflicts to 409', async () => {
    prisma.characterShare.create.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('unique', {
        code: 'P2002',
        clientVersion: 'test',
      }),
    );
    const response = await call('post').send(edit).expect(409);
    expect(response.body.code).toBe('CONFLICT');
  });
  it('creates an independent EDIT character with exactly one initial snapshot after locking the original', async () => {
    const response = await call('post').send(edit).expect(201);
    expect(response.body).toMatchObject({
      share: { permission: 'EDIT', history_visible: null },
      copy_character_id: copyId,
    });
    expect(
      prisma.characterShare.create.mock.calls[0][0].data.historyVisible,
    ).toBe(false);
    expect(prisma.character.create).toHaveBeenCalledExactlyOnceWith({
      data: {
        ownerId: recipientId,
        name: 'Arin (копия)',
        data: original.data,
        gameSystemId: original.gameSystemId,
        sheetSchemaId: original.sheetSchemaId,
        sourceCharacterId: id,
        sourceOwnerId: userId,
        sourceOwnerUsername: 'owner',
        copiedAt: expect.any(Date),
        versions: { create: { versionNumber: 1, data: original.data } },
      },
      select: { id: true },
    });
    const [sql, ...parameters] = prisma.$queryRaw.mock.calls[0];
    expect(sql.join('?')).toMatch(
      /WHERE id = \?::uuid AND owner_id = \?::uuid\s+FOR UPDATE/,
    );
    expect(parameters).toEqual([id, userId]);
    expect(prisma.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
      prisma.character.findUniqueOrThrow.mock.invocationCallOrder[0],
    );
    expect(prisma.$transaction.mock.calls[0][1]).toEqual({
      isolationLevel: 'ReadCommitted',
    });
  });
  it('revokes only a VIEW grant scoped to character and owner', async () => {
    await call('delete', `${path}/${shareId}`).expect(204).expect('');
    expect(prisma.characterShare.deleteMany).toHaveBeenCalledExactlyOnceWith({
      where: {
        id: shareId,
        characterId: id,
        permission: 'VIEW',
        character: { ownerId: userId },
      },
    });
  });
  it('rejects revoking EDIT without deleting it', async () => {
    prisma.characterShare.findFirst.mockResolvedValue({ permission: 'EDIT' });
    const response = await call('delete', `${path}/${shareId}`).expect(409);
    expect(response.body).toMatchObject({
      code: 'SHARE_IRREVOCABLE',
      message: 'EDIT shares cannot be revoked',
    });
    expect(prisma.characterShare.deleteMany).not.toHaveBeenCalled();
  });
  it('returns 404 for missing shares', async () => {
    prisma.characterShare.findFirst.mockResolvedValue(null);
    await call('delete', `${path}/${shareId}`).expect(404);
    expect(prisma.characterShare.deleteMany).not.toHaveBeenCalled();
  });
  it('conceals database failure details', async () => {
    prisma.character.create.mockRejectedValue(new Error('private SQL details'));
    const response = await call('post').send(edit).expect(500);
    expect(response.body).toMatchObject({
      code: 'INTERNAL_ERROR',
      message: 'Internal server error',
    });
    expect(response.body).not.toHaveProperty('details');
  });
  it('documents session auth, response DTOs and separate VIEW/EDIT request shapes', () => {
    const document = SwaggerModule.createDocument(
      app,
      new DocumentBuilder()
        .addCookieAuth(
          SESSION_COOKIE,
          { type: 'apiKey', in: 'cookie' },
          SESSION_COOKIE,
        )
        .build(),
    );
    const base = '/api/v1/characters/{id}/shares';
    for (const operation of [
      document.paths[base].get!,
      document.paths[base].post!,
      document.paths[`${base}/{shareId}`].delete!,
    ]) {
      expect(operation.security).toEqual([{ [SESSION_COOKIE]: [] }]);
      for (const status of ['400', '401', '404'])
        expect(operation.responses).toHaveProperty(status);
    }
    expect(document.paths[base].post?.requestBody).toHaveProperty(
      'content.application/json.schema.oneOf',
    );
    expect(document.paths[base].post?.responses).toHaveProperty('422');
    expect(
      document.paths[`${base}/{shareId}`].delete?.responses,
    ).toHaveProperty('409');
    expect(document.components?.schemas?.CreateEditShareDto).not.toHaveProperty(
      'properties.history_visible',
    );
    expect(document.components?.schemas?.ShareResultDto).toHaveProperty(
      'properties.share.$ref',
    );
    expect(document.components?.schemas?.CharacterShareDto).toHaveProperty(
      'properties.history_visible.nullable',
      true,
    );
  });
});
