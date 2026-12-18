import { ApiProperty } from '@nestjs/swagger';
import type { Prisma } from '../../../generated/prisma/client.js';

export const characterShareSelect = {
  id: true,
  characterId: true,
  userId: true,
  permission: true,
  historyVisible: true,
  createdAt: true,
  user: { select: { email: true } },
} satisfies Prisma.CharacterShareSelect;

export class CharacterShareDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ format: 'uuid' })
  character_id: string;

  @ApiProperty({ format: 'uuid' })
  user_id: string;

  @ApiProperty({ format: 'email' })
  recipient_email: string;

  @ApiProperty({ enum: ['VIEW', 'EDIT'] })
  permission: string;

  @ApiProperty({ type: Boolean, nullable: true })
  history_visible: boolean | null;

  @ApiProperty({ format: 'date-time' })
  created_at: string;
}

export class ShareResultDto {
  @ApiProperty({ type: CharacterShareDto })
  share: CharacterShareDto;

  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  copy_character_id: string | null;
}

export function toCharacterShare(
  share: Prisma.CharacterShareGetPayload<{
    select: typeof characterShareSelect;
  }>,
): CharacterShareDto {
  return {
    id: share.id,
    character_id: share.characterId,
    user_id: share.userId,
    recipient_email: share.user.email,
    permission: share.permission,
    history_visible: share.permission === 'VIEW' ? share.historyVisible : null,
    created_at: share.createdAt.toISOString(),
  };
}
