import {
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service.js';
import { Prisma } from '../../generated/prisma/client.js';
import type { CreateShareDto } from './dto/create-share.dto.js';
import {
  characterShareSelect,
  toCharacterShare,
  type ShareResultDto,
} from './dto/character-share-response.dto.js';

@Injectable()
export class CharacterSharesService {
  constructor(private readonly prisma: PrismaService) {}

  async list(userId: string, characterId: string) {
    const character = await this.prisma.character.findFirst({
      where: { id: characterId, ownerId: userId },
      select: { id: true },
    });
    if (!character) throw new NotFoundException('Character not found');
    const shares = await this.prisma.characterShare.findMany({
      where: { characterId },
      select: characterShareSelect,
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    return shares.map(toCharacterShare);
  }

  async create(
    userId: string,
    characterId: string,
    input: CreateShareDto,
  ): Promise<ShareResultDto> {
    try {
      return await this.prisma.$transaction(
        async (tx) => {
          // Match save/restore locking, and serialize grants against deletion and each other.
          const locked = await tx.$queryRaw<{ id: string }[]>`
          SELECT id FROM characters
          WHERE id = ${characterId}::uuid AND owner_id = ${userId}::uuid
          FOR UPDATE
        `;
          if (!locked.length)
            throw new NotFoundException('Character not found');
          const original = await tx.character.findUniqueOrThrow({
            where: { id: characterId },
            select: {
              name: true,
              data: true,
              gameSystemId: true,
              sheetSchemaId: true,
              owner: { select: { username: true } },
            },
          });
          // Match Auth's normalization and the database expression index, including legacy emails.
          const [recipient] = await tx.$queryRaw<{ id: string }[]>`
          SELECT id FROM users WHERE lower(btrim(email)) = ${input.recipient_email} LIMIT 1
        `;
          if (!recipient || recipient.id === userId) {
            throw new UnprocessableEntityException({
              code: 'SHARE_UNAVAILABLE',
              message: 'Cannot grant access to this recipient',
            });
          }
          const existing = await tx.characterShare.findUnique({
            where: {
              characterId_userId: { characterId, userId: recipient.id },
            },
            select: { id: true },
          });
          if (existing) throw new ConflictException('Access already granted');
          const share = await tx.characterShare.create({
            data: {
              characterId,
              userId: recipient.id,
              permission: input.permission,
              historyVisible:
                input.permission === 'VIEW' ? input.history_visible : false,
            },
            select: characterShareSelect,
          });
          let copyId: string | null = null;
          if (input.permission === 'EDIT') {
            const data = original.data as Prisma.InputJsonValue;
            const copy = await tx.character.create({
              data: {
                ownerId: recipient.id,
                name: `${original.name} (копия)`,
                data,
                gameSystemId: original.gameSystemId,
                sheetSchemaId: original.sheetSchemaId,
                sourceCharacterId: characterId,
                sourceOwnerId: userId,
                sourceOwnerUsername: original.owner.username,
                copiedAt: new Date(),
                versions: { create: { versionNumber: 1, data } },
              },
              select: { id: true },
            });
            copyId = copy.id;
          }
          return { share: toCharacterShare(share), copy_character_id: copyId };
        },
        { isolationLevel: 'ReadCommitted' },
      );
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException('Access already granted');
      }
      throw error;
    }
  }

  async remove(
    userId: string,
    characterId: string,
    shareId: string,
  ): Promise<void> {
    await this.prisma.$transaction(
      async (tx) => {
        const locked = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM characters
        WHERE id = ${characterId}::uuid AND owner_id = ${userId}::uuid
        FOR UPDATE
      `;
        if (!locked.length) throw new NotFoundException('Character not found');
        const share = await tx.characterShare.findFirst({
          where: { id: shareId, characterId },
          select: { permission: true },
        });
        if (!share) throw new NotFoundException('Share not found');
        if (share.permission === 'EDIT') {
          throw new ConflictException({
            code: 'SHARE_IRREVOCABLE',
            message: 'EDIT shares cannot be revoked',
          });
        }
        const result = await tx.characterShare.deleteMany({
          where: {
            id: shareId,
            characterId,
            permission: 'VIEW',
            character: { ownerId: userId },
          },
        });
        if (!result.count) throw new NotFoundException('Share not found');
      },
      { isolationLevel: 'ReadCommitted' },
    );
  }
}
