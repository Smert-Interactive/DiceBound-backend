import { randomUUID } from 'node:crypto';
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
import { createPostgresApp } from '../helpers/postgres-app.js';
import {
  characterDefinition,
  validCharacterData,
} from '../helpers/character.fixture.js';

const origin = 'http://localhost:5173';

describe('Sharing with PostgreSQL', () => {
  let db: Awaited<ReturnType<typeof createPostgresApp>>;
  const users: {
    id: string;
    username: string;
    email: string;
    cookie: string;
  }[] = [];
  let systemId: string;
  let sheetId: string;
  const http = () => request(db.app.getHttpServer());
  const path = (id: string) => `/api/v1/characters/${id}`;
  const get = (url: string, user = 0) =>
    http().get(url).set('Cookie', users[user].cookie);
  const post = (url: string, data: object = {}, user = 0) =>
    http()
      .post(url)
      .set('Cookie', users[user].cookie)
      .set('Origin', origin)
      .send(data);
  const remove = (url: string, user = 0) =>
    http().delete(url).set('Cookie', users[user].cookie).set('Origin', origin);
  const save = (id: string, strength = 20, user = 0) =>
    http()
      .put(path(id))
      .set('Cookie', users[user].cookie)
      .set('Origin', origin)
      .send({ data: { ...validCharacterData, strength } });
  const grant = (
    id: string,
    permission = 'VIEW',
    recipient = 1,
    historyVisible?: boolean,
  ) =>
    post(`${path(id)}/shares`, {
      recipient_email: users[recipient].email,
      permission,
      ...(historyVisible === undefined
        ? {}
        : { history_visible: historyVisible }),
    });
  const state = async (id: string) => ({
    character: await db.prisma.character.findUniqueOrThrow({ where: { id } }),
    versions: await db.prisma.characterVersion.findMany({
      where: { characterId: id },
      orderBy: { versionNumber: 'asc' },
    }),
  });
  const counts = async () => ({
    characters: await db.prisma.character.count(),
    versions: await db.prisma.characterVersion.count(),
    shares: await db.prisma.characterShare.count(),
  });
  const create = async (name = 'Arin') => {
    const response = await post('/api/v1/characters', {
      game_system_id: systemId,
      sheet_schema_id: sheetId,
      name,
    }).expect(201);
    await save(response.body.id, 16).expect(200);
    return response.body.id as string;
  };

  beforeAll(async () => {
    db = await createPostgresApp();
    for (let i = 0; i < 3; i++) {
      const credentials = {
        email: `sharing-${i}@example.com`,
        password: 'example-password-123',
      };
      const registered = await http()
        .post('/api/v1/auth/register')
        .set('Origin', origin)
        .send({ ...credentials, password_confirmation: credentials.password })
        .expect(201);
      const login = await http()
        .post('/api/v1/auth/login')
        .set('Origin', origin)
        .send(credentials)
        .expect(200);
      users.push({
        id: registered.body.id,
        username: registered.body.username,
        email: credentials.email,
        cookie: (login.headers['set-cookie'] as unknown as string[])[0].split(
          ';',
        )[0],
      });
    }
    const imported = await post('/api/v1/systems/import', {
      system_name: 'Sharing RPG',
      sheet_schema_name: 'Sharing sheet',
      schema_text: JSON.stringify(characterDefinition),
    }).expect(201);
    systemId = imported.body.system.id;
    sheetId = imported.body.sheet_schema.id;
  });
  beforeEach(async () => {
    await db.prisma.character.deleteMany();
  });
  afterAll(async () => {
    await db?.close();
  });

  it('grants VIEW without creating a character/version, exposes live data and counts it in the profile', async () => {
    const id = await create();
    const before = await state(id);
    const beforeCounts = await counts();
    const response = await post(`${path(id)}/shares`, {
      recipient_email: ` ${users[1].email.toUpperCase()} `,
      permission: 'VIEW',
    }).expect(201);
    expect(response.body).toMatchObject({
      copy_character_id: null,
      share: {
        character_id: id,
        user_id: users[1].id,
        recipient_email: users[1].email,
        permission: 'VIEW',
        history_visible: false,
      },
    });
    expect(await counts()).toEqual({ ...beforeCounts, shares: 1 });
    expect(await state(id)).toEqual(before);
    const listed = await get('/api/v1/characters', 1).expect(200);
    expect(listed.body.owned).toEqual([]);
    expect(listed.body.shared_view).toEqual([
      expect.objectContaining({
        id,
        access: 'VIEW',
        owner_username: users[0].username,
      }),
    ]);
    const details = await get(path(id), 1).expect(200);
    expect(details.body).toMatchObject({
      access: 'VIEW',
      can_edit: false,
      can_view_history: false,
      owner_username: users[0].username,
      data: before.character.data,
    });
    await save(id, 22).expect(200);
    const updated = await get(path(id), 1).expect(200);
    expect(updated.body.data.strength).toBe(22);
    const me = await get('/api/v1/auth/me', 1).expect(200);
    expect(me.body).toMatchObject({
      owned_characters_count: 0,
      shared_characters_count: 1,
    });
  });

  it.each([false, true])(
    'enforces VIEW history visibility %s and denies save, delete, restore and sharing management',
    async (visible) => {
      const id = await create();
      await grant(id, 'VIEW', 1, visible).expect(201);
      const before = await state(id);
      const expected = visible ? 200 : 404;
      await get(`${path(id)}/versions`, 1).expect(expected);
      const snapshot = await get(`${path(id)}/versions/1`, 1).expect(expected);
      if (visible) expect(snapshot.body.data).toEqual(before.versions[0].data);
      const details = await get(path(id), 1).expect(200);
      expect(details.body.can_view_history).toBe(visible);
      await save(id, 25, 1).expect(404);
      await remove(path(id), 1).expect(404);
      await post(`${path(id)}/versions/1/restore`, {}, 1).expect(404);
      await get(`${path(id)}/shares`, 1).expect(404);
      await post(
        `${path(id)}/shares`,
        { recipient_email: users[2].email, permission: 'EDIT' },
        1,
      ).expect(404);
      const share = await db.prisma.characterShare.findFirstOrThrow({
        where: { characterId: id },
      });
      await remove(`${path(id)}/shares/${share.id}`, 1).expect(404);
      expect(await state(id)).toEqual(before);
      expect(await counts()).toEqual({ characters: 1, versions: 2, shares: 1 });
    },
  );

  it('revokes VIEW, immediately closes all reads and permits a new grant with different history visibility', async () => {
    const id = await create();
    const shared = await grant(id, 'VIEW', 1, true).expect(201);
    const shareId = shared.body.share.id;
    await remove(`${path(id)}/shares/${shareId}`)
      .expect(204)
      .expect('');
    const listed = await get('/api/v1/characters', 1).expect(200);
    expect(listed.body.shared_view).toEqual([]);
    for (const suffix of ['', '/versions', '/versions/1'])
      await get(`${path(id)}${suffix}`, 1).expect(404);
    await remove(`${path(id)}/shares/${shareId}`).expect(404);
    await grant(id, 'VIEW').expect(201);
    await get(path(id), 1).expect(200);
    await get(`${path(id)}/versions/1`, 1).expect(404);
  });

  it('creates one owned EDIT copy from current data, starts history at v1 and keeps both characters independent', async () => {
    const id = await create();
    await save(id, 18).expect(200);
    const before = await state(id);
    const shared = await grant(id, 'EDIT').expect(201);
    const copyId = shared.body.copy_character_id as string;
    expect(shared.body.share).toMatchObject({
      permission: 'EDIT',
      history_visible: null,
    });
    const copy = await state(copyId);
    expect(copy.character).toMatchObject({
      ownerId: users[1].id,
      name: 'Arin (копия)',
      data: before.character.data,
      gameSystemId: systemId,
      sheetSchemaId: sheetId,
      sourceCharacterId: id,
      sourceOwnerId: users[0].id,
      sourceOwnerUsername: users[0].username,
      copiedAt: expect.any(Date),
    });
    expect(copy.versions).toEqual([
      expect.objectContaining({
        characterId: copyId,
        versionNumber: 1,
        data: before.character.data,
      }),
    ]);
    expect(await state(id)).toEqual(before);
    expect(
      await db.prisma.characterShare.findUniqueOrThrow({
        where: { id: shared.body.share.id },
      }),
    ).toMatchObject({ permission: 'EDIT', historyVisible: false });
    const list = await get('/api/v1/characters', 1).expect(200);
    expect(list.body.shared_view).toEqual([]);
    expect(list.body.owned).toEqual([
      expect.objectContaining({
        id: copyId,
        access: 'OWNER',
        copy_source_owner_name: users[0].username,
      }),
    ]);
    const details = await get(path(copyId), 1).expect(200);
    expect(details.body).toMatchObject({
      access: 'OWNER',
      can_edit: true,
      can_view_history: true,
    });
    const saved = await save(copyId, 24, 1).expect(200);
    expect(saved.body.current_version_number).toBe(2);
    expect(await state(id)).toEqual(before);
    await save(id, 12).expect(200);
    expect((await state(copyId)).character.data).toEqual(saved.body.data);
    for (const suffix of ['', '/versions', '/versions/1', '/shares'])
      await get(`${path(id)}${suffix}`, 1).expect(404);
    await save(id, 20, 1).expect(404);
    await remove(path(id), 1).expect(404);
    await post(`${path(id)}/versions/1/restore`, {}, 1).expect(404);
    await get(path(copyId)).expect(404);
    await save(copyId).expect(404);
    await remove(path(copyId)).expect(404);
    await post(`${path(copyId)}/versions/1/restore`, {}, 1).expect(200);
    expect((await state(copyId)).character.data).toEqual(before.character.data);
    const me = await get('/api/v1/auth/me', 1).expect(200);
    expect(me.body).toMatchObject({
      owned_characters_count: 1,
      shared_characters_count: 0,
    });
  });

  it('allows a copy owner to grant access to their copy and retains EDIT records after copy deletion', async () => {
    const id = await create();
    const shared = await grant(id, 'EDIT').expect(201);
    const copyId = shared.body.copy_character_id as string;
    await post(
      `${path(copyId)}/shares`,
      { recipient_email: users[2].email, permission: 'VIEW' },
      1,
    ).expect(201);
    await get(path(copyId), 2).expect(200);
    await remove(path(copyId), 1).expect(204);
    await get(path(copyId), 2).expect(404);
    expect(
      await db.prisma.characterVersion.count({
        where: { characterId: copyId },
      }),
    ).toBe(0);
    const shares = await get(`${path(id)}/shares`).expect(200);
    expect(shares.body).toEqual([shared.body.share]);
    await remove(`${path(id)}/shares/${shared.body.share.id}`).expect(409);
  });

  it('cascades both VIEW/EDIT grants and original history on original deletion while preserving copy data and provenance', async () => {
    const id = await create();
    await grant(id, 'VIEW', 2).expect(201);
    const shared = await grant(id, 'EDIT').expect(201);
    const copyId = shared.body.copy_character_id as string;
    const before = await state(copyId);
    await remove(path(id)).expect(204);
    expect(
      await db.prisma.characterShare.count({ where: { characterId: id } }),
    ).toBe(0);
    expect(
      await db.prisma.characterVersion.count({ where: { characterId: id } }),
    ).toBe(0);
    const copy = await state(copyId);
    expect(copy.character).toMatchObject({
      sourceCharacterId: null,
      sourceOwnerId: users[0].id,
      sourceOwnerUsername: users[0].username,
      copiedAt: before.character.copiedAt,
      data: before.character.data,
    });
    expect(copy.versions).toEqual(before.versions);
    await get(path(copyId), 1).expect(200);
    await save(copyId, 25, 1).expect(200);
    const viewed = await get('/api/v1/characters', 2).expect(200);
    expect(viewed.body.shared_view).toEqual([]);
  });

  it('reports EDIT irrevocability and database-level grant immutability', async () => {
    const id = await create();
    const shared = await grant(id, 'EDIT').expect(201);
    const shareId = shared.body.share.id as string;
    const before = await counts();
    const response = await remove(`${path(id)}/shares/${shareId}`).expect(409);
    expect(response.body).toMatchObject({
      code: 'SHARE_IRREVOCABLE',
      message: 'EDIT shares cannot be revoked',
    });
    await expect(
      db.prisma.characterShare.delete({ where: { id: shareId } }),
    ).rejects.toThrow();
    await expect(
      db.prisma.characterShare.update({
        where: { id: shareId },
        data: { permission: 'VIEW' },
      }),
    ).rejects.toThrow();
    await http()
      .patch(`${path(id)}/shares/${shareId}`)
      .set('Cookie', users[0].cookie)
      .set('Origin', origin)
      .send({ permission: 'VIEW' })
      .expect(404);
    await http()
      .put(`${path(id)}/shares/${shareId}`)
      .set('Cookie', users[0].cookie)
      .set('Origin', origin)
      .send({ permission: 'VIEW' })
      .expect(404);
    expect(await counts()).toEqual(before);
  });

  it.each(['VIEW', 'EDIT'])(
    'returns one success and one conflict for concurrent %s grants',
    async (permission) => {
      const id = await create();
      const before = await counts();
      const responses = await Promise.all([
        grant(id, permission),
        grant(id, permission),
      ]);
      expect(responses.map((r) => r.status).sort((a, b) => a - b)).toEqual([
        201, 409,
      ]);
      expect(responses.find((r) => r.status === 409)?.body.code).toBe(
        'CONFLICT',
      );
      const copies = permission === 'EDIT' ? 1 : 0;
      expect(await counts()).toEqual({
        characters: before.characters + copies,
        versions: before.versions + copies,
        shares: 1,
      });
      expect(
        await db.prisma.character.count({ where: { sourceCharacterId: id } }),
      ).toBe(copies);
    },
  );

  it('rejects repeated grants, self and unknown recipients without altering state', async () => {
    const id = await create();
    await grant(id).expect(201);
    const before = await counts();
    for (const permission of ['VIEW', 'EDIT'])
      await grant(id, permission).expect(409);
    for (const email of [users[0].email, 'unknown@example.com']) {
      const response = await post(`${path(id)}/shares`, {
        recipient_email: email,
        permission: 'EDIT',
      }).expect(422);
      expect(response.body).toMatchObject({
        code: 'SHARE_UNAVAILABLE',
        message: 'Cannot grant access to this recipient',
      });
    }
    await post(`${path(randomUUID())}/shares`, {
      recipient_email: users[1].email,
      permission: 'EDIT',
    }).expect(404);
    expect(await counts()).toEqual(before);
  });

  it('scopes share revocation to the correct character and hides it from unrelated users', async () => {
    const id = await create();
    const other = await create('Other');
    const shared = await grant(id).expect(201);
    await remove(`${path(other)}/shares/${shared.body.share.id}`).expect(404);
    await remove(`${path(id)}/shares/${shared.body.share.id}`, 2).expect(404);
    await get(`${path(id)}/shares`, 2).expect(404);
    expect(await db.prisma.characterShare.count()).toBe(1);
  });

  it('rolls back the grant, copy and v1 if inserting the initial copy snapshot fails', async () => {
    const id = await create();
    const before = await counts();
    const original = await state(id);
    await db.prisma.$executeRawUnsafe(`
      CREATE FUNCTION reject_copy_v1() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF EXISTS (SELECT 1 FROM characters WHERE id = NEW.character_id AND copied_at IS NOT NULL) THEN
          RAISE EXCEPTION 'injected snapshot failure' USING ERRCODE = '23514';
        END IF;
        RETURN NEW;
      END; $$
    `);
    await db.prisma.$executeRawUnsafe(
      'CREATE TRIGGER reject_copy_v1 BEFORE INSERT ON character_versions FOR EACH ROW EXECUTE FUNCTION reject_copy_v1()',
    );
    try {
      const response = await grant(id, 'EDIT').expect(500);
      expect(response.body).toMatchObject({
        code: 'INTERNAL_ERROR',
        message: 'Internal server error',
      });
      expect(await counts()).toEqual(before);
      expect(await state(id)).toEqual(original);
    } finally {
      await db.prisma.$executeRawUnsafe(
        'DROP TRIGGER reject_copy_v1 ON character_versions',
      );
      await db.prisma.$executeRawUnsafe('DROP FUNCTION reject_copy_v1()');
    }
    await grant(id, 'EDIT').expect(201);
  });

  it.each(['save', 'restore'])(
    'copies the committed state after a concurrent %s under the shared row lock',
    async (mutation) => {
      const id = await create();
      const initial = await state(id);
      let release!: () => void;
      let announce!: (pid: number) => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const started = new Promise<number>((resolve) => {
        announce = resolve;
      });
      const blocker = db.prisma.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT id FROM characters WHERE id = ${id}::uuid FOR UPDATE`;
          const [{ pid }] = await tx.$queryRaw<
            { pid: number }[]
          >`SELECT pg_backend_pid() AS pid`;
          announce(pid);
          await gate;
        },
        { timeout: 10_000 },
      );
      const pid = await started;
      const changing = (
        mutation === 'save'
          ? save(id, 27)
          : post(`${path(id)}/versions/1/restore`)
      ).then((r) => r);
      let sharing: Promise<request.Response> | undefined;
      try {
        await vi.waitFor(
          async () => {
            const [{ count }] = await db.prisma.$queryRaw<{ count: number }[]>`
          SELECT count(*)::int AS count FROM pg_stat_activity WHERE ${pid}::int = ANY(pg_blocking_pids(pid))
        `;
            expect(count).toBe(1);
          },
          { timeout: 3000, interval: 20 },
        );
        sharing = grant(id, 'EDIT').then((r) => r);
        await vi.waitFor(
          async () => {
            const [{ count }] = await db.prisma.$queryRaw<{ count: number }[]>`
          WITH RECURSIVE waiters AS (
            SELECT pid FROM pg_stat_activity WHERE ${pid}::int = ANY(pg_blocking_pids(pid))
            UNION
            SELECT activity.pid FROM pg_stat_activity activity
            JOIN waiters ON waiters.pid = ANY(pg_blocking_pids(activity.pid))
          ) SELECT count(*)::int AS count FROM waiters
        `;
            expect(count).toBe(2);
          },
          { timeout: 3000, interval: 20 },
        );
      } finally {
        release();
        try {
          await blocker;
        } finally {
          await Promise.allSettled([changing, ...(sharing ? [sharing] : [])]);
        }
      }
      const [changed, shared] = await Promise.all([changing, sharing!]);
      expect(changed.status).toBe(200);
      expect(shared.status).toBe(201);
      const current = await state(id);
      const copy = await state(shared.body.copy_character_id);
      expect(copy.character.data).toEqual(current.character.data);
      expect(copy.versions).toHaveLength(1);
      expect(copy.versions[0]).toMatchObject({
        versionNumber: 1,
        data: current.character.data,
      });
      expect(copy.character.data).toEqual(
        mutation === 'save' ? changed.body.data : initial.versions[0].data,
      );
    },
  );

  it('preserves VIEW and EDIT copies, schemas and history after hiding an imported system and permits later EDIT copies', async () => {
    // Dedicated system so this test cannot affect other fixtures.
    const imported = await post('/api/v1/systems/import', {
      system_name: 'Hidden Sharing RPG',
      sheet_schema_name: 'Hidden sheet',
      schema_text: JSON.stringify(characterDefinition),
    }).expect(201);
    const created = await post('/api/v1/characters', {
      game_system_id: imported.body.system.id,
      sheet_schema_id: imported.body.sheet_schema.id,
      name: 'Hidden hero',
    }).expect(201);
    const id = created.body.id as string;
    await save(id, 16).expect(200);
    const shared = await grant(id, 'EDIT').expect(201);
    await grant(id, 'VIEW', 2, true).expect(201);
    await remove(`/api/v1/systems/${imported.body.system.id}`).expect(204);
    for (const [characterId, user] of [
      [id, 2],
      [shared.body.copy_character_id, 1],
    ] as const) {
      await get(path(characterId), user).expect(200);
      await get(`${path(characterId)}/versions/1`, user).expect(200);
      await get(
        `/api/v1/schemas/${imported.body.sheet_schema.id}`,
        user,
      ).expect(200);
    }
    await save(shared.body.copy_character_id, 26, 1).expect(200);
    await remove(
      `${path(id)}/shares/${(await db.prisma.characterShare.findFirstOrThrow({ where: { characterId: id, permission: 'VIEW' } })).id}`,
    ).expect(204);
    const later = await grant(id, 'EDIT', 2).expect(201);
    await save(later.body.copy_character_id, 23, 2).expect(200);
    const listed = await get('/api/v1/systems', 1).expect(200);
    expect(
      listed.body.some(
        (system: { id: string }) => system.id === imported.body.system.id,
      ),
    ).toBe(false);
  });
});
