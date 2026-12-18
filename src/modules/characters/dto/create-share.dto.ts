import { ApiProperty } from '@nestjs/swagger';
import { z } from 'zod';
import { emailSchema } from '../../auth/dto/login.dto.js';

export const createShareSchema = z.discriminatedUnion('permission', [
  z.strictObject({
    recipient_email: emailSchema,
    permission: z.literal('VIEW'),
    history_visible: z.boolean().default(false),
  }),
  z.strictObject({
    recipient_email: emailSchema,
    permission: z.literal('EDIT'),
  }),
]);

export type CreateShareDto = z.infer<typeof createShareSchema>;

export class CreateViewShareDto {
  @ApiProperty({ format: 'email', maxLength: 254 })
  recipient_email: string;

  @ApiProperty({ enum: ['VIEW'] })
  permission: 'VIEW';

  @ApiProperty({ required: false, default: false })
  history_visible: boolean;
}

export class CreateEditShareDto {
  @ApiProperty({ format: 'email', maxLength: 254 })
  recipient_email: string;

  @ApiProperty({ enum: ['EDIT'] })
  permission: 'EDIT';
}
