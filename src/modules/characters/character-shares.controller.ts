import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBody,
  ApiConflictResponse,
  ApiCookieAuth,
  ApiCreatedResponse,
  ApiExtraModels,
  ApiForbiddenResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
  ApiUnauthorizedResponse,
  ApiUnprocessableEntityResponse,
  getSchemaPath,
} from '@nestjs/swagger';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe.js';
import type { AuthenticatedRequest } from '../auth/auth.types.js';
import { SESSION_COOKIE } from '../auth/session.service.js';
import { CharacterSharesService } from './character-shares.service.js';
import {
  CreateViewShareDto,
  CreateEditShareDto,
  createShareSchema,
  type CreateShareDto,
} from './dto/create-share.dto.js';
import {
  CharacterShareDto,
  ShareResultDto,
} from './dto/character-share-response.dto.js';

@ApiTags('Sharing')
@ApiCookieAuth(SESSION_COOKIE)
@ApiUnauthorizedResponse({ description: 'Authentication required' })
@ApiBadRequestResponse({ description: 'Invalid UUID or request body' })
@ApiNotFoundResponse({
  description: 'Character or share is missing or inaccessible',
})
@ApiParam({ name: 'id', format: 'uuid' })
@Controller('api/v1/characters/:id/shares')
export class CharacterSharesController {
  constructor(private readonly shares: CharacterSharesService) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    summary: 'List VIEW grants and completed EDIT transfers as the owner',
  })
  @ApiOkResponse({ type: [CharacterShareDto] })
  list(
    @Req() request: AuthenticatedRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    return this.shares.list(request.auth.user.id, id);
  }

  @Post()
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    summary: 'Grant VIEW access or transfer an independent EDIT copy',
  })
  @ApiExtraModels(CreateViewShareDto, CreateEditShareDto)
  @ApiBody({
    schema: {
      oneOf: [CreateViewShareDto, CreateEditShareDto].map((model) => ({
        $ref: getSchemaPath(model),
      })),
      discriminator: { propertyName: 'permission' },
    },
  })
  @ApiCreatedResponse({ type: ShareResultDto })
  @ApiForbiddenResponse({ description: 'Missing or disallowed Origin' })
  @ApiConflictResponse({ description: 'Access already granted' })
  @ApiUnprocessableEntityResponse({
    description: 'SHARE_UNAVAILABLE: Cannot grant access to this recipient',
  })
  create(
    @Req() request: AuthenticatedRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodValidationPipe(createShareSchema)) input: CreateShareDto,
  ) {
    return this.shares.create(request.auth.user.id, id, input);
  }

  @Delete(':shareId')
  @HttpCode(204)
  @ApiOperation({
    summary: 'Revoke VIEW access; EDIT transfers are irrevocable',
  })
  @ApiParam({ name: 'shareId', format: 'uuid' })
  @ApiNoContentResponse()
  @ApiForbiddenResponse({ description: 'Missing or disallowed Origin' })
  @ApiConflictResponse({
    description: 'SHARE_IRREVOCABLE: EDIT shares cannot be revoked',
  })
  async remove(
    @Req() request: AuthenticatedRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('shareId', new ParseUUIDPipe()) shareId: string,
  ): Promise<void> {
    await this.shares.remove(request.auth.user.id, id, shareId);
  }
}
